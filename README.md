# Skyku

A 7-day weather page. The seven day panels sit side by side, with today on the
left, and together form one continuous painted scene. Each panel's slice shows
that day's weather.

## Run it

```sh
cd REPOS/weather-web-app
python3 -m http.server 8765
# open http://localhost:8765
```

There is no build step and no API key. Weather data comes from Open-Meteo, and
hail alerts come from the US National Weather Service.

URL options: `?view=haiku|today|week&units=F|C` (add `&date=YYYY-MM-DD` to preview
holiday haiku, or `&scene=snow` / `&scene=storm-night` to preview any weather). The page
remembers your tab, units and location; first-time visitors start on Haiku.
The globe button starts a trip around the painted places, with a new city every
30 seconds to 5 minutes, and arrows to skip ahead or go back. Stopping it, or reloading, returns to your own location.
Until you pick a unit, it uses °F in the US and the few other places that do, and
°C everywhere else. New cities need no setting for this.

## Art hand-off (for Fizz)

- `art/<slug>/<scene>-<day|night>.webp`, e.g. `art/oakland/rain-night.webp`
- Run `python3 tools/import_art.py incoming/` and commit `art/places.json`
  with the WebPs. Each import increments `artVersion` once per updated
  registered place. For manual replacements, increment it yourself.
- scenes: sunny, partly-cloudy, cloudy, fog, rain, sleet, snow, storm, hail
- 3500x1500, with the same composition for every scene of a place. The week
  view shows slice i (500px each) of the matching scene, so the skyline has to
  line up exactly.
- Spread the weather across the whole width, so every 500px slice reads as that
  weather (for example, a sun glow or sun in each slice region).
- Keep the important skyline content in the lower ~60%, because the forecast
  cards sit near the top.
- Geotag every painted place in `art/places.json`:
  `{slug, name, type: skyline|landscape, lat, lon}`, where lat/lon is the spot
  the painting depicts (e.g. Mt. Diablo summit 37.8816, -121.9142).
  `python3 tools/import_art.py --register ...` does this for you.
- Give each place a `country` (two-letter code) and `near`, so its haiku fit.
  See "Haiku metadata" below.
- The page only uses places listed there and picks the one nearest the user,
  whether skyline or landscape. If one scene is missing for a place, the page uses the closest
  available painting of that place (day version, then cloudy, then sunny).

In the week view, only today's panel uses `-night` art, after sunset. The Today
view shows now and then every 2 hours (7 panels, with wind and UV), and each
panel uses `-night` art for its own hour when it's dark.

## Haiku metadata

- A place in `art/places.json` has `country` and `near`, a list of any of
  `sea`, `river` (also lakes and ponds), `bridge`, `hills` and `mountains`.
- A haiku in `haiku.json` is three lines. If it mentions one of those features,
  write it as `{ "lines": [...], "needs": ["sea"] }`. It only shows in places
  whose `near` has everything it needs.
- `holidays` in `haiku.json` says where each holiday shows: `only` or `except`
  a list of countries, or everywhere if empty. The dates are in `HOLIDAYS` in
  `app.js`.
- `places` in `haiku.json` holds each place's special settings, all optional:
  - `languages`: also show the shared haiku in these languages, from `languages`
    in the same file (`ja` or `zh-Hant`). For a new Japanese city,
    `"sapporo": { "chance": 0.5, "languages": ["ja"] }` is enough.
  - `haiku`: haiku written for this place. They always fit, so they need no tags.
  - `chance`: how often to show those instead of the general ones. 0.5 is half
    of page loads; without it, always.
- Run `python3 tools/check_haiku.py` after changing either file. It finds
  missing or misspelled tags and scenes left without a haiku.

## Hourly iPhone wallpapers

`.github/workflows/wallpapers.yml` runs every hour (and whenever the art,
haiku or renderer change). It serves the site, renders the Haiku page as a
1179x2556 wallpaper for every place in `art/places.json` with
`tools/render_wallpapers.mjs`, and uploads them to the `wallpapers` release:

    https://github.com/changjoe/skyku/releases/download/wallpapers/<slug>.jpg

An iPhone Shortcuts automation can fetch that link and set it as the wallpaper
(Get Contents of URL → Set Wallpaper Photo). GitHub pauses scheduled workflows
in a repo with no commits for 60 days; re-enable it on the Actions tab.
