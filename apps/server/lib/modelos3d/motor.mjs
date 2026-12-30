// Gastro IQ Motor, el programa de la laptop: su clave, si está encendido y qué sabe hacer. Se identifica con una clave propia,
// distinta de la contraseña del panel, que el propietario genera en Panel → Ajustes.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { restaurant, tx, one, getSetting, setSetting, deleteSetting } from '../base/db.mjs';
import { onChange } from '../base/cambios.mjs';
import { sha256, parseJson } from '../base/comun.mjs';
import { AppError } from '../base/errores.mjs';

export const WORKER_ENGINES = ['local', 'ia', 'real'];
export const SCAN_BLOCK = 1_000_000_000; // cada local tiene su bloque de números en el motor central

async function centralInfo(){
  if(!restaurant())return null;
  const row=await one(`SELECT r.motor_hash=(SELECT value FROM public.settings WHERE key='worker_token_hash') AS paired,
    (SELECT value FROM public.settings WHERE key='worker_info') AS info,
    (SELECT value FROM public.settings WHERE key='worker_last_seen') AS seen
    FROM public.giq_restaurants r WHERE id=$1 AND active AND motor_hash IS NOT NULL`,[restaurant().id]);
  if(!row)return null;
  const machine=row.paired?parseJson(row.info):null;
  if(machine)machine.name='Gastro IQ';
  return {paired:!!row.paired,seen:row.paired?seenAt('0')||row.seen:null,machine};
}
/** ¿Este local usa el motor de Gastro IQ? Entonces no se le enseñan detalles técnicos de esa laptop. */
export const isCentral = async () => Boolean(await centralInfo());

export async function createWorkerToken() {
  return tx(async()=>{
    if(restaurant()){
      const row=await one('SELECT motor_hash FROM public.giq_restaurants WHERE id=$1 FOR UPDATE',[restaurant().id]);
      if(row.motor_hash)throw new AppError('El local usa el motor central.',409);
    }
    const token = `giq-w-${randomBytes(24).toString('base64url')}`;
    await setSetting('worker_token_hash', sha256(token));
    await deleteSetting('worker_last_seen');
    presence.delete(siteKey());
    return token;
  });
}

export async function revokeWorkerToken() {
  await deleteSetting('worker_token_hash');
  await deleteSetting('worker_last_seen');
  presence.delete(siteKey());
}

export async function workerInfo() {
  const [hash, lastSeen, info, queue] = await Promise.all([
    getSetting('worker_token_hash'), getSetting('worker_last_seen'), getSetting('worker_info'),
    one(`SELECT COUNT(*) FILTER (WHERE status = 'en_cola')::int AS waiting,
                COUNT(*) FILTER (WHERE status = 'procesando')::int AS processing
           FROM scans WHERE engine IN ('local', 'ia', 'real')`),
  ]);
  const central=await centralInfo();
  const machine=central?central.machine:parseJson(info);
  if(machine)delete machine.fotos;
  const stamp=central?central.seen:(lastSeen&&seenAt(siteKey()))||lastSeen;
  const seen=stamp?new Date(stamp):null;
  return {
    central:!!central, paired: central?central.paired:Boolean(hash),
    lastSeen: seen ? seen.toISOString() : null,
    online: Boolean(seen && Date.now() - seen.getTime() < 2 * 60_000),
    machine,
    waiting: queue.waiting,
    processing: queue.processing,
  };
}

/* El motor pregunta cada pocos segundos, también de noche. Contestarle desde memoria deja dormir a la base de datos:
 * despierta todo el mes gastaría 182 de las 100 horas de cálculo gratuitas de Neon. Hay una sola instancia del servidor. */
const SAVE_SEEN_MS = 10 * 60_000;
const presence = new Map(); // local → { hash, at, seen, saved }
const siteKey = (id) => String(id ?? restaurant()?.id ?? 0);
onChange(() => { for (const p of presence.values()) p.hash = null; }); // la clave pudo cambiar
const seenAt = (key) => { const p = presence.get(key); return p?.seen ? new Date(p.seen).toISOString() : null; };

