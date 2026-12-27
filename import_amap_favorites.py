#!/usr/bin/env python3
"""Import personal curated restaurants from Amap favorites (JSON / CSV / KML / GeoJSON / share links).

Supports:
  1. JSON exports (my_restaurants.json, MapBridge exports, Amap web fav JSON, GeoJSON, flat arrays)
  2. CSV / TSV tables (UTF-8 / UTF-8-BOM / GBK, e.g., Amap DIY map wia.amap.com Excel->CSV exports)
  3. KML files (Amap DIY map / Ovital / Google Maps KML with <Folder> & <Placemark>)
  4. Text / Amap single-POI share links (uri.amap.com, m.amap.com, surl.amap.com, or `name,lon,lat` lines)

All imported coordinates are stored in GCJ-02 (meter-aligned with Amap basemap) in `my_restaurants.json`,
and converted to WGS-84 with sub-millimeter precision when consumed by the Python routing engine.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import re
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import date
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

import requests

from geo_utils import gcj02_to_wgs84, haversine_m, wgs84_to_gcj02

PROJECT_DIR = Path(__file__).resolve().parent
MY_RESTAURANTS_PATH = PROJECT_DIR / "my_restaurants.json"

# Beijing administrative bounding box (approximate, covers all urban + suburban districts)
BEIJING_BBOX = (39.40, 115.40, 41.10, 117.55)  # south, west, north, east

BEIJING_DISTRICTS = (
    "海淀", "朝阳", "西城", "东城", "丰台", "石景山", "通州", "昌平",
    "大兴", "顺义", "房山", "门头沟", "怀柔", "平谷", "密云", "延庆",
)

CUISINE_KEYWORDS: List[Tuple[str, Tuple[str, ...]]] = [
    ("铜锅涮肉/羊蝎子", ("涮肉", "铜锅", "羊蝎子", "羊肉", "清真", "涮锅")),
    ("北京烤鸭/京菜", ("烤鸭", "京菜", "老北京", "炸酱面", "卤煮", "爆肚", "门钉肉饼", "驴肉火烧", "炙子", "京味")),
    ("地方菜/川湘鄂", ("川菜", "湘菜", "湖北", "藕汤", "贵州", "酸汤", "螺蛳粉", "小龙虾", "江湖菜", "冒菜", "串串", "粉面", "面馆", "米线")),
    ("新疆/云南/西北菜", ("新疆", "云南", "西北", "西藏", "藏餐", "大盘鸡", "手抓", "烤包子", "拉面", "肉夹馍", "陕", "青海", "甘肃", "内蒙")),
    ("烤肉/烧烤", ("烤肉", "烧烤", "烤串", "烤鱼", "炭火", "烤羊")),
    ("火锅/海鲜锅", ("火锅", "麻辣烫", "潮汕牛肉", "打边炉", "海鲜锅", "寿喜烧")),
    ("韩餐/日料/东南亚", ("韩", "烤五花", "部队锅", "日料", "寿司", "拉面", "居酒屋", "烧鸟", "泰", "越南", "东南亚", "冬阴功", "咖喱", "印度")),
    ("江浙/粤菜/西餐", ("粤菜", "茶餐厅", "早茶", "顺德", "潮汕", "江浙", "本帮", "杭帮", "宁波", "淮扬", "西餐", "牛排", "披萨", "汉堡", "bistro", "咖啡", "烘焙", "意面")),
]

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
    )
}


def is_in_beijing(lat: float, lon: float) -> bool:
    s, w, n, e = BEIJING_BBOX
    return s <= lat <= n and w <= lon <= e


def _valid_china_coord(lat: float, lon: float) -> bool:
    return 3.0 <= lat <= 55.0 and 72.0 <= lon <= 138.0


def _parse_coord_pair(val: Any) -> Optional[Tuple[float, float]]:
    """Parse a coordinate pair from 'lon,lat', [lon, lat], or (lat, lon) heuristics. Returns (lat, lon)."""
    if val is None:
        return None
    if isinstance(val, (list, tuple)) and len(val) >= 2:
        try:
            a, b = float(val[0]), float(val[1])
        except (TypeError, ValueError):
            return None
    elif isinstance(val, str):
        parts = [p.strip() for p in re.split(r"[,;\s]+", val.strip()) if p.strip()]
        if len(parts) < 2:
            return None
        try:
            a, b = float(parts[0]), float(parts[1])
        except ValueError:
            return None
    else:
        return None

    # Standard Amap / GeoJSON order is (lon, lat); auto-detect swapped (lat, lon) in China
    if _valid_china_coord(b, a):
        return (b, a)
    if _valid_china_coord(a, b):
        return (a, b)
    return None


def infer_district(text: str) -> str:
    for dist in BEIJING_DISTRICTS:
        if dist in text:
            return dist
    return ""


def infer_cuisine(name: str, extra: str = "") -> str:
    hay = f"{name} {extra}".lower()
    for cuisine, kws in CUISINE_KEYWORDS:
        if any(kw.lower() in hay for kw in kws):
            return cuisine
    return "自选风味"


def _parse_price(val: Any) -> int:
    if val is None or val == "":
        return 0
    if isinstance(val, (int, float)):
        return max(0, int(round(float(val))))
    m = re.search(r"\d+", str(val))
    return int(m.group(0)) if m else 0


def _make_stable_id(name: str, gcj_lat: float, gcj_lon: float, amap_poi_id: str = "") -> str:
    seed = f"poi:{amap_poi_id}" if amap_poi_id else f"loc:{name.strip()}:{gcj_lat:.4f}:{gcj_lon:.4f}"
    digest = hashlib.sha1(seed.encode("utf-8")).hexdigest()[:10]
    return f"my_{digest}"


def normalize_pick_record(
    raw: Dict[str, Any],
    default_crs: str = "gcj02",
    default_folder: str = "",
) -> Optional[Dict[str, Any]]:
    """Normalize a heterogeneous dictionary into canonical `my_restaurants.json` GCJ-02 record."""
    name = ""
    for k in ("name", "custom_name", "common_name", "title", "poi_name", "poiName", "名称", "店名", "标题", "地点"):
        v = raw.get(k)
        if v and str(v).strip():
            name = str(v).strip()
            break
    if not name:
        return None

    # Coordinate extraction
    lat: Optional[float] = None
    lon: Optional[float] = None

    # MapBridge v2 / nested geometry.point.{lat, lng} or geometry.coordinates
    geom = raw.get("geometry")
    if isinstance(geom, dict):
        gpt = geom.get("point")
        if isinstance(gpt, dict) and gpt.get("lat") is not None and (gpt.get("lng") is not None or gpt.get("lon") is not None):
            try:
                f_lat = float(gpt["lat"])
                f_lon = float(gpt["lng"] if gpt.get("lng") is not None else gpt["lon"])
                if _valid_china_coord(f_lat, f_lon):
                    lat, lon = f_lat, f_lon
            except (TypeError, ValueError):
                pass
        elif geom.get("coordinates") is not None:
            parsed = _parse_coord_pair(geom.get("coordinates"))
            if parsed:
                lat, lon = parsed

    if lat is None or lon is None:
        for k in ("location", "lnglat", "coord", "coords", "point", "position", "经纬度", "坐标"):
            if raw.get(k) not in (None, ""):
                parsed = _parse_coord_pair(raw.get(k))
                if parsed:
                    lat, lon = parsed
                    break

    if lat is None or lon is None:
        raw_lat = None
        raw_lon = None
        for lk in ("lat", "latitude", "pointy", "y", "gcj_lat", "纬度"):
            if raw.get(lk) not in (None, ""):
                raw_lat = raw.get(lk)
                break
        for ok in ("lon", "lng", "longitude", "pointx", "x", "gcj_lon", "经度"):
            if raw.get(ok) not in (None, ""):
                raw_lon = raw.get(ok)
                break
        if raw_lat is not None and raw_lon is not None:
            try:
                f_lat, f_lon = float(raw_lat), float(raw_lon)
                if _valid_china_coord(f_lat, f_lon):
                    lat, lon = f_lat, f_lon
                elif _valid_china_coord(f_lon, f_lat):
                    lat, lon = f_lon, f_lat
            except (TypeError, ValueError):
                pass

    if lat is None or lon is None:
        return None

    crs = str(raw.get("crs") or raw.get("坐标系") or default_crs or "gcj02").strip().lower()
    if crs in ("wgs84", "wgs-84", "gps", "epsg:4326"):
        gcj_lat, gcj_lon = wgs84_to_gcj02(lat, lon)
    else:
        gcj_lat, gcj_lon = lat, lon

    address = ""
    for k in ("address", "custom_address", "addr", "formatted_address", "地址", "详细地址", "位置"):
        v = raw.get(k)
        if v and str(v).strip():
            address = str(v).strip()
            break

    folder = default_folder
    for k in ("folder", "folder_name", "group", "tag", "收藏夹", "分组", "标签"):
        v = raw.get(k)
        if v and str(v).strip():
            folder = str(v).strip()
            break
    if not folder and isinstance(raw.get("tags"), list):
        clean_tags = [str(t).strip() for t in raw["tags"] if str(t).strip()]
        if clean_tags:
            folder = " / ".join(clean_tags[:2])

    amap_poi_id = ""
    for k in ("amap_poi_id", "poiid", "poi_id", "poiId", "amap_id"):
        v = raw.get(k)
        if v and str(v).strip():
            amap_poi_id = str(v).strip()
            break
    if not amap_poi_id:
        raw_id = str(raw.get("id") or "").strip()
        if re.match(r"^B[0-9A-Z]{8,}$", raw_id):
            amap_poi_id = raw_id

    district = ""
    for k in ("district", "adname", "区", "行政区"):
        v = raw.get(k)
        if v and str(v).strip():
            district = str(v).strip().removesuffix("区")
            break
    if not district:
        district = infer_district(f"{address} {name}")

    area = ""
    for k in ("area", "business_area", "商圈"):
        v = raw.get(k)
        if v and str(v).strip():
            area = str(v).strip()
            break
    if not area:
        if district:
            area = f"{district}区"
        elif address:
            area = address[:18]
        else:
            area = folder or "高德收藏"

    raw_type = str(raw.get("type") or raw.get("category") or raw.get("classification") or "").strip()
    cuisine = str(raw.get("cuisine") or raw.get("菜系") or "").strip()
    if not cuisine:
        cuisine = infer_cuisine(name, f"{raw_type} {folder} {raw.get('must_order', '')}")

    note = ""
    for k in ("highlight", "note", "comment", "remark", "memo", "description", "备注", "推荐理由"):
        v = raw.get(k)
        if v and str(v).strip():
            note = str(v).strip()
            break
    if not note and address:
        note = f"地址：{address}"
    elif note and address and address not in note:
        note = f"{note}（地址：{address}）"

    must_order = ""
    for k in ("must_order", "dishes", "招牌菜", "必点"):
        v = raw.get(k)
        if v and str(v).strip():
            must_order = str(v).strip()
            break

    avg_price = 0
    for k in ("avg_price", "cost", "price", "人均", "消费"):
        p = _parse_price(raw.get(k))
        if p > 0:
            avg_price = p
            break

    badge = str(raw.get("badge") or "").strip() or (folder if folder else "高德收藏")
    source_note = str(raw.get("source_note") or "").strip() or (
        f"高德收藏夹 · {folder}" if folder else "来自我的高德收藏夹"
    )

    rec_id = str(raw.get("id") or "").strip()
    if not (rec_id.startswith("my_") or rec_id.startswith("tasted_")):
        rec_id = _make_stable_id(name, gcj_lat, gcj_lon, amap_poi_id)

    record: Dict[str, Any] = {
        "id": rec_id,
        "name": name,
        "lat": round(gcj_lat, 6),
        "lon": round(gcj_lon, 6),
        "crs": "gcj02",
        "area": area,
        "district": district or "北京",
        "cuisine": cuisine,
        "badge": badge,
        "avg_price": avg_price,
        "must_order": must_order,
        "highlight": note,
        "address": address,
        "folder": folder,
        "amap_poi_id": amap_poi_id,
        "source_note": source_note,
    }
    for opt_k in ("photo", "photo_caption", "rating", "same_as_builtin"):
        if raw.get(opt_k) not in (None, ""):
            record[opt_k] = raw[opt_k]
    return record


def parse_json_payload(data: Any, default_crs: str = "gcj02", folder_filter: str = "") -> List[Dict[str, Any]]:
    """Extract normalized records from my_restaurants.json, MapBridge v2, GeoJSON, or Amap web JSON."""
    out: List[Dict[str, Any]] = []
    # MapBridge v2 stores canonical geometry.point coordinates in WGS-84 regardless of provider
    root_crs = default_crs
    if isinstance(data, dict) and str(data.get("format", "")).lower() == "mapbridge":
        root_crs = "wgs84"

    def _visit(node: Any, cur_folder: str = "", cur_crs: str = root_crs) -> None:
        if isinstance(node, list):
            for item in node:
                _visit(item, cur_folder, cur_crs)
            return
        if not isinstance(node, dict):
            return
        if node.get("kind") and str(node.get("kind")).lower() not in ("poi", "place", "point", "marker"):
            return

        # GeoJSON FeatureCollection
        if node.get("type") == "FeatureCollection" and isinstance(node.get("features"), list):
            gj_crs = str(node.get("crs") or ("wgs84" if cur_crs == "auto" else cur_crs))
            for feat in node["features"]:
                if not isinstance(feat, dict):
                    continue
                geom = feat.get("geometry") or {}
                props = dict(feat.get("properties") or {})
                if geom.get("type") == "Point" and isinstance(geom.get("coordinates"), list):
                    props.setdefault("location", geom["coordinates"])
                rec = normalize_pick_record(props, default_crs=gj_crs, default_folder=cur_folder)
                if rec:
                    out.append(rec)
            return

        # Nested folder object e.g. {"folderName": "北京吃喝", "items": [...]}
        folder_name = cur_folder
        for fk in ("folder_name", "folderName", "groupName", "group_name"):
            if node.get(fk) and isinstance(node.get(fk), str):
                folder_name = node[fk].strip()
                break
        if isinstance(node.get("name"), str) and any(isinstance(node.get(k), list) for k in ("items", "pois", "list", "places")):
            folder_name = node["name"].strip()

        # Check container keys first
        container_keys = ("items", "pois", "list", "favorites", "bookmarks", "places", "folders", "groups", "records", "results")
        found_container = False
        for ck in container_keys:
            if isinstance(node.get(ck), list):
                found_container = True
                _visit(node[ck], folder_name, cur_crs)
        if isinstance(node.get("data"), (dict, list)):
            found_container = True
            _visit(node["data"], folder_name, cur_crs)
        if found_container:
            return

        # Leaf item
        crs_eff = "gcj02" if cur_crs == "auto" else cur_crs
        rec = normalize_pick_record(node, default_crs=crs_eff, default_folder=folder_name)
        if rec:
            out.append(rec)

    _visit(data, "", root_crs)
    if folder_filter:
        f_low = folder_filter.strip().lower()
        out = [r for r in out if f_low in (r.get("folder") or "").lower() or f_low in (r.get("badge") or "").lower()]
    return out


def parse_kml_text(kml_text: str, default_crs: str = "gcj02", folder_filter: str = "") -> List[Dict[str, Any]]:
    """Parse KML placemarks (preserving Folder names) into canonical GCJ-02 records."""
    root = ET.fromstring(kml_text)
    out: List[Dict[str, Any]] = []
    crs_eff = "gcj02" if default_crs == "auto" else default_crs

    def _local_tag(tag: str) -> str:
        return tag.split("}", 1)[-1] if "}" in tag else tag

    def _child_text(elem: ET.Element, name: str) -> str:
        for ch in elem:
            if _local_tag(ch.tag) == name and ch.text:
                return ch.text.strip()
        return ""

    def _walk(elem: ET.Element, cur_folder: str = "") -> None:
        tag = _local_tag(elem.tag)
        if tag in ("Folder", "Document"):
            fn = _child_text(elem, "name")
            next_folder = fn if (tag == "Folder" and fn) else cur_folder
            for ch in elem:
                _walk(ch, next_folder)
            return

        if tag == "Placemark":
            name = _child_text(elem, "name")
            desc = _child_text(elem, "description")
            addr = _child_text(elem, "address")
            coords_txt = ""
            for sub in elem.iter():
                if _local_tag(sub.tag) == "coordinates" and sub.text:
                    coords_txt = sub.text.strip().split()[0]
                    break
            extra: Dict[str, Any] = {
                "name": name,
                "location": coords_txt,
                "address": addr,
                "description": re.sub(r"<[^>]+>", " ", desc).strip(),
                "folder": cur_folder,
            }
            for sub in elem.iter():
                if _local_tag(sub.tag) == "SimpleData" or _local_tag(sub.tag) == "Data":
                    k = sub.attrib.get("name", "").strip().lower()
                    val = sub.text.strip() if sub.text else _child_text(sub, "value")
                    if k and val and k not in extra:
                        extra[k] = val
            rec = normalize_pick_record(extra, default_crs=crs_eff, default_folder=cur_folder)
            if rec:
                out.append(rec)
            return

        for ch in elem:
            _walk(ch, cur_folder)

    _walk(root)
    if folder_filter:
        f_low = folder_filter.strip().lower()
        out = [r for r in out if f_low in (r.get("folder") or "").lower()]
    return out


def parse_csv_text(csv_text: str, default_crs: str = "gcj02", folder_filter: str = "") -> List[Dict[str, Any]]:
    """Parse CSV or TSV table with flexible Chinese/English column headers."""
    text = csv_text.lstrip("\ufeff").strip()
    if not text:
        return []
    first_line = text.splitlines()[0]
    delimiter = "\t" if ("\t" in first_line and "," not in first_line) else ","
    reader = csv.DictReader(io.StringIO(text), delimiter=delimiter)
    crs_eff = "gcj02" if default_crs == "auto" else default_crs
    out: List[Dict[str, Any]] = []
    for row in reader:
        cleaned = {str(k).strip(): (str(v).strip() if v is not None else "") for k, v in row.items() if k is not None}
        rec = normalize_pick_record(cleaned, default_crs=crs_eff)
        if rec:
            out.append(rec)
    if folder_filter:
        f_low = folder_filter.strip().lower()
        out = [r for r in out if f_low in (r.get("folder") or "").lower() or f_low in (r.get("badge") or "").lower()]
    return out


def is_amap_folder_landing_url(text: str) -> bool:
    """Detect Amap app-only folder landing links (2020CommonLanding + ajx_favorites/folder)."""
    return ("2020CommonLanding" in text or "favorites_FavoriteFolder" in text) and (
        "ajx_favorites" in text or "ugcId" in text
    )


def parse_amap_share_url(url: str, resolve_redirects: bool = True) -> Optional[Dict[str, Any]]:
    """Parse a single-POI Amap share link (or redirect target) into a canonical record."""
    if is_amap_folder_landing_url(url):
        return None
    target_url = url.strip()
    if resolve_redirects and any(host in target_url for host in ("surl.amap.com", "s.amap.com", "wb.amap.com", "m.amap.com")):
        try:
            resp = requests.get(target_url, headers=_HEADERS, allow_redirects=True, timeout=10)
            target_url = resp.url
        except Exception:  # noqa: BLE001
            pass

    decoded = urllib.parse.unquote(target_url)
    parsed = urllib.parse.urlparse(target_url)
    params: Dict[str, List[str]] = {}
    for src in (parsed.query, parsed.fragment):
        for k, vals in urllib.parse.parse_qs(src).items():
            params.setdefault(k, []).extend(vals)

    name = ""
    for nk in ("name", "poiname", "title"):
        if params.get(nk):
            name = urllib.parse.unquote(params[nk][0]).strip()
            break

    coord: Optional[Tuple[float, float]] = None
    # Pattern 1: q=lat,lon,name (Amap mobile share)
    if params.get("q"):
        q_val = urllib.parse.unquote(params["q"][0])
        parts = [p.strip() for p in q_val.split(",")]
        if len(parts) >= 2:
            coord = _parse_coord_pair(parts[:2])
            if not name and len(parts) >= 3:
                name = parts[2]

    # Pattern 2: position=lon,lat / loc / point / ll
    if coord is None:
        for ck in ("position", "loc", "point", "ll", "location"):
            if params.get(ck):
                coord = _parse_coord_pair(urllib.parse.unquote(params[ck][0]))
                if coord:
                    break

    # Pattern 3: separate lat/lon params
    if coord is None and params.get("lat") and (params.get("lon") or params.get("lng")):
        lon_v = (params.get("lon") or params.get("lng") or [""])[0]
        coord = _parse_coord_pair([lon_v, params["lat"][0]])

    # Pattern 4: regex fallback on decoded URL
    if coord is None:
        m = re.search(r"(1\d{2}\.\d{4,7})[,_/\s]+([1-5]\d\.\d{4,7})", decoded)
        if m:
            coord = (float(m.group(2)), float(m.group(1)))
        else:
            m2 = re.search(r"([1-5]\d\.\d{4,7})[,_/\s]+(1\d{2}\.\d{4,7})", decoded)
            if m2:
                coord = (float(m2.group(1)), float(m2.group(2)))

    if coord is None:
        return None

    poi_match = re.search(r"\b(B[0-9A-Z]{8,})\b", decoded)
    poi_id = poi_match.group(1) if poi_match else ""

    return normalize_pick_record(
        {
            "name": name or f"高德收藏点({coord[0]:.4f},{coord[1]:.4f})",
            "lat": coord[0],
            "lon": coord[1],
            "amap_poi_id": poi_id,
        },
        default_crs="gcj02",
    )


def parse_text_or_links(
    text: str,
    default_crs: str = "gcj02",
    resolve_redirects: bool = True,
) -> Tuple[List[Dict[str, Any]], List[str]]:
    """Parse pasted text containing Amap share links or `name, lon, lat` rows. Returns (records, warnings)."""
    out: List[Dict[str, Any]] = []
    warnings: List[str] = []
    crs_eff = "gcj02" if default_crs == "auto" else default_crs

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if is_amap_folder_landing_url(line):
            warnings.append(
                "检测到高德 App 收藏夹唤起链接（2020CommonLanding / ajx_favorites）："
                "该链接仅用于在手机端唤起高德 App，公开网页不返回点位列表。"
                "请先用高德网页版/MapBridge/DIY地图导出为 JSON、CSV 或 KML 文件再导入。"
            )
            continue

        url_match = re.search(r"https?://\S+", line)
        if url_match:
            url = url_match.group(0).rstrip(")】》,，;；")
            rec = parse_amap_share_url(url, resolve_redirects=resolve_redirects)
            if rec:
                # If share message had a leading 【店名】 prefix and URL had fallback name, use it
                m_title = re.search(r"【([^】]{2,40})】", line)
                if m_title and rec["name"].startswith("高德收藏点("):
                    rec["name"] = m_title.group(1).strip()
                    rec["id"] = _make_stable_id(rec["name"], rec["lat"], rec["lon"], rec.get("amap_poi_id", ""))
                out.append(rec)
            else:
                warnings.append(f"未能从链接提取坐标：{url[:80]}")
            continue

        # Plain coordinate line: `店名, 116.31, 39.99 [, 人均, 备注]`
        parts = [p.strip() for p in re.split(r"[,，\t]+", line) if p.strip()]
        if len(parts) >= 3:
            coord = _parse_coord_pair(parts[1:3])
            if coord:
                raw_rec: Dict[str, Any] = {
                    "name": parts[0],
                    "lat": coord[0],
                    "lon": coord[1],
                }
                if len(parts) >= 4:
                    if re.fullmatch(r"[¥￥]?\d+", parts[3]):
                        raw_rec["avg_price"] = parts[3]
                    else:
                        raw_rec["highlight"] = parts[3]
                if len(parts) >= 5:
                    raw_rec["highlight"] = parts[4]
                rec = normalize_pick_record(raw_rec, default_crs=crs_eff)
                if rec:
                    out.append(rec)
                    continue
        warnings.append(f"已跳过无法识别的行：{line[:60]}")

    return out, warnings


def _read_text_auto(path: Path) -> str:
    raw_bytes = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode("utf-8", errors="ignore")


def parse_file(
    path: Path,
    default_crs: str = "auto",
    folder_filter: str = "",
    resolve_redirects: bool = True,
) -> Tuple[List[Dict[str, Any]], List[str]]:
    """Auto-detect file format (JSON / GeoJSON / KML / CSV / TSV / TXT) and parse records."""
    text = _read_text_auto(path)
    suffix = path.suffix.lower()
    stripped = text.lstrip()

    if suffix in (".json", ".geojson") or stripped.startswith(("{", "[")):
        data = json.loads(text)
        return parse_json_payload(data, default_crs=default_crs, folder_filter=folder_filter), []
    if suffix == ".kml" or stripped.startswith("<?xml") or "<kml" in stripped[:300].lower():
        return parse_kml_text(text, default_crs=default_crs, folder_filter=folder_filter), []
    if suffix in (".csv", ".tsv"):
        return parse_csv_text(text, default_crs=default_crs, folder_filter=folder_filter), []
    return parse_text_or_links(text, default_crs=default_crs, resolve_redirects=resolve_redirects)


def merge_picks(
    existing: List[Dict[str, Any]],
    incoming: Iterable[Dict[str, Any]],
    beijing_only: bool = True,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Deduplicate and merge incoming picks into existing picks, preserving manual edits."""
    merged: List[Dict[str, Any]] = [dict(x) for x in existing]
    stats = {"added": 0, "updated": 0, "skipped_non_beijing": 0}

    for rec in incoming:
        if beijing_only and not is_in_beijing(rec["lat"], rec["lon"]):
            stats["skipped_non_beijing"] += 1
            continue

        match_idx: Optional[int] = None
        for idx, cur in enumerate(merged):
            if rec.get("amap_poi_id") and cur.get("amap_poi_id") == rec["amap_poi_id"]:
                match_idx = idx
                break
            if cur["id"] == rec["id"]:
                match_idx = idx
                break
            if cur["name"].strip() == rec["name"].strip() and haversine_m(cur["lat"], cur["lon"], rec["lat"], rec["lon"]) < 100.0:
                match_idx = idx
                break

        if match_idx is None:
            merged.append(rec)
            stats["added"] += 1
        else:
            cur = merged[match_idx]
            # Keep non-empty manually curated fields from existing entry, backfill blanks from incoming
            updated = dict(cur)
            for k in ("lat", "lon", "address", "folder", "amap_poi_id", "district"):
                if rec.get(k):
                    updated[k] = rec[k]
            for k in ("area", "cuisine", "badge", "must_order", "highlight", "source_note"):
                if not updated.get(k) and rec.get(k):
                    updated[k] = rec[k]
            if not updated.get("avg_price") and rec.get("avg_price"):
                updated["avg_price"] = rec["avg_price"]
            merged[match_idx] = updated
            stats["updated"] += 1

    return merged, stats


