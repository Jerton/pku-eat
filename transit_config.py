"""Realistic Beijing public transit parameters (Walk + Subway + Bus; NO bike, NO car/taxi)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, Set, Tuple

# Explicitly allowed & forbidden modes
ALLOWED_MODES: Set[str] = {"walk", "subway", "bus"}
FORBIDDEN_MODES: Set[str] = {"bike", "ebike", "shared_bike", "car", "taxi", "ride_hail"}


@dataclass(frozen=True)
class TransitProfile:
    """Behavioral and operational parameters for a Beijing transit time-of-day profile."""

    name: str
    label_zh: str
    description_zh: str

    # Walking (winter Beijing, cold December evening)
    walk_speed_mps: float = 1.20            # 4.32 km/h (comfortable winter pace)
    walk_detour_factor: float = 1.26        # Urban street grid detour ratio outside local OSM graph
    max_transfer_walk_m: float = 420.0      # Max walk distance between stops/stations for transfers
    max_origin_walk_access_m: float = 1200.0  # Direct walk access from origin to initial transit stops
    max_egress_walk_m: float = 3800.0       # Max final walk from last transit stop to destination

    # Subway operational overheads
    subway_entry_min: float = 3.0           # Station entrance + Beijing security check (安检) + gate + platform
    subway_exit_min: float = 1.8            # Platform to street exit
    subway_dwell_min: float = 0.58          # ~35 sec average dwell per intermediate station
    subway_default_cruise_kmh: float = 46.0 # Average cruising speed between stations
    subway_track_detour: float = 1.08       # Curve factor on station-to-station straight line distance
    subway_default_wait_min: float = 2.5    # Half of typical 5-min headway
    subway_default_transfer_walk_min: float = 3.5

    # Bus operational parameters
    bus_trunk_wait_min: float = 4.5         # High-frequency urban trunk / BRT lines
    bus_regular_wait_min: float = 7.0       # Regular Beijing bus routes
    bus_cruise_kmh: float = 15.5            # Evening peak Beijing arterial bus speed
    bus_dwell_min: float = 0.40             # ~24 sec stop dwell & signal delay per stop
    bus_road_detour: float = 1.14           # Curvature between adjacent stops
    bus_boarding_overhead_min: float = 0.5  # Boarding & alighting overhead
    bus_transfer_penalty_min: float = 1.0   # Extra friction for bus-to-bus / subway-to-bus switch

    # Line-specific subway speed & wait overrides (substring match on line name)
    line_wait_min: Dict[str, float] = field(default_factory=dict)
    line_cruise_kmh: Dict[str, float] = field(default_factory=dict)

    def get_subway_wait(self, line_name: str) -> float:
        for key, val in self.line_wait_min.items():
            if key in line_name:
                return val
        return self.subway_default_wait_min

    def get_subway_cruise_kmh(self, line_name: str) -> float:
        for key, val in self.line_cruise_kmh.items():
            if key in line_name:
                return val
        return self.subway_default_cruise_kmh


# Known real-world Beijing subway station transfer walking times (minutes, excluding train wait).
# Pairs are canonicalized as (station_name, line_a_key, line_b_key) or fallback station_name.
PAIR_TRANSFER_WALK_MIN: Dict[Tuple[str, str, str], float] = {
    ("国家图书馆", "4号线", "9号线"): 1.2,    # Same-platform cross-platform transfer!
    ("国家图书馆", "4号线", "16号线"): 3.8,
    ("国家图书馆", "9号线", "16号线"): 3.8,
    ("西直门", "2号线", "4号线"): 3.2,
    ("西直门", "2号线", "13号线"): 6.2,
    ("西直门", "4号线", "13号线"): 6.5,
    ("平安里", "4号线", "6号线"): 3.0,
    ("平安里", "4号线", "19号线"): 5.5,
    ("平安里", "6号线", "19号线"): 5.0,
    ("东直门", "2号线", "13号线"): 5.8,
    ("东直门", "2号线", "首都机场线"): 6.0,
    ("东直门", "13号线", "首都机场线"): 5.5,
    ("巴沟", "10号线", "西郊线"): 5.0,       # Out-of-station transfer
}

STATION_TRANSFER_WALK_MIN: Dict[str, float] = {
    "海淀黄庄": 2.2,
    "慈寿寺": 2.0,
    "呼家楼": 2.5,
    "朝阳门": 2.6,
    "建国门": 2.8,
    "复兴门": 2.8,
    "车公庄": 2.5,
    "角门西": 2.5,
    "六道口": 3.0,
    "公主坟": 3.0,
    "人民大学": 3.5,
    "苏州街": 3.5,
    "牡丹园": 3.5,
    "宣武门": 3.6,
    "望京": 3.5,
    "宋家庄": 3.5,
    "知春路": 4.2,
    "芍药居": 4.2,
    "国贸": 4.6,
    "西单": 4.6,
    "军事博物馆": 4.5,
    "三元桥": 4.8,
    "望京西": 5.5,
    "西直门": 5.2,
    "东直门": 5.5,
    "北京西站": 3.5,
    "北京南站": 3.0,
    "崇文门": 4.2,
    "东单": 4.2,
    "北土城": 2.5,
    "奥林匹克公园": 3.8,
    "惠新西街南口": 2.8,
    "立水桥": 4.5,
    "霍营": 4.8,
    "西二旗": 3.5,
    "清河站": 3.5,
}


def get_transfer_walk_min(station_name: str, line_a: str, line_b: str, default: float = 3.5) -> float:
    """Return realistic in-station transfer walking time in minutes."""
    for (st, ka, kb), val in PAIR_TRANSFER_WALK_MIN.items():
        if st == station_name and ((ka in line_a and kb in line_b) or (ka in line_b and kb in line_a)):
            return val
    return STATION_TRANSFER_WALK_MIN.get(station_name, default)


PROFILES: Dict[str, TransitProfile] = {
    "peak": TransitProfile(
        name="peak",
        label_zh="晚高峰（冬季 17:00-19:30）",
        description_zh="地铁发车密但换乘与安检略慢；地面公交受晚高峰拥堵影响车速偏低；冬季步行 4.3 km/h",
        walk_speed_mps=1.20,
        walk_detour_factor=1.26,
        subway_entry_min=3.2,
        subway_exit_min=1.8,
        subway_dwell_min=0.60,
        subway_default_cruise_kmh=46.0,
        subway_default_wait_min=2.5,
        bus_trunk_wait_min=4.5,
        bus_regular_wait_min=7.5,
        bus_cruise_kmh=15.0,
        bus_dwell_min=0.45,
        line_wait_min={
            "1号线": 1.8,
            "八通": 1.8,
            "2号线": 2.0,
            "4号线": 2.0,
            "大兴线": 2.0,
            "5号线": 2.0,
            "6号线": 2.0,
            "10号线": 1.8,
            "13号线": 2.3,
            "7号线": 2.4,
            "8号线": 2.4,
            "9号线": 2.2,
            "14号线": 2.4,
            "15号线": 2.8,
            "16号线": 3.0,
            "12号线": 3.0,
            "3号线": 3.0,
            "17号线": 3.0,
            "19号线": 3.0,
            "昌平线": 2.8,
            "房山线": 3.0,
            "亦庄线": 3.0,
            "燕房线": 4.0,
            "S1": 4.0,
            "西郊线": 4.5,
            "首都机场": 5.5,
            "大兴机场": 5.5,
        },
        line_cruise_kmh={
            "19号线": 68.0,
            "17号线": 56.0,
            "16号线": 50.0,
            "12号线": 52.0,
            "3号线": 52.0,
            "6号线": 49.0,
            "4号线": 47.0,
            "10号线": 46.0,
            "13号线": 48.0,
            "昌平线": 55.0,
            "房山线": 55.0,
            "亦庄线": 54.0,
            "15号线": 52.0,
            "西郊线": 26.0,
            "首都机场": 72.0,
            "大兴机场": 85.0,
        },
    ),
    "offpeak": TransitProfile(
        name="offpeak",
        label_zh="平峰（非高峰时段）",
        description_zh="地铁安检快但发车间隔略长；地面公交路况顺畅；冬季步行 4.3 km/h",
        walk_speed_mps=1.22,
        walk_detour_factor=1.26,
        subway_entry_min=2.5,
        subway_exit_min=1.6,
        subway_dwell_min=0.52,
        subway_default_cruise_kmh=47.0,
        subway_default_wait_min=3.2,
        bus_trunk_wait_min=4.0,
        bus_regular_wait_min=6.5,
        bus_cruise_kmh=20.0,
        bus_dwell_min=0.35,
        line_wait_min={
            "1号线": 2.5,
            "八通": 2.5,
            "2号线": 2.8,
            "4号线": 2.8,
            "大兴线": 2.8,
            "5号线": 2.8,
            "6号线": 2.8,
            "10号线": 2.5,
            "13号线": 3.2,
            "7号线": 3.2,
            "8号线": 3.2,
            "9号线": 3.0,
            "14号线": 3.2,
            "15号线": 3.8,
            "16号线": 3.8,
            "12号线": 3.8,
            "3号线": 3.8,
            "17号线": 4.0,
            "19号线": 3.8,
            "昌平线": 3.8,
            "房山线": 4.0,
            "亦庄线": 4.0,
            "燕房线": 5.0,
            "S1": 5.0,
            "西郊线": 5.5,
            "首都机场": 6.0,
            "大兴机场": 6.0,
        },
        line_cruise_kmh={
            "19号线": 70.0,
            "17号线": 58.0,
            "16号线": 52.0,
            "12号线": 53.0,
            "3号线": 53.0,
            "6号线": 50.0,
            "4号线": 48.0,
            "10号线": 47.0,
            "13号线": 49.0,
            "昌平线": 56.0,
            "房山线": 56.0,
            "亦庄线": 55.0,
            "15号线": 53.0,
            "西郊线": 28.0,
            "首都机场": 74.0,
            "大兴机场": 88.0,
        },
    ),
}


def is_trunk_bus(ref: str) -> bool:
    """Identify high-frequency Beijing trunk / express / BRT bus lines."""
    if not ref:
        return False
    ref_clean = ref.strip()
    if any(k in ref_clean for k in ("快速公交", "BRT", "特", "运通", "专")):
        return "专" not in ref_clean  # 微循环专字头一般间隔较长，快速公交/特/运通发车较密
    digits = "".join(ch for ch in ref_clean if ch.isdigit())
    if digits:
        num = int(digits)
        # Beijing 1-149 (core urban trolley/bus) & 300-399 (arterial urban bus) are high frequency
        if (1 <= num <= 149) or (300 <= num <= 399):
            return True
    return False