/** Middleware: exige la clave del ordenador en «Authorization: Bearer giq-w-…». */
export async function requireWorker(req, res, next) {
  try {
    const p = presence.get(siteKey()) || {};
    presence.set(siteKey(), p);
    if (!p.hash || Date.now() - p.at > SAVE_SEEN_MS) { p.hash = await getSetting('worker_token_hash'); p.at = Date.now(); }
    const stored = p.hash;
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!stored || !token) return res.status(401).json({ error: 'Clave del ordenador no válida. Genera una nueva en Panel → Ajustes.' });
    const a = Buffer.from(sha256(token)); const b = Buffer.from(stored);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return res.status(401).json({ error: 'Clave del ordenador no válida. Genera una nueva en Panel → Ajustes.' });
    if(!restaurant())req.rootMotor=stored;
    p.seen = Date.now();
    if (!p.saved || p.seen - p.saved > SAVE_SEEN_MS) { p.saved = p.seen; await setSetting('worker_last_seen', new Date(p.seen).toISOString()); }
    next();
  } catch (err) {
    next(err);
  }
}

const MOTOR_HOURS = [7, 24]; // horario de consulta del motor, hora de Lima; fuera pregunta cada media hora
/** ¿Está encendido el motor central y procesa solo? Un programa anterior a la 0.19 no dice si procesa solo: se da por hecho. */
export async function motorState(now = Date.now()) {
  const seen = presence.get('0')?.seen || Date.parse(await getSetting('worker_last_seen') || '') || 0;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Lima', hour: '2-digit', hourCycle: 'h23' }).format(now));
  const wait = hour >= MOTOR_HOURS[0] && hour < MOTOR_HOURS[1] ? 4 * 60_000 : 40 * 60_000;
  const info = parseJson(await getSetting('worker_info'), {});
  return { on: now - seen < wait, auto: info.auto !== false };
}

export async function heartbeat(body) {
  const info = {
    name: typeof body?.name === 'string' ? body.name.slice(0, 60) : null,
    engine: typeof body?.engine === 'string' ? body.engine.slice(0, 60) : null,
    bottle: body?.bottle === true,
    auto: typeof body?.auto === 'boolean' ? body.auto : undefined,
    version: typeof body?.version === 'string' ? body.version.slice(0, 20) : null,
    engines: Array.isArray(body?.engines) ? body.engines.filter((e) => WORKER_ENGINES.includes(e)) : [],
    // Escaneos cuyas fotos conserva la laptop: son los que se pueden completar o volver a calcular.
    fotos: Array.isArray(body?.fotos) ? body.fotos.filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 200) : undefined,
  };
  const p = presence.get(siteKey());
  const text = JSON.stringify(info);
  if (p && p.info === text) return { ok: true };
  await setSetting('worker_info', text);
  if (p) p.info = text;
  return { ok: true };
}

/** Escaneos de este local que el motor todavía puede completar (los números de otros locales no salen de aquí). */
export async function keptScans() {
  const central = await centralInfo().catch(() => null);
  const machine = central ? central.machine : parseJson(await getSetting('worker_info'));
  // El motor central usa números con el local delante; el motor propio de un local, los suyos.
  const block = central ? Number(restaurant().id) * SCAN_BLOCK : 0;
  return new Set((machine?.fotos || []).map((n) => n - block).filter((n) => n > 0 && n < SCAN_BLOCK));
}

export async function workerCan(engine) {
  try { return (await workerInfo()).machine?.engines?.includes(engine) || false; } catch { return false; }
}
export const motorUnavailable=w=>w.central?'El motor central no está disponible. Vuelve a intentarlo más tarde.':'Primero conecta tu ordenador: Ajustes y QR → Mi ordenador.';
