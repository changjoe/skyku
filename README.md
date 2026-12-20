# Weather Panorama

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

URL options: `?view=today|week&mode=skyline|landscape&units=F|C`. The page also
remembers your choices.

## Art hand-off (for Fizz)

- `art/<slug>/<scene>-<day|night>.webp`, e.g. `art/oakland/rain-night.webp`
- scenes: sunny, partly-cloudy, cloudy, fog, rain, sleet, snow, storm, hail
- 3500x1500, with the same composition for every scene of a place. The week
  view shows slice i (500px each) of the matching scene, so the skyline has to
  line up exactly.
- Spread the weather across the whole width, so every 500px slice reads as that
  weather (for example, a sun glow or sun in each slice region).
- Keep the important skyline content in the lower ~60%, because the forecast
  cards sit near the top.
- Register new places in `art/places.json` with
  `{slug, name, type: skyline|landscape, lat, lon}`.
- Any file that's missing falls back to a drawn placeholder automatically.

Only today's panel uses `-night` art, after sunset.
