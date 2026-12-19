"""Render a publication-grade static PNG dashboard displaying Beijing transit isochrones & real 2025/2026 restaurants."""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any, Dict, List

os.environ.setdefault("MPLCONFIGDIR", str(Path(__file__).resolve().parent / ".mplcache"))

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.patches as mpatches
from matplotlib.collections import PatchCollection
from matplotlib.patches import Polygon as MplPolygon
import numpy as np
from shapely.geometry import MultiPolygon, Polygon

from isochrone_engine import IsochroneSolver


def _setup_cjk_font() -> None:
    logging.getLogger("matplotlib.font_manager").setLevel(logging.ERROR)
    plt.rcParams["font.sans-serif"] = [
        "PingFang SC",
        "Arial Unicode MS",
        "Heiti SC",
        "Hiragino Sans GB",
        "DejaVu Sans",
    ]
    plt.rcParams["axes.unicode_minus"] = False


def _shapely_to_patches(geom: Polygon | MultiPolygon, proj_scale: float = 0.001) -> List[MplPolygon]:
    patches: List[MplPolygon] = []
    if geom is None or geom.is_empty:
        return patches
    polys = [geom] if isinstance(geom, Polygon) else list(geom.geoms)
    for p in polys:
        if not isinstance(p, Polygon) or p.is_empty:
            continue
        ext = np.asarray(p.exterior.coords) * proj_scale
        patches.append(MplPolygon(ext, closed=True))
    return patches


def _plot_shapely_outline(ax: plt.Axes, geom: Polygon | MultiPolygon, color: str, lw: float, ls: str = "-", alpha: float = 0.95, zorder: int = 10) -> None:
    if geom is None or geom.is_empty:
        return
    polys = [geom] if isinstance(geom, Polygon) else list(geom.geoms)
    for p in polys:
        if not isinstance(p, Polygon) or p.is_empty:
            continue
        ext = np.asarray(p.exterior.coords) * 0.001
        ax.plot(ext[:, 0], ext[:, 1], color=color, linewidth=lw, linestyle=ls, alpha=alpha, zorder=zorder)
        for ring in p.interiors:
            ic = np.asarray(ring.coords) * 0.001
            ax.plot(ic[:, 0], ic[:, 1], color=color, linewidth=lw * 0.7, linestyle=ls, alpha=alpha * 0.75, zorder=zorder)