def load_my_restaurants_raw(path: Path = MY_RESTAURANTS_PATH) -> List[Dict[str, Any]]:
    """Load canonical GCJ-02 records from `my_restaurants.json`."""
    if not path.exists():
        return []
    raw = json.loads(path.read_text(encoding="utf-8"))
    return parse_json_payload(raw, default_crs="gcj02")


def load_my_restaurants_wgs84(path: Path = MY_RESTAURANTS_PATH) -> List[Dict[str, Any]]:
    """Load personal picks converted to WGS-84 for IsochroneSolver routing."""
    items = load_my_restaurants_raw(path)
    out: List[Dict[str, Any]] = []
    for item in items:
        w_lat, w_lon = gcj02_to_wgs84(float(item["lat"]), float(item["lon"]))
        out.append(
            {
                **item,
                "collection": "my_picks",
                "lat": w_lat,
                "lon": w_lon,
                "crs": "wgs84",
                "is_user_pick": True,
                "photo": item.get("photo", ""),
                "photo_caption": item.get("photo_caption", ""),
                "rating": item.get("rating", ""),
                "same_as_builtin": item.get("same_as_builtin", ""),
                "menu": item.get("menu", []),
                "deals": item.get("deals", None),
            }
        )
    return out


def save_my_restaurants(
    items: List[Dict[str, Any]],
    path: Path = MY_RESTAURANTS_PATH,
    source: str = "高德收藏夹",
) -> Path:
    payload = {
        "version": 1,
        "updated_at": date.today().isoformat(),
        "source": source,
        "note": "通过 import_amap_favorites.py 导入高德收藏夹（支持 JSON / CSV / KML / GeoJSON / 单店分享链接），或在网页端「我的精选」导出覆盖本文件，再运行 python run_isochrone.py 即可精确算路并同步到线上。",
        "items": items,
    }
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def main() -> None:
    parser = argparse.ArgumentParser(
        description="导入高德收藏夹（JSON / CSV / KML / GeoJSON / 单店分享链接）到 my_restaurants.json"
    )
    parser.add_argument("inputs", nargs="*", help="待导入的文件路径（.json/.geojson/.csv/.tsv/.kml/.txt）或单条高德分享链接")
    parser.add_argument("--out", type=Path, default=MY_RESTAURANTS_PATH, help="输出文件路径（默认 my_restaurants.json）")
    parser.add_argument("--crs", choices=["auto", "gcj02", "wgs84"], default="auto", help="输入坐标系（默认 auto：GeoJSON 按 WGS-84，高德/CSV/KML 按 GCJ-02）")
    parser.add_argument("--folder", type=str, default="", help="仅导入指定收藏夹/分组名（模糊匹配）")
    parser.add_argument("--replace", action="store_true", help="覆盖而非合并现有 my_restaurants.json")
    parser.add_argument("--all-cities", action="store_true", help="保留非北京地区的点位（默认仅保留北京范围）")
    parser.add_argument("--no-resolve", action="store_true", help="不对短链接发起网络重定向请求")
    parser.add_argument("--rebuild", action="store_true", help="导入完成后自动运行 run_isochrone.py 重算路线并更新网页")
    args = parser.parse_args()

    if not args.inputs:
        parser.print_help()
        return

    incoming: List[Dict[str, Any]] = []
    warnings: List[str] = []

    for inp in args.inputs:
        p = Path(inp)
        if p.exists() and p.is_file():
            recs, warns = parse_file(
                p,
                default_crs=args.crs,
                folder_filter=args.folder,
                resolve_redirects=not args.no_resolve,
            )
            incoming.extend(recs)
            warnings.extend(warns)
            print(f"[import] 读取文件 {p.name}：解析出 {len(recs)} 条地点")
        else:
            recs, warns = parse_text_or_links(
                inp,
                default_crs=args.crs,
                resolve_redirects=not args.no_resolve,
            )
            incoming.extend(recs)
            warnings.extend(warns)

    for w in warnings:
        print(f"[提示] {w}")

    existing = [] if args.replace else load_my_restaurants_raw(args.out)
    merged, stats = merge_picks(existing, incoming, beijing_only=not args.all_cities)
    save_my_restaurants(merged, args.out)

    print(
        f"[完成] 已写入 {args.out.name}：共 {len(merged)} 家"
        f"（新增 {stats['added']}，更新 {stats['updated']}，跳过非北京 {stats['skipped_non_beijing']}）"
    )

    if args.rebuild:
        from run_isochrone import main as run_main
        import sys

        sys.argv = [sys.argv[0]]
        run_main()


if __name__ == "__main__":
    main()
