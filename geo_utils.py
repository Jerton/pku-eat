"""Geodetic utilities and GCJ-02 <-> WGS-84 coordinate transforms for Beijing."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Tuple

import numpy as np

# Krasovsky 1940 / GCJ-02 ellipsoid constants
_PI = math.pi
_AXIS = 6378245.0
_EE = 0.00669342162296594323

# WGS-84 ellipsoid constants
_WGS84_A = 6378137.0
_WGS84_F = 1.0 / 298.257223563
_WGS84_E2 = 2.0 * _WGS84_F - _WGS84_F * _WGS84_F

# Default origin: Peking University East Gate (北京大学东门, verified WGS-84)
# Physical East Gate plaza on the west side of Zhongguancun North Street,
# ~60m northwest of Line 4 Peking Univ. East Gate Station (39.990932, 116.309738 WGS-84).
PKU_EAST_GATE_WGS84 = (39.99125, 116.30915)


def _out_of_china(lat: float, lon: float) -> bool:
    return not (72.004 <= lon <= 137.8347 and 0.8293 <= lat <= 55.8271)


def _transform_lat(x: float, y: float) -> float:
    ret = (
        -100.0
        + 2.0 * x
        + 3.0 * y
        + 0.2 * y * y
        + 0.1 * x * y
        + 0.2 * math.sqrt(abs(x))
    )
    ret += (20.0 * math.sin(6.0 * x * _PI) + 20.0 * math.sin(2.0 * x * _PI)) * 2.0 / 3.0
    ret += (20.0 * math.sin(y * _PI) + 40.0 * math.sin(y / 3.0 * _PI)) * 2.0 / 3.0
    ret += (160.0 * math.sin(y / 12.0 * _PI) + 320.0 * math.sin(y * _PI / 30.0)) * 2.0 / 3.0
    return ret


def _transform_lon(x: float, y: float) -> float:
    ret = (
        300.0
        + x
        + 2.0 * y
        + 0.1 * x * x
        + 0.1 * x * y
        + 0.1 * math.sqrt(abs(x))
    )
    ret += (20.0 * math.sin(6.0 * x * _PI) + 20.0 * math.sin(2.0 * x * _PI)) * 2.0 / 3.0
    ret += (20.0 * math.sin(x * _PI) + 40.0 * math.sin(x / 3.0 * _PI)) * 2.0 / 3.0
    ret += (150.0 * math.sin(x / 12.0 * _PI) + 300.0 * math.sin(x / 30.0 * _PI)) * 2.0 / 3.0
    return ret


def wgs84_to_gcj02(lat: float, lon: float) -> Tuple[float, float]:
    """Convert WGS-84 (lat, lon) to GCJ-02 (lat, lon)."""
    if _out_of_china(lat, lon):
        return lat, lon
    dlat = _transform_lat(lon - 105.0, lat - 35.0)
    dlon = _transform_lon(lon - 105.0, lat - 35.0)
    radlat = lat / 180.0 * _PI
    magic = math.sin(radlat)
    magic = 1.0 - _EE * magic * magic
    sqrtmagic = math.sqrt(magic)
    dlat = (dlat * 180.0) / ((_AXIS * (1.0 - _EE)) / (magic * sqrtmagic) * _PI)
    dlon = (dlon * 180.0) / (_AXIS / sqrtmagic * math.cos(radlat) * _PI)
    return lat + dlat, lon + dlon


def gcj02_to_wgs84(lat: float, lon: float, iterations: int = 5) -> Tuple[float, float]:
    """High-precision iterative inverse transform from GCJ-02 to WGS-84 (< 1 mm error)."""
    if _out_of_china(lat, lon):
        return lat, lon
    w_lat, w_lon = lat, lon
    for _ in range(iterations):
        g_lat, g_lon = wgs84_to_gcj02(w_lat, w_lon)
        d_lat = g_lat - lat
        d_lon = g_lon - lon
        w_lat -= d_lat
        w_lon -= d_lon
        if abs(d_lat) < 1e-10 and abs(d_lon) < 1e-10:
            break
    return w_lat, w_lon


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in meters between two WGS-84 coordinates."""
    r = 6371008.8
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = phi2 - phi1
    dlam = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlam / 2.0) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


@dataclass(frozen=True)
class LocalProjection:
    """Ellipsoidal local tangent-plane projection in meters centered on Beijing."""

    lat0: float = PKU_EAST_GATE_WGS84[0]
    lon0: float = PKU_EAST_GATE_WGS84[1]

    @property
    def meters_per_deg_lat(self) -> float:
        phi = math.radians(self.lat0)
        sin_p = math.sin(phi)
        m_radius = _WGS84_A * (1.0 - _WGS84_E2) / ((1.0 - _WGS84_E2 * sin_p * sin_p) ** 1.5)
        return math.radians(1.0) * m_radius

    @property
    def meters_per_deg_lon(self) -> float:
        phi = math.radians(self.lat0)
        sin_p = math.sin(phi)
        n_radius = _WGS84_A / math.sqrt(1.0 - _WGS84_E2 * sin_p * sin_p)
        return math.radians(1.0) * n_radius * math.cos(phi)

    def to_xy(self, lat: float | np.ndarray, lon: float | np.ndarray):
        x = (lon - self.lon0) * self.meters_per_deg_lon
        y = (lat - self.lat0) * self.meters_per_deg_lat
        return x, y

    def to_latlon(self, x: float | np.ndarray, y: float | np.ndarray):
        lat = self.lat0 + y / self.meters_per_deg_lat
        lon = self.lon0 + x / self.meters_per_deg_lon
        return lat, lon
