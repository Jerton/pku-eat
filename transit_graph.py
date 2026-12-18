"""Multimodal Beijing public transit graph (Walking + Subway + Bus; strictly NO bike/car/taxi)."""

from __future__ import annotations

import json
from collections import defaultdict, deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

import numpy as np
from scipy.sparse import csr_matrix
from scipy.spatial import cKDTree
from shapely.geometry import Polygon
from shapely.ops import polygonize

from data_fetcher import DATA_DIR
from geo_utils import LocalProjection, PKU_EAST_GATE_WGS84, gcj02_to_wgs84, haversine_m
from transit_config import (
    ALLOWED_MODES,
    FORBIDDEN_MODES,
    PROFILES,
    TransitProfile,
    get_transfer_walk_min,
    is_trunk_bus,
)

# Urban Beijing bounding box for bus filtering
BEIJING_BUS_BBOX = (39.72, 116.08, 40.20, 116.65)  # south, west, north, east


@dataclass
class NodeInfo:
    idx: int
    key: str
    kind: str  # origin | subway_street | subway_line | bus_stop | bus_route | walk_node
    name: str
    lat: float
    lon: float
    x: float
    y: float
    line_name: str = ""
    line_color: str = ""
    meta: Dict[str, Any] = field(default_factory=dict)


@dataclass
class SubwayLineInfo:
    line_id: str
    name: str
    color: str
    is_loop: bool
    stations: List[Dict[str, Any]]  # [{name, lat, lon, active, street_node_idx}]


