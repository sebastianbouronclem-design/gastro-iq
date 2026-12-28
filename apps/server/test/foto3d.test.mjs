// 3D desde la foto: la foto del plato va a la cola y el ordenador del propietario (IA) devuelve el modelo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { closeDb, q } from '../lib/base/db.mjs';

let server; let base; let cookie = ''; let token = '';
before(async () => {
  const app = await createApp({ DATABASE_URL: 'pglite:memory', ADMIN_PASSWORD: 'clave-panel', SESSION_SECRET: 'secreto' });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ email: 'dueno@prueba.es', password: 'clave-panel' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
});
after(async () => { server.close(); await closeDb(); });

const admin = (path, opts = {}) => fetch(base + path, { ...opts, headers: { Cookie: cookie, Origin: base, ...(opts.headers || {}) } });
const worker = (path, body) => fetch(base + path, {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});
const dishes = async () => (await (await admin('/api/admin/dishes')).json()).dishes;
const photoForm = async (fields, { model } = {}) => {
  const jpg = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#c84' } }).jpeg().toBuffer();
  const form = new FormData();
  form.set('noAllergens', 'true');
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  form.set('photo', new Blob([jpg], { type: 'image/jpeg' }), 'plato.jpg');
  if (model) form.set('model', new Blob([model]), 'm.glb');
  return form;
};
const glb = await readFile(new URL('../../carta-lab/models/postre.glb', import.meta.url));

test('sin ordenador conectado no se puede pedir el 3D desde la foto, y subir foto no encola nada', async () => {
  const r = await admin('/api/admin/dishes/pizza/scan-foto', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /conecta tu ordenador/);
  const form = await photoForm({ name: 'Tortilla', priceCents: '900', categoryName: 'Entrantes', widthCm: '22' });
  const created = await (await admin('/api/admin/dishes', { method: 'POST', body: form })).json();
  assert.equal(created.foto3d, null);
});

