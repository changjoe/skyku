#!/usr/bin/env node
// Renders the Haiku page as a phone wallpaper for every place in art/places.json.
//
// Usage: node tools/render_wallpapers.mjs <site-url> <out-dir>
//   e.g. node tools/render_wallpapers.mjs http://localhost:8765/ wallpapers
// Needs puppeteer-core and Chrome (CHROME_PATH, or google-chrome on PATH).
// Writes <out-dir>/<slug>.jpg (1179x2556, in the place's usual °F or °C) and <out-dir>/index.json.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const [site = 'http://localhost:8765/', outDir = 'wallpapers'] = process.argv.slice(2);
const places = JSON.parse(await readFile(new URL('../art/places.json', import.meta.url)));
const executablePath = process.env.CHROME_PATH
  || execSync('command -v google-chrome || command -v chromium || command -v chromium-browser').toString().trim();

await mkdir(outDir, { recursive: true });
const browser = await puppeteer.launch({
  executablePath,
  // The second flag blocks the visitor counter, so rendering never counts as visits.
  args: ['--no-sandbox', '--host-resolver-rules=MAP static.cloudflareinsights.com ~NOTFOUND'],
});
const done = [];
for (const p of places) {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 1200, height: 900 });
    // Start the app at this place, on the Haiku tab, as a returning visitor.
    const prefs = { v: 3, view: 'haiku', loc: { name: p.name, lat: p.lat, lon: p.lon } };
    await page.evaluateOnNewDocument((s) => localStorage.setItem('wp-prefs', s), JSON.stringify(prefs));
    await page.goto(`${site}?view=haiku`, { waitUntil: 'networkidle0', timeout: 60000 });
    const b64 = await page.evaluate(async () => {
      for (let i = 0; i < 60; i++) { // wait for the forecast and the Haiku render
        try {
          const png = await window.__wp.makeWallpaper();
          // Re-encode as JPEG: about a tenth of the PNG size, same look on a phone.
          const bmp = await createImageBitmap(png);
          const c = document.createElement('canvas');
          c.width = bmp.width; c.height = bmp.height;
          c.getContext('2d').drawImage(bmp, 0, 0);
          const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
          const a = new Uint8Array(await blob.arrayBuffer());
          let s = '';
          for (let j = 0; j < a.length; j += 8192) s += String.fromCharCode(...a.subarray(j, j + 8192));
          return btoa(s);
        } catch { await new Promise((r) => setTimeout(r, 500)); }
      }
      throw new Error('wallpaper not ready');
    });
    await writeFile(`${outDir}/${p.slug}.jpg`, Buffer.from(b64, 'base64'));
    done.push({ slug: p.slug, name: p.name, file: `${p.slug}.jpg` });
    console.log(`wrote ${p.slug}.jpg`);
  } catch (e) {
    console.error(`FAILED ${p.slug}: ${e.message}`);
  } finally {
    await page.close();
  }
}
await browser.close();
await writeFile(`${outDir}/index.json`, JSON.stringify({ updated: new Date().toISOString(), places: done }, null, 2) + '\n');
console.log(`${done.length}/${places.length} wallpapers rendered`);
if (!done.length) process.exit(1);
