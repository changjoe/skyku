/* Weather Panorama: 7-day forecast over one continuous painted scene. */
(() => {
  'use strict';

  const DEFAULT_LOC = { name: 'San Francisco, CA', lat: 37.7749, lon: -122.4194 };
  const SKYLINE_MAX_MILES = 60; // farther than this from any skyline -> landscape
  const REFRESH_MS = 15 * 60 * 1000;
  const ART_W = 3500, ART_H = 1500; // art contract: 7 slices of 500px

  // Fallback if art/places.json can't be fetched (e.g. opened via file://).
  const FALLBACK_PLACES = [
    { slug: 'san-francisco', name: 'San Francisco', type: 'skyline', lat: 37.7749, lon: -122.4194 },
    { slug: 'oakland', name: 'Oakland', type: 'skyline', lat: 37.8044, lon: -122.2712 },
    { slug: 'marin-headlands', name: 'Marin Headlands', type: 'landscape', lat: 37.8270, lon: -122.4990 },
  ];

  const SCENES = {
    'sunny':         { label: 'Sunny',          night: 'Clear',          icon: '☀️', nightIcon: '🌙' },
    'partly-cloudy': { label: 'Partly cloudy',  night: 'Partly cloudy',  icon: '⛅', nightIcon: '☁️' },
    'cloudy':        { label: 'Cloudy',         night: 'Cloudy',         icon: '☁️', nightIcon: '☁️' },
    'fog':           { label: 'Foggy',          night: 'Foggy',          icon: '🌫️', nightIcon: '🌫️' },
    'rain':          { label: 'Rain',           night: 'Rain',          icon: '🌧️', nightIcon: '🌧️' },
    'sleet':         { label: 'Sleet',          night: 'Sleet',    icon: '🌨️', nightIcon: '🌨️' },
    'snow':          { label: 'Snow',           night: 'Snow',          icon: '❄️', nightIcon: '❄️' },
    'storm':         { label: 'Thunderstorms',  night: 'Thunderstorms',  icon: '⛈️', nightIcon: '⛈️' },
    'hail':          { label: 'Hail',           night: 'Hail',           icon: '🧊', nightIcon: '🧊' },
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
  // URL overrides, e.g. ?view=today&mode=landscape&units=C
  const qs = new URLSearchParams(location.search);
  for (const k of ['view', 'mode', 'units']) if (qs.get(k)) saved[k] = qs.get(k);
  const state = {
    units: saved.units || 'F',
    view: saved.view || 'week',
    mode: saved.mode || 'skyline',
    loc: saved.loc || null,
    places: FALLBACK_PLACES,
    data: null,
    hailDays: new Set(),
    haiku: null,
  };
  const savePrefs = () => localStorage.setItem('wp-prefs',
    JSON.stringify({ units: state.units, view: state.view, mode: state.mode, loc: state.loc }));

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
  const temp = (c) => Math.round(state.units === 'F' ? c * 9 / 5 + 32 : c) + '°';

  function miles(a, b) {
    const R = 3958.8, rad = (d) => d * Math.PI / 180;
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function nearest(type) {
    let best = null, bestD = Infinity;
    for (const p of state.places) {
      if (p.type !== type) continue;
      const d = miles(state.loc, p);
      if (d < bestD) { best = p; bestD = d; }
    }
    return best && { place: best, dist: bestD };
  }

  function pickPlace() {
    const sky = nearest('skyline'), land = nearest('landscape');
    if (state.mode === 'landscape') return land || sky;
    if (sky && sky.dist <= SKYLINE_MAX_MILES) return sky;
    return land || sky; // rural: no skyline close enough
  }

  function dayLabel(iso, i) {
    const d = new Date(iso + 'T12:00:00Z');
    const name = i === 0 ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    const date = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    return { name, date };
  }

  // ---------- art ----------
  const artCache = new Map();

  function artUrl(place, scene, night, full) {
    const key = `${place.slug}/${scene}-${night ? 'night' : 'day'}`;
    const cacheKey = key + (full ? ':full' : '');
    if (!artCache.has(cacheKey)) {
      const url = `art/${key}.webp`;
      artCache.set(cacheKey, new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(url);
        img.onerror = () => resolve(placeholder(place, scene, night, full));
        img.src = url;
      }));
    }
    return artCache.get(cacheKey);
  }

  // Seeded RNG so a place always gets the same placeholder skyline.
  function rng(seedStr) {
    let s = 0;
    for (const ch of seedStr) s = (s * 31 + ch.charCodeAt(0)) >>> 0;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }

  const SKY = {
    'sunny':         ['#7ec8f2', '#cdeefc', '#fff4d6'],
    'partly-cloudy': ['#8ec5e8', '#cfe6f3', '#f6efe0'],
    'cloudy':        ['#9aa7b5', '#c3ccd6', '#dde2e7'],
    'fog':           ['#b9c2c9', '#d7dde1', '#e8ebed'],
    'rain':          ['#6c7a8a', '#8f9cab', '#b4bec8'],
    'sleet':         ['#7d8a98', '#a2adb9', '#c7cfd7'],
    'snow':          ['#b8c6d6', '#d6e0ea', '#eef3f8'],
    'storm':         ['#3d4658', '#5a6377', '#7d8597'],
    'hail':          ['#454e62', '#646d82', '#8a93a5'],
  };
  const NIGHT_SKY = ['#0d1530', '#1f2c55', '#3b4a7a'];

  // Draws a simple painted-style stand-in until Fizz's art exists.
  // full=false repeats sky features in each 1/7 slice so every week panel shows its weather.
  function placeholder(place, scene, night, full) {
    const W = 2100, H = 900, slices = full ? 1 : 7, sw = W / slices;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const r = rng(place.slug);
    const wx = rng(place.slug + scene);

    // sky
    const cols = night ? NIGHT_SKY : SKY[scene];
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, cols[0]); grad.addColorStop(0.55, cols[1]); grad.addColorStop(1, cols[2]);
    g.fillStyle = grad; g.fillRect(0, 0, W, H);

    if (night) {
      g.fillStyle = 'rgba(255,255,255,.8)';
      for (let i = 0; i < 160; i++) g.fillRect(wx() * W, wx() * H * 0.5, 2, 2);
    }

    // sun / moon
    if (scene === 'sunny' || scene === 'partly-cloudy') {
      for (let s = 0; s < slices; s++) {
        const x = s * sw + sw * (0.3 + wx() * 0.4), y = H * (0.16 + wx() * 0.08);
        const rad = full ? 70 : 34;
        const glow = g.createRadialGradient(x, y, 0, x, y, rad * 3);
        glow.addColorStop(0, night ? 'rgba(255,250,220,.5)' : 'rgba(255,240,180,.8)');
        glow.addColorStop(1, 'rgba(255,240,180,0)');
        g.fillStyle = glow; g.fillRect(x - rad * 3, y - rad * 3, rad * 6, rad * 6);
        g.fillStyle = night ? '#f4f1dc' : '#fff3b0';
        g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
      }
    }

    // clouds
    const cloudCount = { 'sunny': 3, 'partly-cloudy': 10, 'cloudy': 22, 'fog': 8, 'rain': 22, 'sleet': 22,
      'snow': 18, 'storm': 26, 'hail': 26 }[scene];
    const dark = ['rain', 'sleet', 'storm', 'hail'].includes(scene);
    for (let i = 0; i < cloudCount * (full ? 1 : 2); i++) {
      const x = wx() * W, y = H * (0.05 + wx() * 0.32), w = 120 + wx() * 220;
      const shade = night ? 'rgba(70,80,110,.75)'
        : scene === 'storm' || scene === 'hail' ? 'rgba(60,66,82,.85)'
        : dark ? 'rgba(120,130,145,.85)' : 'rgba(255,255,255,.88)';
      g.fillStyle = shade;
      for (let k = 0; k < 5; k++) {
        g.beginPath();
        g.ellipse(x + (k - 2) * w * 0.18, y + Math.sin(k * 1.7) * 12, w * 0.22, w * 0.13, 0, 0, Math.PI * 2);
        g.fill();
      }
    }

    // ground: hills
    const hill = (yBase, amp, color, seed) => {
      g.fillStyle = color; g.beginPath(); g.moveTo(0, H);
      for (let x = 0; x <= W; x += 20) g.lineTo(x, yBase + Math.sin(x / 260 + seed) * amp + Math.sin(x / 90 + seed * 2) * amp * 0.25);
      g.lineTo(W, H); g.closePath(); g.fill();
    };
    hill(H * 0.62, 40, night ? '#2b3a5c' : '#6f9a8b', r() * 6);

    if (place.type === 'skyline') {
      // buildings
      let x = 0;
      while (x < W) {
        const bw = 40 + r() * 70, bh = H * (0.1 + r() * 0.32) * (Math.abs(x - W / 2) < W * 0.3 ? 1.3 : 0.8);
        const top = H * 0.8 - bh;
        g.fillStyle = night ? '#1b2440' : ['#5b6d8a', '#6b7c99', '#7a8aa4', '#4f5f7c'][Math.floor(r() * 4)];
        if (r() < 0.06) { // tapered tower
          g.beginPath(); g.moveTo(x, H * 0.8); g.lineTo(x + bw / 2, top - 60); g.lineTo(x + bw, H * 0.8); g.fill();
        } else {
          g.fillRect(x, top, bw, bh + 4);
        }
        // windows
        g.fillStyle = night ? 'rgba(255,220,140,.85)' : 'rgba(255,255,255,.25)';
        for (let wy = top + 10; wy < H * 0.8 - 8; wy += 16)
          for (let wxp = x + 6; wxp < x + bw - 8; wxp += 12)
            if (r() < (night ? 0.45 : 0.6)) g.fillRect(wxp, wy, 5, 7);
        x += bw + r() * 6;
      }
      // water
      g.fillStyle = night ? '#16213d' : '#5f8fb0';
      g.fillRect(0, H * 0.8, W, H * 0.2);
      g.fillStyle = 'rgba(255,255,255,.18)';
      for (let i = 0; i < 80; i++) g.fillRect(r() * W, H * (0.82 + r() * 0.17), 30 + r() * 40, 2);
    } else {
      hill(H * 0.7, 50, night ? '#22304d' : '#5d8a62', r() * 6);
      hill(H * 0.82, 35, night ? '#1a2540' : '#4b7651', r() * 6);
      // trees
      for (let i = 0; i < 90; i++) {
        const tx = r() * W, ty = H * (0.78 + r() * 0.18), th = 30 + r() * 40;
        g.fillStyle = night ? '#121a2e' : '#2f5a3a';
        g.beginPath(); g.moveTo(tx, ty - th); g.lineTo(tx - th * 0.3, ty); g.lineTo(tx + th * 0.3, ty); g.fill();
      }
    }

    // precipitation
    if (scene === 'rain' || scene === 'sleet' || scene === 'storm' || scene === 'hail') {
      g.strokeStyle = 'rgba(220,230,245,.55)'; g.lineWidth = 2;
      for (let i = 0; i < 900; i++) {
        const x = wx() * W, y = wx() * H;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x - 8, y + 28); g.stroke();
      }
    }
    if (scene === 'snow' || scene === 'sleet' || scene === 'hail') {
      g.fillStyle = scene === 'hail' ? 'rgba(235,245,255,.95)' : 'rgba(255,255,255,.9)';
      const n = scene === 'snow' ? 700 : 350, size = scene === 'hail' ? 5 : 3.5;
      for (let i = 0; i < n; i++) { g.beginPath(); g.arc(wx() * W, wx() * H, size * (0.6 + wx() * 0.6), 0, Math.PI * 2); g.fill(); }
    }
    if (scene === 'snow') { // snow on the ground
      g.fillStyle = 'rgba(255,255,255,.55)'; g.fillRect(0, H * 0.92, W, H * 0.08);
    }
    if (scene === 'storm' || scene === 'hail') {
      g.strokeStyle = 'rgba(255,250,200,.95)'; g.lineWidth = 4;
      for (let s = 0; s < slices; s++) {
        let x = s * sw + sw * (0.3 + wx() * 0.4), y = H * 0.25;
        g.beginPath(); g.moveTo(x, y);
        for (let k = 0; k < 6; k++) { x += (wx() - 0.5) * 50; y += H * 0.06; g.lineTo(x, y); }
        g.stroke();
      }
    }
    if (scene === 'fog') {
      for (let i = 0; i < 6; i++) {
        const y = H * (0.45 + i * 0.09);
        const fg = g.createLinearGradient(0, y - 40, 0, y + 40);
        fg.addColorStop(0, 'rgba(235,238,240,0)'); fg.addColorStop(0.5, 'rgba(235,238,240,.6)'); fg.addColorStop(1, 'rgba(235,238,240,0)');
        g.fillStyle = fg; g.fillRect(0, y - 40, W, 80);
      }
    }

    return c.toDataURL('image/jpeg', 0.85);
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

  function haikuHtml(scene, night) {
    const lines = state.haiku?.[scene]?.[night ? 'night' : 'day'];
    if (!lines) return '';
    const esc = (t) => t.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    return `<p class="haiku">${lines.map(esc).join('<br>')}</p>`;
  }

  async function fetchForecast() {
    const { lat, lon } = state.loc;
    const url = 'https://api.open-meteo.com/v1/forecast'
      + `?latitude=${lat}&longitude=${lon}`
      + '&current=temperature_2m,weather_code,is_day'
      + '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset'
      + '&timezone=auto&forecast_days=7';
    const res = await fetch(url);
    if (!res.ok) throw new Error('Weather service error ' + res.status);
    return res.json();
  }

  // US models rarely emit hail codes; upgrade storm days to hail when an NWS alert mentions hail.
  async function fetchHailDays(days) {
    const out = new Set();
    try {
      const { lat, lon } = state.loc;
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
    document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
    document.querySelectorAll('[data-units]').forEach((b) => b.classList.toggle('on', b.dataset.units === state.units));
    if (!state.data || !state.loc) return;

    const { daily, current } = state.data;
    const picked = pickPlace();
    const place = picked.place;
    $('#placeName').textContent = place.type === 'skyline'
      ? `Skyline: ${place.name}` : `Showing local scenery near ${place.name}`;
    $('#sceneName').textContent = picked.dist > 5 ? `${Math.round(picked.dist)} mi from ${state.loc.name}` : '';
    $('#locBtn').textContent = `📍 ${state.loc.name}`;

    const isNight = current.is_day === 0;
    const count = state.view === 'today' ? 1 : 7;
    stage.className = 'stage ' + state.view;

    const panels = [];
    for (let i = 0; i < count; i++) {
      const date = daily.time[i];
      let scene = sceneFor(daily.weather_code[i]);
      if (scene === 'storm' && state.hailDays.has(date)) scene = 'hail';
      const night = i === 0 && isNight;
      const info = SCENES[scene];
      const { name, date: dateStr } = dayLabel(date, i);

      const panel = document.createElement('section');
      panel.className = 'panel';
      const art = document.createElement('div');
      art.className = 'art';
      art.style.left = `-${i * 100}%`;
      art.style.opacity = 0;
      artUrl(place, scene, night, count === 1).then((url) => {
        art.style.backgroundImage = `url("${url}")`;
        art.style.opacity = 1;
      });

      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `
        <div class="day">${name}</div>
        <div class="date">${dateStr}</div>
        <div class="icon" aria-hidden="true">${night ? info.nightIcon : info.icon}</div>
        <div class="cond">${night ? info.night : info.label}</div>
        ${i === 0 ? `<div class="now"><small>Now</small>${temp(current.temperature_2m)}</div>` : ''}
        <div class="hilo"><span class="hi">H ${temp(daily.temperature_2m_max[i])}</span><span class="lo">L ${temp(daily.temperature_2m_min[i])}</span></div>
        ${i === 0 ? haikuHtml(scene, night) : ''}`;

      panel.append(art, card);
      panels.push(panel);
    }
    stage.replaceChildren(...panels);
  }

  async function refresh() {
    if (!state.loc) return;
    try {
      setStatus(state.data ? '' : 'Fetching the forecast…');
      state.data = await fetchForecast();
      state.hailDays = await fetchHailDays(state.data.daily.time);
      setStatus('');
      render();
    } catch (e) {
      setStatus("Couldn't load the forecast. Check your connection and try again.", true);
      console.error(e);
    }
  }

  function setLocation(loc) {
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
      const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=en&countryCode=US`;
      const json = await (await fetch(url)).json();
      lastResults = json.results || [];
      if (!lastResults.length) {
        results.innerHTML = '<li class="muted">No US places match that. Try a nearby city.</li>';
        return;
      }
      results.replaceChildren(...lastResults.map((r) => {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = [r.name, r.admin1].filter(Boolean).join(', ');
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
    setLocation({ name: [r.name, r.admin1].filter(Boolean).join(', '), lat: r.latitude, lon: r.longitude });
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

  // ---------- toggles ----------
  document.querySelectorAll('[data-view]').forEach((b) => b.onclick = () => { state.view = b.dataset.view; savePrefs(); render(); });
  document.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => { state.mode = b.dataset.mode; savePrefs(); render(); });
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
  window.__wp = { sceneFor, miles, ART_W, ART_H };
})();
