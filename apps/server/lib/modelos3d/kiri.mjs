// Integración con KIRI Engine (fotogrametría en la nube, pago por uso: 1 crédito por escaneo).
// Documentación: https://docs.kiriengine.app · Base: https://api.kiriengine.app/api/
//
// Flujo: el panel extrae 20–100 fotos del plato (cámara o vídeo) → se envían a KIRI (Photo Scan, GLB,
// máscara automática) → se consulta el estado → al terminar se descarga el ZIP, se extrae el GLB,
// se prepara a tamaño real (preparar.mjs) y se asigna al plato. Las fotos no se guardan en Gastro IQ.
//
// Control de gasto: límite mensual de escaneos (por defecto 10 = créditos gratuitos de alta en KIRI)
// y KIRI rechaza (403) si no hay saldo. La clave de API se guarda cifrada (AES-256-GCM).
import { unzipSync } from 'fflate';
import { q, one, tx, getSetting, setSetting, deleteSetting } from '../base/db.mjs';
import { positive } from '../base/comun.mjs';
import { AppError } from '../base/errores.mjs';
import { roomForScan, saveFrames } from './fotogramas.mjs';
import { attachScanModel } from './modelos.mjs';
import { seal, open } from '../base/cifrado.mjs';

export const MIN_FRAMES = 20;
export const MAX_FRAMES = 100;
const DEFAULT_MONTHLY_LIMIT = 10;
const STATUS = { '-1': 'en_cola', 0: 'procesando', 1: 'fallido', 2: 'listo', 3: 'en_cola', 4: 'listo' };

let config = { secret: '', envKey: '', baseUrl: 'https://api.kiriengine.app/api' };
let pendingHint = true;

export function configureKiri({ secret, envKey, baseUrl }) {
  config = { secret: secret || '', envKey: envKey || '', baseUrl: (baseUrl || 'https://api.kiriengine.app/api').replace(/\/$/, '') };
}

/* ---------- Clave de API, cifrada en la base de datos ---------- */

async function apiKey() {
  if (config.envKey) return config.envKey;
  const stored = await getSetting('kiri_key_enc');
  try { return stored ? open(stored, config.secret, 'kiri').toString('utf8') : null; } catch { return null; }
}

/* ---------- Cliente HTTP ---------- */

class KiriError extends AppError {
  constructor(message, status = 502) { super(message, status); }
}

async function kiri(path, { method = 'GET', body, key } = {}) {
  const k = key || await apiKey();
  if (!k) throw new KiriError('Falta la clave de API de KIRI Engine (Panel → Ajustes).', 409);
  let res;
  try {
    res = await fetch(`${config.baseUrl}${path}`, { method, body, headers: { Authorization: `Bearer ${k}` }, signal: AbortSignal.timeout(120_000) });
  } catch {
    throw new KiriError('No se pudo conectar con KIRI Engine. Inténtalo de nuevo en unos minutos.');
  }
  const json = await res.json().catch(() => ({}));
  if (res.status === 401) throw new KiriError('KIRI rechaza la clave de API. Revísala en Panel → Ajustes.', 409);
  if (res.status === 403) throw new KiriError('No quedan créditos en tu cuenta de KIRI Engine.', 402);
  if (!res.ok || json.ok === false || (json.code !== undefined && json.code !== 0)) {
    const err = new KiriError(kiriMessage(json.code) || `KIRI respondió con un error (${json.code ?? res.status}).`);
    err.code = json.code;
    throw err;
  }
  return json.data;
}

function kiriMessage(code) {
  return {
    2004: 'KIRI no recibió fotos.',
    2005: 'Demasiadas fotos para KIRI.',
    2007: 'KIRI necesita al menos 20 fotos.',
    2009: 'El vídeo no cumple los requisitos de KIRI.',
    2010: 'Formato de archivo no admitido por KIRI.',
    2012: 'La subida supera el tamaño máximo de KIRI.',
  }[code];
}

/* ---------- Ajustes y uso ---------- */

async function monthlyLimit() {
  const raw = await getSetting('kiri_monthly_limit');
  const v = raw === null ? NaN : Number(raw);
  return Number.isInteger(v) && v >= 0 ? v : DEFAULT_MONTHLY_LIMIT;
}

async function usedThisMonth() {
  const row = await one(
    `SELECT COUNT(*)::int AS n FROM scans
      WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AND serialize IS NOT NULL`,
  );
  return row.n;
}

