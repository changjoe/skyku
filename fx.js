/* Skyku weather motion: rain, snow, sleet, hail, wind, fog, clouds and breeze
   drawn on a transparent canvas between the painting and the text.

   SkykuFX.attach(host, scene, night, windKmh) adds a canvas to host.
   SkykuFX.clear() drops all canvases; call it before re-rendering.
   Nothing moves for people whose device asks for reduced motion, and only
   canvases that are on screen are drawn. */
(() => {
  'use strict';

  const TAU = Math.PI * 2;
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  // Soft round sprite, drawn once and reused (much cheaper than shadowBlur).
  function sprite(size, stops) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    const r = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    stops.forEach(([at, color]) => r.addColorStop(at, color));
    g.fillStyle = r;
    g.fillRect(0, 0, size, size);
    return c;
  }
  // The blue-grey rim keeps flakes visible against pale winter skies.
  const FLAKE = sprite(48, [[0, 'rgba(255,255,255,1)'], [0.45, 'rgba(255,255,255,.95)'],
    [0.62, 'rgba(150,175,215,.35)'], [1, 'rgba(150,175,215,0)']]);
  const PUFF = {
    day: sprite(256, [[0, 'rgba(255,255,255,.5)'], [0.5, 'rgba(255,255,255,.2)'], [1, 'rgba(255,255,255,0)']]),
    shade: sprite(256, [[0, 'rgba(70,88,120,.4)'], [0.5, 'rgba(70,88,120,.16)'], [1, 'rgba(70,88,120,0)']]),
    night: sprite(256, [[0, 'rgba(165,180,215,.4)'], [0.5, 'rgba(165,180,215,.15)'], [1, 'rgba(165,180,215,0)']]),
  };

  // ---------- layers: each has step(dt, t) and draw(g) ----------

  // Things that fall. slope is sideways px per px down; the paintings' own rain
  // leans down and to the left, so slopes are negative.
  function falling(f, { per, max, slope, speed, make, paint }) {
    const n = Math.round(clamp(f.w * f.h / per, 8, max));
    const drops = [];
    const place = (d, anywhere) => {
      Object.assign(d, make());
      d.v = rand(speed[0], speed[1]) * d.z;
      const lean = Math.abs(slope) * f.h;
      d.x = rand(-20, f.w + lean + 20);
      d.y = anywhere ? rand(-f.h * 0.1, f.h) : rand(-f.h * 0.15, -10);
    };
    for (let i = 0; i < n; i++) { const d = {}; place(d, true); drops.push(d); }
    return {
      step(dt, t) {
        for (const d of drops) {
          d.y += d.v * dt;
          d.x += d.v * slope * f.gust * dt + (d.sway ? Math.sin(t * d.rate + d.phase) * d.sway * dt : 0);
          if (d.y > f.h + 20) place(d, false);
        }
      },
      draw(g) { paint(g, drops, slope * f.gust); },
    };
  }

  const streaks = (f, o) => falling(f, {
    ...o,
    make: () => ({ z: rand(0.55, 1) }),
    paint(g, drops, slope) {
      g.lineCap = 'round';
      // Two strokes per frame (far, near) instead of one per drop.
      for (const near of [false, true]) {
        g.beginPath();
        for (const d of drops) {
          if ((d.z > 0.78) !== near) continue;
          const len = o.len * d.z;
          g.moveTo(d.x, d.y);
          g.lineTo(d.x - slope * len, d.y - len);
        }
        g.lineWidth = near ? 1.5 : 0.9;
        g.strokeStyle = `rgba(${o.rgb},${near ? o.alpha : o.alpha * 0.6})`;
        g.stroke();
      }
    },
  });

  const flakes = (f, o) => falling(f, {
    ...o,
    make: () => {
      const z = rand(0.35, 1);
      return { z, r: o.size * z, sway: rand(8, 30) * z, rate: rand(0.5, 1.4), phase: rand(0, TAU) };
    },
    paint(g, drops) {
      for (const d of drops) {
        g.globalAlpha = 0.45 + 0.5 * d.z;
        g.drawImage(FLAKE, d.x - d.r, d.y - d.r, d.r * 2, d.r * 2);
      }
      g.globalAlpha = 1;
    },
  });

  const pellets = (f, o) => falling(f, {
    ...o,
    make: () => { const z = rand(0.5, 1); return { z, r: 2.6 * z }; },
    paint(g, drops, slope) {
      g.lineCap = 'round';
      g.strokeStyle = 'rgba(255,255,255,.28)';
      g.lineWidth = 1.6;
      g.beginPath();
      for (const d of drops) { g.moveTo(d.x, d.y); g.lineTo(d.x - slope * 16 * d.z, d.y - 16 * d.z); }
      g.stroke();
      g.fillStyle = 'rgba(255,255,255,.92)';
      g.beginPath();
      for (const d of drops) { g.moveTo(d.x + d.r, d.y); g.arc(d.x, d.y, d.r, 0, TAU); }
      g.fill();
    },
  });

  // A strip of mist that repeats sideways: billows with bright tops and shaded
  // undersides, so the motion shows even over pale, already foggy paintings.
  const mistCache = {};
  function mist(night) {
    const key = night ? 'night' : 'day';
    if (mistCache[key]) return mistCache[key];
    const W = 1400, H = 420;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const puff = (img, x, y, w, h, a) => {
      g.globalAlpha = a;
      for (const dx of [-W, 0, W]) g.drawImage(img, x + dx - w / 2, y - h / 2, w, h); // wraps
    };
    for (let bank = 0; bank < 9; bank++) {
      const bx = ((bank + rand(0.1, 0.9)) / 9) * W, by = H * rand(0.3, 0.7), size = rand(0.7, 1.2);
      for (let k = 0; k < 9; k++) {
        const x = bx + rand(-130, 130) * size, y = by + rand(-32, 32) * size;
        const w = rand(120, 250) * size, h = w * rand(0.32, 0.5);
        puff(PUFF.shade, x + 10, y + h * 0.35, w, h, night ? 0.5 : 0.42);
        puff(PUFF[key], x, y, w, h, 0.9);
      }
    }
    return (mistCache[key] = c);
  }

  // Layers of mist rolling past at different speeds. y and h are fractions of
  // the screen height; speed is px per second.
  function rolling(f, layers) {
    const img = mist(f.night);
    const rows = layers.map((l) => ({ ...l, x: rand(0, 1), phase: rand(0, TAU) }));
    const width = (l) => l.h * f.h * (img.width / img.height) * 1.25; // a little stretched
    return {
      step(dt) {
        for (const l of rows) l.x = (l.x + (l.speed * f.gust * dt) / width(l)) % 1;
      },
      draw(g, t) {
        for (const l of rows) {
          const w = width(l), y = l.y * f.h + Math.sin(t * 0.35 + l.phase) * f.h * 0.012;
          // a repeating pattern, because tiles drawn side by side show a seam
          l.pattern = l.pattern || g.createPattern(img, 'repeat-x');
          l.pattern.setTransform(new DOMMatrix([w / img.width, 0, 0, (l.h * f.h) / img.height, -l.x * w, y]));
          g.globalAlpha = l.alpha;
          g.fillStyle = l.pattern;
          g.fillRect(0, y, f.w, l.h * f.h);
        }
        g.globalAlpha = 1;
      },
    };
  }

  // Brush-like wisps that sweep across, bob, and end in a small curl.
  function gusts(f, { n, every, speed, alpha, top, bottom }) {
    const lines = Array.from({ length: n }, () => ({ wait: rand(0, every[1]) }));
    const start = (l) => {
      l.wait = 0;
      l.len = clamp(f.w * rand(0.25, 0.5), 90, 420);
      l.y = f.h * rand(top, bottom);
      l.amp = rand(5, 14);
      l.wave = rand(150, 260);
      l.v = rand(speed[0], speed[1]);
      l.head = f.w + 10;
      l.curl = Math.random() < 0.6;
    };
    const yAt = (l, x) => l.y + Math.sin(x / l.wave * TAU) * l.amp;
    return {
      step(dt) {
        for (const l of lines) {
          if (l.wait > 0) { l.wait -= dt; if (l.wait <= 0) start(l); continue; }
          l.head -= l.v * f.gust * dt;
          if (l.head < -l.len - 40) l.wait = rand(every[0], every[1]);
        }
      },
      draw(g) {
        g.lineCap = 'butt'; // round caps overlap and look beaded
        const parts = 30;
        for (const l of lines) {
          if (l.wait > 0) continue;
          for (let i = 0; i < parts; i++) { // fades in and out along its length
            const a = l.head + (i / parts) * l.len, b = l.head + ((i + 1) / parts) * l.len;
            g.strokeStyle = `rgba(255,255,255,${alpha * Math.sin(((i + 0.7) / (parts + 0.7)) * Math.PI)})`;
            g.lineWidth = 2.6;
            g.beginPath();
            g.moveTo(a, yAt(l, a));
            g.lineTo(b, yAt(l, b));
            g.stroke();
          }
          if (l.curl) {
            g.strokeStyle = `rgba(255,255,255,${alpha * 0.4})`;
            g.beginPath();
            g.arc(l.head, yAt(l, l.head) - 9, 9, Math.PI / 2, Math.PI * 1.75);
            g.stroke();
          }
        }
      },
    };
  }

  // Petals or leaves tumbling on the wind.
  function tumbling(f, { n, colors, size, speed, fall }) {
    const bits = [];
    const place = (b, anywhere) => {
      const z = rand(0.6, 1);
      Object.assign(b, {
        z, r: rand(size[0], size[1]) * z, color: colors[Math.floor(Math.random() * colors.length)],
        x: anywhere ? rand(0, f.w) : f.w + rand(10, f.w * 0.4), y: f.h * rand(0.2, 0.85),
        v: rand(speed[0], speed[1]) * z, drop: rand(fall[0], fall[1]),
        a: rand(0, TAU), spin: rand(-2.2, 2.2), flip: rand(0, TAU), rate: rand(1.2, 2.8),
      });
    };
    for (let i = 0; i < n; i++) { const b = {}; place(b, true); bits.push(b); }
    return {
      step(dt, t) {
        for (const b of bits) {
          b.x -= b.v * f.gust * dt;
          b.y += (b.drop + Math.sin(t * b.rate + b.flip) * 22) * dt;
          b.a += b.spin * dt;
          if (b.x < -20 || b.y > f.h + 20) place(b, false);
        }
      },
      draw(g, t) {
        for (const b of bits) {
          g.save();
          g.translate(b.x, b.y);
          g.rotate(b.a);
          g.scale(1, 0.35 + 0.65 * Math.abs(Math.sin(t * b.rate + b.flip)));
          g.globalAlpha = 0.85;
          g.fillStyle = b.color;
          g.beginPath();
          g.moveTo(-b.r, 0);
          g.quadraticCurveTo(0, -b.r * 0.95, b.r, 0);
          g.quadraticCurveTo(0, b.r * 0.95, -b.r, 0);
          g.fill();
          g.restore();
        }
      },
    };
  }

  function twinkles(f, { n, bottom }) {
    const stars = Array.from({ length: n }, () => ({
      x: rand(0, f.w), y: f.h * rand(0, bottom), r: rand(1.5, 3.6), rate: rand(0.5, 1.5), phase: rand(0, TAU),
    }));
    return {
      step() {},
      draw(g, t) {
        for (const s of stars) {
          const a = Math.max(0, Math.sin(t * s.rate + s.phase));
          if (a < 0.02) continue;
          g.globalAlpha = a * a * 0.9;
          g.drawImage(FLAKE, s.x - s.r, s.y - s.r, s.r * 2, s.r * 2);
        }
        g.globalAlpha = 1;
      },
    };
  }

  // A soft, slow glow in the clouds, 9 to 20 seconds apart. Deliberately never
  // a strobe: fast or bright flashing can trigger seizures.
  function lightning(f) {
    let wait = rand(3, 8), age = -1, x = 0;
    return {
      step(dt) {
        if (age < 0) { wait -= dt; if (wait <= 0) { age = 0; x = f.w * rand(0.15, 0.85); } return; }
        age += dt;
        if (age > 2.2) { age = -1; wait = rand(9, 20); }
      },
      draw(g) {
        if (age < 0) return;
        const a = 0.3 * (age < 0.35 ? age / 0.35 : Math.max(0, 1 - (age - 0.35) / 1.85) ** 2);
        const r = Math.max(f.w, f.h) * 0.75;
        const glow = g.createRadialGradient(x, f.h * 0.15, 0, x, f.h * 0.15, r);
        glow.addColorStop(0, `rgba(235,230,255,${a})`);
        glow.addColorStop(1, 'rgba(235,230,255,0)');
        g.fillStyle = glow;
        g.fillRect(0, 0, f.w, f.h);
      },
    };
  }

  // ---------- what each scene is made of ----------
  const PETALS = ['#f7b6c8', '#f49bb4', '#fbd3dd', '#a9c65a'];
  const LEAVES = ['#8fae4b', '#c9a545', '#6f8f3f', '#b5793c'];
  const few = (f, per, min, max) => Math.round(clamp(f.w / per, min, max));

  const SCENES = {
    rain: (f) => [
      streaks(f, { per: 3800, max: 360, slope: -0.36, speed: [720, 1050], len: 26, rgb: '225,235,250', alpha: 0.5 }),
    ],
    storm: (f) => [
      lightning(f),
      streaks(f, { per: 3200, max: 420, slope: -0.55, speed: [950, 1350], len: 32, rgb: '225,230,255', alpha: 0.5 }),
      gusts(f, { n: few(f, 240, 1, 7), every: [0.2, 1.4], speed: [650, 950], alpha: 0.65, top: 0.25, bottom: 0.85 }),
      tumbling(f, { n: few(f, 90, 3, 18), colors: LEAVES, size: [7, 12], speed: [330, 560], fall: [20, 70] }),
    ],
    snow: (f) => [
      flakes(f, { per: 4800, max: 300, slope: -0.18, speed: [45, 100], size: 7 }),
    ],
    sleet: (f) => [
      streaks(f, { per: 9000, max: 150, slope: -0.36, speed: [560, 800], len: 16, rgb: '225,235,250', alpha: 0.5 }),
      flakes(f, { per: 15000, max: 90, slope: -0.3, speed: [150, 240], size: 4.5 }),
    ],
    hail: (f) => [
      pellets(f, { per: 9500, max: 140, slope: -0.42, speed: [620, 900] }),
      streaks(f, { per: 14000, max: 90, slope: -0.42, speed: [720, 1000], len: 20, rgb: '225,235,250', alpha: 0.35 }),
    ],
    fog: (f) => [
      rolling(f, [
        { y: 0.2, h: 0.4, speed: 34, alpha: 0.6 },
        { y: 0.42, h: 0.38, speed: 58, alpha: 0.7 },
        { y: 0.64, h: 0.42, speed: 92, alpha: 0.75 },
      ]),
    ],
    cloudy: (f) => [
      rolling(f, [
        { y: 0.04, h: 0.34, speed: 26, alpha: 0.5 },
        { y: 0.2, h: 0.3, speed: 44, alpha: 0.5 },
      ]),
    ],
    'partly-cloudy': (f) => [
      rolling(f, [{ y: 0.1, h: 0.3, speed: 34, alpha: 0.45 }]),
      gusts(f, { n: few(f, 700, 1, 2), every: [2, 6], speed: [150, 230], alpha: 0.65, top: 0.3, bottom: 0.75 }),
    ],
    sunny: (f) => (f.night ? [
      twinkles(f, { n: few(f, 45, 6, 32), bottom: 0.5 }),
      gusts(f, { n: 1, every: [6, 14], speed: [130, 190], alpha: 0.35, top: 0.45, bottom: 0.75 }),
    ] : [
      gusts(f, { n: few(f, 300, 1, 5), every: [1, 4], speed: [150, 240], alpha: 0.8, top: 0.25, bottom: 0.8 }),
      tumbling(f, { n: few(f, 70, 3, 22), colors: PETALS, size: [7, 11.5], speed: [38, 85], fall: [5, 18] }),
    ]),
  };

  // ---------- canvases and the shared animation loop ----------
  let fields = [];
  let raf = 0, last = 0;

  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const f = fields.find((x) => x.canvas === e.target);
      if (f) f.visible = e.isIntersecting;
    }
  });
  const sized = new ResizeObserver((entries) => {
    for (const e of entries) {
      const f = fields.find((x) => x.canvas === e.target);
      if (f) build(f);
    }
  });

  function build(f) {
    const w = f.canvas.clientWidth, h = f.canvas.clientHeight;
    if (!w || !h) return;
    // Phone browsers resize slightly as their toolbar hides; keep the particles.
    const small = f.layers && f.w === w && Math.abs(f.h - h) < 130;
    const scale = Math.min(window.devicePixelRatio || 1, 1.5);
    f.w = w; f.h = h; f.scale = scale;
    f.canvas.width = Math.round(w * scale);
    f.canvas.height = Math.round(h * scale);
    if (!small) f.layers = SCENES[f.scene](f);
  }

  function frame(now) {
    raf = 0;
    if (!fields.length) return;
    const dt = Math.min((now - last) / 1000, 0.05); // no jump after a hidden tab
    last = now;
    const t = now / 1000;
    for (const f of fields) {
      if (!f.visible || !f.layers) continue;
      // Wind breathes: two slow waves, stronger when the forecast wind is.
      f.gust = f.wind * (1 + 0.16 * Math.sin(t * 0.7) + 0.1 * Math.sin(t * 1.9 + 1));
      f.g.setTransform(f.scale, 0, 0, f.scale, 0, 0);
      f.g.clearRect(0, 0, f.w, f.h);
      for (const l of f.layers) { l.step(dt, t); l.draw(f.g, t); }
    }
    raf = requestAnimationFrame(frame);
  }

  function clear() {
    for (const f of fields) { seen.unobserve(f.canvas); sized.unobserve(f.canvas); f.canvas.remove(); }
    fields = [];
  }

  function attach(host, scene, night, windKmh) {
    if (reduced.matches || !SCENES[scene]) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'fx';
    canvas.setAttribute('aria-hidden', 'true');
    host.append(canvas);
    const wind = windKmh == null ? 1 : clamp(0.75 + windKmh / 50, 0.75, 1.5);
    fields.push({ canvas, g: canvas.getContext('2d'), scene, night, wind, gust: wind, visible: true });
    seen.observe(canvas);
    sized.observe(canvas);
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
  }

  reduced.addEventListener('change', () => { if (reduced.matches) clear(); });

  window.SkykuFX = { attach, clear };
})();
