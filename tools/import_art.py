#!/usr/bin/env python3
"""Turn raw generated paintings into the page's art files.

Usage: python3 tools/import_art.py incoming/

Expects incoming/<city-slug>/<scene>-<day|night>.<png|jpg|jpeg|webp>.
Center-crops each image to 7:3 and resizes it to 3500x1500 (or smaller if the
source is smaller, keeping 7:3). It writes art/<city-slug>/<scene>-<day|night>.webp
and warns when images for one city have different sizes, which usually means
the composition won't line up across panels.
"""
import sys
from pathlib import Path

from PIL import Image

SCENES = {"sunny", "partly-cloudy", "cloudy", "fog", "rain", "sleet", "snow", "storm", "hail"}
TARGET_W, TARGET_H = 3500, 1500
ROOT = Path(__file__).resolve().parent.parent


def crop_7_3(img):
    w, h = img.size
    if w / h > 7 / 3:  # too wide: trim the sides
        nw = round(h * 7 / 3)
        left = (w - nw) // 2
        return img.crop((left, 0, left + nw, h))
    nh = round(w * 3 / 7)  # too tall: keep the bottom (the skyline), trim the sky top
    return img.crop((0, h - nh, w, h))


def main(src):
    src = Path(src)
    ok = 0
    for city in sorted(p for p in src.iterdir() if p.is_dir()):
        sizes = {}
        for f in sorted(city.iterdir()):
            if f.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"}:
                continue
            scene, _, tod = f.stem.rpartition("-")
            if scene not in SCENES or tod not in {"day", "night"}:
                print(f"skip {f}: name must be <scene>-<day|night>")
                continue
            img = Image.open(f).convert("RGB")
            sizes[f.name] = img.size
            img = crop_7_3(img)
            w = min(TARGET_W, img.width)
            img = img.resize((w, round(w * 3 / 7)), Image.LANCZOS)
            out = ROOT / "art" / city.name / f"{scene}-{tod}.webp"
            out.parent.mkdir(parents=True, exist_ok=True)
            img.save(out, "WEBP", quality=82, method=6)
            print(f"wrote {out.relative_to(ROOT)} {img.size} {out.stat().st_size // 1024} KB")
            ok += 1
        if len(set(sizes.values())) > 1:
            print(f"WARNING {city.name}: source sizes differ {sizes}; slices may not line up")
    print(f"{ok} image(s) imported")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else ROOT / "incoming")
