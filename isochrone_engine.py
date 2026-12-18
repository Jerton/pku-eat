"""Multimodal Beijing transit isochrone computation and exact itinerary routing engine."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

import contourpy
import numpy as np
from scipy.sparse.csgraph import dijkstra
from scipy.spatial import cKDTree
from shapely.geometry import MultiPolygon, Polygon, mapping
from shapely.ops import unary_union

from geo_utils import haversine_m
from transit_graph import BeijingTransitGraph, NodeInfo


@dataclass
class RouteLeg:
    mode: str                 # "walk" | "subway" | "subway_transfer" | "bus"
    title: str                # Human-readable Chinese leg description
    duration_min: float
    distance_m: float
    line_name: str = ""
    line_color: str = ""
    from_name: str = ""
    to_name: str = ""
    n_stops: int = 0
    coords: List[List[float]] = field(default_factory=list)  # [[lat, lon], ...]


@dataclass
class RouteResult:
    reachable: bool
    total_min: float
    mode_category: str        # "纯步行" | "地铁" | "公交" | "地铁+公交" | "不可达"
    walk_min: float
    walk_dist_m: float
    subway_min: float
    bus_min: float
    transfer_count: int
    summary_zh: str
    legs: List[RouteLeg]


@dataclass
class IsochroneBand:
    minutes: int
    area_km2: float
    polygon_xy: Polygon | MultiPolygon
    geojson_feature: Dict[str, Any]


class IsochroneSolver:
    """Computes exact multimodal shortest paths, travel-time grids, isochrone polygons, and routes."""

    def __init__(
        self,
        graph: BeijingTransitGraph,
        thresholds: Sequence[int] = (15, 30, 45, 60),
        grid_step_m: float = 150.0,
    ) -> None:
        self.graph = graph
        self.thresholds = sorted(int(t) for t in thresholds)
        self.max_threshold = max(self.thresholds)
        self.grid_step_m = float(grid_step_m)

        # Solve exact single-source shortest path from origin across entire Beijing transit graph
        dist, pred = dijkstra(
            csgraph=graph.csr_graph,
            directed=True,
            indices=graph.origin_idx,
            return_predecessors=True,
        )
        self.node_dist: np.ndarray = dist
        self.node_pred: np.ndarray = pred

        # Pre-index street-level egress anchors for fast point routing & grid computation
        self._street_anchors: List[int] = []
        for idx in (
            [graph.origin_idx]
            + graph.subway_street_indices.tolist()
            + graph.bus_stop_indices.tolist()
            + graph.walk_node_indices.tolist()
        ):
            if np.isfinite(self.node_dist[idx]):
                self._street_anchors.append(int(idx))

        self._anchor_indices = np.array(self._street_anchors, dtype=np.int32)
        self._anchor_xy = np.array(
            [[graph.nodes[i].x, graph.nodes[i].y] for i in self._anchor_indices],
            dtype=np.float64,
        )
        self._anchor_t = self.node_dist[self._anchor_indices]
        self._anchor_is_walk_node = np.array(
            [graph.nodes[i].kind == "walk_node" for i in self._anchor_indices],
            dtype=bool,
        )
        self._anchor_tree = cKDTree(self._anchor_xy)

        self.water_union = unary_union(graph.water_polygons) if graph.water_polygons else None

        # Populated by compute_isochrones()
        self.grid_xs: Optional[np.ndarray] = None
        self.grid_ys: Optional[np.ndarray] = None
        self.travel_time_grid: Optional[np.ndarray] = None
        self.bands: Dict[int, IsochroneBand] = {}

    def _effective_walk_m_per_min(self, detour: bool = True) -> float:
        p = self.graph.profile
        return (p.walk_speed_mps * 60.0) / (p.walk_detour_factor if detour else 1.0)

    def compute_isochrones(self) -> Dict[int, IsochroneBand]:
        """Evaluate high-resolution travel-time grid and extract true GeoJSON isochrone polygons."""
        t_cap = float(self.max_threshold) + 4.0
        v_detour = self._effective_walk_m_per_min(detour=True)
        v_direct = self._effective_walk_m_per_min(detour=False)
        max_egress_m = self.graph.profile.max_egress_walk_m

        # Determine dynamic spatial extent enclosing every anchor reachable within t_cap + egress walk
        active_mask = self._anchor_t < t_cap
        active_xy = self._anchor_xy[active_mask]
        active_t = self._anchor_t[active_mask]
        active_walk_flag = self._anchor_is_walk_node[active_mask]

        if len(active_xy) == 0:
            xmin, xmax, ymin, ymax = -5000.0, 5000.0, -5000.0, 5000.0
        else:
            radii = np.where(
                active_walk_flag,
                np.minimum(220.0, (t_cap - active_t) * v_direct),
                np.minimum(max_egress_m, (t_cap - active_t) * v_detour),
            )
            pad = 1200.0
            xmin = float(np.min(active_xy[:, 0] - radii)) - pad
            xmax = float(np.max(active_xy[:, 0] + radii)) + pad
            ymin = float(np.min(active_xy[:, 1] - radii)) - pad
            ymax = float(np.max(active_xy[:, 1] + radii)) + pad

        step = self.grid_step_m
        xs = np.arange(np.floor(xmin / step) * step, np.ceil(xmax / step) * step + step, step)
        ys = np.arange(np.floor(ymin / step) * step, np.ceil(ymax / step) * step + step, step)
        nx, ny = len(xs), len(ys)
        grid = np.full((ny, nx), np.inf, dtype=np.float64)

        x0, y0 = xs[0], ys[0]

        # 1. Pure direct walking baseline outside local OSM walk network
        # (If local walk nodes exist, only apply direct walking baseline if local walk graph is absent
        #  OR beyond the local walk extent; inside local walk graph, OSM streets govern walking!)
        has_local_walk = len(self.graph.walk_node_indices) > 0
        if not has_local_walk:
            r_walk = min(max_egress_m * 1.4, t_cap * v_detour)
            ix0 = max(0, int(np.floor((-r_walk - x0) / step)))
            ix1 = min(nx, int(np.ceil((r_walk - x0) / step)) + 1)
            iy0 = max(0, int(np.floor((-r_walk - y0) / step)))
            iy1 = min(ny, int(np.ceil((r_walk - y0) / step)) + 1)
            dx = xs[ix0:ix1][None, :]
            dy = ys[iy0:iy1][:, None]
            grid[iy0:iy1, ix0:ix1] = np.hypot(dx, dy) / v_detour

        # 2. Vectorized local-window stamping for every reachable anchor (subway, bus, local walk)
        origin_idx = self.graph.origin_idx
        active_indices = self._anchor_indices[active_mask]
        for a_idx, (ax, ay), at, is_wn in zip(active_indices, active_xy, active_t, active_walk_flag):
            rem_t = t_cap - at
            if rem_t <= 0:
                continue
            if is_wn:
                rad = min(210.0, rem_t * v_direct)
                vel = v_direct
            elif int(a_idx) == origin_idx:
                rad = rem_t * v_detour
                vel = v_detour
            else:
                rad = min(max_egress_m, rem_t * v_detour)
                vel = v_detour
            if rad < 20.0:
                continue

            ix0 = max(0, int(np.floor((ax - rad - x0) / step)))
            ix1 = min(nx, int(np.ceil((ax + rad - x0) / step)) + 1)
            iy0 = max(0, int(np.floor((ay - rad - y0) / step)))
            iy1 = min(ny, int(np.ceil((ay + rad - y0) / step)) + 1)
            if ix0 >= ix1 or iy0 >= iy1:
                continue

            dx = xs[ix0:ix1][None, :] - ax
            dy = ys[iy0:iy1][:, None] - ay
            dist = np.hypot(dx, dy)
            sub_t = at + dist / vel
            # Enforce max radius cutoff cleanly
            sub_t = np.where(dist <= rad, sub_t, np.inf)
            np.minimum(grid[iy0:iy1, ix0:ix1], sub_t, out=grid[iy0:iy1, ix0:ix1])

        self.grid_xs = xs
        self.grid_ys = ys
        self.travel_time_grid = grid

        # Replace inf with large finite sentinel for contourpy marching squares
        z_finite = np.where(np.isfinite(grid), grid, t_cap + 100.0)
        cg = contourpy.contour_generator(
            x=xs,
            y=ys,
            z=z_finite,
            fill_type=contourpy.FillType.OuterOffset,
        )

        bands: Dict[int, IsochroneBand] = {}
        for thresh in self.thresholds:
            poly_xy = self._extract_filled_polygon(cg, 0.0, float(thresh))
            # Clip out major Beijing lakes/water bodies for geographic realism
            if self.water_union is not None and not poly_xy.is_empty:
                poly_xy = poly_xy.difference(self.water_union)
                if not poly_xy.is_valid:
                    poly_xy = poly_xy.buffer(0)
            # Light smoothing & simplification (preserves transit islands while removing grid jaggedness)
            if not poly_xy.is_empty:
                poly_xy = poly_xy.simplify(25.0, preserve_topology=True)
                poly_xy = self._filter_tiny_specks(poly_xy, min_area_m2=12_000.0)

            area_km2 = float(poly_xy.area) / 1e6 if not poly_xy.is_empty else 0.0
            poly_wgs84 = self._xy_geom_to_wgs84(poly_xy)
            feature = {
                "type": "Feature",
                "properties": {
                    "minutes": thresh,
                    "label": f"{thresh}分钟等车程面",
                    "area_km2": round(area_km2, 2),
                    "origin": self.graph.origin_name,
                    "profile": self.graph.profile.name,
                    "modes": sorted(self.graph.modes),
                },
                "geometry": mapping(poly_wgs84) if not poly_wgs84.is_empty else {"type": "MultiPolygon", "coordinates": []},
            }
            bands[thresh] = IsochroneBand(
                minutes=thresh,
                area_km2=area_km2,
                polygon_xy=poly_xy,
                geojson_feature=feature,
            )

        self.bands = bands
        return bands

    @staticmethod
    def _extract_filled_polygon(cg: Any, z_low: float, z_high: float) -> Polygon | MultiPolygon:
        points_list, offsets_list = cg.filled(z_low, z_high)
        polys: List[Polygon] = []
        for pts, offs in zip(points_list, offsets_list):
            if len(offs) < 2:
                continue
            exterior = pts[offs[0] : offs[1]]
            if len(exterior) < 4:
                continue
            holes = []
            for k in range(1, len(offs) - 1):
                ring = pts[offs[k] : offs[k + 1]]
                if len(ring) >= 4:
                    holes.append(ring)
            p = Polygon(exterior, holes)
            if not p.is_valid:
                p = p.buffer(0)
            if not p.is_empty:
                polys.append(p)
        if not polys:
            return MultiPolygon([])
        merged = unary_union(polys)
        if not merged.is_valid:
            merged = merged.buffer(0)
        return merged

    @staticmethod
    def _filter_tiny_specks(geom: Polygon | MultiPolygon, min_area_m2: float = 12_000.0) -> Polygon | MultiPolygon:
        if isinstance(geom, Polygon):
            return geom if geom.area >= min_area_m2 else MultiPolygon([])
        if isinstance(geom, MultiPolygon):
            kept = [p for p in geom.geoms if p.area >= min_area_m2]
            if not kept:
                return MultiPolygon([])
            return kept[0] if len(kept) == 1 else MultiPolygon(kept)
        return geom

    def _xy_geom_to_wgs84(self, geom: Polygon | MultiPolygon) -> Polygon | MultiPolygon:
        proj = self.graph.proj

        def _conv_ring(ring) -> List[Tuple[float, float]]:
            coords = np.asarray(ring.coords)
            lats, lons = proj.to_latlon(coords[:, 0], coords[:, 1])
            return [(round(float(lo), 6), round(float(la), 6)) for lo, la in zip(lons, lats)]

        def _conv_poly(p: Polygon) -> Polygon:
            ext = _conv_ring(p.exterior)
            ints = [_conv_ring(r) for r in p.interiors]
            return Polygon(ext, ints)

        if geom.is_empty:
            return MultiPolygon([])
        if isinstance(geom, Polygon):
            return _conv_poly(geom)
        if isinstance(geom, MultiPolygon):
            return MultiPolygon([_conv_poly(p) for p in geom.geoms])
        # GeometryCollection fallback
        polys = [_conv_poly(g) for g in getattr(geom, "geoms", []) if isinstance(g, Polygon)]
        return MultiPolygon(polys)

    def to_geojson(self) -> Dict[str, Any]:
        """Export all computed isochrone bands as a GeoJSON FeatureCollection (outermost first)."""
        if not self.bands:
            self.compute_isochrones()
        features = [self.bands[t].geojson_feature for t in sorted(self.bands.keys(), reverse=True)]
        return {
            "type": "FeatureCollection",
            "metadata": self.graph.stats,
            "features": features,
        }

    def route_to_point(self, target_lat: float, target_lon: float, target_name: str = "目的地") -> RouteResult:
        """Compute exact optimal multimodal route from origin to any (lat, lon) in Beijing."""
        tx, ty = self.graph.proj.to_xy(target_lat, target_lon)
        v_detour = self._effective_walk_m_per_min(detour=True)
        v_direct = self._effective_walk_m_per_min(detour=False)

        # Find all candidate street anchors within max egress walk radius
        cand_pos = self._anchor_tree.query_ball_point([tx, ty], r=self.graph.profile.max_egress_walk_m)
        best_total = np.inf
        best_anchor_idx = -1
        best_egress_dist = 0.0
        best_egress_min = 0.0

        # Direct pure walk fallback if local walk graph doesn't cover target
        direct_d = float(np.hypot(tx, ty))
        if len(self.graph.walk_node_indices) == 0 or direct_d > 2400.0:
            direct_t = direct_d / v_detour
            best_total = direct_t
            best_anchor_idx = self.graph.origin_idx
            best_egress_dist = direct_d * self.graph.profile.walk_detour_factor
            best_egress_min = direct_t

        for pos in cand_pos:
            a_idx = int(self._anchor_indices[pos])
            ax, ay = self._anchor_xy[pos]
            at = float(self._anchor_t[pos])
            if at >= best_total:
                continue
            d = float(np.hypot(tx - ax, ty - ay))
            if self._anchor_is_walk_node[pos]:
                if d > 260.0:
                    continue
                eg_min = d / v_direct
                eg_dist = d
            else:
                eg_min = d / v_detour
                eg_dist = d * self.graph.profile.walk_detour_factor
            total = at + eg_min
            if total < best_total:
                best_total = total
                best_anchor_idx = a_idx
                best_egress_dist = eg_dist
                best_egress_min = eg_min

        if not np.isfinite(best_total) or best_anchor_idx < 0:
            return RouteResult(
                reachable=False,
                total_min=float("inf"),
                mode_category="不可达",
                walk_min=0.0,
                walk_dist_m=0.0,
                subway_min=0.0,
                bus_min=0.0,
                transfer_count=0,
                summary_zh="超出公共交通可达范围",
                legs=[],
            )

        # Reconstruct node path from origin to best_anchor_idx
        path_nodes: List[int] = []
        cur = best_anchor_idx
        guard = 0
        while cur >= 0 and guard < 10000:
            path_nodes.append(cur)
            if cur == self.graph.origin_idx:
                break
            cur = int(self.node_pred[cur])
            guard += 1
        path_nodes.reverse()

        legs = self._compress_path_to_legs(
            path_nodes,
            target_lat=target_lat,
            target_lon=target_lon,
            target_name=target_name,
            egress_dist_m=best_egress_dist,
            egress_min=best_egress_min,
        )

        walk_min = sum(l.duration_min for l in legs if l.mode == "walk")
        walk_dist_m = sum(l.distance_m for l in legs if l.mode == "walk")
        subway_min = sum(l.duration_min for l in legs if l.mode in ("subway", "subway_transfer"))
        bus_min = sum(l.duration_min for l in legs if l.mode == "bus")
        transit_legs = [l for l in legs if l.mode in ("subway", "bus")]
        has_sub = any(l.mode == "subway" for l in legs)
        has_bus = any(l.mode == "bus" for l in legs)
        if has_sub and has_bus:
            mode_cat = "地铁+公交"
        elif has_sub:
            mode_cat = "地铁"
        elif has_bus:
            mode_cat = "公交"
        else:
            mode_cat = "纯步行"
        transfer_count = max(0, len(transit_legs) - 1)

        parts = []
        for l in legs:
            if l.mode == "subway":
                parts.append(f"{l.line_name}({l.from_name}→{l.to_name},{l.n_stops}站)")
            elif l.mode == "bus":
                parts.append(f"{l.line_name}({l.from_name}→{l.to_name},{l.n_stops}站)")
        if not parts:
            summary_zh = f"步行约 {int(round(walk_dist_m))}m（{best_total:.0f}分钟）"
        else:
            summary_zh = " → ".join(parts)

        return RouteResult(
            reachable=True,
            total_min=round(best_total, 1),
            mode_category=mode_cat,
            walk_min=round(walk_min, 1),
            walk_dist_m=round(walk_dist_m, 0),
            subway_min=round(subway_min, 1),
            bus_min=round(bus_min, 1),
            transfer_count=transfer_count,
            summary_zh=summary_zh,
            legs=legs,
        )

    def _compress_path_to_legs(
        self,
        path_nodes: List[int],
        target_lat: float,
        target_lon: float,
        target_name: str,
        egress_dist_m: float,
        egress_min: float,
    ) -> List[RouteLeg]:
        nodes = self.graph.nodes
        edge_meta = self.graph.edge_meta
        legs: List[RouteLeg] = []

        # Collect raw step tuples: (u, v, dur, mode, label)
        steps: List[Tuple[int, int, float, str, str]] = []
        for u, v in zip(path_nodes, path_nodes[1:]):
            w, m, lbl = edge_meta[(u, v)]
            steps.append((u, v, w, m, lbl))

        i = 0
        while i < len(steps):
            u, v, dur, mode, lbl = steps[i]
            nu, nv = nodes[u], nodes[v]

            if mode == "walk":
                total_d = 0.0
                total_t = 0.0
                coords = [[nu.lat, nu.lon]]
                from_n = nu.name or "起点附近"
                while i < len(steps) and steps[i][3] == "walk":
                    su, sv, sdur, _, _ = steps[i]
                    a, b = nodes[su], nodes[sv]
                    d_seg = haversine_m(a.lat, a.lon, b.lat, b.lon)
                    if a.kind != "walk_node" or b.kind != "walk_node":
                        d_seg *= self.graph.profile.walk_detour_factor
                    total_d += d_seg
                    total_t += sdur
                    coords.append([b.lat, b.lon])
                    i += 1
                to_node = nodes[steps[i - 1][1]]
                to_n = to_node.name or "站点"
                legs.append(
                    RouteLeg(
                        mode="walk",
                        title=f"步行约 {int(round(total_d))}m（{total_t:.1f}分）至 {to_n}",
                        duration_min=round(total_t, 1),
                        distance_m=round(total_d, 0),
                        line_color="#64748b",
                        from_name=from_n,
                        to_name=to_n,
                        coords=coords,
                    )
                )

            elif mode in ("subway_board", "subway"):
                board_t = 0.0
                if mode == "subway_board":
                    board_t = dur
                    i += 1
                    if i >= len(steps):
                        break
                # Consume all consecutive 'subway' edges on the same line
                if i < len(steps) and steps[i][3] == "subway":
                    line_name = nodes[steps[i][0]].line_name
                    line_color = nodes[steps[i][0]].line_color or "#008187"
                    from_n = nodes[steps[i][0]].name
                    coords = [[nodes[steps[i][0]].lat, nodes[steps[i][0]].lon]]
                    ride_t = board_t
                    ride_d = 0.0
                    n_stops = 0
                    while i < len(steps) and steps[i][3] == "subway" and nodes[steps[i][0]].line_name == line_name:
                        su, sv, sdur, _, _ = steps[i]
                        a, b = nodes[su], nodes[sv]
                        ride_t += sdur
                        ride_d += haversine_m(a.lat, a.lon, b.lat, b.lon)
                        coords.append([b.lat, b.lon])
                        n_stops += 1
                        i += 1
                    to_n = nodes[steps[i - 1][1]].name
                    # Include immediate subway_exit in this leg's duration if next step is exit
                    exit_note = ""
                    if i < len(steps) and steps[i][3] == "subway_exit":
                        ride_t += steps[i][2]
                        exit_note = "（含进出站/安检候车）" if board_t > 0 else "（含出站）"
                        i += 1
                    elif board_t > 0:
                        exit_note = "（含进站安检候车）"
                    legs.append(
                        RouteLeg(
                            mode="subway",
                            title=f"乘坐 {line_name}：{from_n} → {to_n}（{n_stops}站，{ride_t:.1f}分{exit_note}）",
                            duration_min=round(ride_t, 1),
                            distance_m=round(ride_d, 0),
                            line_name=line_name,
                            line_color=line_color,
                            from_name=from_n,
                            to_name=to_n,
                            n_stops=n_stops,
                            coords=coords,
                        )
                    )
                else:
                    # Boarded then immediately exited without riding (edge case)
                    if i < len(steps) and steps[i][3] == "subway_exit":
                        i += 1

            elif mode == "subway_transfer":
                st_name = nu.name
                from_line = nu.line_name
                to_line = nv.line_name
                legs.append(
                    RouteLeg(
                        mode="subway_transfer",
                        title=f"站内换乘（{st_name}）：{from_line} → {to_line}（{dur:.1f}分，含候车）",
                        duration_min=round(dur, 1),
                        distance_m=0.0,
                        line_name=to_line,
                        line_color=nv.line_color or "#f59e0b",
                        from_name=st_name,
                        to_name=st_name,
                        coords=[[nu.lat, nu.lon]],
                    )
                )
                i += 1

            elif mode in ("bus_board", "bus"):
                board_t = 0.0
                if mode == "bus_board":
                    board_t = dur
                    i += 1
                    if i >= len(steps):
                        break
                if i < len(steps) and steps[i][3] == "bus":
                    line_name = nodes[steps[i][0]].line_name
                    from_n = nodes[steps[i][0]].name
                    coords = [[nodes[steps[i][0]].lat, nodes[steps[i][0]].lon]]
                    ride_t = board_t
                    ride_d = 0.0
                    n_stops = 0
                    while i < len(steps) and steps[i][3] == "bus" and nodes[steps[i][0]].line_name == line_name:
                        su, sv, sdur, _, _ = steps[i]
                        a, b = nodes[su], nodes[sv]
                        ride_t += sdur
                        ride_d += haversine_m(a.lat, a.lon, b.lat, b.lon)
                        coords.append([b.lat, b.lon])
                        n_stops += 1
                        i += 1
                    to_n = nodes[steps[i - 1][1]].name
                    if i < len(steps) and steps[i][3] == "bus_exit":
                        ride_t += steps[i][2]
                        i += 1
                    legs.append(
                        RouteLeg(
                            mode="bus",
                            title=f"乘坐 {line_name} 公交：{from_n} → {to_n}（{n_stops}站，{ride_t:.1f}分，含候车）",
                            duration_min=round(ride_t, 1),
                            distance_m=round(ride_d, 0),
                            line_name=line_name,
                            line_color="#16a34a",
                            from_name=from_n,
                            to_name=to_n,
                            n_stops=n_stops,
                            coords=coords,
                        )
                    )
                else:
                    if i < len(steps) and steps[i][3] == "bus_exit":
                        i += 1
            else:
                i += 1

        # Final egress walk from last anchor to destination
        if egress_dist_m >= 15.0:
            last_node = nodes[path_nodes[-1]]
            if legs and legs[-1].mode == "walk":
                legs[-1].duration_min = round(legs[-1].duration_min + egress_min, 1)
                legs[-1].distance_m = round(legs[-1].distance_m + egress_dist_m, 0)
                legs[-1].to_name = target_name
                legs[-1].coords.append([target_lat, target_lon])
                legs[-1].title = f"步行约 {int(round(legs[-1].distance_m))}m（{legs[-1].duration_min:.1f}分）至 {target_name}"
            else:
                legs.append(
                    RouteLeg(
                        mode="walk",
                        title=f"步行约 {int(round(egress_dist_m))}m（{egress_min:.1f}分）到达 {target_name}",
                        duration_min=round(egress_min, 1),
                        distance_m=round(egress_dist_m, 0),
                        line_color="#64748b",
                        from_name=last_node.name or "下车站",
                        to_name=target_name,
                        coords=[[last_node.lat, last_node.lon], [target_lat, target_lon]],
                    )
                )

        return legs

    def get_reachable_subway_stations(self, max_minutes: Optional[float] = None) -> List[Dict[str, Any]]:
        """Return all subway stations sorted by arrival time with exact routes."""
        cap = float(max_minutes) if max_minutes is not None else float(self.max_threshold)
        out = []
        for idx in self.graph.subway_street_indices:
            t = float(self.node_dist[int(idx)])
            if not np.isfinite(t) or t > cap:
                continue
            nd = self.graph.nodes[int(idx)]
            route = self.route_to_point(nd.lat, nd.lon, target_name=f"{nd.name}站")
            out.append(
                {
                    "name": nd.name,
                    "lat": round(nd.lat, 6),
                    "lon": round(nd.lon, 6),
                    "lines": nd.meta.get("lines", []),
                    "minutes": round(t, 1),
                    "mode": route.mode_category,
                    "summary": route.summary_zh,
                    "legs": [
                        {
                            "mode": lg.mode,
                            "title": lg.title,
                            "duration_min": lg.duration_min,
                            "color": lg.line_color,
                            "coords": [[round(c[0], 5), round(c[1], 5)] for c in lg.coords],
                        }
                        for lg in route.legs
                    ],
                }
            )
        out.sort(key=lambda x: x["minutes"])
        return out
