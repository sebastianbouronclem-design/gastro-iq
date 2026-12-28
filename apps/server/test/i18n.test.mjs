// Carta multilingüe y moneda del visitante (traductor y BCE simulados).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../server.mjs';
import { closeDb } from '../lib/base/db.mjs';

let mock; let mockBase; let server; let base; let cookie = ''; let quota = false; let calls = 0; let solDown = false; let solCalls = 0;
before(async () => {
  mock = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/translate') {
      calls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (quota) return res.end(JSON.stringify({ responseStatus: 429, responseDetails: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY' }));
      const lang = url.searchParams.get('langpair').split('|')[1];
      return res.end(JSON.stringify({ responseStatus: 200, responseData: { translatedText: `[${lang}] ${url.searchParams.get('q')}` } }));
    }
    if (url.pathname === '/ecb') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      return res.end(`<gesmes:Envelope><Cube><Cube time='2026-12-12'><Cube currency='USD' rate='1.0850'/><Cube currency='JPY' rate='162.30'/><Cube currency='GBP' rate='0.8420'/><Cube currency='MXN' rate='19.10'/><Cube currency='CHF' rate='0.9400'/></Cube></Cube></gesmes:Envelope>`);
    }
    if (url.pathname === '/sol') { solCalls += 1; if (solDown) { res.writeHead(500); return res.end(); } return res.end(JSON.stringify({ date: '2026-12-12', base: 'EUR', quote: 'PEN', rate: 3.7318 })); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => mock.listen(0, r));
  mockBase = `http://127.0.0.1:${mock.address().port}`;
  const app = await createApp({ DATABASE_URL: 'pglite:memory', ADMIN_PASSWORD: 'clave', SESSION_SECRET: 's', TRANSLATE_URL: `${mockBase}/translate`, RATES_URL: `${mockBase}/ecb`, SOL_RATE_URL: `${mockBase}/sol` });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ email: 'dueno@prueba.es', password: 'clave' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
});
after(async () => { server.close(); mock.close(); await closeDb(); });

const admin = (path, opts = {}) => fetch(base + path, { ...opts, headers: { Cookie: cookie, Origin: base, ...(opts.headers || {}) } });
const menu = (lang) => fetch(`${base}/menu.json${lang ? `?lang=${lang}` : ''}`).then((r) => r.json());

test('por defecto: español e inglés; alérgenos traducidos a mano; idioma no activo cae en español', async () => {
  const en = await menu('en');
  assert.equal(en.lang, 'en');
  assert.deepEqual(en.languages.map((l) => l.code), ['es', 'en']);
  assert.equal(en.allergenNames.lacteos, 'Milk');
  assert.equal(en.allergenNames.frutos_cascara, 'Tree nuts');
  assert.equal(en.dishes[0].name, 'Hamburguesa clásica', 'sin traducción se muestra el español');
  const fr = await menu('fr');
  assert.equal(fr.lang, 'es');
  assert.equal(fr.allergenNames.lacteos, 'Lácteos');
});

test('activar francés y traducir automáticamente todo lo que falta', async () => {
  const res = await admin('/api/admin/languages', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ languages: ['en', 'fr', 'xx'] }) });
  assert.deepEqual((await res.json()).languages, ['es', 'en', 'fr']);
  const tr = await admin('/api/admin/translate-missing', { method: 'POST' });
  const body = await tr.json();
  assert.equal(tr.status, 200, JSON.stringify(body));
  assert.ok(body.translated > 10);
  const fr = await menu('fr');
  assert.equal(fr.lang, 'fr');
  assert.equal(fr.allergenNames.huevos, 'Œufs');
  const burger = fr.dishes.find((d) => d.id === 'hamburguesa');
  assert.equal(burger.name, '[fr] Hamburguesa clásica');
  assert.equal(burger.autoTranslated, true);
  assert.ok(burger.ingredients[0].startsWith('[fr]'));
  assert.ok(fr.categories.every((c) => c.name.startsWith('[fr]')));
  assert.match(fr.restaurant.tagline, /^\[fr\]/);
  const before = calls;
  await admin('/api/admin/translate-missing', { method: 'POST' });
  assert.equal(calls, before, 'lo ya traducido no se vuelve a traducir');
});

async function edit(id, extra) {
  const list = (await (await admin('/api/admin/dishes')).json()).dishes;
  const d = list.find((x) => x.id === id);
  const form = new FormData();
  form.set('name', d.name); form.set('category', d.categoryName); form.set('price', String(d.priceCents / 100));
  form.set('description', d.description); form.set('portion', d.portion); form.set('sizeLabel', d.sizeLabel);
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  const res = await admin(`/api/admin/dishes/${id}`, { method: 'PUT', body: form });
  assert.equal(res.status, 200, await res.clone().text());
}

