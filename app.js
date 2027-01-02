/* Skyku: 7-day forecast over one continuous painted scene. */
(() => {
  'use strict';

  const DEFAULT_LOC = { name: 'San Francisco, CA', lat: 37.7749, lon: -122.4194 };
  const REFRESH_MS = 15 * 60 * 1000;
  const ART_W = 3500, ART_H = 1500; // art contract: 7 slices of 500px

  const BLEND = 0.25; // week view: each seam cross-fades over 2 x 25% of a panel width

  // Fallback if art/places.json can't be fetched (e.g. opened via file://).
  // Only places with real paintings belong in places.json.
  const FALLBACK_PLACES = [
    { slug: 'san-francisco', name: 'San Francisco', type: 'skyline', lat: 37.8080, lon: -122.4177, country: 'US', near: ['sea', 'river', 'bridge', 'hills'] },
  ];

  const SCENES = {
    // kanji / nightKanji: the brush character shown in Today's ink circle and seal.
    'sunny':         { label: 'Sunny',          night: 'Clear',          icon: '☀️', nightIcon: '🌙', kanji: '晴', nightKanji: '月' },
    'partly-cloudy': { label: 'Partly cloudy',  night: 'Partly cloudy',  icon: '⛅', nightIcon: '☁️', kanji: '雲', nightKanji: '朧' },
    'cloudy':        { label: 'Cloudy',         night: 'Cloudy',         icon: '☁️', nightIcon: '☁️', kanji: '曇', nightKanji: '曇' },
    'fog':           { label: 'Foggy',          night: 'Foggy',          icon: '🌫️', nightIcon: '🌫️', kanji: '霧', nightKanji: '霧' },
    'rain':          { label: 'Rain',           night: 'Rain',          icon: '🌧️', nightIcon: '🌧️', kanji: '雨', nightKanji: '雨' },
    'sleet':         { label: 'Sleet',          night: 'Sleet',    icon: '🌨️', nightIcon: '🌨️', kanji: '霙', nightKanji: '霙' },
    'snow':          { label: 'Snow',           night: 'Snow',          icon: '❄️', nightIcon: '❄️', kanji: '雪', nightKanji: '雪' },
    'storm':         { label: 'Thunderstorms',  night: 'Thunderstorms',  icon: '⛈️', nightIcon: '⛈️', kanji: '雷', nightKanji: '雷' },
    'hail':          { label: 'Hail',           night: 'Hail',           icon: '🧊', nightIcon: '🧊', kanji: '雹', nightKanji: '雹' },
  };

  // WMO weather code -> scene (see RESEARCH/WEATHER_API_AND_SCENE_MAPPING.md)
  function sceneFor(code) {
    if (code <= 1) return 'sunny';
    if (code === 2) return 'partly-cloudy';
    if (code === 3) return 'cloudy';
    if (code === 45 || code === 48) return 'fog';
    if ([56, 57, 66, 67].includes(code)) return 'sleet';
    if ((code >= 51 && code <= 65) || (code >= 80 && code <= 82)) return 'rain';
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
    if (code === 96 || code === 99) return 'hail';
    if (code >= 95) return 'storm';
    return 'cloudy';
  }

  // ---------- state ----------
  const saved = JSON.parse(localStorage.getItem('wp-prefs') || '{}');
  // Before v3 the page saved °F for everyone, chosen or not, so forget it.
  if (!(saved.v >= 3) && saved.units === 'F') delete saved.units;
  // URL overrides, e.g. ?view=today&units=C
  const qs = new URLSearchParams(location.search);
  for (const k of ['view', 'units']) if (qs.get(k)) saved[k] = qs.get(k);
  // Preview any weather: ?scene=snow, ?scene=storm-night, ... (never saved)
  const previewMatch = /^(.+?)(?:-(day|night))?$/.exec(qs.get('scene') || '');
  const preview = previewMatch && SCENES[previewMatch[1]]
    ? { scene: previewMatch[1], night: previewMatch[2] === 'night' } : null;
  const state = {
    units: saved.units || null, // null until the visitor picks one: see units()
    // Reopens on the last tab used; first-time visitors start on Haiku.
    view: ['haiku', 'today', 'week'].includes(saved.view) ? saved.view : 'haiku',
    loc: saved.loc || null,
    places: FALLBACK_PLACES,
    data: null,
    hailDays: new Set(),
    haiku: null,
  };
  // Around the world: visits the painted places in random order. Only the visitor's
  // own location is saved, and they return to it when the trip stops.
  const tour = {
    on: false, home: null, queue: [], stops: [], at: -1, shown: null, timer: 0, trip: 0, cache: new Map(),
    every: saved.every >= 30 && saved.every <= 300 ? Math.round(saved.every / 30) * 30 : 60, // seconds
  };
  const savePrefs = () => localStorage.setItem('wp-prefs',
    JSON.stringify({ v: 3, units: state.units, view: state.view, loc: tour.on ? tour.home.loc : state.loc, every: tour.every }));

  const $ = (s) => document.querySelector(s);
  const stage = $('#stage');

  function setStatus(msg, retry) {
    const el = $('#status');
    el.hidden = !msg;
    el.textContent = msg || '';
    if (retry) {
      const b = document.createElement('button');
      b.textContent = 'Try again';
      b.onclick = () => { setStatus('Fetching the forecast…'); refresh(); };
      el.append(' ', b);
    }
  }

  // ---------- helpers ----------
  // °F where people use it, °C everywhere else, going by the forecast's time zone
  // (more reliable near a border than the nearest painting's country).
  const FAHRENHEIT = new RegExp('^(' + [
    // United States and its territories
    'America/(New_York|Detroit|Chicago|Denver|Boise|Phoenix|Los_Angeles|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak'
      + '|Menominee|Indiana/.+|Indianapolis|Kentucky/.+|Louisville|North_Dakota/.+|Puerto_Rico|St_Thomas)',
    'Pacific/(Honolulu|Guam|Saipan|Pago_Pago)',
    // Bahamas, Cayman Islands, Liberia, Palau, Micronesia, Marshall Islands
    'America/(Nassau|Cayman)', 'Africa/Monrovia', 'Pacific/(Palau|Chuuk|Pohnpei|Kosrae|Majuro|Kwajalein)',
  ].join('|') + ')$');
  // The visitor's own pick wins; otherwise the local default for the place shown.
  const units = () => state.units || (state.data && (FAHRENHEIT.test(state.data.timezone) ? 'F' : 'C'));
  const temp = (c) => Math.round(units() === 'F' ? c * 9 / 5 + 32 : c) + '°';
  // Open-Meteo gives km/h; show mph with °F and km/h with °C.
  const wind = (kmh, deg) => {
    const v = Math.round(units() === 'F' ? kmh / 1.609 : kmh);
    const dir = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((deg % 360) + 360) % 360 / 45) % 8];
    return `${v} ${units() === 'F' ? 'mph' : 'km/h'} ${dir}`;
  };
  const uv = (i) => {
    const n = Math.max(0, Math.round(i ?? 0));
    const level = n <= 2 ? 'Low' : n <= 5 ? 'Moderate' : n <= 7 ? 'High' : n <= 10 ? 'Very high' : 'Extreme';
    return `UV ${n} ${level}`;
  };
  const HOUR_STEP = 2; // Today view: each panel after "Now" is 2 hours later

  function miles(a, b) {
    const R = 3958.8, rad = (d) => d * Math.PI / 180;
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // Nearest painted place, skyline or landscape.
  function pickPlace() {
    let best = null, bestD = Infinity;
    for (const p of state.places) {
      const d = miles(state.loc, p);
      if (d < bestD) { best = p; bestD = d; }
    }
    return best && { place: best, dist: bestD };
  }

  // "Now", then "2 PM", "4 PM"…; the date line shows the weekday once the hours roll past midnight.
  function hourLabel(iso, i, nowIso) {
    const d = new Date(iso + ':00Z'); // local wall-clock time from Open-Meteo, formatted as UTC
    const name = i === 0 ? 'Now' : d.toLocaleTimeString('en-US', { hour: 'numeric', timeZone: 'UTC' });
    const date = iso.slice(0, 10) === nowIso.slice(0, 10) ? 'Today'
      : d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    return { name, date };
  }

  function dayLabel(iso, i) {
    const d = new Date(iso + 'T12:00:00Z');
    const name = i === 0 ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    const date = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    return { name, date };
  }

  // ---------- art ----------
  const artCache = new Map();

  function loadImage(url) {
    if (!artCache.has(url)) {
      artCache.set(url, new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(url);
        img.onerror = () => resolve(null);
        img.src = url;
      }));
    }
    return artCache.get(url);
  }

  // Sky fill for the space above the painting on screens taller than 7:3:
  // a left-to-right gradient of the painting's top band, so only sky colours
  // (never stretched mountains or buildings) show above the art.
  // from, to: the part of the width with open sky, as fractions (skyFrom and skyTo
  // in places.json), for paintings with something like a tree in a top corner.
  const skyCache = new Map();
  function skyFill(url, from = 0, to = 1) {
    if (!skyCache.has(url)) {
      skyCache.set(url, (async () => {
        try {
          const im = await new Promise((resolve, reject) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = reject;
            i.src = url;
          });
          const W = 12, H = 14; // rows 0-1 of a 12x14 thumbnail = the top ~14% of the art
          const c = document.createElement('canvas');
          c.width = W; c.height = H;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(im, 0, 0, W, H);
          const d = ctx.getImageData(0, 0, W, 2).data;
          const first = Math.ceil(from * W), last = Math.floor(to * W) - 1;
          const px = (col, x = Math.min(last, Math.max(first, col))) => [0, 1, 2].map((k) => (d[x * 4 + k] + d[(W + x) * 4 + k]) / 2);
          const stops = [];
          for (let x = 0; x < W; x++) {
            // soften with the neighbours so rain streaks or a cloud don't band
            const a = px(Math.max(0, x - 1)), b = px(x), e = px(Math.min(W - 1, x + 1));
            const rgb = [0, 1, 2].map((k) => Math.round((a[k] + 2 * b[k] + e[k]) / 4));
            stops.push(`rgb(${rgb.join(',')}) ${(((x + 0.5) / W) * 100).toFixed(1)}%`);
          }
          return `linear-gradient(to right, ${stops.join(', ')})`;
        } catch { return null; }
      })());
    }
    return skyCache.get(url);
  }

  // Phones (and portrait touch screens): show the art at full height with no
  // sky fill, and let people swipe across the panorama instead.
  const MOBILE = window.matchMedia('(max-width: 700px), (pointer: coarse) and (orientation: portrait)');
  let swipe = 0.5; // single-view scroll position across the panorama, 0..1
  MOBILE.addEventListener('change', () => render()); // e.g. rotating a tablet

  // Use the exact painting if it exists; otherwise the closest painting of the same place.
  async function artUrl(place, scene, night) {
    const tod = night ? 'night' : 'day';
    const tries = [`${scene}-${tod}`, `${scene}-day`, `cloudy-${tod}`, 'cloudy-day', 'sunny-day'];
    for (const t of tries) {
      const url = await loadImage(`art/${place.slug}/${t}.webp?v=${place.artVersion ?? 1}`);
      if (url) return url;
    }
    return null;
  }

  // ---------- data ----------
  async function loadPlaces() {
    try {
      const res = await fetch('art/places.json', { cache: 'no-cache' });
      if (res.ok) state.places = await res.json();
    } catch { /* keep fallback list */ }
  }

  async function loadHaiku() {
    try {
      const res = await fetch('haiku.json', { cache: 'no-cache' });
      if (res.ok) state.haiku = await res.json();
    } catch { /* haiku are optional */ }
  }

  // ---------- holiday haiku ----------
  // Each holiday's haiku (haiku.json "seasonal") show from `before` days ahead
  // of it to `after` days past it. New Year's starts only the day before, and
  // once it starts it takes over from Christmas.
  const nthWeekday = (y, month, weekday, n) => { // e.g. 4th Thursday of November
    const first = new Date(y, month, 1);
    return new Date(y, month, 1 + ((weekday - first.getDay() + 7) % 7) + (n - 1) * 7);
  };
  const HOLIDAYS = [
    { key: 'new-year',        on: (y) => new Date(y, 0, 1),        before: 1 },
    { key: 'christmas',       on: (y) => new Date(y, 11, 25) },
    { key: 'thanksgiving',    on: (y) => nthWeekday(y, 10, 4, 4) },
    { key: 'labor-day',       on: (y) => nthWeekday(y, 8, 1, 1) },
    { key: 'veterans-day',    on: (y) => new Date(y, 10, 11) },
    { key: 'winter-solstice', on: (y) => new Date(y, 11, 21) },
    { key: 'summer-solstice', on: (y) => new Date(y, 5, 21) },
  ];
  // haiku.json "holidays" says where each one is celebrated: `only` or `except`
  // a list of country codes, or everywhere if it has neither.
  function celebrated(key, country) {
    const { only, except } = state.haiku?.holidays?.[key] || {};
    return only ? only.includes(country) : !except?.includes(country);
  }
  function activeHolidays(today, country) {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const active = HOLIDAYS.filter(({ key, on, before = 7, after = 7 }) => celebrated(key, country) &&
      [-1, 0, 1].some((dy) => {
        const diff = Math.round((day - on(day.getFullYear() + dy)) / 86400000);
        return diff >= -before && diff <= after;
      })).map((h) => h.key);
    return active.includes('new-year') ? active.filter((k) => k !== 'christmas') : active;
  }
  // ?date=YYYY-MM-DD previews the holiday haiku for another day.
  const haikuDate = /^\d{4}-\d{2}-\d{2}$/.test(qs.get('date') || '')
    ? new Date(qs.get('date') + 'T12:00:00') : new Date();
  const SEASONAL_CHANCE = 0.5; // during a holiday, half of page loads show a holiday haiku

  // Each scene/time has a list of haiku; pick one at random per page load and
  // keep it, so re-rendering (e.g. switching units) doesn't swap the poem.
  // A haiku is three lines, or { lines, needs } when it mentions something the
  // place must have, like the sea. It fits if the place's `near` has them all.
  const linesOf = (h) => h.lines || h;
  const haikuPicks = {};
  function haikuLines(scene, night, { slug, country, near = [] }) {
    const time = night ? 'night' : 'day';
    const key = `${slug}-${scene}-${time}`;
    if (!(key in haikuPicks)) {
      // haiku.json "places" gives a place its own haiku and the languages whose
      // shared haiku it also uses. It shows only those, unless `chance` mixes
      // them with the rest. A plain list covers day and night.
      const fits = (h) => (h.needs || []).every((n) => near.includes(n));
      const pick = (set) => (Array.isArray(set?.[scene]) ? set[scene] : set?.[scene]?.[time]) || [];
      const { chance = 1, languages = [], haiku } = state.haiku?.places?.[slug] || {};
      const special = [...pick(haiku), ...languages.flatMap((l) => pick(state.haiku.languages?.[l]).filter(fits))];
      const own = special.length && Math.random() < chance && special;
      let options = own || state.haiku?.[scene]?.[time] || [];
      if (typeof options[0] === 'string') options = [options]; // old single-haiku format
      if (!own) options = options.filter(fits);
      const seasonal = own ? [] : activeHolidays(haikuDate, country)
        .flatMap((h) => state.haiku?.seasonal?.[h]?.[scene] || []).filter(fits);
      if (seasonal.length && (!options.length || Math.random() < SEASONAL_CHANCE)) options = seasonal;
      haikuPicks[key] = options.length ? linesOf(options[Math.floor(Math.random() * options.length)]) : null;
    }
    return haikuPicks[key];
  }
  // ---------- iPhone wallpaper ----------
  // Draws the Haiku page as a phone-sized image: the painting fills the screen
  // (centred where the user last swiped), the lock-screen clock area at the top
  // is left clear, and the weather and haiku are brushed below it.
  let wallpaperData = null;

  function wallpaperSize() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(Math.min(screen.width, screen.height) * dpr);
    const h = Math.round(Math.max(screen.width, screen.height) * dpr);
    // Phones report their real screen; elsewhere use a recent iPhone (1179x2556).
    return MOBILE.matches && w >= 640 ? { w, h } : { w: 1179, h: 2556 };
  }

  async function makeWallpaper() {
    const d = wallpaperData;
    if (!d) throw new Error('No haiku yet');
    const url = await d.urlP;
    if (!url) throw new Error('No painting');
    const kanji = d.night ? d.info.nightKanji : d.info.kanji;
    const cond = d.night ? d.info.night : d.info.label;
    const img = await new Promise((resolve, reject) => {
      const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url;
    });
    await Promise.all([
      document.fonts.load('100px "Kaushan Script"', d.lines.join(' ') + cond + d.now),
      document.fonts.load('100px "Yuji Boku"', kanji + d.lines.join('')),
      document.fonts.load('100px "LXGW WenKai TC"', d.lines.join('')),
    ]).catch(() => {});

    const { w: W, h: H } = wallpaperSize();
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    // Painting: full height, cropped sideways at the last swipe position.
    const sw = img.height * W / H;
    g.drawImage(img, (img.width - sw) * swipe, 0, sw, img.height, 0, 0, W, H);

    // A soft shade behind the text keeps the brush strokes readable over busy streets.
    const shade = g.createLinearGradient(0, H * 0.2, 0, H * 0.56);
    shade.addColorStop(0, 'rgba(0,0,0,0)'); shade.addColorStop(0.35, 'rgba(0,0,0,.28)');
    shade.addColorStop(0.75, 'rgba(0,0,0,.28)'); shade.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = shade; g.fillRect(0, 0, W, H);

    // The whole text block fits in the second quarter of the screen (25%-50%),
    // just under the lock-screen clock; it is about 78 units tall.
    const m = W / 100; // 1% of the width, for margins
    const u = m * Math.min(1, (H * 0.25) / (m * 78)); // text scale
    const brush = '"Kaushan Script", "Yuji Boku", "LXGW WenKai TC", "Brush Script MT", cursive';
    g.textBaseline = 'alphabetic';
    g.fillStyle = 'rgba(255,255,255,.8)';
    g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = u * 1.6; g.shadowOffsetY = u * .3;
    const top = H * 0.25, left = m * 7;
    g.font = `${u * 30}px "Yuji Boku", "Hiragino Mincho ProN", serif`;
    g.fillText(kanji, left, top + u * 27);
    const tx = left + u * 34;
    g.font = `${u * 15}px ${brush}`; g.fillText(d.now, tx, top + u * 12);
    g.font = `${u * 7}px ${brush}`; g.fillText(cond, tx, top + u * 20);
    g.font = `${u * 4.6}px ${brush}`; g.fillText(`High ${d.hi} · Low ${d.lo}`, tx, top + u * 26.5);
    // Haiku, stepped like the page, wrapped to the width.
    let y = top + u * 46;
    g.font = `${u * 6.4}px ${brush}`;
    d.lines.forEach((line, k) => {
      const x = left + k * u * 5;
      const words = line.split(' ');
      let cur = '';
      for (const wd of words) {
        const next = cur ? `${cur} ${wd}` : wd;
        if (g.measureText(next).width > W - x - m * 7 && cur) { g.fillText(cur, x, y); y += u * 8.4; cur = wd; }
        else cur = next;
      }
      g.fillText(cur, x, y); y += u * 8.4;
    });
    // Red seal under the haiku.
    g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = u; g.shadowOffsetY = u * .2;
    const s = u * 7.5, sx = W - m * 7 - s, sy = y - u * 3;
    g.save(); g.translate(sx + s / 2, sy + s / 2); g.rotate(-0.07);
    g.fillStyle = 'rgba(184,50,42,.9)'; g.beginPath(); g.roundRect(-s / 2, -s / 2, s, s, u); g.fill();
    g.shadowColor = 'transparent'; g.fillStyle = '#fff4ea'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `${s * .62}px "Yuji Boku", serif`; g.fillText(kanji, 0, u * .2);
    g.restore();
    return new Promise((resolve) => c.toBlob(resolve, 'image/png'));
  }

  async function saveWallpaper() {
    const btn = $('#wallBtn');
    btn.disabled = true;
    try {
      const blob = await makeWallpaper();
      const file = new File([blob], 'skyku-haiku.png', { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        // iPhone: the share sheet's "Save Image" puts it in Photos.
        await navigator.share({ files: [file] }).catch(() => {});
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = file.name; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      }
    } catch {
      setStatus('Could not make the wallpaper. Try again in a moment.');
      setTimeout(() => setStatus(''), 4000);
    } finally {
      btn.disabled = false;
    }
  }
  $('#wallBtn').onclick = saveWallpaper;
  // The 🖼️ icon opens its panel on hover (desktop) or tap (phones).
  const wall = $('#wall');
  const setWall = (open) => { wall.classList.toggle('open', open); $('#wallIcon').setAttribute('aria-expanded', open); };
  $('#wallIcon').onclick = (e) => { e.stopPropagation(); setWall(!wall.classList.contains('open')); };
  document.addEventListener('click', (e) => { if (!wall.contains(e.target)) setWall(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setWall(false); });

  // Kana means Japanese; Chinese characters alone mean Traditional Chinese.
  const langAttr = (t) => (/[\u3040-\u30ff]/.test(t) ? ' lang="ja"' : /[\u4e00-\u9fff]/.test(t) ? ' lang="zh-Hant"' : '');
  const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

  // Today view: the weather and haiku brushed straight onto the painting in
  // calligraphy fonts, with the weather kanji and a small red seal (haiga style).
  function todayHtml({ info, night, name, dateStr, now, hi, lo, lines }) {
    const kanji = night ? info.nightKanji : info.kanji;
    const cond = night ? info.night : info.label;
    const card = `
      <div class="brush-weather">
        <div class="kanji" title="${esc(cond)}" aria-hidden="true">${kanji}</div>
        <div class="brush-body">
          <div class="now" aria-label="Now ${esc(now)}">${now}</div>
          <div class="cond">${esc(cond)}</div>
          <div class="hilo">High ${hi} · Low ${lo}</div>
          <div class="when">${name}, ${dateStr}</div>
        </div>
      </div>`;
    const poem = lines ? `
      <figure class="brush-haiku">
        <p class="haiku"${langAttr(lines.join(''))}>${lines.map((l) => `<span>${esc(l)}</span>`).join('')}</p>
        <span class="hanko" aria-hidden="true">${kanji}</span>
      </figure>` : '';
    return card + poem;
  }

  async function fetchForecast({ lat, lon } = state.loc) {
    const url = 'https://api.open-meteo.com/v1/forecast'
      + `?latitude=${lat}&longitude=${lon}`
      + '&current=temperature_2m,weather_code,is_day,wind_speed_10m,wind_direction_10m,uv_index'
      + '&hourly=temperature_2m,weather_code,is_day,wind_speed_10m,wind_direction_10m,uv_index'
      + '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset'
      + '&timezone=auto&forecast_days=7';
    const res = await fetch(url);
    if (!res.ok) throw new Error('Weather service error ' + res.status);
    return res.json();
  }

  // US models rarely emit hail codes; upgrade storm days to hail when an NWS alert mentions hail.
  async function fetchHailDays(days, { lat, lon } = state.loc) {
    const out = new Set();
    try {
      const res = await fetch(`https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`,
        { headers: { Accept: 'application/geo+json' } });
      if (!res.ok) return out;
      const json = await res.json();
      for (const f of json.features || []) {
        const p = f.properties || {};
        if (!/hail/i.test(`${p.headline} ${p.description}`)) continue;
        const from = (p.onset || p.effective || '').slice(0, 10);
        const to = (p.ends || p.expires || from).slice(0, 10);
        for (const d of days) if (d >= from && d <= to) out.add(d);
      }
    } catch { /* optional data */ }
    return out;
  }

  // ---------- render ----------
  async function render() {
    document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === state.view));
    $('#wall').hidden = state.view !== 'haiku';
    document.querySelectorAll('[data-units]').forEach((b) => b.classList.toggle('on', b.dataset.units === units()));
    if (!state.data || !state.loc) return;

    const { daily, current } = state.data;
    const picked = pickPlace();
    if (!picked) { setStatus('No paintings are available yet.'); return; }
    const place = picked.place;
    $('#placeName').textContent = place.type === 'skyline'
      ? `Skyline: ${place.name}` : `Showing local scenery near ${place.name}`;
    $('#sceneName').textContent = picked.dist > 5 ? `${Math.round(picked.dist)} mi from ${state.loc.name}` : '';
    $('#locBtn').textContent = `📍 ${state.loc.name}`;

    const isNight = current.is_day === 0;
    // Today: panel 0 is now, then every HOUR_STEP hours, from the hourly forecast.
    const { hourly } = state.data;
    const hour0 = hourly ? hourly.time.indexOf(current.time.slice(0, 13) + ':00') : -1;
    const hourly2 = state.view === 'today' && hour0 >= 0;
    // On phones, Today is one painting with the 2-hour blocks stacked in a list.
    const stacked = hourly2 && MOBILE.matches;
    const count = state.view === 'haiku' || stacked ? 1 : 7;
    // Single-painting views (Haiku, phone Today) use the .single panel layout.
    stage.className = `stage ${state.view}${count === 1 ? ' single' : ''}`;

    const fx = window.SkykuFX;
    if (fx) fx.clear();
    const panels = [];
    for (let i = 0; i < count; i++) {
      const h = hourly2 ? Math.min(hour0 + i * HOUR_STEP, hourly.time.length - 1) : -1;
      const date = hourly2 ? hourly.time[h].slice(0, 10) : daily.time[i];
      let scene = sceneFor(hourly2 && i > 0 ? hourly.weather_code[h] : daily.weather_code[i]);
      if (hourly2 && i === 0) scene = sceneFor(current.weather_code);
      if (scene === 'storm' && state.hailDays.has(date)) scene = 'hail';
      let night = hourly2 ? (i === 0 ? isNight : hourly.is_day[h] === 0) : i === 0 && isNight;
      if (preview) ({ scene, night } = preview);
      const info = SCENES[scene];
      const { name, date: dateStr } = hourly2 ? hourLabel(hourly.time[h], i, current.time) : dayLabel(date, i);

      const panel = document.createElement('section');
      panel.className = 'panel';
      // .art is this panel's window onto the panorama. In week view it reaches
      // BLEND past each edge; its left edge fades in over the previous panel,
      // which cross-fades the seam (later panels paint on top).
      const art = document.createElement('div');
      art.className = 'art';
      const img = document.createElement('div');
      img.className = 'art-img';
      if (count > 1) {
        const lead = i === 0 ? 0 : BLEND;            // reach into previous panel
        const tail = i === count - 1 ? 0 : BLEND;    // reach into next panel
        const span = lead + 1 + tail;                 // in panel widths
        art.style.left = `${-lead * 100}%`;
        art.style.width = `${span * 100}%`;
        if (lead) art.style.setProperty('--fade', `${(2 * lead / span) * 100}%`);
        img.style.width = `${(count / span) * 100}%`;
        img.style.left = `${(-(i - lead) / span) * 100}%`;
      }
      art.append(img);
      // Moving weather sits above the painting and below the text. Side-by-side
      // panels keep it inside .art so it cross-fades at the seams; single views
      // keep it outside, because there .art is what people swipe on phones.
      const windKmh = hourly2 && i > 0 ? hourly.wind_speed_10m[h] : i === 0 ? current.wind_speed_10m : null;
      if (count === 1) panel.append(art);
      if (fx) fx.attach(count === 1 ? panel : art, scene, night, windKmh);
      artUrl(place, scene, night).then((url) => {
        if (!url) return;
        img.style.setProperty('--img', `url("${url}")`);
        skyFill(url, place.skyFrom, place.skyTo).then((sky) => { if (sky) img.style.setProperty('--sky', sky); });
      });

      if (state.view === 'haiku') {
        const overlay = document.createElement('div');
        overlay.className = 'today-overlay';
        const haikuData = {
          info, night, name, dateStr,
          now: temp(current.temperature_2m),
          hi: temp(daily.temperature_2m_max[i]),
          lo: temp(daily.temperature_2m_min[i]),
          lines: haikuLines(scene, night, place),
        };
        overlay.innerHTML = todayHtml(haikuData);
        // The wallpaper button renders exactly what this Haiku panel shows.
        wallpaperData = { ...haikuData, urlP: artUrl(place, scene, night) };
        panel.append(overlay);
        panels.push(panel);
        continue;
      }

      const card = document.createElement('div');
      card.className = 'card';
      if (stacked) {
        card.classList.add('hours');
        const rows = [];
        for (let k = 0; k < 7; k++) {
          const hk = Math.min(hour0 + k * HOUR_STEP, hourly.time.length - 1);
          const cur = k === 0;
          let sk = sceneFor(cur ? current.weather_code : hourly.weather_code[hk]);
          if (sk === 'storm' && state.hailDays.has(hourly.time[hk].slice(0, 10))) sk = 'hail';
          const nk = cur ? isNight : hourly.is_day[hk] === 0;
          const ik = SCENES[sk];
          const lk = hourLabel(hourly.time[hk], k, current.time);
          rows.push(`
            <div class="hour${cur ? ' cur' : ''}">
              <div class="when"><b>${lk.name}</b><small>${lk.date}</small></div>
              <div class="icon" aria-hidden="true">${nk ? ik.nightIcon : ik.icon}</div>
              <div class="mid"><span class="cond">${nk ? ik.night : ik.label}</span>
                <small>💨 ${wind(cur ? current.wind_speed_10m : hourly.wind_speed_10m[hk], cur ? current.wind_direction_10m : hourly.wind_direction_10m[hk])} · ${uv(cur ? current.uv_index : hourly.uv_index[hk])}</small></div>
              <div class="t">${temp(cur ? current.temperature_2m : hourly.temperature_2m[hk])}</div>
            </div>`);
        }
        card.innerHTML = rows.join('');
        panel.append(card);
        panels.push(panel);
        continue;
      }
      if (hourly2) {
        const cur = i === 0;
        card.innerHTML = `
          <div class="day">${name}</div>
          <div class="date">${dateStr}</div>
          <div class="icon" aria-hidden="true">${night ? info.nightIcon : info.icon}</div>
          <div class="cond">${night ? info.night : info.label}</div>
          <div class="now">${temp(cur ? current.temperature_2m : hourly.temperature_2m[h])}</div>
          <div class="extra">💨 ${wind(cur ? current.wind_speed_10m : hourly.wind_speed_10m[h], cur ? current.wind_direction_10m : hourly.wind_direction_10m[h])}</div>
          <div class="extra">${uv(cur ? current.uv_index : hourly.uv_index[h])}</div>`;
        panel.append(art, card);
        panels.push(panel);
        continue;
      }
      card.innerHTML = `
        <div class="day">${name}</div>
        <div class="date">${dateStr}</div>
        <div class="icon" aria-hidden="true">${night ? info.nightIcon : info.icon}</div>
        <div class="cond">${night ? info.night : info.label}</div>
        ${i === 0 ? `<div class="now"><small>Now</small>${temp(current.temperature_2m)}</div>` : ''}
        <div class="hilo"><span class="hi">H ${temp(daily.temperature_2m_max[i])}</span><span class="lo">L ${temp(daily.temperature_2m_min[i])}</span></div>`;

      panel.append(art, card);
      panels.push(panel);
    }
    stage.replaceChildren(...panels);

    // Mobile single views open on the middle of the panorama (or wherever the
    // user last swiped to) and remember the position across re-renders.
    if (count === 1 && MOBILE.matches) {
      const art = stage.querySelector('.art');
      requestAnimationFrame(() => {
        art.scrollLeft = swipe * (art.scrollWidth - art.clientWidth);
        art.addEventListener('scroll', () => {
          const max = art.scrollWidth - art.clientWidth;
          if (max > 0) swipe = art.scrollLeft / max;
        }, { passive: true });
      });
    }
  }

  async function refresh() {
    if (!state.loc || tour.on) return; // on a trip, every stop fetches its own
    const { loc } = state;
    try {
      setStatus(state.data ? '' : 'Fetching the forecast…');
      const data = await fetchForecast(loc);
      const hailDays = await fetchHailDays(data.daily.time, loc);
      if (state.loc !== loc) return; // moved on while this was loading
      Object.assign(state, { data, hailDays });
      setStatus('');
      render();
    } catch (e) {
      if (state.loc !== loc) return;
      setStatus("Couldn't load the forecast. Check your connection and try again.", true);
      console.error(e);
    }
  }

  function setLocation(loc) {
    if (tour.on) endTour();
    state.loc = loc;
    savePrefs();
    $('#locBtn').textContent = `📍 ${loc.name}`;
    refresh();
  }

  function locateByGps() {
    return new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ name: 'Your location', lat: p.coords.latitude, lon: p.coords.longitude, gps: true }),
        () => resolve(null),
        { timeout: 10000, maximumAge: 30 * 60 * 1000 });
    });
  }

  // ---------- location dialog ----------
  const dialog = $('#locDialog');
  const query = $('#locQuery');
  const results = $('#locResults');
  let searchTimer, lastResults = [];

  async function search(q) {
    if (q.trim().length < 2) { results.replaceChildren(); return; }
    try {
      const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=en`;
      const json = await (await fetch(url)).json();
      lastResults = json.results || [];
      if (!lastResults.length) {
        results.innerHTML = '<li class="muted">No places match that. Try a nearby city.</li>';
        return;
      }
      results.replaceChildren(...lastResults.map((r) => {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = [r.name, r.admin1 !== r.country && r.admin1, r.country].filter(Boolean).join(', ');
        b.onclick = () => choose(r);
        li.append(b);
        return li;
      }));
    } catch {
      results.innerHTML = '<li class="muted">Search is unavailable right now</li>';
    }
  }

  function choose(r) {
    dialog.close();
    // US: "City, State"; elsewhere: "City, Country"
    const region = r.country_code === 'US' ? r.admin1 : r.country;
    setLocation({ name: [r.name, region].filter(Boolean).join(', '), lat: r.latitude, lon: r.longitude });
  }

  $('#locBtn').onclick = () => { query.value = ''; results.replaceChildren(); dialog.showModal(); query.focus(); };
  $('#closeDialog').onclick = () => dialog.close();
  query.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => search(query.value), 300); });
  query.addEventListener('keydown', (e) => { if (e.key === 'Enter' && lastResults[0]) { e.preventDefault(); choose(lastResults[0]); } });
  $('#useGps').onclick = async () => {
    $('#useGps').textContent = 'Locating…';
    const loc = await locateByGps();
    $('#useGps').textContent = 'Use my current location';
    if (loc) { dialog.close(); setLocation(loc); }
    else results.innerHTML = '<li class="muted">Location access was blocked or unavailable</li>';
  };

  // ---------- around the world ----------
  const world = $('#world');
  const FORECAST_TTL = 30 * 60 * 1000; // a fast trip loops in about 20 minutes, so reuse forecasts for a while
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const country = (code) => {
    try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code); } catch { return ''; }
  };

  const setWorld = (open) => {
    if (open) {
      // Place the panel once, so the arrows stay put while city names of
      // different lengths move the buttons around.
      const b = $('#worldIcon').getBoundingClientRect();
      world.style.setProperty('--pop-top', `${b.bottom + 8}px`);
      world.style.setProperty('--pop-right', `${document.documentElement.clientWidth - b.right}px`);
    }
    world.classList.toggle('open', open);
    $('#worldIcon').setAttribute('aria-expanded', open);
    paintTour();
  };
  const stopName = (place) => [place.name, country(place.country)].filter(Boolean).join(', ');
  function paintTour() {
    const m = Math.floor(tour.every / 60), sec = tour.every % 60;
    const text = [m && `${m} minute${m > 1 ? 's' : ''}`, sec && `${sec} seconds`].filter(Boolean).join(' ');
    $('#worldEvery').textContent = text;
    $('#worldRange').value = tour.every;
    $('#worldRange').setAttribute('aria-valuetext', text);
    $('#worldGo').textContent = tour.on ? 'Stop and go home' : 'Start the trip';
    const stop = tour.on && tour.stops[tour.at];
    $('#worldCity').textContent = stop ? stopName(stop.place) : state.loc ? state.loc.name : '';
    $('#worldPrev').disabled = !tour.on || tour.at < 1;
    world.classList.toggle('on', tour.on);
  }

  function nextStop() {
    if (!tour.queue.length) {
      const here = (tour.stops[tour.stops.length - 1] || pickPlace())?.place.slug;
      tour.queue = state.places.filter((p) => p.slug !== here);
      for (let i = tour.queue.length - 1; i > 0; i--) { // shuffle
        const j = Math.floor(Math.random() * (i + 1));
        [tour.queue[i], tour.queue[j]] = [tour.queue[j], tour.queue[i]];
      }
    }
    return tour.queue.pop();
  }

  async function stopWeather(place) {
    const hit = tour.cache.get(place.slug);
    if (hit && Date.now() - hit.at < FORECAST_TTL) return hit;
    const data = await fetchForecast(place);
    const hailDays = place.country === 'US' ? await fetchHailDays(data.daily.time, place) : new Set();
    const fresh = { data, hailDays, at: Date.now() };
    tour.cache.set(place.slug, fresh);
    return fresh;
  }

  const schedule = (ms) => { clearTimeout(tour.timer); tour.timer = setTimeout(() => travel(), ms); };

  // Moves one stop along the trip: step 1 goes on, -1 goes back. byHand is true
  // for the arrows, which work even though the panel is open.
  async function travel(step = 1, byHand = false) {
    // Hold still while the page is hidden or someone is using a panel.
    if (!byHand && (document.hidden || dialog.open || document.querySelector('.wall.open, .world.open'))) { schedule(3000); return; }
    const at = tour.at + step;
    if (at < 0) return;
    if (at >= tour.stops.length) {
      const place = nextStop();
      if (!place) return;
      tour.stops.push({ place });
    }
    const trip = ++tour.trip;
    clearTimeout(tour.timer);
    tour.at = at;
    const stop = tour.stops[at], { place } = stop;
    paintTour();
    try {
      if (byHand) await wait(250); // quick taps skip ahead without loading every city
      if (trip !== tour.trip) return;
      const { data, hailDays } = await stopWeather(place);
      // Load the painting first, so the city appears complete. Don't wait long on a slow connection.
      const code = state.view === 'today' ? data.current.weather_code : data.daily.weather_code[0];
      await Promise.race([artUrl(place, sceneFor(code), data.current.is_day === 0), wait(8000)]);
      if (trip !== tour.trip) return;
      stage.classList.add('leaving');
      await wait(600);
      if (trip !== tour.trip) return;
      Object.assign(state, { data, hailDays, loc: { name: stopName(place), lat: place.lat, lon: place.lon } });
      for (const k of Object.keys(haikuPicks)) delete haikuPicks[k]; // a new haiku on every visit
      swipe = 0.5;
      tour.shown = stop;
      setStatus('');
      render();
    } catch (e) {
      console.error(e);
      if (trip !== tour.trip) return;
      // Stay where we are, and try another city next time.
      stage.classList.remove('leaving');
      if (step > 0) tour.stops.splice(at, 1);
      tour.at = tour.stops.indexOf(tour.shown);
      paintTour();
      if (byHand) {
        setStatus("Couldn't load that city. Try again in a moment.");
        setTimeout(() => setStatus(''), 4000);
      }
    }
    tour.arrived = Date.now();
    schedule(tour.every * 1000);
  }

  // Keeps the screen on during a trip, where the browser allows it.
  let wakeLock = null;
  async function keepAwake() {
    if (!tour.on || document.hidden || !navigator.wakeLock) return;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (tour.on) { wakeLock?.release(); wakeLock = lock; } else lock.release();
    } catch { /* e.g. low battery */ }
  }
  document.addEventListener('visibilitychange', keepAwake); // the browser drops it when the page is hidden

  function startTour(byHand) {
    tour.home = { loc: state.loc, data: state.data, hailDays: state.hailDays };
    tour.on = true;
    Object.assign(tour, { queue: [], stops: [], at: -1, shown: null });
    tour.arrived = Date.now();
    paintTour();
    keepAwake();
    travel(1, byHand);
  }
  function endTour() {
    tour.on = false;
    tour.trip++; // cancels a stop that is still loading
    clearTimeout(tour.timer);
    stage.classList.remove('leaving');
    wakeLock?.release();
    wakeLock = null;
    paintTour();
  }
  function goHome() {
    endTour();
    Object.assign(state, tour.home);
    paintTour();
    render();
    refresh();
  }

  $('#worldIcon').onclick = () => setWorld(!world.classList.contains('open'));
  document.addEventListener('click', (e) => { if (!world.contains(e.target)) setWorld(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setWorld(false); });
  $('#worldGo').onclick = () => { setWorld(false); if (tour.on) goHome(); else if (state.loc) startTour(); };
  $('#worldPrev').onclick = () => { if (tour.on) travel(-1, true); };
  // Before a trip has started, the next arrow starts one.
  $('#worldNext').onclick = () => { if (tour.on) travel(1, true); else if (state.loc) startTour(true); };
  $('#worldRange').oninput = (e) => {
    tour.every = Number(e.target.value);
    paintTour();
    savePrefs();
    if (tour.on) schedule(Math.max(0, tour.arrived + tour.every * 1000 - Date.now()));
  };
  paintTour();

  // ---------- toggles ----------
  document.querySelectorAll('[data-view]').forEach((b) => b.onclick = () => { state.view = b.dataset.view; savePrefs(); render(); });
  document.querySelectorAll('[data-units]').forEach((b) => b.onclick = () => { state.units = b.dataset.units; savePrefs(); render(); });

  // ---------- start ----------
  (async () => {
    render();
    await Promise.all([loadPlaces(), loadHaiku()]);
    if (state.loc && !state.loc.gps) {
      setLocation(state.loc);
    } else {
      setStatus('Finding your location…');
      const gps = await locateByGps();
      setLocation(gps || state.loc || DEFAULT_LOC);
      if (!gps && !state.data) setTimeout(() => {
        if ($('#status').hidden) setStatus("Location is off, so we're showing San Francisco. Pick your spot with the 📍 button.");
        setTimeout(() => setStatus(''), 8000);
      }, 1500);
    }
    setInterval(refresh, REFRESH_MS);
  })();

  // exposed for tests
  window.__wp = { sceneFor, miles, ART_W, ART_H, makeWallpaper };
})();
