#!/usr/bin/env python3
"""Beijing Multimodal Public Transit Isochrone & Real Restaurant Explorer CLI.

Computes true transit travel-time isochrones (等车程面) using Walking + Subway + Bus
(strictly excluding shared bikes, cars, and taxis), starting from Peking University
East Gate (北京大学东门) or any user-specified point/station in Beijing, and maps
40 verified 2025/2026 Dianping Must-Eat / popular restaurants directly with routes.
"""

from __future__ import annotations

import argparse
import http.server
import json
import socketserver
import time
import urllib.parse
from pathlib import Path
from typing import Any, Dict, Tuple

from data_fetcher import DATA_DIR, fetch_all
from dining_analyzer import (
    evaluate_dining_hubs,
    evaluate_my_picks,
    evaluate_osm_malls,
    evaluate_osm_restaurants,
    evaluate_restaurants,
    format_restaurants_markdown,
)
from geo_utils import PKU_EAST_GATE_WGS84, gcj02_to_wgs84, wgs84_to_gcj02
from import_amap_favorites import MY_RESTAURANTS_PATH
from isochrone_engine import IsochroneSolver
from transit_config import ALLOWED_MODES, FORBIDDEN_MODES
from transit_graph import BeijingTransitGraph
from visualizer_html import build_interactive_html
from visualizer_png import render_static_map

PROJECT_DIR = Path(__file__).resolve().parent
OUTPUT_DIR = PROJECT_DIR / "output"


def _resolve_station_origin(station_name: str, data_dir: Path = DATA_DIR) -> Tuple[float, float, str]:
    """Look up a Beijing subway station by exact or substring name and return WGS-84 (lat, lon, name)."""
    sub_path = data_dir / "beijing_subway_amap.json"
    if not sub_path.exists():
        raise FileNotFoundError(f"Subway data not found at {sub_path}. Run with --refresh-data first.")
    raw = json.loads(sub_path.read_text(encoding="utf-8"))
    exact = []
    partial = []
    target = station_name.strip().removesuffix("站")
    for ln in raw.get("l", []):
        for st in ln.get("st", []):
            nm = str(st.get("n", "")).strip()
            sl = st.get("sl", "")
            if "," not in sl:
                continue
            lon_g, lat_g = map(float, sl.split(","))
            lat_w, lon_w = gcj02_to_wgs84(lat_g, lon_g)
            if nm == target:
                exact.append((lat_w, lon_w, nm))
            elif target in nm:
                partial.append((lat_w, lon_w, nm))
    matches = exact or partial
    if not matches:
        raise ValueError(f"未找到匹配的北京地铁站：'{station_name}'")
    lat = sum(m[0] for m in matches) / len(matches)
    lon = sum(m[1] for m in matches) / len(matches)
    return lat, lon, f"{matches[0][2]}（地铁站）"


