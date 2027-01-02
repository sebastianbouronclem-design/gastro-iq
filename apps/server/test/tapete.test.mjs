// Tapete de escaneo: disposición, lectura de marcadores en el móvil, posición de la cámara y guía.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { tapete, Localizador, Cobertura, ANILLOS, OBJETIVO, escalaImpresa } from '../public/panel/tapete.mjs';
import { leer } from '../public/panel/tapete-worker.mjs';
import { MAX_PHOTO_FRAMES } from '../lib/modelos3d/fotogramas.mjs';

globalThis.document ??= {}; // captura.mjs solo usa el documento al abrir la cámara
const { consejo } = await import('../public/panel/captura.mjs');
const datos = JSON.parse(await readFile(new URL('../../carta-lab/tapete/tapete.json', import.meta.url), 'utf8'));

/** Imagen de un tapete visto desde una posición conocida (píxel a píxel, sin librerías 3D). */
async function vista(formato, { azimut, elevacion, distancia, f = 0.8, w = 720, h = 1280 }) {
  const { tags } = tapete(formato), lado = Math.max(w, h), a = azimut * Math.PI / 180, e = elevacion * Math.PI / 180;
  const C = [distancia * Math.cos(e) * Math.cos(a), distancia * Math.cos(e) * Math.sin(a), -distancia * Math.sin(e)]; // y del papel hacia abajo, z hacia dentro de la mesa
  const n = Math.hypot(...C), z = C.map((v) => -v / n), cruz = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  let x = cruz([0, 0, 1], z); const m = Math.hypot(...x); x = x.map((v) => v / m);
  const y = cruz(z, x), data = Buffer.alloc(w * h * 4, 255), F = f * lado, S = 2;
  const celdas = [...tags].map(([id, [tx, ty, l]]) => ({ tx, ty, l, bits: datos.codigos[id] }));
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    let s = 0;
    for (let k = 0; k < S * S; k++) {
      const p = (u + (k % S + 0.5) / S - w / 2) / F, q = (v + (Math.floor(k / S) + 0.5) / S - h / 2) / F;
      const d = [0, 1, 2].map((i) => p * x[i] + q * y[i] + z[i]);
      if (d[2] <= 0) { s += 120; continue; }
      const t = -C[2] / d[2], X = C[0] + t * d[0], Y = C[1] + t * d[1];
      const c = celdas.find((o) => Math.abs(X - o.tx) < o.l / 2 && Math.abs(Y - o.ty) < o.l / 2);
      if (!c) { s += 235; continue; }
      const i = Math.floor((X - c.tx + c.l / 2) / c.l * 8), j = Math.floor((Y - c.ty + c.l / 2) / c.l * 8);
      s += i > 0 && j > 0 && i < 7 && j < 7 && c.bits[(j - 1) * 6 + i - 1] === '1' ? 235 : 30;
    }
    data.fill(s / (S * S), (v * w + u) * 4, (v * w + u) * 4 + 3);
  }
  return { width: w, height: h, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) };
}

test('el móvil y el PDF usan la misma disposición, sin marcadores encimados', () => {
  for (const [f, t] of Object.entries(datos.formatos)) {
    const mio = tapete(f);
    assert.equal(mio.tags.size, t.tags.length);
    for (const [id, x, y, lado] of t.tags) {
      const [a, b, l] = mio.tags.get(id);
      assert.ok(Math.hypot(a - x, b - y) < 0.02 && l === lado, `${f} ${id}`);
      assert.ok(Math.abs(x) + lado / 2 < t.ancho / 2 - 5 && Math.abs(y) + lado / 2 < t.alto / 2 - 5, 'dentro del papel imprimible');
      for (const [o, p, q, l2] of t.tags) if (o !== id) assert.ok(Math.max(Math.abs(p - x), Math.abs(q - y)) > (l2 + lado) / 2 + 2, `${f}: ${id} y ${o} se tocan`);
    }
  }
});

test('lee los marcadores y sitúa la cámara a cualquier altura, con luz mala incluida', async () => {
  const loc = new Localizador();
  for (const [formato, azimut, elevacion, distancia] of [['A2', 90, 45, 620], ['A2', 200, 40, 560], ['A2', 10, 24, 600], ['A2', 300, 66, 640], ['A3', 135, 40, 430]]) {
    const img = await vista(formato, { azimut, elevacion, distancia });
    for (let k = 0; k < 6; k++) loc.situar(leer(img), img.width, img.height); // aprende la focal
    const p = loc.situar(leer(img), img.width, img.height);
    assert.ok(p, `${formato} ${azimut}/${elevacion}`);
    assert.equal(p.formato, formato);
    assert.ok(Math.abs(p.elevacion - elevacion) < 3, `elevación ${p.elevacion} en ${elevacion}`);
    assert.ok(Math.abs((p.azimut - azimut + 540) % 360 - 180) < 2, `azimut ${p.azimut} en ${azimut}`);
  }
  const { width, height, data } = await vista('A2', { azimut: 60, elevacion: 42, distancia: 600 });
  // Poca luz, bombilla cálida, desenfoque y compresión.
  const mala = await sharp(Buffer.from(data.buffer), { raw: { width, height, channels: 4 } }).removeAlpha().linear([0.42, 0.33, 0.2], [18, 14, 10]).blur(1.1).jpeg({ quality: 45 }).toBuffer();
  const raw = await sharp(mala).ensureAlpha().raw().toBuffer();
  assert.ok(loc.situar(leer({ width, height, data: new Uint8ClampedArray(raw) }), width, height));
  assert.equal(loc.situar(leer({ width: 320, height: 320, data: new Uint8ClampedArray(320 * 320 * 4).fill(128) }), 320, 320), null);
});

