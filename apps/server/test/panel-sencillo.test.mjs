// Reglas del panel de los restaurantes: qué toca hacer con cada plato, los tres primeros pasos y el alta en tres pantallas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Los navegadores piden los módulos con ?v=…; Node también los admite en la misma carpeta.
const { situacion, ordenar } = await import('../public/panel/platos.mjs');
const { pasos, pendientes, opciones, principales } = await import('../public/panel/inicio.mjs');
const { faltaEnPaso1 } = await import('../public/panel/nuevo.mjs');
const plato = (o) => ({ id: 'x', name: 'Ceviche', allergensKnown: true, published: true, model: null, draft: null, scanStatus: null, scanError: null, modelStatus: 'escaneado', ...o });

test('cada plato enseña una sola acción: la que toca', () => {
  const casos = [
    [{}, 'escanear', 'Escanear en 3D'],
    [{ model: 'm.glb' }, undefined, undefined, '3D listo'],
    [{ model: 'm.glb', draft: {} }, 'revisar', 'Revisar 3D nuevo'],
    [{ scanStatus: 'procesando' }, undefined, undefined, 'Creando el 3D'],
    [{ scanStatus: 'fallido', scanError: 'Faltó luz' }, 'escanear', 'Escanear otra vez', 'Faltó luz'],
    [{ scanStatus: 'fallido', scanError: 'No mejoró', model: 'm.glb' }, undefined, undefined, 'No mejoró'],
    [{ allergensKnown: false }, 'alergenos', 'Poner alérgenos'],
    [{ allergensKnown: false, scanStatus: 'en_cola' }, 'alergenos', 'Poner alérgenos', 'Fotos recibidas, esperando turno'],
  ];
  for (const [d, tarea, boton, texto] of casos) { const s = situacion(plato(d)); assert.deepEqual([s.tarea, s.boton, s.texto], [tarea, boton, texto], JSON.stringify(d)); }
});

test('un 3D hecho con IA nunca se presenta como escaneado', () => {
  assert.match(situacion(plato({ model: 'm', modelStatus: 'ia' })).texto, /IA/);
  assert.notEqual(situacion(plato({ model: 'm', modelStatus: 'provisional' })).texto, '3D listo');
});

test('los que esperan revisión van primero y el resto conserva el orden de la carta', () => {
  const l = [plato({ id: 'a' }), plato({ id: 'b' }), plato({ id: 'c', draft: {} })];
  assert.deepEqual(ordenar(l).map((d) => d.id), ['c', 'a', 'b']);
});

test('primeros pasos: plato, escaneo y QR, sin hacer esperar mientras se crea el 3D', () => {
  assert.equal(pasos([], false).activo, 'plato');
  assert.equal(pasos([plato()], false).activo, 'escaneo');
  assert.equal(pasos([plato({ scanStatus: 'en_cola' })], false).activo, 'qr');
  const listo = pasos([plato({ draft: {} })], false);
  assert.equal(listo.activo, 'escaneo'); assert.ok(listo.lista[1].revisar);
  assert.equal(pasos([plato({ model: 'm' })], false).activo, 'qr');
  assert.equal(pasos([plato({ model: 'm' })], true).completo, true);
  assert.equal(pasos([plato({ model: 'm', modelStatus: 'provisional' })], true).completo, false, 'un 3D de ejemplo no cuenta');
  assert.ok(pasos([plato({ scanStatus: 'fallido', scanError: 'Faltó luz' })], false).lista[1].fallo);
});

test('pendiente es lo que necesita una decisión, no que a un plato le falte el 3D', () => {
  const r = pendientes([plato({ id: 'sin' }), plato({ id: 'al', allergensKnown: false }), plato({ id: 're', draft: {} }), plato({ id: 'ok', model: 'm' })]);
  assert.deepEqual(r.map((x) => x.d.id), ['re', 'al']);
});

test('alta: nombre, precio y categoría', () => {
  const ok = { name: 'Ceviche', price: '42,50', category: 'Fondos' };
  assert.equal(faltaEnPaso1(ok), null);
  assert.equal(faltaEnPaso1({ ...ok, price: '0' }), null);
  for (const [k, v] of [['name', ' '], ['price', ''], ['price', 'doce'], ['price', '-1'], ['price', '10001'], ['category', '']]) assert.equal(faltaEnPaso1({ ...ok, [k]: v })[0], k);
});

test('menú según quién entra, y toda opción tiene su pantalla', async () => {
  const ids = (r) => opciones(r).flatMap(([, l]) => l.map(([id]) => id));
  const dueno = ids({ owner: true, seller: false }), equipo = ids({ owner: false, seller: false }), comercial = ids({ owner: false, seller: true });
  for (const id of ['equipo', 'restaurante', 'diseno', 'idiomas', 'actividad', 'motor']) { assert.ok(dueno.includes(id)); assert.ok(!equipo.includes(id)); }
  assert.deepEqual(comercial, ['avisos', 'cuenta']);
  assert.ok(!principales({ seller: true }).some(([id]) => id === 'inicio'), 'un comercial no puede pedir las visitas que usa el inicio');
  const js = await readFile(new URL('../public/panel/panel.js', import.meta.url), 'utf8');
  for (const id of [...dueno, ...principales({}).map(([x]) => x)]) assert.match(js, new RegExp(`\\b${id}: \\(\\) =>`), id);
});