export async function kiriInfo({ withBalance = false } = {}) {
  const key = await apiKey();
  const info = {
    configured: Boolean(key),
    fromEnv: Boolean(config.envKey),
    keyHint: key ? `…${key.slice(-4)}` : null,
    monthlyLimit: await monthlyLimit(),
    usedThisMonth: await usedThisMonth(),
    balance: null,
  };
  if (key && withBalance) {
    try { info.balance = (await kiri('/v1/open/balance', { key }))?.balance ?? null; } catch { /* saldo no disponible */ }
  }
  return info;
}

export async function saveKiriSettings(body) {
  if (typeof body?.apiKey === 'string') {
    const k = body.apiKey.trim();
    if (!k) await deleteSetting('kiri_key_enc');
    else {
      if (!/^[\w.-]{8,200}$/.test(k)) throw new AppError('La clave de API no tiene un formato válido (empieza por «kiri-»).');
      await kiri('/v1/open/balance', { key: k }); // comprueba que funciona antes de guardarla
      await setSetting('kiri_key_enc', seal(k, config.secret, 'kiri'));
    }
  }
  if (body?.monthlyLimit !== undefined) {
    const n = Number(body.monthlyLimit);
    if (!Number.isInteger(n) || n < 0 || n > 500) throw new AppError('El límite mensual debe ser un número entre 0 y 500.');
    await setSetting('kiri_monthly_limit', String(n));
  }
  return kiriInfo({ withBalance: true });
}

/* ---------- Escaneos ---------- */

export async function startScan(dishId, body, frames) {
  const engine = body.engine === 'kiri' ? 'kiri' : 'local';
  const dish = await one('SELECT id FROM dishes WHERE id = $1', [dishId]);
  if (!dish) throw new AppError('Ese plato no existe', 404);
  const widthCm = positive(body.widthCm);
  if (!widthCm) throw new AppError('Indica el diámetro (o lado mayor) real del plato en cm.');
  if (!frames || frames.length < MIN_FRAMES) throw new AppError(`Hacen falta al menos ${MIN_FRAMES} fotos del plato (has enviado ${frames?.length || 0}).`);
  if (frames.length > MAX_FRAMES) throw new AppError(`Máximo ${MAX_FRAMES} fotos por escaneo.`);
  for (const f of frames) {
    const b = f.buffer;
    const jpeg = b[0] === 0xff && b[1] === 0xd8;
    const png = b.subarray(0, 4).toString('latin1') === '\x89PNG';
    if (!jpeg && !png) throw new AppError('Todas las fotos deben ser JPG o PNG.');
  }
  const busy = await one(`SELECT id FROM scans WHERE dish_id = $1 AND status IN ('enviando', 'en_cola', 'procesando')`, [dishId]);
  if (busy) throw new AppError('Este plato ya tiene un escaneo en proceso. Espera a que termine.', 409);

  if (engine === 'local') {
    await roomForScan();
    // Gratis: las fotos esperan en la base de datos hasta que el ordenador del propietario las procesa.
    const id = await tx(async () => {
      const row = await one(
        `INSERT INTO scans (dish_id, engine, status, frames, width_cm, depth_cm, height_cm) VALUES ($1, 'local', 'en_cola', $2, $3, $4, $5) RETURNING id`,
        [dishId, frames.length, widthCm, positive(body.depthCm), positive(body.heightCm)],
      );
      await saveFrames(row.id, 0, frames.map((f) => f.buffer));
      return row.id;
    });
    return { id, status: 'en_cola', engine };
  }

  const key = await apiKey();
  if (!key) throw new AppError('Falta conectar KIRI Engine: añade tu clave de API en Panel → Ajustes.', 409);
  const limit = await monthlyLimit();
  if (await usedThisMonth() >= limit) {
    throw new AppError(`Has llegado al límite de ${limit} escaneos este mes. Puedes cambiarlo en Panel → Ajustes.`, 429);
  }

  const [{ id }] = await q(
    `INSERT INTO scans (dish_id, engine, status, frames, width_cm, depth_cm, height_cm) VALUES ($1, 'kiri', 'enviando', $2, $3, $4, $5) RETURNING id`,
    [dishId, frames.length, widthCm, positive(body.depthCm), positive(body.heightCm)],
  );

  const form = new FormData();
  frames.forEach((f, i) => form.append('imagesFiles', new Blob([f.buffer], { type: f.mimetype || 'image/jpeg' }), `foto-${String(i + 1).padStart(3, '0')}.jpg`));
  form.set('modelQuality', '1');      // media: suficiente para móvil
  form.set('textureQuality', '1');    // 2K
  form.set('fileFormat', 'glb');
  form.set('isMask', '1');            // separa el plato del fondo
  form.set('textureSmoothing', '1');
  try {
    const data = await kiri('/v1/open/photo/image', { method: 'POST', body: form, key });
    if (!data?.serialize) throw new KiriError('KIRI no devolvió el identificador del escaneo.');
    await q(`UPDATE scans SET serialize = $2, status = 'en_cola', updated_at = now() WHERE id = $1`, [id, String(data.serialize)]);
    pendingHint = true;
    return { id, status: 'en_cola', engine };
  } catch (err) {
    await q(`UPDATE scans SET status = 'fallido', error = $2, updated_at = now() WHERE id = $1`, [id, err.message]);
    throw new AppError(err.message, err.status || 502);
  }
}