test('con el ordenador conectado: pedir el 3D de un plato, recogerlo con IA y devolverlo a tamaño real', async () => {
  token = (await (await admin('/api/admin/worker/token', { method: 'POST' })).json()).token;
  const r = await admin('/api/admin/dishes/pizza/scan-foto', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 202, await r.clone().text());
  assert.equal((await r.json()).engine, 'ia');
  assert.equal((await admin('/api/admin/dishes/pizza/scan-foto', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 409, 'no dos a la vez');

  assert.equal((await worker('/api/worker/claim')).status, 204, 'un programa antiguo (solo Meshroom) no recibe trabajos de foto');
  const claim = await worker('/api/worker/claim', { engines: ['ia'] });
  assert.equal(claim.status, 200);
  const job = await claim.json();
  assert.equal(job.engine, 'ia');
  assert.equal(job.frames, 1);
  assert.ok(job.widthCm > 0);

  const zip = await fetch(`${base}/api/worker/scans/${job.id}/frames.zip`, { headers: { Authorization: `Bearer ${token}` } });
  const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.deepEqual(Object.keys(files), ['foto-001.webp'], 'la foto del plato, tal como se guardó');

  const form = new FormData();
  form.set('model', new Blob([glb]), 'm.glb');
  form.set('up', 'y');
  const done = await fetch(`${base}/api/worker/scans/${job.id}/result`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  assert.equal(done.status, 200, await done.clone().text());
  const pizza = (await dishes()).find((d) => d.id === 'pizza');
  assert.equal(pizza.modelStatus, 'ia');
  assert.equal(pizza.scanStatus, 'listo');
  const menu = await (await fetch(`${base}/menu.json`)).json();
  assert.equal(menu.dishes.find((d) => d.id === 'pizza').modelStatus, 'ia', 'la carta sabe que el 3D es de IA');
});

test('al subir una foto nueva ya no se pide un 3D con IA (solo escaneo guiado); tampoco con modelo o escaneo real', async () => {
  const created = await (await admin('/api/admin/dishes', { method: 'POST', body: await photoForm({ name: 'Croquetas', priceCents: '800', categoryName: 'Entrantes', widthCm: '20' }) })).json();
  assert.equal(created.foto3d, null);
  const withModel = await (await admin('/api/admin/dishes', { method: 'POST', body: await photoForm({ name: 'Flan', priceCents: '500', categoryName: 'Postres', widthCm: '12', modelStatus: 'escaneado' }, { model: glb }) })).json();
  assert.equal(withModel.foto3d, null);
  const noSize = await (await admin('/api/admin/dishes', { method: 'POST', body: await photoForm({ name: 'Pan', priceCents: '200', categoryName: 'Entrantes' }) })).json();
  assert.equal(noSize.foto3d, null);
  const flan = (await dishes()).find((d) => d.name === 'Flan');
  const upd = await (await admin(`/api/admin/dishes/${flan.id}`, { method: 'PUT', body: await photoForm({ name: 'Flan', priceCents: '500', categoryName: 'Postres', widthCm: '12', modelStatus: 'escaneado' }) })).json();
  assert.equal(upd.foto3d, null, 'no sustituye un escaneo real');
});

test('si la IA falla, el plato muestra un motivo claro y se borra la foto de la cola', async () => {
  const croq = (await dishes()).find((d) => d.name === 'Croquetas');
  await admin(`/api/admin/dishes/${croq.id}/scan-foto`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const job = await (await worker('/api/worker/claim', { engines: ['ia', 'local'] })).json();
  assert.equal(job.engine, 'ia');
  const r = await worker(`/api/worker/scans/${job.id}/fail`, { error: 'La IA no encontró un plato claro en la foto.' });
  assert.equal(r.status, 200);
  const d = (await dishes()).find((x) => x.id === job.dishId);
  assert.equal(d.scanStatus, 'fallido');
  assert.match(d.scanError, /^El motor 3D no pudo crear el 3D desde la foto: La IA no encontró/);
  assert.equal((await q('SELECT COUNT(*)::int AS n FROM scan_frames WHERE scan_id = $1', [job.id]))[0].n, 0);
});

test('varias fotos o fotogramas de vídeo, sin medidas: la IA elige la mejor y pasa a ser la foto del plato', async () => {
  // Plato sin foto ni medida
  const form0 = new FormData();
  for (const [k, v] of Object.entries({ noAllergens: 'true', name: 'Ensalada', priceCents: '1100', categoryName: 'Entrantes' })) form0.set(k, v);
  const dish = await (await admin('/api/admin/dishes', { method: 'POST', body: form0 })).json();
  const colors = ['#a52', '#3a5', '#25a'];
  const form = new FormData();
  for (const c of colors) {
    const jpg = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: c } }).jpeg().toBuffer();
    form.append('fotos', new Blob([jpg], { type: 'image/jpeg' }), 'f.jpg');
  }
  const r = await admin(`/api/admin/dishes/${dish.id}/scan-foto`, { method: 'POST', body: form });
  assert.equal(r.status, 202, await r.clone().text());
  const body = await r.json();
  assert.deepEqual([body.frames, body.widthCm], [3, 26]);
  let d = (await dishes()).find((x) => x.id === dish.id);
  assert.ok(d.poster, 'mientras tanto, la primera foto es la del plato');
  assert.equal(d.dimensions.widthCm, 26);
  const first = d.poster;

  // Vaciar la cola de trabajos anteriores de otras pruebas hasta llegar a este
  let job;
  for (;;) {
    job = await (await worker('/api/worker/claim', { engines: ['ia'] })).json();
    if (job.dishId === dish.id) break;
    await worker(`/api/worker/scans/${job.id}/fail`, { error: 'prueba' });
  }
  assert.equal(job.frames, 3);
  const zip = await fetch(`${base}/api/worker/scans/${job.id}/frames.zip`, { headers: { Authorization: `Bearer ${token}` } });
  const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.deepEqual(Object.keys(files), ['foto-001.jpg', 'foto-002.jpg', 'foto-003.jpg']);
  const meta = await sharp(Buffer.from(files['foto-001.jpg'])).metadata();
  assert.equal(meta.width, 3000, 'llega tal cual: el panel ya la envía a su tamaño');

  const res = new FormData();
  res.set('model', new Blob([glb]), 'm.glb');
  res.set('up', 'y');
  res.set('bestFrame', '2');
  assert.equal((await fetch(`${base}/api/worker/scans/${job.id}/result`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: res })).status, 200);
  d = (await dishes()).find((x) => x.id === dish.id);
  assert.equal(d.modelStatus, 'ia');
  assert.notEqual(d.poster, first, 'la mejor foto (la 3.ª) sustituye a la primera');
  const img = await sharp(Buffer.from(await (await fetch(`${base}/${d.poster}`)).arrayBuffer())).stats();
  assert.ok(img.channels[2].mean > img.channels[0].mean, 'es la foto azul');

  const bad = new FormData();
  bad.append('fotos', new Blob([Buffer.from('no es una imagen')]), 'x.jpg');
  const rb = await admin('/api/admin/dishes/hamburguesa/scan-foto', { method: 'POST', body: bad });
  assert.equal(rb.status, 400);
  assert.equal((await q(`SELECT COUNT(*)::int AS n FROM scans WHERE dish_id = 'hamburguesa' AND status = 'en_cola'`))[0].n, 0, 'nada encolado');
});

