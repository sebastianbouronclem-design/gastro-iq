#!/usr/bin/env node
/**
 * make-posters.mjs — Genera la foto de cada plato (WebP) renderizando su modelo 3D.
 *
 * Se usa como miniatura en la carta y como imagen de respaldo si el 3D no carga.
 * Cuando haya fotos reales de los platos, sustitúyelas en apps/carta-lab/posters/.
 *
 * Requisitos: Chrome o Chromium instalado.
 * Uso:   node make-posters.mjs [ruta-al-sitio] [ruta-de-chrome]
 */
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';

const site = resolve(process.argv[2] || '../apps/carta-lab');
const chromePath = process.argv[3] || process.env.CHROME_PATH || '/usr/bin/google-chrome';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json',
  '.glb': 'model/gltf-binary', '.css': 'text/css', '.webp': 'image/webp', '.png': 'image/png' };

const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path === '/__poster.html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><script type="module" src="/vendor/model-viewer.min.js"></script>
        <style>body{margin:0}model-viewer{width:600px;height:600px;background:transparent}</style>
        <model-viewer id="v" environment-image="neutral" shadow-intensity="1"
          camera-orbit="30deg 62deg auto" interaction-prompt="none"></model-viewer>`);
      return;
    }
    const file = join(site, path);
    if (!file.startsWith(site)) throw new Error('fuera del sitio');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end();
  }
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

const menu = JSON.parse(await readFile(join(site, 'menu.json'), 'utf8'));
const browser = await chromium.launch({
  executablePath: chromePath,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 600, height: 600 } });
await page.goto(`${base}/__poster.html`);
await mkdir(join(site, 'posters'), { recursive: true });

for (const dish of menu.dishes) {
  if (!dish.model || !dish.poster) continue;
  const dataUrl = await page.evaluate(async (src) => {
    const v = document.getElementById('v');
    await customElements.whenDefined('model-viewer');
    await new Promise((ok, ko) => {
      const done = () => { v.removeEventListener('load', done); ok(); };
      v.addEventListener('load', done);
      v.addEventListener('error', (e) => ko(new Error(`No carga ${src}`)), { once: true });
      v.src = src;
    });
    await new Promise((r) => setTimeout(r, 400));
    const blob = await v.toBlob({ mimeType: 'image/webp', qualityArgument: 0.85, idealAspect: false });
    return await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
  }, `/${dish.model}`);
  const out = join(site, dish.poster);
  await writeFile(out, Buffer.from(dataUrl.split(',')[1], 'base64'));
  console.log(`✓ ${dish.poster}`);
}

await browser.close();
server.close();