def run_pipeline(
    origin_lat: float,
    origin_lon: float,
    origin_name: str,
    primary_profile: str = "peak",
    modes: Tuple[str, ...] = ("walk", "subway", "bus"),
    thresholds: Tuple[int, ...] = (15, 30, 45, 60),
    grid_step_m: float = 150.0,
    output_dir: Path = OUTPUT_DIR,
    prefix: str = "pku_east_gate",
    live_server: bool = False,
    my_picks_path: Path = MY_RESTAURANTS_PATH,
) -> Dict[str, Any]:
    """Execute full multimodal isochrone calculation, real restaurant routing, and visualization."""
    t_start = time.perf_counter()
    output_dir.mkdir(parents=True, exist_ok=True)

    mode_set = set(modes)
    if mode_set & FORBIDDEN_MODES:
        raise ValueError(f"禁止使用以下交通方式：{sorted(mode_set & FORBIDDEN_MODES)}（严禁共享单车/汽车/打车）")
    if not mode_set.issubset(ALLOWED_MODES):
        raise ValueError(f"不支持的交通方式：{sorted(mode_set - ALLOWED_MODES)}")

    print(f"\n=== 北京公共交通等车程面 & 今晚必吃餐厅引擎 ===")
    print(f"起点：{origin_name} (WGS-84: {origin_lat:.6f}, {origin_lon:.6f})")
    print(f"允许方式：{sorted(mode_set)}  ｜  严格禁用：共享单车(太冷)、私家车、打车")
    print(f"时间阈值：{list(thresholds)} 分钟  ｜  网格分辨率：{grid_step_m:.0f} m\n")

    scenario_specs = [
        ("peak_all", "晚高峰 · 步行+地铁+公交（推荐）", "晚高峰·全公交", "peak", tuple(sorted(mode_set)), "17:00-19:30 晚高峰"),
        ("offpeak_all", "平峰 · 步行+地铁+公交", "平峰·全公交", "offpeak", tuple(sorted(mode_set)), "非高峰畅通时段"),
        ("peak_subway", "晚高峰 · 仅地铁+步行", "晚高峰·仅地铁", "peak", ("walk", "subway"), "不含地面公交"),
        ("peak_bus", "晚高峰 · 仅地面公交+步行", "晚高峰·仅公交", "peak", ("walk", "bus"), "不含地铁"),
        ("peak_walk", "晚高峰 · 纯步行（冬季）", "纯步行(4.3km/h)", "peak", ("walk",), "对比基准"),
    ]

    primary_key = "peak_all" if primary_profile == "peak" else "offpeak_all"
    solvers: Dict[str, IsochroneSolver] = {}
    scenarios_payload: Dict[str, Dict[str, Any]] = {}

    for key, label, short_label, prof, sc_modes, note in scenario_specs:
        t0 = time.perf_counter()
        g = BeijingTransitGraph(
            origin_lat=origin_lat,
            origin_lon=origin_lon,
            origin_name=origin_name,
            profile_name=prof,
            modes=sc_modes,
        )
        step = grid_step_m if key in ("peak_all", "offpeak_all") else max(grid_step_m, 180.0)
        solver = IsochroneSolver(g, thresholds=thresholds, grid_step_m=step)
        bands = solver.compute_isochrones()
        solvers[key] = solver
        geojson = solver.to_geojson()
        a30 = bands[30].area_km2 if 30 in bands else 0.0
        a60 = bands[60].area_km2 if 60 in bands else 0.0
        scenarios_payload[key] = {
            "label": label,
            "short_label": short_label,
            "short_note": note,
            "profile": prof,
            "modes": list(sc_modes),
            "area_15": round(bands[15].area_km2, 2) if 15 in bands else 0.0,
            "area_30": round(a30, 2),
            "area_45": round(bands[45].area_km2, 2) if 45 in bands else 0.0,
            "area_60": round(a60, 2),
            "geojson": geojson,
        }
        dt = time.perf_counter() - t0
        print(
            f"  [完成] {label:22s} | 15分={scenarios_payload[key]['area_15']:6.2f} "
            f"| 30分={a30:6.2f} | 45分={scenarios_payload[key]['area_45']:6.2f} "
            f"| 60分={a60:6.2f} km² ({dt:.2f}s)"
        )

    primary_solver = solvers[primary_key]
    offpeak_solver = solvers["offpeak_all"]

    # Evaluate curated restaurants, personal Amap picks, commercial hubs, OSM malls & subway stations
    restaurant_results = evaluate_restaurants(primary_solver, offpeak_solver=offpeak_solver)
    my_picks_results = evaluate_my_picks(primary_solver, offpeak_solver=offpeak_solver, my_picks_path=my_picks_path)
    dining_results = evaluate_dining_hubs(primary_solver, offpeak_solver=offpeak_solver)
    osm_malls = evaluate_osm_malls(primary_solver, max_minutes=65.0)
    osm_restaurants = evaluate_osm_restaurants(primary_solver, max_minutes=35.0, limit=250)
    reachable_stations = primary_solver.get_reachable_subway_stations(max_minutes=max(thresholds))

    n_st_30 = sum(1 for s in reachable_stations if s["minutes"] <= 30.0)
    n_st_60 = sum(1 for s in reachable_stations if s["minutes"] <= 60.0)
    n_r_30 = sum(1 for r in restaurant_results if r["bucket"] == "within_30")
    n_r_60 = sum(1 for r in restaurant_results if r["bucket"] in ("within_30", "within_60"))

    peak_geo_path = output_dir / f"{prefix}_isochrone_peak.geojson"
    offpeak_geo_path = output_dir / f"{prefix}_isochrone_offpeak.geojson"
    rest_json_path = output_dir / "restaurants_tonight.json"
    my_picks_json_path = output_dir / "my_picks.json"
    rest_md_path = output_dir / "restaurants_tonight.md"
    dining_json_path = output_dir / "dining_recommendations.json"
    stations_json_path = output_dir / "reachable_stations.json"
    html_path = output_dir / f"{prefix}_isochrone.html"
    png_path = output_dir / f"{prefix}_isochrone.png"

    peak_geo_path.write_text(json.dumps(scenarios_payload["peak_all"]["geojson"], ensure_ascii=False, indent=2), encoding="utf-8")
    offpeak_geo_path.write_text(json.dumps(scenarios_payload["offpeak_all"]["geojson"], ensure_ascii=False, indent=2), encoding="utf-8")
    rest_json_path.write_text(json.dumps(restaurant_results, ensure_ascii=False, indent=2), encoding="utf-8")
    my_picks_json_path.write_text(json.dumps(my_picks_results, ensure_ascii=False, indent=2), encoding="utf-8")
    rest_md = format_restaurants_markdown(restaurant_results)
    rest_md_path.write_text(rest_md, encoding="utf-8")
    dining_json_path.write_text(json.dumps(dining_results, ensure_ascii=False, indent=2), encoding="utf-8")
    stations_json_path.write_text(json.dumps(reachable_stations, ensure_ascii=False, indent=2), encoding="utf-8")

    # Remove stale old markdown if present
    old_md = output_dir / "dining_recommendations.md"
    if old_md.exists():
        old_md.unlink()

    build_interactive_html(
        scenarios=scenarios_payload,
        primary_key=primary_key,
        primary_solver=primary_solver,
        restaurant_results=restaurant_results,
        my_picks_results=my_picks_results,
        dining_results=dining_results,
        osm_malls=osm_malls,
        osm_restaurants=osm_restaurants,
        reachable_stations=reachable_stations,
        output_path=html_path,
        live_server=live_server,
    )
    render_static_map(
        primary_solver=primary_solver,
        scenarios=scenarios_payload,
        restaurant_results=restaurant_results,
        output_path=png_path,
    )

    elapsed = time.perf_counter() - t_start
    print(f"\n=== 汇总结果（总耗时 {elapsed:.2f}s）===")
    print(f"可达地铁站：30分钟内 {n_st_30} 座 ｜ 60分钟内 {n_st_60} 座（全网共 411 座）")
    print(f"精选真实餐厅（2025/2026 点评必吃榜 & 新店）：30分钟内 {n_r_30} 家 ｜ 60分钟内 {n_r_60} 家（共 {len(restaurant_results)} 家）")
    if my_picks_results:
        n_my_30 = sum(1 for r in my_picks_results if r["bucket"] == "within_30")
        n_my_60 = sum(1 for r in my_picks_results if r["bucket"] in ("within_30", "within_60"))
        print(f"我的精选餐厅（高德收藏夹导入）：30分钟内 {n_my_30} 家 ｜ 60分钟内 {n_my_60} 家（共 {len(my_picks_results)} 家）")
    print(f"额外加载 OSM 35分钟内周边真实餐厅：{len(osm_restaurants)} 家 ｜ 商场：{len(osm_malls)} 座")
    print("\n输出文件：")
    print(f"  - 交互式地图 HTML : {html_path}（内联 Leaflet + 国内高德底图 + 离线兜底）")
    print(f"  - 高清静态图 PNG  : {png_path}")
    print(f"  - 今晚必吃清单 MD : {rest_md_path}")
    print(f"  - 晚高峰 GeoJSON  : {peak_geo_path}\n")

    return {
        "primary_solver": primary_solver,
        "scenarios": scenarios_payload,
        "restaurants": restaurant_results,
        "my_picks": my_picks_results,
        "dining": dining_results,
        "stations": reachable_stations,
        "html_path": html_path,
        "png_path": png_path,
    }