test('una lectura falsa no mueve la cámara', async () => {
  const loc = new Localizador(), img = await vista('A2', { azimut: 90, elevacion: 45, distancia: 600 });
  const marcas = leer(img), antes = loc.situar(marcas, img.width, img.height);
  marcas[0] = { ...marcas[0], corners: marcas[0].corners.map((c) => ({ x: c.x + 90, y: c.y - 70 })) };
  const p = loc.situar(marcas, img.width, img.height);
  assert.ok(Math.abs(p.azimut - antes.azimut) < 1.5 && Math.abs(p.elevacion - antes.elevacion) < 3);
});

test('la guía lleva por las tres alturas y termina sin pasarse del máximo de fotos', () => {
  assert.ok(OBJETIVO <= MAX_PHOTO_FRAMES && OBJETIVO >= 48);
  const cob = new Cobertura(), pose = { azimut: 90, elevacion: 64, radio: 0.25, tags: 12, centro: [0.5, 0.5] };
  assert.match(consejo(null, cob).texto, /tapete/);
  assert.match(consejo({ ...pose, radio: 0.1 }, cob).texto, /Acércate/);
  assert.match(consejo({ ...pose, centro: [0.1, 0.5] }, cob).texto, /centro/);
  let pasos = 0;
  while (!cob.terminado && pasos++ < 400) {
    const c = consejo(pose, cob);
    const celda = cob.celda(pose);
    if (cob.falta(celda)) { cob.marcar(celda); continue; }
    if (c.mover === 'baja') pose.elevacion -= 4;
    else if (c.mover === 'sube') pose.elevacion += 4;
    else pose.azimut = (pose.azimut + (c.destino.sentido > 0 ? 6 : 354)) % 360;
  }
  assert.ok(cob.terminado, `se queda en ${cob.total}`);
  assert.equal(cob.total, OBJETIVO);
  assert.deepEqual(ANILLOS.map((a, i) => cob.completo(i)), [true, true, true]);
  const casi = new Cobertura();
  casi.hechas.forEach((f) => f.fill(true)); casi.hechas[1][3] = false;
  assert.equal(casi.suficiente(), true);
  casi.hechas[1][4] = false;
  assert.equal(casi.suficiente(), false);
});

test('escala de impresión', () => {
  assert.equal(escalaImpresa('10'), 1);
  assert.equal(escalaImpresa('9,7'), 0.97);
  assert.equal(escalaImpresa('7'), null);
  assert.equal(escalaImpresa(''), null);
});

test('completar un 3D pide solo las vistas que enseñan cada zona tocada', async () => {
  const code = (await import('node:fs')).readFileSync(new URL('../public/panel/completar.mjs', import.meta.url), 'utf8').replace(/import \{ perspectiva.*\n/, '').replace("'./tapete.mjs'", `'${new URL('../public/panel/tapete.mjs', import.meta.url).href}'`);
  const { vistasDe } = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  const delante = vistasDe([{ p: { x: 0, z: 0.12 }, n: { x: 0, y: 0.1, z: 1 } }], 0.13); // la palabra FRENTE está hacia z+
  assert.ok(delante.size >= 10 && delante.size <= 20);
  for (const c of delante) { const [i, k] = c.split(':').map(Number), g = (k + 0.5) * 360 / ANILLOS[i].tramos; assert.ok(Math.abs(g - 90) <= 50, `${c} a ${g}°`); }
  const centro = vistasDe([{ p: { x: 0.01, z: 0 }, n: { x: 0, y: 1, z: 0 } }], 0.13);
  assert.ok([...centro].every((c) => !c.startsWith('2:')), 'el centro no se ve a ras de mesa');
  const cob = new Cobertura(ANILLOS, delante);
  assert.deepEqual([cob.objetivo, cob.total, cob.suficiente(), cob.terminado], [delante.size, 0, false, false]);
  assert.equal(cob.falta({ anillo: 1, tramo: 18 }), false, 'el lado de atrás no se pide');
  for (const c of delante) { const [anillo, tramo] = c.split(':').map(Number); assert.ok(cob.marcar({ anillo, tramo })); }
  assert.equal(cob.terminado, true);
});
