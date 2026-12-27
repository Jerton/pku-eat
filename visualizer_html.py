"""Assemble a modern, self-contained, China-fast interactive Leaflet web app from modular UI assets."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Tuple

import numpy as np

from data_fetcher import DATA_DIR
from geo_utils import wgs84_to_gcj02
from isochrone_engine import IsochroneSolver
from restaurants_db import COLLECTION_META

PROJECT_DIR = Path(__file__).resolve().parent
ASSETS_DIR = PROJECT_DIR / "assets"
UI_DIR = PROJECT_DIR / "ui"


def _pt_to_gcj(lat: float, lon: float) -> List[float]:
    glat, glon = wgs84_to_gcj02(lat, lon)
    return [round(glat, 6), round(glon, 6)]


def _convert_ring_lonlat_to_gcj(ring: List[List[float]]) -> List[List[float]]:
    out = []
    for lon, lat in ring:
        glat, glon = wgs84_to_gcj02(lat, lon)
        out.append([round(glon, 6), round(glat, 6)])
    return out


def _geojson_to_gcj02(fc: Dict[str, Any]) -> Dict[str, Any]:
    """Convert a WGS-84 GeoJSON FeatureCollection to GCJ-02 for meter-exact Amap alignment."""
    new_feats = []
    for feat in fc.get("features", []):
        geom = feat.get("geometry", {})
        gtype = geom.get("type")
        coords = geom.get("coordinates", [])
        if gtype == "Polygon":
            new_coords = [_convert_ring_lonlat_to_gcj(r) for r in coords]
        elif gtype == "MultiPolygon":
            new_coords = [[_convert_ring_lonlat_to_gcj(r) for r in poly] for poly in coords]
        else:
            new_coords = coords
        new_feats.append(
            {
                "type": "Feature",
                "properties": feat.get("properties", {}),
                "geometry": {"type": gtype, "coordinates": new_coords},
            }
        )
    return {"type": "FeatureCollection", "features": new_feats}


def _convert_legs_to_gcj(legs: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [{**lg, "coords": [_pt_to_gcj(c[0], c[1]) for c in lg.get("coords", [])]} for lg in legs]


def _load_offline_beijing_roads_gcj(data_dir: Path = DATA_DIR) -> List[List[List[float]]]:
    """Extract simplified Beijing Ring Roads & expressways in GCJ-02 for built-in offline vector basemap."""
    path = data_dir / "beijing_major_roads_osm.json"
    if not path.exists():
        return []
    raw = json.loads(path.read_text(encoding="utf-8"))
    nodes = {e["id"]: (float(e["lat"]), float(e["lon"])) for e in raw.get("elements", []) if e.get("type") == "node"}
    polylines: List[List[List[float]]] = []
    for e in raw.get("elements", []):
        if e.get("type") != "way":
            continue
        nds = e.get("nodes", [])
        if len(nds) < 2:
            continue
        step = 1 if len(nds) <= 8 else (2 if len(nds) <= 24 else 3)
        sampled = nds[::step]
        if sampled[-1] != nds[-1]:
            sampled.append(nds[-1])
        pts = []
        for nid in sampled:
            if nid in nodes:
                la, lo = nodes[nid]
                glat, glon = wgs84_to_gcj02(la, lo)
                pts.append([round(glat, 5), round(glon, 5)])
        if len(pts) >= 2:
            polylines.append(pts)
    return polylines


def _sample_reachable_bus_anchors_gcj(
    solver: IsochroneSolver,
    max_minutes: float = 62.0,
    cell_m: float = 650.0,
) -> List[Dict[str, Any]]:
    """Select fastest reachable bus stop per spatial cell (GCJ-02) for client-side click routing."""
    best_per_cell: Dict[Tuple[int, int], Tuple[float, int]] = {}
    for idx in solver.graph.bus_stop_indices:
        i = int(idx)
        t = float(solver.node_dist[i])
        if not np.isfinite(t) or t > max_minutes:
            continue
        nd = solver.graph.nodes[i]
        cell = (int(round(nd.x / cell_m)), int(round(nd.y / cell_m)))
        prev = best_per_cell.get(cell)
        if prev is None or t < prev[0]:
            best_per_cell[cell] = (t, i)

    anchors = []
    for t, i in sorted(best_per_cell.values(), key=lambda x: x[0]):
        nd = solver.graph.nodes[i]
        r = solver.route_to_point(nd.lat, nd.lon, target_name=nd.name)
        glat, glon = wgs84_to_gcj02(nd.lat, nd.lon)
        anchors.append(
            {
                "name": nd.name,
                "lat": round(glat, 5),
                "lon": round(glon, 5),
                "minutes": round(t, 1),
                "mode": r.mode_category,
                "summary": r.summary_zh,
                "legs": [
                    {
                        "mode": lg.mode,
                        "title": lg.title,
                        "duration_min": lg.duration_min,
                        "color": lg.line_color,
                        "coords": [_pt_to_gcj(c[0], c[1]) for c in lg.coords],
                    }
                    for lg in r.legs
                ],
            }
        )
    return anchors


def _serialize_subway_lines_gcj(solver: IsochroneSolver) -> List[Dict[str, Any]]:
    lines_out = []
    for ln in solver.graph.subway_lines:
        coords = [_pt_to_gcj(s["lat"], s["lon"]) for s in ln.stations]
        if ln.is_loop and len(coords) >= 3:
            coords.append(coords[0])
        lines_out.append({"name": ln.name, "color": ln.color, "coords": coords})
    return lines_out


def build_interactive_html(
    scenarios: Dict[str, Dict[str, Any]],
    primary_key: str,
    primary_solver: IsochroneSolver,
    restaurant_results: List[Dict[str, Any]],
    dining_results: List[Dict[str, Any]],
    osm_malls: List[Dict[str, Any]],
    osm_restaurants: List[Dict[str, Any]],
    reachable_stations: List[Dict[str, Any]],
    output_path: Path,
    live_server: bool = False,
    my_picks_results: List[Dict[str, Any]] | None = None,
) -> Path:
    """Assemble self-contained interactive HTML from ui/{template.html,styles.css,app.js} + inline Leaflet."""
    leaflet_js = (ASSETS_DIR / "leaflet.min.js").read_text(encoding="utf-8")
    leaflet_css = (ASSETS_DIR / "leaflet.min.css").read_text(encoding="utf-8")
    template_html = (UI_DIR / "template.html").read_text(encoding="utf-8")
    app_css = (UI_DIR / "styles.css").read_text(encoding="utf-8")
    app_js = (UI_DIR / "app.js").read_text(encoding="utf-8")

    scenarios_gcj: Dict[str, Dict[str, Any]] = {}
    for k, sc in scenarios.items():
        scenarios_gcj[k] = {
            **sc,
            "geojson": _geojson_to_gcj02(sc["geojson"]),
            "geojson_wgs84": sc["geojson"],
        }

    origin_gcj = _pt_to_gcj(primary_solver.graph.origin_lat, primary_solver.graph.origin_lon)

    rests_gcj = []
    for r in restaurant_results:
        glat, glon = wgs84_to_gcj02(r["lat"], r["lon"])
        rests_gcj.append(
            {
                **r,
                "lat": round(glat, 6),
                "lon": round(glon, 6),
                "route": {**r["route"], "legs": _convert_legs_to_gcj(r["route"]["legs"])},
                "offpeak_route": None,
            }
        )

    my_picks_gcj = []
    for r in (my_picks_results or []):
        glat, glon = wgs84_to_gcj02(r["lat"], r["lon"])
        my_picks_gcj.append(
            {
                **r,
                "lat": round(glat, 6),
                "lon": round(glon, 6),
                "route": {**r["route"], "legs": _convert_legs_to_gcj(r["route"]["legs"])},
                "offpeak_route": None,
            }
        )

    hubs_gcj = []
    for d in dining_results:
        glat, glon = wgs84_to_gcj02(d["lat"], d["lon"])
        hubs_gcj.append(
            {
                **d,
                "lat": round(glat, 6),
                "lon": round(glon, 6),
                "route": {**d["route"], "legs": _convert_legs_to_gcj(d["route"]["legs"])},
                "offpeak_route": None,
            }
        )

    stations_gcj = []
    for st in reachable_stations:
        glat, glon = wgs84_to_gcj02(st["lat"], st["lon"])
        stations_gcj.append(
            {
                **st,
                "lat": round(glat, 6),
                "lon": round(glon, 6),
                "legs": _convert_legs_to_gcj(st["legs"]),
            }
        )

    malls_gcj = [{**m, "lat": _pt_to_gcj(m["lat"], m["lon"])[0], "lon": _pt_to_gcj(m["lat"], m["lon"])[1]} for m in osm_malls]
    osm_rests_gcj = [{**om, "lat": _pt_to_gcj(om["lat"], om["lon"])[0], "lon": _pt_to_gcj(om["lat"], om["lon"])[1]} for om in osm_restaurants]

    payload = {
        "origin": {
            "name": primary_solver.graph.origin_name,
            "lat": origin_gcj[0],
            "lon": origin_gcj[1],
            "wgs84": [primary_solver.graph.origin_lat, primary_solver.graph.origin_lon],
        },
        "primary_key": primary_key,
        "live_server": live_server,
        "walk_speed_mps": primary_solver.graph.profile.walk_speed_mps,
        "walk_detour": primary_solver.graph.profile.walk_detour_factor,
        "scenarios": scenarios_gcj,
        "subway_lines": _serialize_subway_lines_gcj(primary_solver),
        "reachable_stations": stations_gcj,
        "bus_anchors": _sample_reachable_bus_anchors_gcj(primary_solver),
        "collections": COLLECTION_META,
        "restaurants": rests_gcj,
        "my_picks": my_picks_gcj,
        "dining": hubs_gcj,
        "malls": malls_gcj,
        "osm_restaurants": osm_rests_gcj,
        "offline_roads": _load_offline_beijing_roads_gcj(),
    }

    data_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")

    html = (
        template_html.replace("__LEAFLET_CSS__", leaflet_css)
        .replace("__APP_CSS__", app_css)
        .replace("__LEAFLET_JS__", leaflet_js.replace("</script>", "<\\/script>"))
        .replace("__PAYLOAD_JSON__", data_json)
        .replace("__APP_JS__", app_js.replace("</script>", "<\\/script>"))
        .replace("__ORIGIN_NAME__", primary_solver.graph.origin_name)
    )
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(html, encoding="utf-8")

    # Automatically sync ready-to-upload GitHub Pages root index.html & deploy/index.html
    for target in (PROJECT_DIR / "index.html", PROJECT_DIR / "deploy" / "index.html"):
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(html, encoding="utf-8")
    return output_path
