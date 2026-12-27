"""Evaluate reachable Beijing real restaurants, dining hubs, & shopping malls from the origin."""

from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path
from typing import Any, Dict, List, Optional

from data_fetcher import DATA_DIR
from dining_spots import BEIJING_DINING_HUBS, DiningHub
from import_amap_favorites import MY_RESTAURANTS_PATH, load_my_restaurants_wgs84
from isochrone_engine import IsochroneSolver, RouteResult
from restaurants_db import BEIJING_RESTAURANTS, COLLECTION_META, Restaurant


def _serialize_route(route: RouteResult) -> Dict[str, Any]:
    return {
        "reachable": route.reachable,
        "total_min": route.total_min,
        "mode_category": route.mode_category,
        "walk_min": route.walk_min,
        "walk_dist_m": route.walk_dist_m,
        "subway_min": route.subway_min,
        "bus_min": route.bus_min,
        "transfer_count": route.transfer_count,
        "summary_zh": route.summary_zh,
        "legs": [
            {
                "mode": lg.mode,
                "title": lg.title,
                "duration_min": lg.duration_min,
                "distance_m": lg.distance_m,
                "line_name": lg.line_name,
                "color": lg.line_color,
                "from_name": lg.from_name,
                "to_name": lg.to_name,
                "n_stops": lg.n_stops,
                "coords": [[round(c[0], 5), round(c[1], 5)] for c in lg.coords],
            }
            for lg in route.legs
        ],
    }


def evaluate_restaurants(
    solver: IsochroneSolver,
    offpeak_solver: Optional[IsochroneSolver] = None,
    restaurants: List[Restaurant] = BEIJING_RESTAURANTS,
) -> List[Dict[str, Any]]:
    """Compute exact transit routes for all 40 verified 2025/2026 Beijing restaurants."""
    results: List[Dict[str, Any]] = []
    for rest in restaurants:
        r = solver.route_to_point(rest.lat, rest.lon, target_name=rest.name)
        r_off = (
            offpeak_solver.route_to_point(rest.lat, rest.lon, target_name=rest.name)
            if offpeak_solver is not None
            else None
        )
        if r.total_min <= 30.0:
            bucket = "within_30"
            bucket_zh = "30分钟内速达"
        elif r.total_min <= 60.0:
            bucket = "within_60"
            bucket_zh = "30-60分钟可达"
        else:
            bucket = "over_60"
            bucket_zh = "超过60分钟"

        results.append(
            {
                **asdict(rest),
                "bucket": bucket,
                "bucket_zh": bucket_zh,
                "minutes": r.total_min,
                "offpeak_minutes": r_off.total_min if r_off is not None else None,
                "route": _serialize_route(r),
                "offpeak_route": _serialize_route(r_off) if r_off is not None else None,
            }
        )
    results.sort(key=lambda x: x["minutes"])
    return results


def evaluate_my_picks(
    solver: IsochroneSolver,
    offpeak_solver: Optional[IsochroneSolver] = None,
    my_picks_path: Path = MY_RESTAURANTS_PATH,
) -> List[Dict[str, Any]]:
    """Compute exact transit routes for user-curated restaurants imported from Amap favorites."""
    items = load_my_restaurants_wgs84(my_picks_path)
    results: List[Dict[str, Any]] = []
    for item in items:
        r = solver.route_to_point(item["lat"], item["lon"], target_name=item["name"])
        r_off = (
            offpeak_solver.route_to_point(item["lat"], item["lon"], target_name=item["name"])
            if offpeak_solver is not None
            else None
        )
        if r.total_min <= 30.0:
            bucket = "within_30"
            bucket_zh = "30分钟内速达"
        elif r.total_min <= 60.0:
            bucket = "within_60"
            bucket_zh = "30-60分钟可达"
        else:
            bucket = "over_60"
            bucket_zh = "超过60分钟"

        results.append(
            {
                **item,
                "collection": "my_picks",
                "is_user_pick": True,
                "source_origin": "baked",
                "bucket": bucket,
                "bucket_zh": bucket_zh,
                "minutes": r.total_min,
                "offpeak_minutes": r_off.total_min if r_off is not None else None,
                "route": _serialize_route(r),
                "offpeak_route": _serialize_route(r_off) if r_off is not None else None,
            }
        )
    results.sort(key=lambda x: x["minutes"])
    return results


