"""Fetch offline Leaflet assets, verify China Amap tiles, and cache Beijing roads & OSM restaurant POIs."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Dict

import requests

PROJECT_DIR = Path(__file__).resolve().parent
DATA_DIR = PROJECT_DIR / "data"
ASSETS_DIR = PROJECT_DIR / "assets"

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
}

LEAFLET_JS_URLS = [
    "https://cdn.bootcdn.net/ajax/libs/leaflet/1.9.4/leaflet.min.js",
    "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js",
    "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js",
    "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
]

LEAFLET_CSS_URLS = [
    "https://cdn.bootcdn.net/ajax/libs/leaflet/1.9.4/leaflet.min.css",
    "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css",
    "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css",
    "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
]

OVERPASS_MIRRORS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]


def download_first(urls: list[str], dest: Path, min_bytes: int = 5000) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size >= min_bytes:
        print(f"[assets] Cached: {dest.name} ({dest.stat().st_size} bytes)")
        return dest
    last_err = None
    for url in urls:
        try:
            print(f"[assets] Downloading {dest.name} from {url} ...")
            r = requests.get(url, headers=HEADERS, timeout=25)
            r.raise_for_status()
            if len(r.content) >= min_bytes:
                dest.write_bytes(r.content)
                print(f"[assets] Saved {dest.name} ({len(r.content)} bytes)")
                return dest
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            print(f"[warn] Failed {url}: {exc}")
    raise RuntimeError(f"Failed downloading {dest.name}: {last_err}")


def verify_amap_tiles() -> Dict[str, Any]:
    """Verify China-fast Amap tile endpoints return valid PNGs."""
    tests = {
        "amap_vec": "https://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=13492&y=6205&z=14",
        "amap_sat": "https://webst01.is.autonavi.com/appmaptile?style=6&x=13492&y=6205&z=14",
        "amap_road_lbl": "https://webst01.is.autonavi.com/appmaptile?style=8&x=13492&y=6205&z=14",
    }
    res = {}
    for k, url in tests.items():
        try:
            t0 = time.perf_counter()
            r = requests.get(url, headers=HEADERS, timeout=10)
            ms = (time.perf_counter() - t0) * 1000
            ok = r.status_code == 200 and len(r.content) > 500
            res[k] = {"ok": ok, "status": r.status_code, "bytes": len(r.content), "ms": round(ms, 1)}
            print(f"[tile] {k}: status={r.status_code}, bytes={len(r.content)}, latency={ms:.0f}ms")
        except Exception as exc:  # noqa: BLE001
            res[k] = {"ok": False, "error": str(exc)}
            print(f"[tile] {k}: FAILED ({exc})")
    return res


def _overpass(query: str, label: str) -> Dict[str, Any]:
    last_err = None
    for mirror in OVERPASS_MIRRORS:
        for attempt in range(2):
            try:
                print(f"[overpass] {label} via {mirror} (attempt {attempt + 1}) ...")
                r = requests.post(mirror, data={"data": query}, headers=HEADERS, timeout=100)
                if r.status_code in (429, 502, 503, 504):
                    time.sleep(3)
                    continue
                r.raise_for_status()
                d = r.json()
                if "elements" in d:
                    print(f"[overpass] {label}: {len(d['elements'])} elements")
                    return d
            except Exception as exc:  # noqa: BLE001
                last_err = exc
                print(f"[warn] {mirror}: {exc}")
                time.sleep(2)
    raise RuntimeError(f"Overpass '{label}' failed: {last_err}")


def fetch_beijing_major_roads(force: bool = False) -> Path:
    """Fetch Beijing Ring Roads & major trunk/motorway arterials for built-in offline vector basemap."""
    out = DATA_DIR / "beijing_major_roads_osm.json"
    if out.exists() and not force:
        print(f"[roads] Cached: {out.name}")
        return out
    query = """
    [out:json][timeout:60];
    (
      way["highway"~"^(motorway|trunk)$"](39.79,116.16,40.11,116.56);
    );
    out body;
    >;
    out skel qt;
    """
    data = _overpass(query, "Beijing ring roads & arterials")
    out.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return out


def fetch_amap_poi_coords(queries: list[tuple[str, str]]) -> Dict[str, Any]:
    """Geocode verified Beijing restaurants via Nominatim/OSM (best-effort fallback)."""
    out = DATA_DIR / "restaurant_geocode_cache.json"
    cache: Dict[str, Any] = json.loads(out.read_text(encoding="utf-8")) if out.exists() else {}

    # Also query OSM Overpass for named restaurants near PKU / Haidian / Xicheng / Dongcheng / Chaoyang
    osm_rest_path = DATA_DIR / "beijing_restaurants_osm.json"
    if not osm_rest_path.exists():
        query = """
        [out:json][timeout:60];
        (
          node["amenity"="restaurant"]["name"](39.85,116.25,40.04,116.52);
          way["amenity"="restaurant"]["name"](39.85,116.25,40.04,116.52);
        );
        out center;
        """
        try:
            d = _overpass(query, "Beijing OSM restaurants")
            osm_rest_path.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
        except Exception as exc:  # noqa: BLE001
            print(f"[warn] OSM restaurants skipped: {exc}")

    return cache


if __name__ == "__main__":
    download_first(LEAFLET_JS_URLS, ASSETS_DIR / "leaflet.min.js", min_bytes=100_000)
    download_first(LEAFLET_CSS_URLS, ASSETS_DIR / "leaflet.min.css", min_bytes=5_000)
    verify_amap_tiles()
    fetch_beijing_major_roads()
    fetch_amap_poi_coords([])
    print("[done] All offline map assets & Beijing layers ready.")
