// Diseño de la carta: estilos, letras, colores (contraste), movimiento, logo y theme.css.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { closeDb } from '../lib/base/db.mjs';
import { FONTS, PRESETS, presetTheme, checkTheme, themeCss, themeVars, contrast, normalizeTheme, DEFAULT_PRESET } from '../../carta-lab/theme.mjs';

const CARTA = new URL('../../carta-lab/', import.meta.url);
let server; let base; let cookie = '';
before(async () => {
  const app = await createApp({ DATABASE_URL: 'pglite:memory', ADMIN_PASSWORD: 'clave', SESSION_SECRET: 's' });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ email: 'dueno@prueba.es', password: 'clave' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
});
after(async () => { server.close(); await closeDb(); });

const admin = (path, opts = {}) => fetch(base + path, { ...opts, headers: { Cookie: cookie, Origin: base, ...(opts.headers || {}) } });
const putDesign = (body) => admin('/api/admin/design', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('los estilos listos se leen bien: texto, secundario, botones y alérgenos ≥ 4,5:1', () => {
  for (const id of Object.keys(PRESETS)) {
    const t = presetTheme(id);
    const v = themeVars(t);
    assert.equal(t.preset, id);
    assert.deepEqual(checkTheme(t).errors, [], id);
    for (const [fg, bg, what] of [[t.text, t.bg, 'texto/fondo'], [t.text, t.surface, 'texto/tarjeta'], [v['--muted'], t.surface, 'secundario'],
      [v['--accent-ink'], t.accent, 'botón'], [t.text, v['--allergen-bg'], 'alérgenos']]) {
      assert.ok(contrast(fg, bg) >= 4.5, `${id}: ${what} ${contrast(fg, bg).toFixed(2)}`);
    }
  }
});

test('el texto de los botones se lee bien con cualquier color principal', () => {
  for (let i = 0; i < 2000; i += 1) {
    const accent = `#${(i * 8388.607 | 0).toString(16).padStart(6, '0').slice(-6)}`;
    const v = themeVars({ accent });
    assert.ok(contrast(v['--accent-ink'], accent) >= 4.5, accent);
  }
});

test('valores no válidos se descartan; las letras decorativas no se aceptan para textos', () => {
  const t = normalizeTheme({ bg: 'red', text: '#12', bodyFont: 'bebas', headingFont: 'no-existe', motion: 'loco', radius: 'x' });
  const d = presetTheme(DEFAULT_PRESET);
  assert.equal(t.bg, d.bg);
  assert.equal(t.text, d.text);
  assert.equal(t.bodyFont, d.bodyFont);
  assert.equal(t.headingFont, d.headingFont);
  assert.equal(t.motion, d.motion);
  assert.equal(t.preset, DEFAULT_PRESET);
  assert.equal(normalizeTheme({ ...d, accent: '#123456' }).preset, 'custom');
});

test('todas las letras existen en fonts/ con su licencia', () => {
  for (const [id, f] of Object.entries(FONTS)) {
    for (const [file] of f.files) assert.ok(existsSync(new URL(`fonts/${file}`, CARTA)), `${id}: ${file}`);
  }
  assert.ok(existsSync(new URL('fonts/licencias/inter.txt', CARTA)));
});

test('theme.css estático = diseño por defecto (para GitHub Pages)', () => {
  assert.equal(readFileSync(new URL('theme.css', CARTA), 'utf8'), themeCss(presetTheme(DEFAULT_PRESET)));
});

test('guardar un estilo cambia /theme.css; solo carga las letras elegidas', async () => {
  const before0 = await fetch(`${base}/theme.css`);
  assert.match(before0.headers.get('content-type'), /text\/css/);
  assert.equal(before0.headers.get('cache-control'), 'no-cache');
  const res = await putDesign({ ...presetTheme('bistro'), accent: '#7a1f10' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.theme.preset, 'custom');
  assert.equal(body.theme.accent, '#7a1f10');
  const css = await fetch(`${base}/theme.css`).then((r) => r.text());
  assert.match(css, /--accent: #7a1f10;/);
  assert.match(css, /GIQ Playfair Display/);
  assert.match(css, /GIQ Lora/);
  assert.doesNotMatch(css, /GIQ Inter/);
  const font = await fetch(`${base}/fonts/lora-latin-wght-normal.woff2`);
  assert.equal(font.status, 200);
  assert.match(font.headers.get('cache-control'), /max-age=2592000/);
});

test('no se puede guardar un diseño ilegible; el visitante no puede cambiar el diseño', async () => {
  const bad = await putDesign({ ...presetTheme('clasico'), text: '#dddddd' });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /se lee mal/);
  const css = await fetch(`${base}/theme.css`).then((r) => r.text());
  assert.doesNotMatch(css, /--ink: #dddddd/);
  const anon = await fetch(`${base}/api/admin/design`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(presetTheme('elegante')) });
  assert.equal(anon.status, 401);
});

test('logo: se sube como WebP ≤ 600 px con transparencia, aparece en la carta y se puede quitar', async () => {
  const png = await sharp({ create: { width: 1600, height: 800, channels: 4, background: { r: 200, g: 16, b: 46, alpha: 0.5 } } }).png().toBuffer();
  const fd = new FormData();
  fd.append('photo', new Blob([png], { type: 'image/png' }), 'logo.png');
  const up = await admin('/api/admin/design/logo', { method: 'POST', body: fd });
  assert.equal(up.status, 200);
  const { logo } = await up.json();
  assert.match(logo, /^\/media\/[\w-]+\.webp\?v=\d+$/);
  const menu = await fetch(`${base}/menu.json`).then((r) => r.json());
  assert.equal(`/${menu.restaurant.logo}`, logo);
  const img = Buffer.from(await fetch(base + logo).then((r) => r.arrayBuffer()));
  const meta = await sharp(img).metadata();
  assert.equal(meta.format, 'webp');
  assert.equal(meta.width, 600);
  assert.equal(meta.hasAlpha, true);
  const del = await admin('/api/admin/design/logo', { method: 'DELETE' });
  assert.equal((await del.json()).logo, null);
  assert.equal((await fetch(base + logo)).status, 404);
  assert.equal((await fetch(`${base}/menu.json`).then((r) => r.json())).restaurant.logo, null);
});
