// Envío del escaneo: continúa tras cerrar la pestaña, perder la red o reiniciarse el servidor, sin repetir ni perder fotos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearEnvios, almacenMemoria, retryUpload } from '../public/panel/envios.mjs';

const plato = { id: 'lomo', name: 'Lomo saltado' };
const falla = (status, message = `HTTP ${status}`) => Object.assign(new Error(message), status ? { status } : {});
const hasta = async (fn, ms = 3000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) assert.fail('no llegó: ' + fn); await new Promise((r) => setTimeout(r, 3)); } };
/** Móvil: el disco sobrevive a cerrar la pestaña. */
const disco = () => ({ ...almacenMemoria(), dura: true });
/** Servidor con las mismas reglas que lib/modelos3d/captura.mjs. */
function servidor() {
  const s = { capturas: new Map(), n: 0, red: true, pedidas: 0, terminadas: [], antes: null };
  const pasa = (op) => { if (!s.red) throw falla(0, 'offline'); s.antes?.(op); };
  const ver = (id) => { const c = s.capturas.get(id); if (!c) throw falla(404); return c; };
  s.api = {
    async abrir(p) { pasa('abrir'); for (const [k, c] of s.capturas) if (c.status === 'enviando') s.capturas.delete(k); s.capturas.set(++s.n, { plato: p, status: 'enviando', fotos: [] }); return { id: s.n }; },
    async estado(id) { pasa('estado'); const c = ver(id); return { status: c.status, frames: c.fotos.length }; },
    async fotos(id, blobs, desde) {
      pasa('fotos'); s.pedidas += blobs.length; const c = ver(id); if (c.status !== 'enviando') throw falla(404);
      if (desde > c.fotos.length) throw falla(409);
      if (desde < c.fotos.length) { if (blobs.some((b, i) => c.fotos[desde + i] !== b)) throw falla(409); return { frames: desde + blobs.length }; }
      c.fotos.push(...blobs); s.despues?.('fotos'); return { frames: c.fotos.length };
    },
    async listo(id, cuerpo) { pasa('listo'); const c = ver(id); if (c.fotos.length !== cuerpo.expected) throw falla(409); c.status = 'en_cola'; c.cuerpo = cuerpo; s.terminadas.push(id); s.despues?.('listo'); return { frames: c.fotos.length, engine: 'real' }; },
    async cancelar(id) { s.capturas.delete(id); },
  };
  return s;
}
const panel = (almacen, s, extra = {}) => { const hechos = []; const cambios = []; const p = crearEnvios({ almacen, red: s.api, espera: 1, alTerminar: (e, r) => hechos.push([e, r]), alCambiar: (e) => cambios.push(e.estado), ...extra }); return { ...p, hechos, cambios }; };
const fotos = (n) => Array.from({ length: n }, (_, i) => `foto-${i}`);

test('envío normal: en orden, completo, con los datos del escaneo, y el móvil queda limpio', async () => {
  const d = disco(), s = servidor(), p = panel(d, s);
  const e = await p.nuevo(plato, { matScale: 1 });
  for (const f of fotos(64)) await e.add(f, { basta: true, cuerpo: { mat: 'A2' } });
  await e.lista({}); await hasta(() => p.hechos.length);
  const c = s.capturas.get(1);
  assert.deepEqual(c.fotos, fotos(64)); assert.deepEqual(c.cuerpo, { matScale: 1, mat: 'A2', expected: 64 });
  assert.equal(s.pedidas, 64); assert.deepEqual(await d.fichas(), []); assert.equal(await d.foto(e.envio.ficha.clave, 0), undefined);
});

test('se cierra la pestaña a mitad: al volver sigue por donde iba, sin repetir fotos', async () => {
  const d = disco(), s = servidor(), a = panel(d, s);
  const e = await a.nuevo(plato);
  s.antes = (op) => { if (op === 'fotos' && s.capturas.get(1).fotos.length >= 30) s.red = false; };
  for (const f of fotos(64)) await e.add(f);
  await e.lista({ mat: 'A2' });
  await hasta(() => a.cambios.includes('sin-red'));
  e.envio.ctl.abort(); // la pestaña desaparece: nadie avisa al servidor
  s.antes = null; s.red = true;
  const b = panel(d, s); const r = await b.reanudar();
  assert.equal(r.siguen.length, 1); assert.equal(r.siguen[0].ficha.plato.name, 'Lomo saltado');
  await hasta(() => b.hechos.length);
  assert.deepEqual(s.capturas.get(1).fotos, fotos(64)); assert.equal(s.pedidas, 64);
  assert.deepEqual(await d.fichas(), []);
});