def render_static_map(
    primary_solver: IsochroneSolver,
    scenarios: Dict[str, Dict[str, Any]],
    restaurant_results: List[Dict[str, Any]],
    output_path: Path,
) -> Path:
    """Render high-DPI dark-mode Beijing transit isochrone + real restaurant recommendations PNG."""
    _setup_cjk_font()

    bg_dark = "#0b1120"
    panel_dark = "#111827"
    text_light = "#f8fafc"
    muted = "#94a3b8"

    fig = plt.figure(figsize=(19, 11), dpi=180, facecolor=bg_dark)
    gs = fig.add_gridspec(
        2, 2,
        width_ratios=[1.75, 1.05],
        height_ratios=[0.78, 1.55],
        wspace=0.13,
        hspace=0.20,
        left=0.04,
        right=0.97,
        top=0.90,
        bottom=0.06,
    )

    ax_map = fig.add_subplot(gs[:, 0])
    ax_bar = fig.add_subplot(gs[0, 1])
    ax_tbl = fig.add_subplot(gs[1, 1])

    origin_name = primary_solver.graph.origin_name
    prof_label = primary_solver.graph.profile.label_zh
    fig.text(
        0.04, 0.952,
        f"北京公共交通等车程面 & 今晚必吃餐厅地图（起点：{origin_name}）",
        fontsize=20, fontweight="bold", color=text_light,
    )
    fig.text(
        0.04, 0.922,
        f"场景：{prof_label}  ｜  步行 + 27条地铁 + 1,286条公交（禁用共享单车/汽车/打车） ｜  2025/2026 点评必吃榜 & 中关村大融城新店",
        fontsize=11.3, color="#67e8f9",
    )

    # ---- LEFT PANEL: ISOCHRONE MAP + REAL RESTAURANTS ----
    ax_map.set_facecolor("#0f172a")
    proj = primary_solver.graph.proj

    b60 = primary_solver.bands[60].polygon_xy
    if not b60.is_empty:
        minx, miny, maxx, maxy = [v * 0.001 for v in b60.bounds]
        cx = 0.5 * (minx + maxx)
        cy = 0.5 * (miny + maxy)
        half = min(20.5, max(13.5, max(maxx - minx, maxy - miny) * 0.52))
        xlim = (cx - half * 1.05, cx + half * 1.05)
        ylim = (cy - half * 0.94, cy + half * 0.94)
    else:
        xlim, ylim = (-14, 21), (-17, 13)

    ax_map.grid(True, color="#1e293b", linestyle="-", linewidth=0.6, zorder=0)

    theta = np.linspace(0, 2 * np.pi, 240)
    for r_km in (5, 10, 15):
        ax_map.plot(r_km * np.cos(theta), r_km * np.sin(theta), color="#475569", linestyle="--", linewidth=0.85, alpha=0.5, zorder=2)
        ax_map.text(r_km * np.cos(np.radians(138)), r_km * np.sin(np.radians(138)), f"直距{r_km}km", fontsize=8, color="#64748b", ha="center", va="bottom", zorder=3)

    if primary_solver.graph.water_polygons:
        w_patches = []
        for wp in primary_solver.graph.water_polygons:
            w_patches.extend(_shapely_to_patches(wp))
        if w_patches:
            ax_map.add_collection(PatchCollection(w_patches, facecolor="#172554", edgecolor="#1e3a8a", linewidth=0.5, alpha=0.85, zorder=3))

    for mins, color, alpha, lw, ls, z in [
        (60, "#f43f5e", 0.15, 2.0, "-", 5),
        (45, "#f59e0b", 0.19, 1.3, "--", 6),
        (30, "#06b6d4", 0.27, 2.4, "-", 7),
        (15, "#10b981", 0.36, 1.7, "-", 8),
    ]:
        if mins not in primary_solver.bands:
            continue
        poly = primary_solver.bands[mins].polygon_xy
        patches = _shapely_to_patches(poly)
        if patches:
            ax_map.add_collection(PatchCollection(patches, facecolor=color, edgecolor="none", alpha=alpha, zorder=z))
        _plot_shapely_outline(ax_map, poly, color=color, lw=lw, ls=ls, alpha=0.95, zorder=z + 6)

    for ln in primary_solver.graph.subway_lines:
        xs_l, ys_l = [], []
        for st in ln.stations:
            xm, ym = proj.to_xy(st["lat"], st["lon"])
            xs_l.append(xm * 0.001)
            ys_l.append(ym * 0.001)
        if ln.is_loop and len(xs_l) >= 3:
            xs_l.append(xs_l[0])
            ys_l.append(ys_l[0])
        ax_map.plot(xs_l, ys_l, color=ln.color, linewidth=1.3, alpha=0.70, zorder=10)

    # Origin star
    ax_map.scatter([0.0], [0.0], s=260, marker="*", color="#ef4444", edgecolor="#ffffff", linewidth=1.2, zorder=25)
    ax_map.annotate(
        f"★ 起点：{origin_name}",
        xy=(0.0, 0.0),
        xytext=(-8.5, 3.0),
        fontsize=10.5,
        fontweight="bold",
        color="#ffffff",
        bbox=dict(boxstyle="round,pad=0.3", facecolor="#dc2626", edgecolor="#ffffff", linewidth=1.1),
        arrowprops=dict(arrowstyle="->", color="#ffffff", lw=1.2),
        zorder=26,
    )

    # REAL RESTAURANTS highlighted BIG & CLEAR on the map (carefully placed with zero overlap!)
    map_rests = {
        "laicai_darongcheng": ("来菜·湖北藕汤(大融城)", (-8.2, 0.4)),
        "t6_hotpot_wdk": ("五道口·T6/水木锦堂", (2.6, 1.7)),
        "haoye_yangxiezi": ("★浩爷羊蝎子", (-6.8, -1.4)),
        "yujian_ajiacun": ("遇见阿家村云南菜", (-8.8, -3.5)),
        "beipinglou_mdy": ("★北平楼烤鸭(牡丹园)", (2.2, 1.2)),
        "zhenziwei_dzs": ("珍滋味海鲜火锅", (1.4, 0.6)),
        "manhengji_pinganli": ("★满恒记涮肉(平安里)", (-3.8, -1.7)),
        "liqiaoshun_beiwali": ("★利桥顺驴肉火烧", (-8.6, -0.7)),
        "sijiminfu_xidan": ("★四季民福(西单)", (-5.8, -1.3)),
        "jubaoyuan_niujie": ("★聚宝源(牛街)", (-4.9, -2.0)),
        "liuji_zhizi": ("★刘记炙子烤肉", (1.2, -2.5)),
        "kaorouji_shichahai": ("烤肉季(什刹海)", (0.8, 0.4)),
        "huda_guijie": ("★胡大/北平三兄弟(簋街)", (2.2, -0.5)),
        "xianluotai_lmq": ("★暹罗泰/新荣记(亮马桥)", (2.0, 2.2)),
        "xinjingxi_slt": ("新京熹/晟永兴(三里屯)", (2.0, -1.1)),
        "xianglintianxia_cbd": ("★湘临天下/官也街(国贸)", (1.8, -1.8)),
        "zixiamen_wj": ("紫霞门/小草屋(望京)", (1.3, 1.5)),
        "kong_jiaodong": ("★KONG胶东小馆(五棵松)", (-6.5, -1.6)),
    }

    for r in restaurant_results:
        if r["id"] not in map_rests:
            continue
        xm, ym = proj.to_xy(r["lat"], r["lon"])
        xk, yk = xm * 0.001, ym * 0.001
        if not (xlim[0] <= xk <= xlim[1] and ylim[0] <= yk <= ylim[1]):
            continue
        c_dot = "#06b6d4" if r["minutes"] <= 30 else ("#f59e0b" if r["minutes"] <= 60 else "#94a3b8")
        ax_map.scatter([xk], [yk], s=65, color=c_dot, edgecolor="#ffffff", linewidth=1.1, zorder=22)
        title_s, (dx, dy) = map_rests[r["id"]]
        lbl = f"{title_s} {r['minutes']:.0f}分 ¥{r['avg_price']}"
        ax_map.annotate(
            lbl,
            xy=(xk, yk),
            xytext=(xk + dx, yk + dy),
            fontsize=8.4,
            fontweight="bold",
            color="#041220" if r["minutes"] <= 60 else "#e2e8f0",
            bbox=dict(
                boxstyle="round,pad=0.24",
                facecolor=c_dot if r["minutes"] <= 60 else "#334155",
                edgecolor="#ffffff",
                linewidth=0.8,
                alpha=0.94,
            ),
            arrowprops=dict(arrowstyle="-", color=c_dot, lw=0.85, alpha=0.88),
            zorder=24,
        )

    ax_map.set_xlim(xlim)
    ax_map.set_ylim(ylim)
    ax_map.set_aspect("equal", adjustable="box")
    ax_map.set_xlabel("东西向相对距离（km，以北大东门为原点）", fontsize=10, color=muted)
    ax_map.set_ylabel("南北向相对距离（km，以北大东门为原点）", fontsize=10, color=muted)
    ax_map.tick_params(colors=muted, labelsize=9)
    for sp in ax_map.spines.values():
        sp.set_color("#334155")

    leg_handles = [
        mpatches.Patch(facecolor="#10b981", edgecolor="#10b981", alpha=0.65, label=f"15分钟内 ({primary_solver.bands[15].area_km2:.1f} km²)"),
        mpatches.Patch(facecolor="#06b6d4", edgecolor="#06b6d4", alpha=0.55, label=f"30分钟内 ({primary_solver.bands[30].area_km2:.1f} km²)  蓝牌=30分内店"),
        mpatches.Patch(facecolor="#f59e0b", edgecolor="#f59e0b", alpha=0.45, label=f"45分钟内 ({primary_solver.bands[45].area_km2:.1f} km²)  橙牌=30-60分店"),
        mpatches.Patch(facecolor="#f43f5e", edgecolor="#f43f5e", alpha=0.38, label=f"60分钟内 ({primary_solver.bands[60].area_km2:.1f} km²)  ★=点评必吃榜"),
    ]
    leg = ax_map.legend(handles=leg_handles, loc="lower left", frameon=True, facecolor="#0f172a", edgecolor="#334155", labelcolor=text_light, fontsize=9.0, title="等车程面与必吃餐厅图例", title_fontsize=9.5)
    leg.get_title().set_color("#ffffff")

    # ---- TOP RIGHT: MODE COMPARISON BAR CHART ----
    ax_bar.set_facecolor(panel_dark)
    sc_list = list(scenarios.values())
    labels = [s["short_label"] for s in sc_list]
    a30 = [s["area_30"] for s in sc_list]
    a60 = [s["area_60"] for s in sc_list]
    y_pos = np.arange(len(labels))
    ax_bar.barh(y_pos + 0.18, a60, height=0.34, color="#f43f5e", alpha=0.82, label="60分钟面积 (km²)")
    ax_bar.barh(y_pos - 0.18, a30, height=0.34, color="#06b6d4", alpha=0.92, label="30分钟面积 (km²)")
    max_x = max(a60) * 1.22 if a60 else 100
    for i, (v30, v60) in enumerate(zip(a30, a60)):
        ax_bar.text(v60 + max_x * 0.015, i + 0.18, f"{v60:.1f}", va="center", fontsize=8.3, color="#fda4af", fontweight="bold")
        ax_bar.text(v30 + max_x * 0.015, i - 0.18, f"{v30:.1f}", va="center", fontsize=8.3, color="#67e8f9", fontweight="bold")
    ax_bar.set_yticks(y_pos)
    ax_bar.set_yticklabels(labels, fontsize=9.0, color=text_light)
    ax_bar.invert_yaxis()
    ax_bar.set_xlim(0, max_x)
    ax_bar.set_title("不同出行方式等车程面面积对比（km²）", fontsize=11.0, fontweight="bold", color=text_light, pad=6)
    ax_bar.tick_params(axis="x", colors=muted, labelsize=8.2)
    ax_bar.grid(axis="x", color="#1e293b", linewidth=0.6)
    for sp in ax_bar.spines.values():
        sp.set_color("#334155")
    ax_bar.legend(loc="lower right", frameon=True, facecolor="#0b1120", edgecolor="#334155", labelcolor=text_light, fontsize=8.2)

    # ---- BOTTOM RIGHT: DIRECT REAL RESTAURANT LIST (WHAT TO EAT TONIGHT!) ----
    ax_tbl.set_facecolor(panel_dark)
    ax_tbl.set_xticks([])
    ax_tbl.set_yticks([])
    for sp in ax_tbl.spines.values():
        sp.set_color("#334155")

    ax_tbl.text(0.025, 0.955, "今晚直接去吃什么？（2025/2026 点评必吃榜 & 人气好店）", fontsize=11.3, fontweight="bold", color="#fde68a", transform=ax_tbl.transAxes)

    pick30_ids = [
        "boots_darongcheng", "guimanlong_darongcheng", "laicai_darongcheng",
        "shuipingyouxian_lsf", "yujian_ajiacun", "qiantang_huayuan",
        "haoye_yangxiezi", "beipinglou_mdy", "hantenggeli_xinjiang", "manhengji_pinganli",
    ]
    pick60_ids = [
        "bazhou_jinsite", "liqiaoshun_beiwali", "ciqi_shuanrou",
        "sijiminfu_xidan", "jubaoyuan_niujie", "liuji_zhizi",
        "nanmen_dongdan", "zixiamen_wj", "huda_guijie", "xinjingxi_slt",
        "xianluotai_lmq", "xianglintianxia_cbd",
    ]
    by_id = {r["id"]: r for r in restaurant_results}

    y_cur = 0.895
    ax_tbl.text(0.025, y_cur, "● 半小时内速达（≤30 分钟，中关村大融城新店 + 海淀/西城必吃榜）", fontsize=9.2, fontweight="bold", color="#67e8f9", transform=ax_tbl.transAxes)
    y_cur -= 0.043
    for rid in pick30_ids:
        r = by_id.get(rid)
        if not r:
            continue
        nm = r["name"].split("（")[0][:12]
        dish = r["must_order"].split("、")[0] + "、" + (r["must_order"].split("、")[1] if "、" in r["must_order"] else "")
        if len(dish) > 18:
            dish = dish[:17] + "…"
        star = "★" if ("必吃榜" in r["badge"] or "米其林" in r["badge"]) else "•"
        ax_tbl.text(0.03, y_cur, f"{r['minutes']:3.0f}分", fontsize=8.4, fontweight="bold", color="#67e8f9", transform=ax_tbl.transAxes)
        ax_tbl.text(0.115, y_cur, f"{star}{nm}", fontsize=8.5, fontweight="bold", color=text_light, transform=ax_tbl.transAxes)
        ax_tbl.text(0.47, y_cur, f"¥{r['avg_price']:<3d}", fontsize=8.3, fontweight="bold", color="#6ee7b7", transform=ax_tbl.transAxes)
        ax_tbl.text(0.57, y_cur, dish, fontsize=7.9, color=muted, transform=ax_tbl.transAxes)
        y_cur -= 0.038

    y_cur -= 0.015
    ax_tbl.text(0.025, y_cur, "◆ 一小时内重磅必吃（30 - 60 分钟，值得专门跑一趟）", fontsize=9.2, fontweight="bold", color="#fcd34d", transform=ax_tbl.transAxes)
    y_cur -= 0.043
    for rid in pick60_ids:
        if y_cur < 0.025:
            break
        r = by_id.get(rid)
        if not r:
            continue
        nm = r["name"].split("（")[0][:12]
        dish = r["must_order"].split("、")[0] + "、" + (r["must_order"].split("、")[1] if "、" in r["must_order"] else "")
        if len(dish) > 18:
            dish = dish[:17] + "…"
        star = "★" if ("必吃榜" in r["badge"] or "米其林" in r["badge"]) else "•"
        ax_tbl.text(0.03, y_cur, f"{r['minutes']:3.0f}分", fontsize=8.4, fontweight="bold", color="#fcd34d", transform=ax_tbl.transAxes)
        ax_tbl.text(0.115, y_cur, f"{star}{nm}", fontsize=8.5, fontweight="bold", color=text_light, transform=ax_tbl.transAxes)
        ax_tbl.text(0.47, y_cur, f"¥{r['avg_price']:<3d}", fontsize=8.3, fontweight="bold", color="#6ee7b7", transform=ax_tbl.transAxes)
        ax_tbl.text(0.57, y_cur, dish, fontsize=7.9, color=muted, transform=ax_tbl.transAxes)
        y_cur -= 0.037

    output_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(output_path, dpi=180, facecolor=bg_dark)
    plt.close(fig)
    return output_path
