"""Comprehensive verification tests for the Beijing Multimodal Transit Isochrone Engine."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

PROJECT_DIR = Path(__file__).resolve().parent.parent
if str(PROJECT_DIR) not in sys.path:
    sys.path.insert(0, str(PROJECT_DIR))

from geo_utils import PKU_EAST_GATE_WGS84, gcj02_to_wgs84, haversine_m, wgs84_to_gcj02
from isochrone_engine import IsochroneSolver
from transit_graph import BeijingTransitGraph

OUTPUT_DIR = PROJECT_DIR / "output"


def test_gcj02_wgs84_roundtrip_subcentimeter():
    """Verify GCJ-02 <-> WGS-84 inverse transform accuracy across Beijing."""
    test_points = [
        PKU_EAST_GATE_WGS84,
        (39.906003, 116.367856),  # 西单
        (39.907762, 116.455679),  # 国贸
        (39.997193, 116.463259),  # 望京
    ]
    for lat, lon in test_points:
        glat, glon = wgs84_to_gcj02(lat, lon)
        # In Beijing, GCJ-02 offset from WGS-84 is ~450-650m
        offset_m = haversine_m(lat, lon, glat, glon)
        assert 400.0 < offset_m < 700.0
        wlat, wlon = gcj02_to_wgs84(glat, glon)
        err_m = haversine_m(lat, lon, wlat, wlon)
        assert err_m < 0.01, f"Round-trip error too large: {err_m}m"


@pytest.mark.parametrize("bad_mode", ["bike", "shared_bike", "ebike", "car", "taxi", "ride_hail"])
def test_forbidden_modes_strictly_rejected(bad_mode: str):
    """Ensure shared bikes, cars, and taxis cannot be enabled."""
    with pytest.raises(ValueError):
        BeijingTransitGraph(modes=("walk", "subway", bad_mode))


def test_graph_real_data_completeness():
    """Verify full Beijing subway, daytime bus, and local PKU walking network loaded."""
    g = BeijingTransitGraph(profile_name="peak", modes=("walk", "subway", "bus"))
    assert g.stats["subway_lines"] >= 25
    assert g.stats["subway_stations"] >= 400
    assert g.stats["bus_routes"] >= 1000
    assert g.stats["bus_stops"] >= 8000
    assert g.stats["local_walk_nodes"] >= 5000
    # Ensure no midnight night buses leaked into evening dining graph
    bus_line_names = {n.line_name for n in g.nodes if n.kind == "bus_route"}
    assert not any("夜" in ln for ln in bus_line_names)


def test_isochrone_monotonicity_and_mode_dominance():
    """Verify A15 <= A30 <= A45 <= A60 and Walk <= Subway+Walk <= Walk+Subway+Bus."""
    g_walk = BeijingTransitGraph(profile_name="peak", modes=("walk",))
    s_walk = IsochroneSolver(g_walk, thresholds=(15, 30, 45, 60), grid_step_m=220.0)
    b_walk = s_walk.compute_isochrones()

    g_sub = BeijingTransitGraph(profile_name="peak", modes=("walk", "subway"))
    s_sub = IsochroneSolver(g_sub, thresholds=(15, 30, 45, 60), grid_step_m=220.0)
    b_sub = s_sub.compute_isochrones()

    g_all = BeijingTransitGraph(profile_name="peak", modes=("walk", "subway", "bus"))
    s_all = IsochroneSolver(g_all, thresholds=(15, 30, 45, 60), grid_step_m=220.0)
    b_all = s_all.compute_isochrones()

    for b in (b_walk, b_sub, b_all):
        assert 0 < b[15].area_km2 < b[30].area_km2 < b[45].area_km2 < b[60].area_km2

    # Adding transit strictly expands 30-min and 60-min reachable area
    assert b_walk[30].area_km2 < b_sub[30].area_km2 < b_all[30].area_km2
    assert b_walk[60].area_km2 < b_sub[60].area_km2 < b_all[60].area_km2


def test_real_world_pku_travel_times():
    """Sanity-check computed Beijing travel times from PKU East Gate against real commuting bounds."""
    g = BeijingTransitGraph(profile_name="peak", modes=("walk", "subway", "bus"))
    s = IsochroneSolver(g, thresholds=(15, 30, 45, 60), grid_step_m=250.0)

    # 中关村·食宝街
    r_zgc = s.route_to_point(39.9788, 116.3075, "中关村")
    assert 10.0 <= r_zgc.total_min <= 24.0

    # 西直门凯德MALL (Line 4 direct)
    r_xzm = s.route_to_point(39.9396, 116.3484, "西直门")
    assert 18.0 <= r_xzm.total_min <= 31.0
    assert r_xzm.mode_category == "地铁"

    # 五道口 (reachable within 30 min via bus/metro without bikes)
    r_wdk = s.route_to_point(39.9918, 116.3324, "五道口")
    assert 15.0 <= r_wdk.total_min <= 30.0

    # 西单大悦城 (Line 4 direct)
    r_xd = s.route_to_point(39.9094, 116.3669, "西单")
    assert 32.0 <= r_xd.total_min <= 46.0

    # 国贸 CBD
    r_gm = s.route_to_point(39.9082, 116.4530, "国贸")
    assert 48.0 <= r_gm.total_min <= 64.0

    # Ensure zero bike/car legs ever appear
    for r in (r_zgc, r_xzm, r_wdk, r_xd, r_gm):
        for lg in r.legs:
            assert lg.mode in {"walk", "subway", "subway_transfer", "bus"}


def test_arbitrary_beijing_origin_works():
    """Verify the program works from another Beijing origin (e.g. 国贸) without local walk cache."""
    g = BeijingTransitGraph(
        origin_lat=39.907762,
        origin_lon=116.455679,
        origin_name="国贸",
        profile_name="peak",
        modes=("walk", "subway", "bus"),
    )
    s = IsochroneSolver(g, thresholds=(15, 30, 60), grid_step_m=250.0)
    bands = s.compute_isochrones()
    assert bands[30].area_km2 > 25.0
    assert bands[60].area_km2 > 300.0
    # Sanlitun should be very fast from Guomao (< 25 min)
    r_slt = s.route_to_point(39.9333, 116.4488, "三里屯")
    assert r_slt.total_min <= 25.0


def test_generated_artifacts_valid():
    """Verify exported GeoJSON, HTML, PNG, and 2025/2026 restaurant outputs are valid and China-ready."""
    peak_geo = OUTPUT_DIR / "pku_east_gate_isochrone_peak.geojson"
    html_file = OUTPUT_DIR / "pku_east_gate_isochrone.html"
    png_file = OUTPUT_DIR / "pku_east_gate_isochrone.png"
    rest_file = OUTPUT_DIR / "restaurants_tonight.json"
    rest_md = OUTPUT_DIR / "restaurants_tonight.md"

    assert peak_geo.exists()
    assert html_file.exists()
    assert png_file.exists() and png_file.stat().st_size > 50_000
    assert rest_file.exists() and rest_md.exists()

    geo = json.loads(peak_geo.read_text(encoding="utf-8"))
    assert geo["type"] == "FeatureCollection"
    assert len(geo["features"]) == 4
    mins = sorted(f["properties"]["minutes"] for f in geo["features"])
    assert mins == [15, 30, 45, 60]

    rests = json.loads(rest_file.read_text(encoding="utf-8"))
    assert len(rests) >= 50
    assert sum(1 for r in rests if r["minutes"] <= 30.0) >= 15
    assert sum(1 for r in rests if r["minutes"] <= 60.0) >= 45
    collections = {r["collection"] for r in rests}
    assert {"hidden_gem", "liaison", "old_beijing", "new_mall", "global_spicy", "splurge"}.issubset(collections)
    for r in rests:
        assert r.get("menu") and len(r["menu"]) >= 3
        assert isinstance(r.get("deals"), dict) and "has_deal" in r["deals"]
        assert r.get("photo") and (PROJECT_DIR / r["photo"]).exists(), f"Missing photo: {r.get('photo')}"
    # Verify obsolete closed Shibaojie is NOT listed as a current venue
    assert all("食宝街" not in r["name"] and "食宝街" not in r["area"] for r in rests)
    assert any("大融城" in r["area"] for r in rests)

    html = html_file.read_text(encoding="utf-8")
    assert "__PAYLOAD_JSON__" not in html
    assert "__LEAFLET_JS__" not in html
    assert "__LEAFLET_CSS__" not in html
    assert "__APP_CSS__" not in html
    assert "__APP_JS__" not in html
    assert "unpkg.com" not in html, "HTML must inline Leaflet instead of external unpkg CDN!"
    assert "basemaps.cartocdn.com" not in html, "HTML must use China-accessible Amap tiles!"
    assert "autonavi.com" in html
    assert "北京大学东门" in html
    assert "浩爷羊蝎子" in html
    assert "来菜·湖北头牌藕汤" in html
    assert "彭姐麻辣烫" in html
    assert "汗腾格里" in html
    assert "桐胃选" in html
    assert "picks-modal-backdrop" in html
    assert '"my_picks":' in html
    assert "湘彬萱" in html
    assert "锦府盐帮" in html

    my_picks_file = OUTPUT_DIR / "my_picks.json"
    assert my_picks_file.exists()
    my_picks = json.loads(my_picks_file.read_text(encoding="utf-8"))
    assert len(my_picks) == 47
    for p in my_picks:
        assert p["is_user_pick"] is True
        assert p["minutes"] > 0 and p["minutes"] < 1e9
        assert len(p["route"]["legs"]) >= 1
        if p.get("photo"):
            assert (PROJECT_DIR / p["photo"]).exists(), f"Missing tasted photo: {p['photo']}"

    root_html = PROJECT_DIR / "index.html"
    assert root_html.exists()
    assert root_html.read_text(encoding="utf-8") == html


def test_amap_favorites_importer_formats_and_dedup(tmp_path: Path):
    """Verify JSON, GeoJSON, CSV, KML, Amap share links, folder link warning, and Beijing dedup."""
    from dining_analyzer import evaluate_my_picks
    from import_amap_favorites import (
        is_amap_folder_landing_url,
        merge_picks,
        parse_csv_text,
        parse_json_payload,
        parse_kml_text,
        parse_text_or_links,
        save_my_restaurants,
    )

    # 1. Amap web / MapBridge style nested JSON (including a non-Beijing point)
    amap_json = {
        "data": {
            "folderName": "北京吃喝",
            "list": [
                {
                    "poiid": "B000A83M61",
                    "common_name": "测试铜锅涮肉（五道口店）",
                    "pointx": "116.3385",
                    "pointy": "39.9929",
                    "address": "海淀区成府路28号",
                    "comment": "手切羊肉超嫩",
                },
                {
                    "name": "外地测试店（上海）",
                    "location": "121.4737,31.2304",
                    "address": "上海市黄浦区",
                },
            ],
        }
    }
    recs_json = parse_json_payload(amap_json, default_crs="gcj02")
    assert len(recs_json) == 2
    assert recs_json[0]["amap_poi_id"] == "B000A83M61"
    assert recs_json[0]["cuisine"] == "铜锅涮肉/羊蝎子"
    assert recs_json[0]["folder"] == "北京吃喝"

    # 1b. MapBridge v2 export format (geometry.point is WGS-84 -> auto-converted to GCJ-02!)
    mapbridge_v2 = {
        "format": "mapbridge",
        "version": 2,
        "provider": "amap",
        "items": [
            {
                "kind": "poi",
                "id": "uuid-1",
                "name": "北京大学畅春园小馆",
                "address": "海淀区芙蓉北路",
                "tags": ["海淀美食"],
                "note": "MapBridge导出测试",
                "geometry": {"type": "point", "point": {"lng": 116.296451, "lat": 39.992867}},
            }
        ],
    }
    recs_mb = parse_json_payload(mapbridge_v2, default_crs="auto")
    assert len(recs_mb) == 1
    assert recs_mb[0]["folder"] == "海淀美食"
    # Verify WGS-84 -> GCJ-02 conversion applied (~0.0061 deg lon shift in Beijing)
    assert 116.301 < recs_mb[0]["lon"] < 116.304
    assert 39.993 < recs_mb[0]["lat"] < 39.995

    # 2. CSV with Chinese headers
    csv_txt = "店名,经度,纬度,地址,人均,备注\n胡同烤鸭小馆,116.3975,39.9355,西城区什刹海,128,提前预约\n"
    recs_csv = parse_csv_text(csv_txt, default_crs="gcj02")
    assert len(recs_csv) == 1
    assert recs_csv[0]["avg_price"] == 128
    assert recs_csv[0]["cuisine"] == "北京烤鸭/京菜"

    # 3. KML with Folder
    kml_txt = """<?xml version="1.0" encoding="UTF-8"?>
    <kml xmlns="http://www.opengis.net/kml/2.2">
      <Document><Folder><name>海淀私藏</name>
        <Placemark>
          <name>中关村云南菜</name>
          <description>野生菌火锅很鲜</description>
          <Point><coordinates>116.3135,39.9822,0</coordinates></Point>
        </Placemark>
      </Folder></Document>
    </kml>"""
    recs_kml = parse_kml_text(kml_txt, default_crs="gcj02")
    assert len(recs_kml) == 1
    assert recs_kml[0]["folder"] == "海淀私藏"
    assert recs_kml[0]["cuisine"] == "新疆/云南/西北菜"

    # 4. Amap single-POI link + app-only folder landing link warning
    folder_link = (
        "https://guinness.autonavi.com/activity/2020CommonLanding/index.html"
        "?schema=amapuri%3A%2F%2Fajx_favorites%2Ffolder%3Fdata%3D%257B%2522ugcId%2522%253A%252205937003370295348589%2522%257D"
        "&share_from=favorites_FavoriteFolder"
    )
    assert is_amap_folder_landing_url(folder_link)
    single_link = "https://uri.amap.com/marker?position=116.3545,39.9410&name=%E8%A5%BF%E7%9B%B4%E9%97%A8%E5%A5%BD%E5%BA%97"
    recs_txt, warns = parse_text_or_links(f"{folder_link}\n{single_link}\n", resolve_redirects=False)
    assert len(recs_txt) == 1
    assert recs_txt[0]["name"] == "西直门好店"
    assert any("2020CommonLanding" in w for w in warns)

    # 5. Merge + Beijing filter + preserve manual edits + exact Python routing
    merged, stats = merge_picks([], recs_json + recs_csv + recs_kml + recs_txt, beijing_only=True)
    assert stats["added"] == 4
    assert stats["skipped_non_beijing"] == 1
    assert len(merged) == 4

    # Re-importing duplicate POI should update without creating duplicate
    merged2, stats2 = merge_picks(merged, [recs_json[0]], beijing_only=True)
    assert len(merged2) == 4
    assert stats2["added"] == 0 and stats2["updated"] == 1

    tmp_picks = tmp_path / "my_restaurants.json"
    save_my_restaurants(merged2, tmp_picks)
    g = BeijingTransitGraph(profile_name="peak", modes=("walk", "subway", "bus"))
    s = IsochroneSolver(g, thresholds=(15, 30, 60), grid_step_m=250.0)
    evaluated = evaluate_my_picks(s, my_picks_path=tmp_picks)
    assert len(evaluated) == 4
    for r in evaluated:
        assert r["is_user_pick"] is True
        assert r["collection"] == "my_picks"
        assert 5.0 <= r["minutes"] <= 60.0
        assert len(r["route"]["legs"]) >= 1
