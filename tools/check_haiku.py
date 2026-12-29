#!/usr/bin/env python3
"""Check the metadata that matches haiku to places (see README, "Haiku metadata")."""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# Words that suggest a haiku needs a tag.
WORDS = {
    "sea": r"bays?|harbou?rs?|ferry|ferries|foghorns?|ships?|\w*boats?|seas?|oceans?|gulls?|lighthouses?|shores?|beach|islands?|salt",
    "river": r"rivers?|creeks?|ponds?|lakes?",
    "bridge": r"bridges?",
    "hills": r"hills?|hilltops?|hillsides?",
    "mountains": r"mountains?",
}
haiku = json.loads((ROOT / "haiku.json").read_text())
places = json.loads((ROOT / "art" / "places.json").read_text())
holidays, seasonal, own = haiku.pop("holidays"), haiku.pop("seasonal"), haiku.pop("places")
languages = haiku.pop("languages")
# The same hints for Japanese and Chinese.
CJK = {"sea": "[海港船]", "river": "[川河湖池]", "bridge": "[橋桥]", "hills": "[丘山]"}
SCENES = set(haiku)
problems = []


def needs(h):
    return h.get("needs", []) if isinstance(h, dict) else []


def check(where, h):
    lines = h["lines"] if isinstance(h, dict) else h
    text = " / ".join(lines)
    if len(lines) != 3:
        problems.append(f"{where}: not three lines: {text}")
    for tag in needs(h):
        if tag not in WORDS:
            problems.append(f"{where}: unknown tag {tag!r}: {text}")
    for tag, words in WORDS.items():
        if re.search(rf"\b({words})\b", text, re.I) and tag not in needs(h):
            problems.append(f"{where}: may need {tag!r}: {text}")
    for tag, chars in CJK.items():
        if re.search(chars, text) and tag not in needs(h):
            problems.append(f"{where}: may need {tag!r}: {text}")


for scene, times in haiku.items():
    for time, options in times.items():
        for h in options:
            check(f"{scene} {time}", h)
        for p in places:
            if not any(set(needs(h)) <= set(p.get("near", [])) for h in options):
                problems.append(f"{p['slug']}: no haiku fits {scene} {time}")
for key, scenes in seasonal.items():
    if key not in holidays:
        problems.append(f"{key}: missing from holidays")
    for scene, options in scenes.items():
        for h in options:
            check(f"{key} {scene}", h)
for key, rule in holidays.items():
    if key not in seasonal:
        problems.append(f"holidays: {key!r} has no haiku in seasonal")
    if set(rule) - {"only", "except"}:
        problems.append(f"holidays: {key!r} can only have only or except")
for p in places:
    if not re.fullmatch("[A-Z]{2}", p.get("country", "")):
        problems.append(f"{p['slug']}: needs a two-letter country")
    if "near" not in p:
        problems.append(f"{p['slug']}: needs near")
    for tag in set(p.get("near", [])) - set(WORDS):
        problems.append(f"{p['slug']}: unknown near {tag!r}")
for lang, scenes in languages.items():
    for scene, options in scenes.items():
        if scene not in SCENES:
            problems.append(f"{lang}: unknown scene {scene!r}")
        for h in options if isinstance(options, list) else sum(options.values(), []):
            check(f"{lang} {scene}", h)
for slug, settings in own.items():
    if set(settings) - {"chance", "languages", "haiku"}:
        problems.append(f"places: {slug!r} can only have chance, languages and haiku")
    for lang in set(settings.get("languages", [])) - set(languages):
        problems.append(f"places: {slug!r} uses unknown language {lang!r}")
    for scene in set(settings.get("haiku", {})) - SCENES:
        problems.append(f"places: {slug!r} has unknown scene {scene!r}")
for slug in set(own) - {p["slug"] for p in places}:
    problems.append(f"places: {slug!r} is not in art/places.json")

print("\n".join(problems) or f"OK: {len(places)} places, {len(holidays)} holidays")
sys.exit(bool(problems))