test('una traducción escrita a mano no la pisa la automática', async () => {
  await edit('pizza', { tr_en_name: 'Margherita pizza', tr_en_description: 'Thin crust, tomato, fresh mozzarella and basil.' });
  const list = (await (await admin('/api/admin/dishes')).json()).dishes;
  assert.equal(list.find((d) => d.id === 'pizza').i18n.en.auto, false);
  await admin('/api/admin/translate-missing', { method: 'POST' });
  const en = await menu('en');
  const pizza = en.dishes.find((d) => d.id === 'pizza');
  assert.equal(pizza.name, 'Margherita pizza');
  assert.ok(!pizza.autoTranslated);
});

test('si cambia el texto en español, las traducciones automáticas se descartan', async () => {
  await edit('pasta', { name: 'Espaguetis boloñesa de la casa' });
  const list = (await (await admin('/api/admin/dishes')).json()).dishes;
  const pasta = list.find((d) => d.id === 'espaguetis-a-la-bolonesa' || d.id === 'pasta');
  assert.equal(pasta.i18n.fr, undefined);
  const fr = await menu('fr');
  assert.equal(fr.dishes.find((d) => d.id === 'pasta').name, 'Espaguetis boloñesa de la casa');
});

test('límite diario del traductor: aviso claro, sin romper nada', async () => {
  quota = true;
  await admin('/api/admin/languages', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ languages: ['en', 'fr', 'de'] }) });
  const res = await admin('/api/admin/translate-missing', { method: 'POST' });
  assert.equal(res.status, 429);
  assert.match((await res.json()).error, /límite diario/);
  quota = false;
});

test('traducir categorías a mano', async () => {
  const res = await admin('/api/admin/categories/i18n', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ principales: { en: 'Mains', de: 'Hauptgerichte' } }) });
  assert.equal(res.status, 200);
  const de = await menu('de');
  assert.equal(de.categories.find((c) => c.id === 'principales').name, 'Hauptgerichte');
});

test('tipos de cambio: el sol viene de otra fuente y, si falla, los demás siguen', async () => {
  const get = async () => { const res = await fetch(`${base}/api/rates`); return { cache: res.headers.get('cache-control'), ...await res.json() }; };
  solDown = true;
  const half = await get();
  assert.equal(half.rates.USD, 1.085);
  assert.equal(half.rates.PEN, undefined);
  assert.equal(half.cache, 'no-store', 'una respuesta incompleta no se guarda en el móvil');
  await get();
  assert.equal(solCalls, 1, 'no insiste en cada visita');
});

test('cambiar la moneda de la carta: sin convertir, o convirtiendo todos los precios una sola vez', async () => {
  const save = (body) => admin('/api/admin/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Casa Demo', demo: true, ...body }) });
  const prices = async () => (await menu()).dishes.map((d) => d.priceCents);
  const before = await prices();
  // Sin tipo de cambio no se toca nada.
  const fail = await save({ currency: 'PEN', convertir: true });
  assert.equal(fail.status, 503);
  assert.equal((await menu()).restaurant.currency, 'EUR');
  assert.deepEqual(await prices(), before);
  // Cinco minutos después, la fuente responde.
  solDown = false;
  const now = Date.now; Date.now = () => now() + 6 * 60_000;
  try {
    const r = await fetch(`${base}/api/rates`);
    assert.equal(r.headers.get('cache-control'), 'public, max-age=3600');
    assert.equal((await r.json()).rates.PEN, 3.7318);
  } finally { Date.now = now; }
  // Dos toques seguidos en «Guardar» convierten una vez.
  const both = await Promise.all([save({ currency: 'PEN', convertir: true }), save({ currency: 'PEN', convertir: true })]);
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  assert.equal((await menu()).restaurant.currency, 'PEN');
  assert.deepEqual(await prices(), before.map((c) => Math.round((c * 3.7318) / 10) * 10));
  await save({ currency: 'EUR', convertir: false });
  assert.deepEqual(await prices(), before.map((c) => Math.round((c * 3.7318) / 10) * 10), 'sin marcarlo, el número no cambia');
  assert.equal((await save({ currency: 'XXX', convertir: true })).status, 400);
});

test('la conversión se puede apagar', async () => {
  const off = await admin('/api/admin/languages', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ showFx: false }) });
  assert.equal((await off.json()).showFx, false);
  assert.equal((await menu('en')).showFx, false);
});