test('el servidor ya no tiene la captura: se manda entera otra vez desde el móvil', async () => {
  const d = disco(), s = servidor(), a = panel(d, s);
  const e = await a.nuevo(plato);
  s.antes = (op) => { if (op === 'fotos' && s.capturas.get(1)?.fotos.length >= 30) s.red = false; };
  for (const f of fotos(40)) await e.add(f);
  await e.lista({}); await hasta(() => a.cambios.includes('sin-red')); e.envio.ctl.abort();
  s.capturas.clear(); s.antes = null; s.red = true;
  const b = panel(d, s); await b.reanudar(); await hasta(() => b.hechos.length);
  assert.deepEqual(s.capturas.get(2).fotos, fotos(40));
});

test('se pierde la respuesta justo al final o de una tanda: no se duplica ni se encola dos veces', async () => {
  const d = disco(), s = servidor(), p = panel(d, s); let cortes = 0;
  s.despues = (op) => { if ((op === 'listo' && cortes < 2) || (op === 'fotos' && cortes === 0)) { cortes++; throw falla(0, 'respuesta perdida'); } };
  const e = await p.nuevo(plato);
  for (const f of fotos(21)) await e.add(f);
  await e.lista({}); await hasta(() => p.hechos.length);
  assert.deepEqual(s.capturas.get(1).fotos, fotos(21)); assert.equal(s.capturas.size, 1);
  assert.equal(p.hechos.length, 1); assert.equal(p.hechos[0][1].frames, 21);
});

test('sin red al empezar: se puede escanear igual y sale cuando vuelve', async () => {
  const d = disco(), s = servidor(), p = panel(d, s); s.red = false;
  const e = await p.nuevo(plato, {}, 50);
  for (const f of fotos(24)) await e.add(f);
  await e.lista({}); assert.equal(s.capturas.size, 0);
  s.red = true; await hasta(() => p.hechos.length);
  assert.deepEqual(s.capturas.get(1).fotos, fotos(24));
});

test('si el plato no se puede escanear, lo dice antes de abrir la cámara y no deja restos', async () => {
  const d = disco(), s = servidor(), p = panel(d, s);
  s.antes = () => { throw falla(409, 'Este plato ya tiene un 3D en proceso.'); };
  await assert.rejects(p.nuevo(plato), /ya tiene un 3D/);
  assert.deepEqual(await d.fichas(), []);
});

test('sesión caducada: el envío se detiene sin perder nada y sigue al volver a entrar', async () => {
  const d = disco(), s = servidor(), p = panel(d, s); let fuera = false;
  s.antes = (op) => { if (fuera || (op === 'fotos' && s.capturas.get(1).fotos.length >= 9)) { fuera = true; throw falla(401, 'Sesión caducada'); } };
  const e = await p.nuevo(plato);
  for (const f of fotos(9)) await e.add(f);
  await hasta(() => e.envio.ficha.enviadas === 9);
  for (const f of fotos(24).slice(9)) await e.add(f).catch(() => {});
  await hasta(() => e.envio.estado === 'detenido');
  assert.equal(e.envio.error, 'Sesión caducada'); assert.equal((await d.fichas()).length, 1);
  await assert.rejects(e.add('otra'), /Sesión caducada/, 'la cámara se entera');
});

