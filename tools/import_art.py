#!/usr/bin/env python3
"""Turn raw generated paintings into the page's art files.

Usage:
  python3 tools/import_art.py [incoming/]
  python3 tools/import_art.py --register mt-diablo --name "Mt. Diablo" \
      --type landscape --lat 37.8816 --lon -121.9142 --country US --near hills mountains

Only places listed in art/places.json are shown, and the page picks the one
nearest the user, so register each new painted place with the coordinates of
the spot the painting depicts.

Expects incoming/<city-slug>/<scene>-<day|night>.<png|jpg|jpeg|webp>.
Center-crops each image to 7:3 and resizes it to 3500x1500 (or smaller if the
source is smaller, keeping 7:3). It writes art/<city-slug>/<scene>-<day|night>.webp
and warns when images for one city have different sizes, which usually means
the composition won't line up across panels.
"""
import argparse
import json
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
    updated = set()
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
            updated.add(city.name)
            ok += 1
        if len(set(sizes.values())) > 1:
            print(f"WARNING {city.name}: source sizes differ {sizes}; slices may not line up")
    path = ROOT / "art" / "places.json"
    if updated and path.exists():
        places = json.loads(path.read_text())
        for place in places:
            if place["slug"] in updated:
                place["artVersion"] = place.get("artVersion", 1) + 1
        path.write_text(json.dumps(places, indent=2) + "\n")
    print(f"{ok} image(s) imported")


def register(slug, name, type_, lat, lon, country=None, near=None):
    path = ROOT / "art" / "places.json"
    places = json.loads(path.read_text()) if path.exists() else []
    existing = next((p for p in places if p["slug"] == slug), {"artVersion": 1})
    places = [p for p in places if p["slug"] != slug]
    extra = {k: v for k, v in (("country", country), ("near", near)) if v is not None}
    place = {**existing, "slug": slug, "name": name, "type": type_, "lat": lat, "lon": lon, **extra}
    places.append(place)
    path.write_text(json.dumps(places, indent=2) + "\n")
    for field in ("country", "near"):
        if field not in place:
            print(f"NOTE: {slug} has no {field}; pass --{field} so its haiku fit the place")
    print(f"registered {slug} at {lat},{lon} ({type_})")


def check_registered():
    path = ROOT / "art" / "places.json"
    known = {p["slug"] for p in json.loads(path.read_text())} if path.exists() else set()
    for d in sorted((ROOT / "art").iterdir()):
        if d.is_dir() and d.name not in known:
            print(f"NOTE: art/{d.name} is not in art/places.json, so the page won't use it yet")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("src", nargs="?", default=str(ROOT / "incoming"))
    ap.add_argument("--register", metavar="SLUG")
    ap.add_argument("--name")
    ap.add_argument("--type", choices=["skyline", "landscape"])
    ap.add_argument("--lat", type=float)
    ap.add_argument("--lon", type=float)
    ap.add_argument("--country", help="two-letter code, e.g. US; US holiday haiku only show in the US")
    ap.add_argument("--near", nargs="*", choices=["sea", "river", "bridge", "hills", "mountains"],
                    help="what the haiku may mention; river includes lakes, and no value means none of them")
    a = ap.parse_args()
    if a.register:
        if None in (a.name, a.type, a.lat, a.lon):
            sys.exit("--register needs --name, --type, --lat and --lon")
        register(a.register, a.name, a.type, a.lat, a.lon, a.country, a.near)
    else:
        main(a.src)
    check_registered()