def start_live_server(solver: IsochroneSolver, html_path: Path, port: int = 8765) -> None:
    """Serve the interactive map with live exact Python Dijkstra /api/route endpoint."""

    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(PROJECT_DIR), **kwargs)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path in ("/", "/index.html"):
                self.path = "/index.html"
                return super().do_GET()
            if parsed.path == "/api/route":
                qs = urllib.parse.parse_qs(parsed.query)
                try:
                    lat = float(qs["lat"][0])
                    lon = float(qs["lon"][0])
                except (KeyError, ValueError):
                    self.send_error(400, "Missing or invalid lat/lon")
                    return
                crs = qs.get("crs", ["wgs84"])[0].lower()
                if crs == "gcj02":
                    lat, lon = gcj02_to_wgs84(lat, lon)
                r = solver.route_to_point(lat, lon, target_name="地图选定点")
                legs_out = []
                for lg in r.legs:
                    coords = (
                        [[round(wgs84_to_gcj02(c[0], c[1])[0], 6), round(wgs84_to_gcj02(c[0], c[1])[1], 6)] for c in lg.coords]
                        if crs == "gcj02"
                        else lg.coords
                    )
                    legs_out.append(
                        {
                            "mode": lg.mode,
                            "title": lg.title,
                            "duration_min": lg.duration_min,
                            "color": lg.line_color,
                            "coords": coords,
                        }
                    )
                body = json.dumps(
                    {
                        "reachable": r.reachable,
                        "total_min": r.total_min,
                        "mode_category": r.mode_category,
                        "walk_min": r.walk_min,
                        "walk_dist_m": r.walk_dist_m,
                        "summary_zh": r.summary_zh,
                        "legs": legs_out,
                    },
                    ensure_ascii=False,
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            return super().do_GET()

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            pass

    with socketserver.TCPServer(("127.0.0.1", port), Handler) as httpd:
        print(f"[server] 实时等车程面服务已启动：http://127.0.0.1:{port}/ （按 Ctrl+C 退出）")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n[server] 已停止服务。")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="北京公共交通等车程面与今晚必吃餐厅程序（步行+地铁+公交，不含单车/汽车/打车）"
    )
    parser.add_argument("--lat", type=float, default=None, help="起点纬度（默认北京大学东门 WGS-84: 39.99125）")
    parser.add_argument("--lon", type=float, default=None, help="起点经度（默认北京大学东门 WGS-84: 116.30915）")
    parser.add_argument("--gcj02", action="store_true", help="声明 --lat/--lon 为高德/火星坐标(GCJ-02)")
    parser.add_argument("--name", type=str, default=None, help="起点显示名称（默认：北京大学东门）")
    parser.add_argument("--station", type=str, default=None, help="以任意北京地铁站为起点（如 --station 五道口）")
    parser.add_argument("--profile", choices=["peak", "offpeak"], default="peak", help="时段：peak(晚高峰) / offpeak(平峰)")
    parser.add_argument("--modes", type=str, default="walk,subway,bus", help="仅支持 walk,subway,bus")
    parser.add_argument("--thresholds", type=str, default="15,30,45,60", help="等时圈分钟阈值")
    parser.add_argument("--grid-step", type=float, default=150.0, help="网格精度（米），默认 150m")
    parser.add_argument("--prefix", type=str, default=None, help="输出文件前缀")
    parser.add_argument("--refresh-data", action="store_true", help="强制联网刷新高德地铁与 OSM 数据")
    parser.add_argument("--serve", action="store_true", help="启动本地 HTTP 实时算路服务")
    parser.add_argument("--port", type=int, default=8765, help="--serve 监听端口")
    parser.add_argument("--query-dest", type=str, default=None, help="单点查询 'lat,lon' 路线")
    parser.add_argument("--my-picks", type=Path, default=MY_RESTAURANTS_PATH, help="个人精选餐厅 JSON 路径（默认 my_restaurants.json）")
    args = parser.parse_args()

    if args.refresh_data or not (DATA_DIR / "beijing_subway_amap.json").exists():
        fetch_all(force=args.refresh_data)

    if args.station:
        origin_lat, origin_lon, resolved_name = _resolve_station_origin(args.station)
        origin_name = args.name or resolved_name
        prefix = args.prefix or f"station_{args.station.strip()}"
    elif args.lat is not None and args.lon is not None:
        origin_lat, origin_lon = gcj02_to_wgs84(args.lat, args.lon) if args.gcj02 else (args.lat, args.lon)
        origin_name = args.name or f"自定义起点({origin_lat:.4f},{origin_lon:.4f})"
        prefix = args.prefix or "custom_origin"
    else:
        origin_lat, origin_lon = PKU_EAST_GATE_WGS84
        origin_name = args.name or "北京大学东门"
        prefix = args.prefix or "pku_east_gate"

    modes = tuple(m.strip().lower() for m in args.modes.split(",") if m.strip())
    thresholds = tuple(int(x.strip()) for x in args.thresholds.split(",") if x.strip())

    result = run_pipeline(
        origin_lat=origin_lat,
        origin_lon=origin_lon,
        origin_name=origin_name,
        primary_profile=args.profile,
        modes=modes,
        thresholds=thresholds,
        grid_step_m=args.grid_step,
        prefix=prefix,
        live_server=args.serve,
        my_picks_path=args.my_picks,
    )

    if args.query_dest:
        dlat, dlon = map(float, args.query_dest.split(","))
        if args.gcj02:
            dlat, dlon = gcj02_to_wgs84(dlat, dlon)
        r = result["primary_solver"].route_to_point(dlat, dlon, target_name="查询目的地")
        print(f"=== 单点精确路线查询 -> ({dlat:.5f}, {dlon:.5f}) ===")
        print(f"总耗时：{r.total_min} 分钟 ｜ 方式：{r.mode_category} ｜ 步行：{r.walk_dist_m:.0f}m")
        for idx, lg in enumerate(r.legs, 1):
            print(f"  {idx}. {lg.title}")

    if args.serve:
        start_live_server(result["primary_solver"], result["html_path"], port=args.port)


if __name__ == "__main__":
    main()
