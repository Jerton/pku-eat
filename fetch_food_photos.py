"""Fetch remaining 10 dish photos from Wikimedia Commons (strict dish-only filter)."""

from __future__ import annotations

import io
import time
from pathlib import Path
from typing import Dict, List, Tuple

import requests
from PIL import Image, ImageDraw, ImageOps

PROJECT_DIR = Path(__file__).resolve().parent
IMAGES_DIR = PROJECT_DIR / "images"
SCRATCH_SHEET = Path("/Users/jerton/.gemini/antigravity/brain/a5aabad6-3eea-47c3-9756-e9c73b14e649/scratch/food_photos_sheet2.png")

HEADERS = {
    "User-Agent": "BeijingTransitFoodGuide/1.0 (https://github.com/Jerton/pku-eat; educational)",
}

REMAINING_QUERIES: Dict[str, List[str]] = {
    "shuanrou": ["Shuan yangrou", "Hot pot mutton", "Mongolian hot pot", "Chinese hot pot"],
    "yangxiezi": ["Braised lamb stew Chinese", "Lamb soup pot Chinese", "Mutton soup"],
    "zhizi_bbq": ["Grilled lamb iron plate", "Teppanyaki beef grill", "Mongolian barbecue grill"],
    "guizhou": ["Chinese spicy fish pot", "Suancai yu", "Grilled fish spicy China"],
    "sichuan": ["Chongqing hot pot", "Mapo tofu", "Sichuan food spicy"],
    "hubei_soup": ["Lotus root soup", "Pork rib soup Chinese", "Chinese soup bowl"],
    "korean_bbq": ["Samgyeopsal", "Bulgogi grill", "Galbi Korean BBQ"],
    "western_bistro": ["Ribeye steak dinner", "Grilled steak pasta", "Beef steak plate"],
    "tibetan": ["Yak meat Tibetan", "Tibetan momo", "Tibetan butter tea"],
    "ningbo_seafood": ["Braised shrimp Chinese", "Steamed fish Chinese dish", "Chinese stir fry shrimp"],
}

BAD_WORDS = (
    "restaurant", "shop", "store", "facade", "exterior", "street", "building",
    "sign", "logo", "map", "flag", "diagram", "icon", "menu", "station", "entrance",
    "market", "supermarket", "cartoon", "drawing", "poster",
)


def search_commons(query: str) -> List[Tuple[str, str, int, int]]:
    params = {
        "action": "query",
        "format": "json",
        "generator": "search",
        "gsrnamespace": "6",
        "gsrsearch": query,
        "gsrlimit": "12",
        "prop": "imageinfo",
        "iiprop": "url|size|mime",
        "iiurlwidth": "800",
    }
    resp = requests.get("https://commons.wikimedia.org/w/api.php", params=params, headers=HEADERS, timeout=20)
    resp.raise_for_status()
    pages = resp.json().get("query", {}).get("pages", {})
    out = []
    for p in pages.values():
        infos = p.get("imageinfo") or []
        if not infos:
            continue
        info = infos[0]
        if info.get("mime", "") not in ("image/jpeg", "image/png", "image/webp"):
            continue
        w, h = int(info.get("width", 0)), int(info.get("height", 0))
        if w < 500 or h < 350 or (w / max(1, h) < 0.9) or (w / max(1, h) > 2.2):
            continue
        title = p.get("title", "")
        if any(b in title.lower() for b in BAD_WORDS):
            continue
        url = info.get("thumburl") or info.get("url")
        if url:
            out.append((title, url, w, h))
    out.sort(key=lambda x: abs((x[2] / x[3]) - 1.45))
    return out


def main() -> None:
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    used = set()
    got = []
    for slot, qs in REMAINING_QUERIES.items():
        dest = IMAGES_DIR / f"{slot}.jpg"
        if dest.exists() and dest.stat().st_size > 8000:
            got.append(slot)
            continue
        saved = False
        for q in qs:
            try:
                for title, url, w, h in search_commons(q):
                    if title in used:
                        continue
                    r = requests.get(url, headers=HEADERS, timeout=25)
                    r.raise_for_status()
                    img = Image.open(io.BytesIO(r.content)).convert("RGB")
                    cropped = ImageOps.fit(img, (640, 380), method=Image.Resampling.LANCZOS)
                    cropped.save(dest, format="JPEG", quality=82, optimize=True)
                    used.add(title)
                    got.append(slot)
                    print(f"[ok] {slot:16s} <- {title[:55]} ({dest.stat().st_size // 1024} KB)")
                    saved = True
                    time.sleep(0.3)
                    break
                if saved:
                    break
            except Exception as exc:  # noqa: BLE001
                print(f"[warn] {slot} ({q}): {exc}")
                time.sleep(0.4)
        if not saved:
            print(f"[MISS] {slot}")

    # Render contact sheet of ALL 24 images
    all_imgs = sorted(p.stem for p in IMAGES_DIR.glob("*.jpg"))
    cols = 4
    rows = (len(all_imgs) + cols - 1) // cols
    cw, ch = 320, 205
    sheet = Image.new("RGB", (cols * cw, rows * ch), (20, 20, 19))
    draw = ImageDraw.Draw(sheet)
    for idx, slot in enumerate(all_imgs):
        r, c = divmod(idx, cols)
        im = Image.open(IMAGES_DIR / f"{slot}.jpg").resize((cw - 8, 174), Image.Resampling.LANCZOS)
        sheet.paste(im, (c * cw + 4, r * ch + 4))
        draw.rectangle([c * cw + 4, r * ch + 178, (c + 1) * cw - 4, (r + 1) * ch - 2], fill=(32, 32, 30))
        draw.text((c * cw + 10, r * ch + 182), slot, fill=(245, 244, 239))
    sheet.save(SCRATCH_SHEET, format="PNG")
    print(f"Total images ready: {len(all_imgs)}/24 -> {SCRATCH_SHEET}")


if __name__ == "__main__":
    main()