test('escaneo cortado: con vistas suficientes se ofrece enviarlo; si no, se descarta y se dice', async () => {
  const d = disco(), s = servidor(), a = panel(d, s);
  const bueno = await a.nuevo(plato); for (const f of fotos(50)) await bueno.add(f, { basta: true, cuerpo: { mat: 'A2' } });
  const corto = await a.nuevo({ id: 'causa', name: 'Causa' }); for (const f of fotos(5)) await corto.add(f, { basta: false });
  bueno.envio.ctl.abort(); corto.envio.ctl.abort();
  const b = panel(d, s); const r = await b.reanudar();
  assert.deepEqual([r.siguen.length, r.cortados.length, r.perdidos.length], [0, 1, 1]);
  assert.equal(r.perdidos[0].ficha.plato.name, 'Causa');
  await b.seguir(r.cortados[0]); await hasta(() => b.hechos.length);
  const [c] = [...s.capturas.values()].filter((x) => x.status === 'en_cola');
  assert.deepEqual(c.fotos, fotos(50)); assert.equal(c.cuerpo.mat, 'A2');
  assert.deepEqual(await d.fichas(), []);
});

test('teléfono sin espacio: suelta las ya enviadas y termina; sin almacenamiento también funciona mientras siga abierto', async () => {
  const m = almacenMemoria(); let llenas = 0; const s = servidor();
  const d = { ...m, dura: true, async poner(c, i, b) { if (i >= 12 && await m.foto(c, 0)) { llenas++; throw new Error('QuotaExceededError'); } return m.poner(c, i, b); } };
  const p = panel(d, s); const e = await p.nuevo(plato);
  for (const f of fotos(12)) await e.add(f);
  await hasta(() => e.envio.ficha.enviadas === 12);
  for (const f of fotos(24).slice(12)) await e.add(f);
  await e.lista({}); await hasta(() => p.hechos.length);
  assert.equal(llenas, 1); assert.deepEqual(s.capturas.get(1).fotos, fotos(24));
  const s2 = servidor(), q = panel(almacenMemoria(), s2); const e2 = await q.nuevo(plato);
  for (const f of fotos(24)) await e2.add(f);
  await e2.lista({}); await hasta(() => q.hechos.length); assert.deepEqual(s2.capturas.get(1).fotos, fotos(24));
});

test('lo de otro restaurante y lo caducado no se toca o se limpia; cancelar borra también en el servidor', async () => {
  const d = disco(), s = servidor();
  const otro = panel(d, s, { sitio: '/r/luna' }); const x = await otro.nuevo(plato); await x.add('a'); x.envio.ctl.abort();
  const viejo = panel(d, s, { sitio: '/r/sol', ahora: () => Date.now() - 4 * 86400_000 }); const y = await viejo.nuevo(plato); await y.add('a'); await y.lista({}).catch(() => {}); y.envio.ctl.abort();
  await d.guardar({ ...y.envio.ficha });
  const p = panel(d, s, { sitio: '/r/sol' }); const r = await p.reanudar();
  assert.deepEqual([r.siguen.length, r.cortados.length, r.perdidos.length], [0, 0, 0]);
  assert.deepEqual((await d.fichas()).map((f) => f.sitio), ['/r/luna']);
  const z = await p.nuevo(plato); await z.add('a'); const id = z.envio.ficha.captura; await z.cancelar(); await hasta(() => !s.capturas.has(id));
  assert.equal((await d.fichas()).length, 1);
});

test('volver a escanear el mismo plato sustituye al envío a medias', async () => {
  const d = disco(), s = servidor(), p = panel(d, s);
  const a = await p.nuevo(plato); await a.add('vieja');
  const b = await p.nuevo(plato); for (const f of fotos(21)) await b.add(f);
  await b.lista({}); await hasta(() => p.hechos.length);
  assert.equal(a.envio.estado, 'descartado'); assert.equal(s.terminadas.length, 1);
  assert.deepEqual([...s.capturas.values()].at(-1).fotos, fotos(21)); assert.deepEqual(await d.fichas(), []);
});

test('reintentos para desconexión y 503, sin bucle en conflictos ni al cancelar', async () => {
  const controller = new AbortController(); let n = 0;
  assert.equal(await retryUpload(async () => { if (++n === 1) throw falla(0, 'offline'); if (n === 2) throw falla(503); return true; }, controller.signal, () => {}, 1), true);
  await assert.rejects(retryUpload(() => { throw falla(409, 'conflicto'); }, controller.signal, () => {}, 1), /conflicto/);
  controller.abort();
  await assert.rejects(retryUpload(() => true, controller.signal, () => {}), /abort/i);
});