test('vídeo por tandas: con 20+ imágenes y un ordenador con COLMAP va a 3D real; si falla, respaldo con IA', async () => {
  const jpgs = await Promise.all(Array.from({ length: 22 }, (_, i) => sharp({ create: { width: 640, height: 480, channels: 3, background: { r: i * 10, g: 100, b: 50 } } }).jpeg().toBuffer()));
  const batch = (list) => { const f = new FormData(); for (const b of list) f.append('fotos', new Blob([b], { type: 'image/jpeg' }), 'f.jpg'); return f; };
  const capture = async (dishId, n) => {
    const { id } = await (await admin(`/api/admin/dishes/${dishId}/captura`, { method: 'POST' })).json();
    const a = await (await admin(`/api/admin/capturas/${id}/fotos`, { method: 'POST', body: batch(jpgs.slice(0, Math.min(n, 6))) })).json();
    let sent = a.frames;
    while (sent < n) sent = (await (await admin(`/api/admin/capturas/${id}/fotos`, { method: 'POST', body: batch(jpgs.slice(sent, Math.min(n, sent + 6))) })).json()).frames;
    assert.equal(sent, n);
    return (await admin(`/api/admin/capturas/${id}/listo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
  };
  const drain = async (want, engines) => {
    for (;;) {
      const r = await worker('/api/worker/claim', { engines });
      assert.equal(r.status, 200, 'debe haber trabajo');
      const job = await r.json();
      if (job.dishId === want) return job;
      await worker(`/api/worker/scans/${job.id}/fail`, { error: 'prueba' });
    }
  };

  // El ordenador aún no dice que sabe hacer «real»: 22 imágenes van a la IA.
  await worker('/api/worker/heartbeat', { name: 'portatil', engine: 'IA', engines: ['ia'], version: '0.3.0' });
  assert.equal((await capture('sushi', 22)).engine, 'ia');
  await drain('sushi', ['ia']).then((j) => worker(`/api/worker/scans/${j.id}/fail`, { error: 'prueba' }));

  // Con COLMAP: 22 imágenes → 3D real; 5 imágenes → IA.
  await worker('/api/worker/heartbeat', { name: 'portatil', engine: '3D real + IA', engines: ['ia', 'real', 'inventado'], version: '0.3.0' });
  const real = await capture('sushi', 22);
  assert.deepEqual([real.engine, real.frames], ['real', 22]);
  assert.equal((await admin('/api/admin/dishes/sushi/captura', { method: 'POST' })).status, 409, 'no dos a la vez');
  const job = await drain('sushi', ['ia', 'real']);
  assert.equal(job.engine, 'real');
  const res = new FormData();
  res.set('model', new Blob([glb]), 'm.glb'); res.set('engineUsed', 'real'); res.set('bestFrame', '3');
  assert.equal((await fetch(`${base}/api/worker/scans/${job.id}/result`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: res })).status, 200);
  assert.equal((await dishes()).find((d) => d.id === 'sushi').modelStatus, 'escaneado', 'fotogrametría = modelo real');

  const few = await capture('sushi', 5);
  assert.equal(few.engine, 'ia');
  const job2 = await drain('sushi', ['ia', 'real']);
  const res2 = new FormData();
  res2.set('model', new Blob([glb]), 'm.glb'); res2.set('engineUsed', 'ia');
  await fetch(`${base}/api/worker/scans/${job2.id}/result`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: res2 });
  assert.equal((await dishes()).find((d) => d.id === 'sushi').modelStatus, 'ia');

  // Cancelar una captura a medias
  const { id } = await (await admin('/api/admin/dishes/sushi/captura', { method: 'POST' })).json();
  assert.equal((await admin(`/api/admin/capturas/${id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await admin(`/api/admin/capturas/${id}/listo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 404);
});

test('app del ordenador: ver la cola, elegir qué procesar, mantenerlo reservado, devolverlo o descartarlo', async () => {
  await worker('/api/worker/heartbeat', { name: 'portatil', engine: '3D real + IA', engines: ['ia', 'real'], version: '0.4.0' });
  // Vaciar lo que haya quedado de otras pruebas
  for (;;) {
    const r = await worker('/api/worker/claim', { engines: ['ia', 'real', 'local'] });
    if (r.status === 204) break;
    await worker(`/api/worker/scans/${(await r.json()).id}/fail`, { error: 'limpieza' });
  }
  const ask = async (dishId) => (await admin(`/api/admin/dishes/${dishId}/scan-foto`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
  const a = await ask('pizza');
  const b = await ask('sushi');
  assert.ok(a.id && b.id, `dos peticiones en cola: ${JSON.stringify([a, b])}`);

  const get = (path) => fetch(base + path, { headers: { Authorization: `Bearer ${token}` } });
  let queue = await (await get('/api/worker/queue')).json();
  assert.deepEqual(queue.pending.map((s) => s.id), [a.id, b.id], 'pendientes por orden de llegada');
  assert.equal(queue.pending[0].dishName.length > 0, true);
  assert.equal((await fetch(base + '/api/worker/queue')).status, 401, 'sin clave no se ve la cola');

  // Elegir la segunda aunque la primera llegó antes
  const job = await (await worker('/api/worker/claim', { engines: ['ia', 'real'], scanId: b.id })).json();
  assert.equal(job.id, b.id);
  queue = await (await get('/api/worker/queue')).json();
  assert.deepEqual([queue.pending.map((s) => s.id), queue.processing.map((s) => s.id)], [[a.id], [b.id]]);
  assert.equal((await worker('/api/worker/claim', { engines: ['ia'], scanId: b.id })).status, 204, 'una reservada no se puede volver a pedir');

  // Mantener reservada (revisión) y devolverla a la cola
  assert.equal((await worker(`/api/worker/scans/${b.id}/keep`)).status, 200);
  assert.equal((await worker(`/api/worker/scans/${b.id}/release`)).status, 200);
  assert.equal((await worker(`/api/worker/scans/${b.id}/keep`)).status, 409, 'ya no está reservada');
  queue = await (await get('/api/worker/queue')).json();
  assert.deepEqual(queue.pending.map((s) => s.id), [a.id, b.id]);

  // Descartar tras revisar: el panel muestra un motivo claro
  await worker('/api/worker/claim', { engines: ['ia'], scanId: a.id });
  await worker(`/api/worker/scans/${a.id}/fail`, { discarded: true });
  queue = await (await get('/api/worker/queue')).json();
  const done = queue.recent.find((s) => s.id === a.id);
  assert.equal(done.status, 'fallido');
  assert.match(done.error, /Descartado durante la revisión/);
  await worker('/api/worker/claim', { engines: ['ia'], scanId: b.id });
  await worker(`/api/worker/scans/${b.id}/fail`, { error: 'limpieza' });
});