class BeijingTransitGraph:
    """State-expanded multimodal directed graph for Beijing public transit routing."""

    def __init__(
        self,
        origin_lat: float = PKU_EAST_GATE_WGS84[0],
        origin_lon: float = PKU_EAST_GATE_WGS84[1],
        origin_name: str = "北京大学东门",
        profile_name: str = "peak",
        modes: Iterable[str] = ("walk", "subway", "bus"),
        data_dir: Path = DATA_DIR,
    ) -> None:
        self.modes: Set[str] = set(modes)
        bad_forbidden = self.modes & FORBIDDEN_MODES
        if bad_forbidden:
            raise ValueError(
                f"Forbidden transport mode(s) requested: {sorted(bad_forbidden)}. "
                "Shared bikes, cars, and taxis are strictly disabled."
            )
        unknown = self.modes - ALLOWED_MODES
        if unknown:
            raise ValueError(f"Unknown transport mode(s): {sorted(unknown)}. Allowed: {sorted(ALLOWED_MODES)}")
        if "walk" not in self.modes:
            self.modes.add("walk")

        if profile_name not in PROFILES:
            raise ValueError(f"Unknown profile '{profile_name}'. Choose from {list(PROFILES)}")
        self.profile: TransitProfile = PROFILES[profile_name]

        self.origin_lat = float(origin_lat)
        self.origin_lon = float(origin_lon)
        self.origin_name = origin_name
        self.data_dir = Path(data_dir)
        self.proj = LocalProjection(lat0=self.origin_lat, lon0=self.origin_lon)

        self.nodes: List[NodeInfo] = []
        self._node_by_key: Dict[str, int] = {}
        self.edge_meta: Dict[Tuple[int, int], Tuple[float, str, str]] = {}

        self.subway_lines: List[SubwayLineInfo] = []
        self.subway_street_by_name: Dict[str, int] = {}
        self.subway_street_indices: np.ndarray = np.array([], dtype=np.int32)
        self.bus_stop_indices: np.ndarray = np.array([], dtype=np.int32)
        self.walk_node_indices: np.ndarray = np.array([], dtype=np.int32)
        self.water_polygons: List[Polygon] = []
        self.malls: List[Dict[str, Any]] = []

        self.origin_idx: int = -1
        self.csr_graph: Optional[csr_matrix] = None
        self.stats: Dict[str, Any] = {}

        self._build()

    def _add_node(
        self,
        key: str,
        kind: str,
        name: str,
        lat: float,
        lon: float,
        line_name: str = "",
        line_color: str = "",
        meta: Optional[Dict[str, Any]] = None,
    ) -> int:
        if key in self._node_by_key:
            return self._node_by_key[key]
        x, y = self.proj.to_xy(lat, lon)
        idx = len(self.nodes)
        self.nodes.append(
            NodeInfo(
                idx=idx,
                key=key,
                kind=kind,
                name=name,
                lat=lat,
                lon=lon,
                x=float(x),
                y=float(y),
                line_name=line_name,
                line_color=line_color,
                meta=meta or {},
            )
        )
        self._node_by_key[key] = idx
        return idx

    def _add_edge(self, u: int, v: int, minutes: float, mode: str, label: str = "") -> None:
        if u == v or minutes < 0:
            return
        w = max(0.01, float(minutes))
        pair = (u, v)
        prev = self.edge_meta.get(pair)
        if prev is None or w < prev[0]:
            self.edge_meta[pair] = (w, mode, label)

    def _walk_time_min(self, dist_m: float, apply_detour: bool = True) -> float:
        factor = self.profile.walk_detour_factor if apply_detour else 1.0
        return (dist_m * factor / self.profile.walk_speed_mps) / 60.0

    def _build(self) -> None:
        # 1. Origin node
        self.origin_idx = self._add_node(
            key="origin",
            kind="origin",
            name=self.origin_name,
            lat=self.origin_lat,
            lon=self.origin_lon,
        )

        # 2. Load subway network (always load line geometry for map display; only add edges if 'subway' enabled)
        n_sub_edges = self._load_subway(enable_routing=("subway" in self.modes))

        # 3. Load bus network (if 'bus' enabled)
        n_bus_routes, n_bus_edges = (0, 0)
        if "bus" in self.modes:
            n_bus_routes, n_bus_edges = self._load_buses()

        # 4. Load local OSM pedestrian network around origin (if cached & covers origin)
        n_walk_edges, local_walk_covered = self._load_local_walk()

        # 5. Connect origin, subway stations, and bus stops via street-level walking
        n_transfer_edges = self._connect_street_transfers(local_walk_covered)

        # 6. Load water polygons & malls for masking and enrichment
        self._load_water_polygons()
        self._load_malls()

        # 7. Compile CSR sparse adjacency matrix for ultra-fast SciPy Dijkstra
        n_nodes = len(self.nodes)
        rows = np.empty(len(self.edge_meta), dtype=np.int32)
        cols = np.empty(len(self.edge_meta), dtype=np.int32)
        vals = np.empty(len(self.edge_meta), dtype=np.float64)
        for i, ((u, v), (w, _, _)) in enumerate(self.edge_meta.items()):
            rows[i] = u
            cols[i] = v
            vals[i] = w
        self.csr_graph = csr_matrix((vals, (rows, cols)), shape=(n_nodes, n_nodes))

        self.subway_street_indices = np.array(
            [n.idx for n in self.nodes if n.kind == "subway_street"], dtype=np.int32
        )
        self.bus_stop_indices = np.array(
            [n.idx for n in self.nodes if n.kind == "bus_stop"], dtype=np.int32
        )
        self.walk_node_indices = np.array(
            [n.idx for n in self.nodes if n.kind == "walk_node"], dtype=np.int32
        )

        self.stats = {
            "origin": self.origin_name,
            "origin_wgs84": [self.origin_lat, self.origin_lon],
            "profile": self.profile.name,
            "profile_label_zh": self.profile.label_zh,
            "modes": sorted(self.modes),
            "forbidden_modes": ["shared_bike", "car", "taxi"],
            "total_nodes": n_nodes,
            "total_edges": len(self.edge_meta),
            "subway_lines": len(self.subway_lines),
            "subway_stations": len(self.subway_street_indices),
            "subway_edges": n_sub_edges,
            "bus_routes": n_bus_routes,
            "bus_stops": len(self.bus_stop_indices),
            "bus_edges": n_bus_edges,
            "local_walk_nodes": len(self.walk_node_indices),
            "local_walk_edges": n_walk_edges,
            "transfer_walk_edges": n_transfer_edges,
            "water_polygons": len(self.water_polygons),
        }

    def _load_subway(self, enable_routing: bool) -> int:
        sub_path = self.data_dir / "beijing_subway_amap.json"
        if not sub_path.exists():
            raise FileNotFoundError(f"Missing subway cache: {sub_path}. Run data_fetcher.py first.")
        raw = json.loads(sub_path.read_text(encoding="utf-8"))

        # First pass: collect station coordinates across all lines (convert GCJ-02 -> WGS-84)
        station_coords: Dict[str, List[Tuple[float, float]]] = defaultdict(list)
        station_lines_map: Dict[str, List[Tuple[str, str, int]]] = defaultdict(list)

        parsed_lines = []
        for line_obj in raw.get("l", []):
            line_id = str(line_obj.get("ls") or line_obj.get("id"))
            line_name = str(line_obj.get("kn") or line_obj.get("ln") or line_id)
            color = "#" + str(line_obj.get("cl") or "008187").lstrip("#")
            is_loop = str(line_obj.get("lo", "0")) == "1"

            st_entries = []
            for st in line_obj.get("st", []):
                sl = st.get("sl", "")
                if "," not in sl:
                    continue
                lon_g, lat_g = map(float, sl.split(","))
                lat_w, lon_w = gcj02_to_wgs84(lat_g, lon_g)
                st_name = str(st.get("n", "")).strip()
                active = str(st.get("su", "1")) == "1"
                station_coords[st_name].append((lat_w, lon_w))
                st_entries.append(
                    {
                        "name": st_name,
                        "lat": lat_w,
                        "lon": lon_w,
                        "active": active,
                    }
                )
            parsed_lines.append((line_id, line_name, color, is_loop, st_entries))

        # Create unified street node per subway station
        for st_name, coords in station_coords.items():
            avg_lat = sum(c[0] for c in coords) / len(coords)
            avg_lon = sum(c[1] for c in coords) / len(coords)
            idx = self._add_node(
                key=f"subway_street:{st_name}",
                kind="subway_street",
                name=st_name,
                lat=avg_lat,
                lon=avg_lon,
                meta={"lines": []},
            )
            self.subway_street_by_name[st_name] = idx

        edges_before = len(self.edge_meta)

        for line_id, line_name, color, is_loop, st_entries in parsed_lines:
            cruise_kmh = self.profile.get_subway_cruise_kmh(line_name)
            wait_min = self.profile.get_subway_wait(line_name)

            line_stations_meta = []
            active_line_nodes: List[Tuple[int, Dict[str, Any], int]] = []  # (orig_idx, entry, line_node_idx)

            for seq_i, entry in enumerate(st_entries):
                st_name = entry["name"]
                street_idx = self.subway_street_by_name[st_name]
                if line_name not in self.nodes[street_idx].meta["lines"]:
                    self.nodes[street_idx].meta["lines"].append(line_name)
                line_stations_meta.append(
                    {
                        "name": st_name,
                        "lat": entry["lat"],
                        "lon": entry["lon"],
                        "active": entry["active"],
                        "street_node_idx": street_idx,
                    }
                )

                if enable_routing and entry["active"]:
                    ln_idx = self._add_node(
                        key=f"subway_line:{line_id}:{seq_i}",
                        kind="subway_line",
                        name=st_name,
                        lat=entry["lat"],
                        lon=entry["lon"],
                        line_name=line_name,
                        line_color=color,
                        meta={"street_idx": street_idx},
                    )
                    station_lines_map[st_name].append((line_id, line_name, ln_idx))
                    # Board (security check + platform + wait) and exit
                    self._add_edge(
                        street_idx,
                        ln_idx,
                        self.profile.subway_entry_min + wait_min,
                        "subway_board",
                        f"进站乘{line_name}",
                    )
                    self._add_edge(
                        ln_idx,
                        street_idx,
                        self.profile.subway_exit_min,
                        "subway_exit",
                        f"出站（{st_name}）",
                    )
                    active_line_nodes.append((seq_i, entry, ln_idx))

            self.subway_lines.append(
                SubwayLineInfo(
                    line_id=line_id,
                    name=line_name,
                    color=color,
                    is_loop=is_loop,
                    stations=line_stations_meta,
                )
            )

            if not enable_routing or len(active_line_nodes) < 2:
                continue

            # Special operational topology for Capital Airport Express (one-way T3 -> T2 -> Sanyuanqiao loop)
            if "首都机场" in line_name:
                by_st = {entry["name"]: (entry, ln_idx) for _, entry, ln_idx in active_line_nodes}
                directed_pairs = [
                    ("北新桥", "东直门"),
                    ("东直门", "北新桥"),
                    ("东直门", "三元桥"),
                    ("三元桥", "东直门"),
                    ("三元桥", "3号航站楼"),
                    ("3号航站楼", "2号航站楼"),
                    ("2号航站楼", "三元桥"),
                ]
                for a_name, b_name in directed_pairs:
                    if a_name in by_st and b_name in by_st:
                        ea, ua = by_st[a_name]
                        eb, ub = by_st[b_name]
                        dist_m = haversine_m(ea["lat"], ea["lon"], eb["lat"], eb["lon"])
                        ride_min = (
                            (dist_m * self.profile.subway_track_detour / 1000.0) / cruise_kmh * 60.0
                            + self.profile.subway_dwell_min
                        )
                        self._add_edge(ua, ub, ride_min, "subway", line_name)
                continue

            # Standard consecutive active stations along the line
            def _connect_segment(pos_a: int, pos_b: int, bidir: bool = True) -> None:
                seq_a, _, ua = active_line_nodes[pos_a]
                seq_b, _, ub = active_line_nodes[pos_b]
                # Sum track distance through any skipped/closed intermediate stations
                if seq_b > seq_a:
                    dist_m = 0.0
                    for k in range(seq_a, seq_b):
                        dist_m += haversine_m(
                            st_entries[k]["lat"],
                            st_entries[k]["lon"],
                            st_entries[k + 1]["lat"],
                            st_entries[k + 1]["lon"],
                        )
                else:
                    # Loop wraparound
                    dist_m = haversine_m(
                        st_entries[seq_a]["lat"],
                        st_entries[seq_a]["lon"],
                        st_entries[seq_b]["lat"],
                        st_entries[seq_b]["lon"],
                    )
                ride_min = (
                    (dist_m * self.profile.subway_track_detour / 1000.0) / cruise_kmh * 60.0
                    + self.profile.subway_dwell_min
                )
                self._add_edge(ua, ub, ride_min, "subway", line_name)
                if bidir:
                    self._add_edge(ub, ua, ride_min, "subway", line_name)

            for p in range(len(active_line_nodes) - 1):
                _connect_segment(p, p + 1, bidir=True)
            if is_loop and len(active_line_nodes) >= 3:
                _connect_segment(len(active_line_nodes) - 1, 0, bidir=True)

        # In-station transfers between lines sharing the same station name
        if enable_routing:
            for st_name, line_nodes in station_lines_map.items():
                if len(line_nodes) < 2:
                    continue
                for i in range(len(line_nodes)):
                    lid_a, lname_a, ua = line_nodes[i]
                    for j in range(len(line_nodes)):
                        if i == j:
                            continue
                        lid_b, lname_b, ub = line_nodes[j]
                        if lid_a == lid_b:
                            continue
                        t_walk = get_transfer_walk_min(
                            st_name,
                            lname_a,
                            lname_b,
                            default=self.profile.subway_default_transfer_walk_min,
                        )
                        t_wait = self.profile.get_subway_wait(lname_b)
                        self._add_edge(
                            ua,
                            ub,
                            t_walk + t_wait,
                            "subway_transfer",
                            f"{st_name}换乘{lname_b}",
                        )

        return len(self.edge_meta) - edges_before

    def _load_buses(self) -> Tuple[int, int]:
        bus_path = self.data_dir / "beijing_bus_osm.json"
        if not bus_path.exists():
            return 0, 0
        raw = json.loads(bus_path.read_text(encoding="utf-8"))
        nodes_raw = {e["id"]: e for e in raw.get("elements", []) if e.get("type") == "node"}
        rels = [e for e in raw.get("elements", []) if e.get("type") == "relation"]

        south, west, north, east = BEIJING_BUS_BBOX
        stop_route_counts: Dict[int, Set[str]] = defaultdict(set)
        cleaned_routes: List[Tuple[int, str, str, List[Tuple[int, str, float, float, str]]]] = []

        valid_roles = {
            "stop",
            "platform",
            "stop_entry_only",
            "stop_exit_only",
            "platform_entry_only",
            "platform_exit_only",
            "",
        }

        for r in rels:
            tags = r.get("tags", {})
            ref = str(tags.get("ref", "")).strip()
            rname = str(tags.get("name", ref)).strip()
            if not ref and not rname:
                continue
            # Exclude midnight night buses & airport shuttle coaches
            if "夜" in ref or "夜" in rname or "机场巴士" in rname or "机场大巴" in rname:
                continue

            raw_members = [
                m
                for m in r.get("members", [])
                if m.get("type") == "node"
                and m.get("ref") in nodes_raw
                and m.get("role", "") in valid_roles
            ]
            if len(raw_members) < 2:
                continue

            # If relation mixes platform & stop roles for same stops, prefer platform roles
            has_platform = any("platform" in m.get("role", "") for m in raw_members)
            if has_platform:
                plat_members = [m for m in raw_members if "platform" in m.get("role", "")]
                if len(plat_members) >= 2:
                    raw_members = plat_members

            stops: List[Tuple[int, str, float, float, str]] = []
            for m in raw_members:
                nd = nodes_raw[m["ref"]]
                lat, lon = float(nd["lat"]), float(nd["lon"])
                if not (south <= lat <= north and west <= lon <= east):
                    continue
                sname = str(nd.get("tags", {}).get("name", "")).strip() or f"公交站{nd['id']}"
                role = m.get("role", "")
                # Deduplicate consecutive identical stop/platform pairs
                if stops:
                    prev_id, prev_name, prev_lat, prev_lon, _ = stops[-1]
                    if prev_id == nd["id"] or (
                        prev_name == sname and haversine_m(prev_lat, prev_lon, lat, lon) < 85.0
                    ):
                        continue
                stops.append((nd["id"], sname, lat, lon, role))

            if len(stops) < 2:
                continue

            route_tag = ref or rname.split("：")[0]
            for sid, _, _, _, _ in stops:
                stop_route_counts[sid].add(route_tag)
            cleaned_routes.append((r["id"], route_tag, rname, stops))

        edges_before = len(self.edge_meta)
        valid_route_count = 0

        for rel_id, route_tag, rname, stops in cleaned_routes:
            trunk = is_trunk_bus(route_tag)
            # Detect suburban 8xx/9xx express routes (longer headway)
            digits = "".join(ch for ch in route_tag if ch.isdigit())
            suburban = bool(digits and int(digits) >= 800)

            route_node_ids: List[int] = []
            has_any_segment = False

            for i, (osm_sid, sname, lat, lon, role) in enumerate(stops):
                stop_idx = self._add_node(
                    key=f"bus_stop:{osm_sid}",
                    kind="bus_stop",
                    name=sname,
                    lat=lat,
                    lon=lon,
                    meta={"routes": sorted(stop_route_counts[osm_sid])},
                )
                rnode_idx = self._add_node(
                    key=f"bus_route:{rel_id}:{i}",
                    kind="bus_route",
                    name=sname,
                    lat=lat,
                    lon=lon,
                    line_name=f"{route_tag}路" if route_tag.isdigit() else route_tag,
                    line_color="#16a34a",
                    meta={"stop_idx": stop_idx, "route_full": rname},
                )
                route_node_ids.append(rnode_idx)

                # Wait time adjusted slightly on dense shared trunk corridors
                n_routes_at_stop = len(stop_route_counts[osm_sid])
                if suburban:
                    wait_min = self.profile.bus_regular_wait_min + 2.5
                elif trunk:
                    corridor_bonus = 0.85 if n_routes_at_stop >= 6 else 1.0
                    wait_min = max(3.2, self.profile.bus_trunk_wait_min * corridor_bonus)
                else:
                    corridor_bonus = 0.88 if n_routes_at_stop >= 6 else 1.0
                    wait_min = max(4.5, self.profile.bus_regular_wait_min * corridor_bonus)

                label_bus = f"{route_tag}路" if route_tag.isdigit() else route_tag
                if "exit_only" not in role:
                    self._add_edge(
                        stop_idx,
                        rnode_idx,
                        wait_min + self.profile.bus_boarding_overhead_min,
                        "bus_board",
                        f"候车乘{label_bus}",
                    )
                if "entry_only" not in role:
                    self._add_edge(
                        rnode_idx,
                        stop_idx,
                        0.30,
                        "bus_exit",
                        f"下车（{sname}）",
                    )

                if i > 0:
                    _, _, prev_lat, prev_lon, _ = stops[i - 1]
                    dist_m = haversine_m(prev_lat, prev_lon, lat, lon)
                    # Skip OSM ordering glitches or intercity jumps > 8 km
                    if 20.0 <= dist_m <= 8000.0:
                        speed_kmh = self.profile.bus_cruise_kmh
                        if dist_m > 2500.0 or "快" in route_tag or "BRT" in route_tag:
                            speed_kmh *= 1.38
                        ride_min = (
                            (dist_m * self.profile.bus_road_detour / 1000.0) / speed_kmh * 60.0
                            + self.profile.bus_dwell_min
                        )
                        self._add_edge(route_node_ids[i - 1], rnode_idx, ride_min, "bus", label_bus)
                        has_any_segment = True

            if has_any_segment:
                valid_route_count += 1

        return valid_route_count, len(self.edge_meta) - edges_before

    def _load_local_walk(self) -> Tuple[int, bool]:
        walk_path = self.data_dir / "pku_local_walk_osm.json"
        if not walk_path.exists():
            return 0, False
        raw = json.loads(walk_path.read_text(encoding="utf-8"))
        raw_nodes = {e["id"]: (float(e["lat"]), float(e["lon"])) for e in raw.get("elements", []) if e.get("type") == "node"}
        raw_ways = [e for e in raw.get("elements", []) if e.get("type") == "way" and len(e.get("nodes", [])) >= 2]
        if not raw_nodes or not raw_ways:
            return 0, False

        # Check whether the origin actually falls inside this cached local pedestrian network
        lats = [v[0] for v in raw_nodes.values()]
        lons = [v[1] for v in raw_nodes.values()]
        if not (min(lats) + 0.002 <= self.origin_lat <= max(lats) - 0.002 and min(lons) + 0.002 <= self.origin_lon <= max(lons) - 0.002):
            return 0, False

        # Build temporary adjacency to extract largest connected component (avoids fenced islands)
        adj: Dict[int, List[int]] = defaultdict(list)
        way_segments: List[Tuple[int, int, str]] = []
        for w in raw_ways:
            nds = [nid for nid in w["nodes"] if nid in raw_nodes]
            wname = str(w.get("tags", {}).get("name", ""))
            for a, b in zip(nds, nds[1:]):
                if a == b:
                    continue
                adj[a].append(b)
                adj[b].append(a)
                way_segments.append((a, b, wname))

        visited: Set[int] = set()
        largest_comp: Set[int] = set()
        for start in adj:
            if start in visited:
                continue
            comp: Set[int] = set()
            q = deque([start])
            visited.add(start)
            while q:
                cur = q.popleft()
                comp.add(cur)
                for nxt in adj[cur]:
                    if nxt not in visited:
                        visited.add(nxt)
                        q.append(nxt)
            if len(comp) > len(largest_comp):
                largest_comp = comp

        if len(largest_comp) < 100:
            return 0, False

        edges_before = len(self.edge_meta)
        osm_to_idx: Dict[int, int] = {}
        for osm_id in largest_comp:
            lat, lon = raw_nodes[osm_id]
            osm_to_idx[osm_id] = self._add_node(
                key=f"walk_node:{osm_id}",
                kind="walk_node",
                name="",
                lat=lat,
                lon=lon,
            )

        for a, b, wname in way_segments:
            if a in osm_to_idx and b in osm_to_idx:
                la, loa = raw_nodes[a]
                lb, lob = raw_nodes[b]
                dist_m = haversine_m(la, loa, lb, lob)
                t_min = self._walk_time_min(dist_m, apply_detour=False)
                label = f"沿{wname}步行" if wname else "步行"
                ua, ub = osm_to_idx[a], osm_to_idx[b]
                self._add_edge(ua, ub, t_min, "walk", label)
                self._add_edge(ub, ua, t_min, "walk", label)

        return len(self.edge_meta) - edges_before, True

    def _connect_street_transfers(self, local_walk_covered: bool) -> int:
        edges_before = len(self.edge_meta)

        subway_nodes = [n for n in self.nodes if n.kind == "subway_street"]
        bus_nodes = [n for n in self.nodes if n.kind == "bus_stop"]
        walk_nodes = [n for n in self.nodes if n.kind == "walk_node"]

        # 1. Connect local OSM pedestrian network to origin & all transit stops inside it
        if local_walk_covered and walk_nodes:
            w_xy = np.array([[n.x, n.y] for n in walk_nodes], dtype=np.float64)
            w_tree = cKDTree(w_xy)

            # Snap origin to 4 nearest walkable street nodes within 220m
            dists, idxs = w_tree.query([0.0, 0.0], k=min(4, len(walk_nodes)))
            for d, wi in zip(np.atleast_1d(dists), np.atleast_1d(idxs)):
                if d <= 220.0:
                    wn = walk_nodes[int(wi)]
                    t = self._walk_time_min(float(d), apply_detour=False)
                    self._add_edge(self.origin_idx, wn.idx, t, "walk", "出发步行")
                    self._add_edge(wn.idx, self.origin_idx, t, "walk", "步行")

            # Snap transit stops within local walk bbox to nearest walkable street nodes
            for tnode in subway_nodes + bus_nodes:
                if abs(tnode.x) <= 2700.0 and abs(tnode.y) <= 2700.0:
                    d, wi = w_tree.query([tnode.x, tnode.y], k=1)
                    if d <= 260.0:
                        wn = walk_nodes[int(wi)]
                        t = self._walk_time_min(float(d), apply_detour=False)
                        self._add_edge(wn.idx, tnode.idx, t, "walk", f"步行至{tnode.name}")
                        self._add_edge(tnode.idx, wn.idx, t, "walk", f"离开{tnode.name}")

        # 2. Direct walk access from origin to nearby transit stops
        # (always allow very close stops <= 200m, and full access radius when outside local walk graph)
        origin_radius = 220.0 if local_walk_covered else self.profile.max_origin_walk_access_m
        for tnode in subway_nodes + bus_nodes:
            dist_m = float(np.hypot(tnode.x, tnode.y))
            if dist_m <= origin_radius:
                t = self._walk_time_min(dist_m, apply_detour=True)
                self._add_edge(self.origin_idx, tnode.idx, t, "walk", f"步行至{tnode.name}")

        # 3. Subway <-> Subway out-of-station nearby walking transfers (e.g., 将台 <-> 将台西)
        if len(subway_nodes) >= 2:
            s_xy = np.array([[n.x, n.y] for n in subway_nodes], dtype=np.float64)
            s_tree = cKDTree(s_xy)
            for i, j in s_tree.query_pairs(r=480.0):
                na, nb = subway_nodes[i], subway_nodes[j]
                dist_m = float(np.hypot(na.x - nb.x, na.y - nb.y))
                t = self._walk_time_min(dist_m, apply_detour=True)
                self._add_edge(na.idx, nb.idx, t, "walk", f"步行换乘至{nb.name}")
                self._add_edge(nb.idx, na.idx, t, "walk", f"步行换乘至{na.name}")

        # 4. Subway <-> Bus walking transfers (critical for multimodal Subway + Bus trips!)
        if subway_nodes and bus_nodes:
            s_xy = np.array([[n.x, n.y] for n in subway_nodes], dtype=np.float64)
            b_xy = np.array([[n.x, n.y] for n in bus_nodes], dtype=np.float64)
            b_tree = cKDTree(b_xy)
            matches = b_tree.query_ball_point(s_xy, r=self.profile.max_transfer_walk_m)
            for si, b_idxs in enumerate(matches):
                sn = subway_nodes[si]
                for bi in b_idxs:
                    bn = bus_nodes[bi]
                    dist_m = float(np.hypot(sn.x - bn.x, sn.y - bn.y))
                    t = self._walk_time_min(dist_m, apply_detour=True)
                    self._add_edge(
                        sn.idx,
                        bn.idx,
                        t + self.profile.bus_transfer_penalty_min,
                        "walk",
                        f"步行至{bn.name}公交站",
                    )
                    self._add_edge(bn.idx, sn.idx, t, "walk", f"步行至{sn.name}地铁站")

        # 5. Bus <-> Bus walking transfers (intersection & opposite-side transfers within 280m)
        if len(bus_nodes) >= 2:
            b_xy = np.array([[n.x, n.y] for n in bus_nodes], dtype=np.float64)
            b_tree = cKDTree(b_xy)
            for i, j in b_tree.query_pairs(r=280.0):
                na, nb = bus_nodes[i], bus_nodes[j]
                dist_m = float(np.hypot(na.x - nb.x, na.y - nb.y))
                t = self._walk_time_min(dist_m, apply_detour=True) + self.profile.bus_transfer_penalty_min
                self._add_edge(na.idx, nb.idx, t, "walk", f"步行换乘至{nb.name}")
                self._add_edge(nb.idx, na.idx, t, "walk", f"步行换乘至{na.name}")

        return len(self.edge_meta) - edges_before

    def _load_water_polygons(self) -> None:
        water_path = self.data_dir / "beijing_water_osm.json"
        if not water_path.exists():
            return
        raw = json.loads(water_path.read_text(encoding="utf-8"))
        nodes = {e["id"]: (float(e["lat"]), float(e["lon"])) for e in raw.get("elements", []) if e.get("type") == "node"}
        ways_by_id = {e["id"]: e for e in raw.get("elements", []) if e.get("type") == "way"}

        polys: List[Polygon] = []

        def _way_to_xy_coords(w: Dict[str, Any]) -> List[Tuple[float, float]]:
            coords = []
            for nid in w.get("nodes", []):
                if nid in nodes:
                    lat, lon = nodes[nid]
                    x, y = self.proj.to_xy(lat, lon)
                    coords.append((float(x), float(y)))
            return coords

        # Closed ways
        for w in ways_by_id.values():
            if w.get("tags", {}).get("natural") == "water":
                coords = _way_to_xy_coords(w)
                if len(coords) >= 4 and coords[0] == coords[-1]:
                    p = Polygon(coords)
                    if not p.is_valid:
                        p = p.buffer(0)
                    if p.area >= 35_000.0:  # >= 3.5 hectares (Kunming Lake, Beihai, Yuyuantan, etc.)
                        polys.append(p)

        # Multipolygon relations
        for r in raw.get("elements", []):
            if r.get("type") == "relation" and r.get("tags", {}).get("natural") == "water":
                outer_lines = []
                for m in r.get("members", []):
                    if m.get("type") == "way" and m.get("role", "outer") in ("outer", "") and m["ref"] in ways_by_id:
                        coords = _way_to_xy_coords(ways_by_id[m["ref"]])
                        if len(coords) >= 2:
                            outer_lines.append(coords)
                if outer_lines:
                    for p in polygonize(outer_lines):
                        if p.area >= 35_000.0:
                            polys.append(p)

        self.water_polygons = polys

    def _load_malls(self) -> None:
        malls_path = self.data_dir / "beijing_malls_osm.json"
        if not malls_path.exists():
            return
        raw = json.loads(malls_path.read_text(encoding="utf-8"))
        out = []
        seen = set()
        for e in raw.get("elements", []):
            name = str(e.get("tags", {}).get("name", "")).strip()
            if not name or name in seen:
                continue
            if "lat" in e and "lon" in e:
                lat, lon = float(e["lat"]), float(e["lon"])
            elif "center" in e:
                lat, lon = float(e["center"]["lat"]), float(e["center"]["lon"])
            else:
                continue
            seen.add(name)
            out.append({"name": name, "lat": lat, "lon": lon})
        self.malls = out
