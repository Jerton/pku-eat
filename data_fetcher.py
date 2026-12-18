"""Fetch and cache real Beijing transit, walking, water, and dining data."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Dict, Optional

import requests

DATA_DIR = Path(__file__).resolve().parent / "data"

AMAP_SUBWAY_DRW_URLS = [
    "https://map.amap.com/service/subway?srhdata=1100_drw_beijing.json",
    "http://map.amap.com/service/subway?_1469083453978&srhdata=1100_drw_beijing.json",
]

AMAP_SUBWAY_INFO_URLS = [
    "https://map.amap.com/service/subway?srhdata=1100_info_beijing.json",
    "http://map.amap.com/service/subway?_1469083453978&srhdata=1100_info_beijing.json",
]

OVERPASS_MIRRORS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]

HEADERS = {
    "User-Agent": "BeijingTransitIsochrone/1.0 (local research tool)",
    "Accept": "application/json",
}


def _save_json(path: Path, payload: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def _load_json(path: Path) -> Dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def fetch_amap_subway(force: bool = False) -> Dict[str, Any]:
    """Fetch complete Beijing subway line/station topology from Amap public feed."""
    out_path = DATA_DIR / "beijing_subway_amap.json"
    if out_path.exists() and not force:
        return _load_json(out_path)

    last_err: Optional[Exception] = None
    for url in AMAP_SUBWAY_DRW_URLS:
        try:
            print(f"[fetch] Downloading Beijing subway data from {url} ...")
            resp = requests.get(url, headers=HEADERS, timeout=30)
            resp.raise_for_status()
            data = resp.json()
            if "l" in data and len(data["l"]) > 10:
                _save_json(out_path, data)
                n_lines = len(data["l"])
                n_stops = sum(len(line.get("st", [])) for line in data["l"])
                print(f"[fetch] Saved {n_lines} subway lines ({n_stops} station entries) -> {out_path.name}")
                return data
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            print(f"[warn] Failed {url}: {exc}")

    raise RuntimeError(f"Could not fetch Amap Beijing subway JSON: {last_err}")


def fetch_amap_subway_info(force: bool = False) -> Optional[Dict[str, Any]]:
    """Fetch Beijing subway first/last train & station metadata (best effort)."""
    out_path = DATA_DIR / "beijing_subway_info_amap.json"
    if out_path.exists() and not force:
        return _load_json(out_path)

    for url in AMAP_SUBWAY_INFO_URLS:
        try:
            print(f"[fetch] Downloading Beijing subway timetable info from {url} ...")
            resp = requests.get(url, headers=HEADERS, timeout=30)
            resp.raise_for_status()
            data = resp.json()
            if "l" in data:
                _save_json(out_path, data)
                print(f"[fetch] Saved subway timetable info -> {out_path.name}")
                return data
        except Exception as exc:  # noqa: BLE001
            print(f"[warn] Optional subway info fetch failed ({url}): {exc}")
    return None


def _run_overpass_query(query: str, label: str, timeout_s: int = 120) -> Dict[str, Any]:
    last_err: Optional[Exception] = None
    for mirror in OVERPASS_MIRRORS:
        for attempt in range(2):
            try:
                print(f"[fetch] Querying Overpass ({label}) via {mirror} (attempt {attempt + 1}) ...")
                resp = requests.post(
                    mirror,
                    data={"data": query},
                    headers=HEADERS,
                    timeout=timeout_s,
                )
                if resp.status_code in (429, 504, 502, 503):
                    print(f"[warn] Overpass HTTP {resp.status_code} on {mirror}, waiting...")
                    time.sleep(3 * (attempt + 1))
                    continue
                resp.raise_for_status()
                data = resp.json()
                if "elements" in data:
                    print(f"[fetch] Overpass ({label}) returned {len(data['elements'])} elements.")
                    return data
            except Exception as exc:  # noqa: BLE001
                last_err = exc
                print(f"[warn] Overpass error ({mirror}): {exc}")
                time.sleep(2)
    raise RuntimeError(f"Overpass query '{label}' failed on all mirrors: {last_err}")


def fetch_beijing_buses(force: bool = False) -> Dict[str, Any]:
    """Fetch Beijing bus and trolleybus routes + ordered stop nodes via Overpass API.

    Bounding box covers urban Beijing (39.78..40.15 N, 116.14..116.58 E),
    which encloses everything reachable within 60+ minutes from PKU East Gate.
    Only relation metadata + direct stop/platform node members are fetched (fast!).
    """
    out_path = DATA_DIR / "beijing_bus_osm.json"
    if out_path.exists() and not force:
        return _load_json(out_path)

    bbox = "39.78,116.14,40.15,116.58"
    query = f"""
    [out:json][timeout:120];
    (
      relation["route"="bus"]({bbox});
      relation["route"="trolleybus"]({bbox});
    )->.routes;
    .routes out body;
    node(r.routes);
    out body;
    """
    data = _run_overpass_query(query, "Beijing bus routes & stops", timeout_s=150)
    _save_json(out_path, data)
    return data


def fetch_local_walk_network(
    lat: float = 39.99125,
    lon: float = 116.30915,
    radius_m: int = 2600,
    cache_name: str = "pku_local_walk_osm.json",
    force: bool = False,
) -> Dict[str, Any]:
    """Fetch real OSM pedestrian street network & subway entrances around the origin."""
    out_path = DATA_DIR / cache_name
    if out_path.exists() and not force:
        return _load_json(out_path)

    dlat = radius_m / 111320.0
    dlon = radius_m / (111320.0 * 0.766)
    bbox = f"{lat - dlat:.5f},{lon - dlon:.5f},{lat + dlat:.5f},{lon + dlon:.5f}"
    query = f"""
    [out:json][timeout:90];
    (
      way["highway"]["highway"!~"motorway|motorway_link|trunk|trunk_link|proposed|construction|abandoned|raceway"]["foot"!="no"]["access"!="private"]({bbox});
      node["railway"="subway_entrance"]({bbox});
    );
    out body;
    >;
    out skel qt;
    """
    data = _run_overpass_query(query, f"local walk network r={radius_m}m", timeout_s=120)
    _save_json(out_path, data)
    return data


def fetch_beijing_water(force: bool = False) -> Optional[Dict[str, Any]]:
    """Fetch major Beijing lakes/water bodies for realistic walkable area masking."""
    out_path = DATA_DIR / "beijing_water_osm.json"
    if out_path.exists() and not force:
        return _load_json(out_path)

    bbox = "39.80,116.16,40.13,116.55"
    query = f"""
    [out:json][timeout:90];
    (
      way["natural"="water"]["name"]({bbox});
      relation["natural"="water"]["name"]({bbox});
    );
    out body;
    >;
    out skel qt;
    """
    try:
        data = _run_overpass_query(query, "Beijing major water bodies", timeout_s=120)
        _save_json(out_path, data)
        return data
    except Exception as exc:  # noqa: BLE001
        print(f"[warn] Water bodies fetch skipped: {exc}")
        return None


def fetch_beijing_malls(force: bool = False) -> Optional[Dict[str, Any]]:
    """Fetch major Beijing shopping malls & dining complexes from OSM."""
    out_path = DATA_DIR / "beijing_malls_osm.json"
    if out_path.exists() and not force:
        return _load_json(out_path)

    bbox = "39.80,116.18,40.12,116.54"
    query = f"""
    [out:json][timeout:60];
    (
      node["shop"="mall"]["name"]({bbox});
      way["shop"="mall"]["name"]({bbox});
      relation["shop"="mall"]["name"]({bbox});
    );
    out center;
    """
    try:
        data = _run_overpass_query(query, "Beijing shopping malls", timeout_s=90)
        _save_json(out_path, data)
        return data
    except Exception as exc:  # noqa: BLE001
        print(f"[warn] Malls fetch skipped: {exc}")
        return None


def fetch_all(force: bool = False) -> Dict[str, Any]:
    """Fetch and cache all datasets required for Beijing multimodal transit isochrones."""
    subway = fetch_amap_subway(force=force)
    subway_info = fetch_amap_subway_info(force=force)
    buses = fetch_beijing_buses(force=force)
    local_walk = fetch_local_walk_network(force=force)
    water = fetch_beijing_water(force=force)
    malls = fetch_beijing_malls(force=force)
    return {
        "subway": subway,
        "subway_info": subway_info,
        "buses": buses,
        "local_walk": local_walk,
        "water": water,
        "malls": malls,
    }


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Fetch and cache Beijing transit datasets.")
    parser.add_argument("--force", action="store_true", help="Force re-download all cached data.")
    parser.add_argument("--only", choices=["all", "subway", "bus", "local_walk", "water", "malls"], default="all")
    args = parser.parse_args()
    if args.only == "all":
        fetch_all(force=args.force)
    elif args.only == "subway":
        fetch_amap_subway(force=args.force)
        fetch_amap_subway_info(force=args.force)
    elif args.only == "bus":
        fetch_beijing_buses(force=args.force)
    elif args.only == "local_walk":
        fetch_local_walk_network(force=args.force)
    elif args.only == "water":
        fetch_beijing_water(force=args.force)
    elif args.only == "malls":
        fetch_beijing_malls(force=args.force)
    print("[fetch] Done ->", DATA_DIR)