def evaluate_dining_hubs(
    solver: IsochroneSolver,
    offpeak_solver: Optional[IsochroneSolver] = None,
    hubs: List[DiningHub] = BEIJING_DINING_HUBS,
) -> List[Dict[str, Any]]:
    """Compute exact transit routes and dining metadata for every curated Beijing commercial hub."""
    results: List[Dict[str, Any]] = []
    for hub in hubs:
        r = solver.route_to_point(hub.lat, hub.lon, target_name=hub.name)
        r_off = (
            offpeak_solver.route_to_point(hub.lat, hub.lon, target_name=hub.name)
            if offpeak_solver is not None
            else None
        )
        if r.total_min <= 30.0:
            bucket = "within_30"
            bucket_zh = "30分钟内速达"
        elif r.total_min <= 60.0:
            bucket = "within_60"
            bucket_zh = "30-60分钟可达"
        else:
            bucket = "over_60"
            bucket_zh = "超过60分钟"

        results.append(
            {
                **asdict(hub),
                "bucket": bucket,
                "bucket_zh": bucket_zh,
                "minutes": r.total_min,
                "offpeak_minutes": r_off.total_min if r_off is not None else None,
                "offpeak_summary_zh": r_off.summary_zh if r_off is not None else None,
                "route": _serialize_route(r),
                "offpeak_route": _serialize_route(r_off) if r_off is not None else None,
            }
        )

    results.sort(key=lambda x: x["minutes"])
    return results


def evaluate_osm_malls(solver: IsochroneSolver, max_minutes: float = 65.0) -> List[Dict[str, Any]]:
    """Compute arrival time and summary route for real OSM Beijing shopping malls."""
    out: List[Dict[str, Any]] = []
    for m in solver.graph.malls:
        # Exclude obsolete closed Shibaojie if still tagged in OSM
        if "食宝街" in m["name"]:
            continue
        r = solver.route_to_point(m["lat"], m["lon"], target_name=m["name"])
        if not r.reachable or r.total_min > max_minutes:
            continue
        out.append(
            {
                "name": m["name"],
                "lat": round(m["lat"], 6),
                "lon": round(m["lon"], 6),
                "minutes": r.total_min,
                "mode": r.mode_category,
                "walk_dist_m": int(round(r.walk_dist_m)),
                "summary": r.summary_zh,
                "bucket": "within_30" if r.total_min <= 30.0 else ("within_60" if r.total_min <= 60.0 else "over_60"),
            }
        )
    out.sort(key=lambda x: x["minutes"])
    return out


def evaluate_osm_restaurants(
    solver: IsochroneSolver,
    max_minutes: float = 35.0,
    limit: int = 250,
    data_dir: Path = DATA_DIR,
) -> List[Dict[str, Any]]:
    """Load real OSM named restaurants within quick reach for extra map density."""
    path = data_dir / "beijing_restaurants_osm.json"
    if not path.exists():
        return []
    raw = json.loads(path.read_text(encoding="utf-8"))
    seen = set()
    out: List[Dict[str, Any]] = []
    for e in raw.get("elements", []):
        tags = e.get("tags", {})
        name = str(tags.get("name", "")).strip()
        if not name or name in seen or "食宝街" in name:
            continue
        if "lat" in e and "lon" in e:
            lat, lon = float(e["lat"]), float(e["lon"])
        elif "center" in e:
            lat, lon = float(e["center"]["lat"]), float(e["center"]["lon"])
        else:
            continue
        r = solver.route_to_point(lat, lon, target_name=name)
        if not r.reachable or r.total_min > max_minutes:
            continue
        seen.add(name)
        out.append(
            {
                "name": name,
                "cuisine": tags.get("cuisine", ""),
                "lat": round(lat, 6),
                "lon": round(lon, 6),
                "minutes": r.total_min,
                "mode": r.mode_category,
                "summary": r.summary_zh,
            }
        )
    out.sort(key=lambda x: x["minutes"])
    return out[:limit]


def format_restaurants_markdown(restaurants: List[Dict[str, Any]]) -> str:
    """Format a clear Chinese Markdown guide of real reachable restaurants."""
    lines = []
    for title, bucket in (
        ("### 30 分钟内直达必吃好店（晚高峰 · 步行+地铁+公交，无单车无打车）", "within_30"),
        ("### 30 - 60 分钟必吃大餐清单（晚高峰 · 步行+地铁+公交）", "within_60"),
    ):
        subset = [r for r in restaurants if r["bucket"] == bucket]
        lines.append(title)
        lines.append("| 店名 | 耗时 | 榜单/标签 | 品类 | 人均 | 招牌必点 | 推荐通勤路线 |")
        lines.append("|---|---:|---|---|---:|---|---|")
        for r in subset:
            rt = (
                r["route"]["summary_zh"]
                .replace("地铁4号线大兴线", "4号线")
                .replace("地铁1号线(八通线)", "1号线")
                .replace("地铁", "")
            )
            lines.append(
                f"| **{r['name']}** | {r['minutes']:.0f}分 | {r['badge']} | {r['cuisine']} "
                f"| ¥{r['avg_price']} | {r['must_order']} | {rt} |"
            )
        lines.append("")
    return "\n".join(lines)