async function finishScan(scan) {
  const zipInfo = await kiri(`/v1/open/model/getModelZip?serialize=${encodeURIComponent(scan.serialize)}`);
  if (!zipInfo?.modelUrl) throw new KiriError('KIRI no devolvió el enlace de descarga.');
  const res = await fetch(zipInfo.modelUrl, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new KiriError('No se pudo descargar el modelo de KIRI.');
  const zip = new Uint8Array(await res.arrayBuffer());
  let files;
  try { files = unzipSync(zip, { filter: (f) => /\.glb$/i.test(f.name) }); } catch { throw Object.assign(new KiriError('El archivo de KIRI no es un ZIP válido.'), { permanent: true }); }
  const glbName = Object.keys(files).sort((a, b) => files[b].length - files[a].length)[0];
  if (!glbName) throw Object.assign(new KiriError('El ZIP de KIRI no contiene un modelo GLB.'), { permanent: true });
  await attachScanModel(scan, Buffer.from(files[glbName]));
}

let running = null;

/** Consulta a KIRI el estado de los escaneos pendientes y descarga los terminados. Sin pendientes no toca la base de datos. */
export function syncScans() {
  if (!pendingHint) return Promise.resolve();
  if (!running) running = doSync().finally(() => { running = null; });
  return running;
}

async function doSync() {
  const pending = await q(`SELECT * FROM scans WHERE engine = 'kiri' AND status IN ('en_cola', 'procesando') AND serialize IS NOT NULL ORDER BY id LIMIT 10`);
  pendingHint = pending.length > 0;
  if (!pending.length || !await apiKey()) return;
  for (const scan of pending) {
    try {
      const data = await kiri(`/v1/open/model/getStatus?serialize=${encodeURIComponent(scan.serialize)}`);
      const status = STATUS[String(data?.status)] || 'procesando';
      if (status === 'listo') await finishScan(scan);
      else if (status === 'fallido') {
        await q(`UPDATE scans SET status = 'fallido', error = $2, updated_at = now() WHERE id = $1`,
          [scan.id, 'KIRI no pudo generar el modelo. Repite con más luz, sin mover el plato y dando una vuelta completa.']);
      } else if (status !== scan.status) {
        await q('UPDATE scans SET status = $2, updated_at = now() WHERE id = $1', [scan.id, status]);
      }
    } catch (err) {
      if (err.code === 2001 || err.code === 2002 || err.code === 2006 || err.permanent || (err instanceof AppError && !(err instanceof KiriError))) {
        await q(`UPDATE scans SET status = 'fallido', error = $2, updated_at = now() WHERE id = $1`, [scan.id, err.message]);
      } else {
        console.error('[kiri] error al sincronizar', scan.serialize, err.message);
      }
    }
  }
}

/** Revisión periódica, solo mientras haya escaneos pendientes (para no despertar la base de datos sin motivo). */
export function startScanWatcher(intervalMs = 60_000) {
  const t = setInterval(() => { syncScans().catch(() => {}); }, intervalMs);
  t.unref();
  return t;
}

export async function listScans(dishId, seller = null) {
  return q(
    `SELECT id, dish_id, engine, status, frames, error, created_at, updated_at FROM scans
      WHERE ($1::text IS NULL OR dish_id = $1)
        AND ($2::bigint IS NULL OR dish_id IN (SELECT id FROM dishes WHERE created_by = $2)) ORDER BY id DESC LIMIT 50`,
    [dishId || null, seller],
  );
}
