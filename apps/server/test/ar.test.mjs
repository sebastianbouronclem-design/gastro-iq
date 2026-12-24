// Realidad aumentada: los modelos publicados no deben exigir extensiones que los visores de AR
// del móvil (Scene Viewer en Android, conversión a USDZ en iPhone) no siempre entienden.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { quantize, textureCompress } from '@gltf-transform/functions';
import sharp from 'sharp';
import { createApp } from '../server.mjs';
import { closeDb, q, one, toBuffer } from '../lib/db.mjs';
import { migrateModelsForAr, needsArFix, storeRaw } from '../lib/media.mjs';

let server; let base; let cookie = '';
before(async () => {
  const app = await createApp({ DATABASE_URL: 'pglite:memory', ADMIN_PASSWORD: 'clave-panel', SESSION_SECRET: 'secreto' });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ email: 'dueno@prueba.es', password: 'clave-panel' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
});
after(async () => { server.close(); await closeDb(); });

const glbJson = (buf) => JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8'));

/** Un GLB «antiguo»: vértices cuantizados y textura WebP (extensiones obligatorias). */
async function oldStyleGlb() {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.read(new URL('../../carta-lab/models/postre.glb', import.meta.url).pathname);
  // Textura para que haya algo que convertir
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 40, b: 30 } } }).png().toBuffer();
  const tex = doc.createTexture('t').setImage(new Uint8Array(png)).setMimeType('image/png');
  for (const m of doc.getRoot().listMaterials()) m.setBaseColorTexture(tex);
  await doc.transform(quantize(), textureCompress({ encoder: sharp, targetFormat: 'webp' }));
  return Buffer.from(await io.writeBinary(doc));
}

test('un modelo subido sale sin extensiones obligatorias, con textura JPEG', async () => {
  const old = await oldStyleGlb();
  assert.ok(needsArFix(old), 'el de partida exige extensiones');
  const form = new FormData();
  form.set('name', 'Prueba AR'); form.set('price', '9'); form.set('noAllergens', 'true');
  form.set('model', new Blob([old]), 'm.glb');
  form.set('widthCm', '24');
  const r = await fetch(`${base}/api/admin/dishes`, { method: 'POST', headers: { Cookie: cookie, Origin: base }, body: form });
  const body = await r.json();
  assert.equal(r.status, 201, JSON.stringify(body));
  assert.ok(Math.abs(body.model.widthCm - 24) < 0.3);
  const dish = await one('SELECT model_id FROM dishes WHERE id = $1', [body.id]);
  const buf = toBuffer((await one('SELECT bytes FROM media WHERE id = $1', [dish.model_id])).bytes);
  const json = glbJson(buf);
  assert.equal(json.extensionsRequired, undefined);
  assert.ok(!(json.extensionsUsed || []).some((e) => e !== 'KHR_materials_unlit'));
  assert.ok(json.images.every((i) => i.mimeType === 'image/jpeg'));
});

test('al arrancar, los modelos antiguos se adaptan una vez, sin cambiar su tamaño', async () => {
  const old = await oldStyleGlb();
  const id = await storeRaw('model', 'model/gltf-binary', old);
  await q('UPDATE dishes SET model_id = $2 WHERE id = $1', ['pasta', id]);
  await q(`DELETE FROM settings WHERE key = 'models_ar_v1'`);
  const before = glbJson(old);
  const r = await migrateModelsForAr();
  assert.ok(r.done >= 1);
  const dish = await one('SELECT model_id FROM dishes WHERE id = $1', ['pasta']);
  assert.notEqual(dish.model_id, id);
  const buf = toBuffer((await one('SELECT bytes FROM media WHERE id = $1', [dish.model_id])).bytes);
  assert.equal(needsArFix(buf), false);
  assert.equal(await one('SELECT id FROM media WHERE id = $1', [id]), null, 'el antiguo se borra');
  // Mismo tamaño: comparar la caja del modelo
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const { getBounds } = await import('@gltf-transform/core');
  const sizeOf = async (b) => { const d = await io.readBinary(new Uint8Array(b)); const bb = getBounds(d.getRoot().listScenes()[0]); return bb.max.map((v, i) => +(v - bb.min[i]).toFixed(4)); };
  assert.deepEqual(await sizeOf(buf), await sizeOf(old));
  assert.ok(before.extensionsRequired.length > 0);
  assert.deepEqual(await migrateModelsForAr(), { done: 0 }, 'solo una vez');
});
