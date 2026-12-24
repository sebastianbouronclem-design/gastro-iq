// Integración con KIRI Engine (fotogrametría en la nube, pago por uso: 1 crédito por escaneo).
// Documentación: https://docs.kiriengine.app · Base: https://api.kiriengine.app/api/
//
// Flujo: el panel extrae 20–100 fotos del plato (cámara o vídeo) → se envían a KIRI (Photo Scan, GLB,
// máscara automática) → se consulta el estado → al terminar se descarga el ZIP, se extrae el GLB,
// se prepara a tamaño real (prepare.mjs) y se asigna al plato. Las fotos no se guardan en Gastro IQ.
//
// Control de gasto: límite mensual de escaneos (por defecto 10 = créditos gratuitos de alta en KIRI)
// y KIRI rechaza (403) si no hay saldo. La clave de API se guarda cifrada (AES-256-GCM).
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { unzipSync } from 'fflate';
import {recordVersion} from './usage.mjs';
import { tx, q, one, getSetting, setSetting, deleteSetting } from './db.mjs';
import { UploadError, saveModel, deleteOrphanMedia } from './media.mjs';

export const MIN_FRAMES = 20;
export const MAX_FRAMES = 100;
const DEFAULT_MONTHLY_LIMIT = 10;
const STATUS = { '-1': 'en_cola', 0: 'procesando', 1: 'fallido', 2: 'listo', 3: 'en_cola', 4: 'listo' };

let config = { secret: '', envKey: '', baseUrl: 'https://api.kiriengine.app/api' };
let pendingHint = true;

export function configureKiri({ secret, envKey, baseUrl }) {
  config = { secret: secret || '', envKey: envKey || '', baseUrl: (baseUrl || 'https://api.kiriengine.app/api').replace(/\/$/, '') };
}

/* ---------- Clave de API cifrada ---------- */

const encKey = () => createHash('sha256').update(`${config.secret}:kiri`).digest();

function encrypt(text) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', encKey(), iv);
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}

function decrypt(stored) {
  try {
    const [v, iv, tag, ct] = stored.split(':');
    if (v !== 'v1') return null;
    const d = createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

async function apiKey() {
  if (config.envKey) return config.envKey;
  const stored = await getSetting('kiri_key_enc');
  return stored ? decrypt(stored) : null;
}

/* ---------- Cliente HTTP ---------- */

class KiriError extends UploadError {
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
      if (!/^[\w.-]{8,200}$/.test(k)) throw new UploadError('La clave de API no tiene un formato válido (empieza por «kiri-»).');
      await kiri('/v1/open/balance', { key: k }); // comprueba que funciona antes de guardarla
      await setSetting('kiri_key_enc', encrypt(k));
    }
  }
  if (body?.monthlyLimit !== undefined) {
    const n = Number(body.monthlyLimit);
    if (!Number.isInteger(n) || n < 0 || n > 500) throw new UploadError('El límite mensual debe ser un número entre 0 y 500.');
    await setSetting('kiri_monthly_limit', String(n));
  }
  return kiriInfo({ withBalance: true });
}

/* ---------- Escaneos ---------- */

const num = (v) => {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
};

export async function startScan(dishId, body, frames) {
  const engine = body.engine === 'kiri' ? 'kiri' : 'local';
  const dish = await one('SELECT id FROM dishes WHERE id = $1', [dishId]);
  if (!dish) throw new UploadError('Ese plato no existe', 404);
  const widthCm = num(body.widthCm);
  if (!widthCm) throw new UploadError('Indica el diámetro (o lado mayor) real del plato en cm.');
  if (!frames || frames.length < MIN_FRAMES) throw new UploadError(`Hacen falta al menos ${MIN_FRAMES} fotos del plato (has enviado ${frames?.length || 0}).`);
  if (frames.length > MAX_FRAMES) throw new UploadError(`Máximo ${MAX_FRAMES} fotos por escaneo.`);
  for (const f of frames) {
    const b = f.buffer;
    const jpeg = b[0] === 0xff && b[1] === 0xd8;
    const png = b.subarray(0, 4).toString('latin1') === '\x89PNG';
    if (!jpeg && !png) throw new UploadError('Todas las fotos deben ser JPG o PNG.');
  }
  const busy = await one(`SELECT id FROM scans WHERE dish_id = $1 AND status IN ('enviando', 'en_cola', 'procesando')`, [dishId]);
  if (busy) throw new UploadError('Este plato ya tiene un escaneo en proceso. Espera a que termine.', 409);

  if (engine === 'local') {
    // Gratis: las fotos esperan en la base de datos hasta que el ordenador del propietario las procesa.
    const [{ id }] = await q(
      `INSERT INTO scans (dish_id, engine, status, frames, width_cm, depth_cm, height_cm) VALUES ($1, 'local', 'en_cola', $2, $3, $4, $5) RETURNING id`,
      [dishId, frames.length, widthCm, num(body.depthCm), num(body.heightCm)],
    );
    for (const [i, f] of frames.entries()) {
      await q('INSERT INTO scan_frames (scan_id, idx, bytes) VALUES ($1, $2, $3)', [id, i, f.buffer]);
    }
    return { id, status: 'en_cola', engine };
  }

  const key = await apiKey();
  if (!key) throw new UploadError('Falta conectar KIRI Engine: añade tu clave de API en Panel → Ajustes.', 409);
  const limit = await monthlyLimit();
  if (await usedThisMonth() >= limit) {
    throw new UploadError(`Has llegado al límite de ${limit} escaneos este mes. Puedes cambiarlo en Panel → Ajustes.`, 429);
  }

  const [{ id }] = await q(
    `INSERT INTO scans (dish_id, engine, status, frames, width_cm, depth_cm, height_cm) VALUES ($1, 'kiri', 'enviando', $2, $3, $4, $5) RETURNING id`,
    [dishId, frames.length, widthCm, num(body.depthCm), num(body.heightCm)],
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
    throw new UploadError(err.message, err.status || 502);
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

/**
 * Prepara el GLB de un escaneo y lo entrega al plato.
 * - medido: el motor ya lo escaló con el tapete; no se vuelve a escalar con la medida escrita en la ficha.
 * - draft: queda en borrador hasta que el restaurante lo aprueba; la carta sigue con el modelo actual.
 */
export async function attachScanModel(scan, glb, { up = 'y', flip = false, status = null, run = null, medido = false, draft = false, notes = {} } = {}) {
  const model = await saveModel(glb, { diameterCm: scan.width_cm, up, flip, keepScale: medido });
  if (scan.bottle && Math.abs(model.heightCm - scan.height_cm) > Math.max(.15, scan.height_cm*.025)) {
    await deleteOrphanMedia([model.id]);
    throw new UploadError('El modelo no coincide con la altura medida. Revisa la captura y el motor de la laptop.');
  }
  const dish = await one('SELECT id FROM dishes WHERE id = $1', [scan.dish_id]);
  if (!dish) { await deleteOrphanMedia([model.id]); return null; }
  const info = {
    status: status || (scan.engine === 'ia' ? 'ia' : 'escaneado'), scan: Number(scan.id), run,
    widthCm: medido ? model.widthCm : scan.width_cm, depthCm: medido ? model.depthCm : scan.depth_cm,
    heightCm: medido ? model.heightCm : scan.height_cm ?? model.heightCm, medido, ...notes,
  };
  const old = await one('SELECT draft_model_id FROM dishes WHERE id=$1', [scan.dish_id]);
  await q('UPDATE dishes SET draft_model_id=$2, draft_info=$3, updated_at=now() WHERE id=$1', [scan.dish_id, model.id, JSON.stringify(info)]);
  await deleteOrphanMedia([old?.draft_model_id]);
  await q(`UPDATE scans SET status = 'listo', error = NULL, updated_at = now() WHERE id = $1`, [scan.id]);
  await q('DELETE FROM scan_frames WHERE scan_id = $1', [scan.id]);
  if (!draft) await approveModel(scan.dish_id);
  return model;
}

/* ---------- El restaurante decide qué modelo se ve en la carta ---------- */

const infoOf = (d) => ({ status: d.model_status, widthCm: d.width_cm, depthCm: d.depth_cm, heightCm: d.height_cm, sizeLabel: d.size_label });

export async function approveModel(id) {
  return tx(async () => {
    const d = await one('SELECT * FROM dishes WHERE id=$1 FOR UPDATE', [id]);
    if (!d) throw new UploadError('Ese plato no existe', 404);
    if (!d.draft_model_id) throw new UploadError('No hay ningún modelo pendiente de aprobar', 409);
    const n = d.draft_info || {};
    await q(`UPDATE dishes SET model_id=draft_model_id, model_status=$2, width_cm=COALESCE($3,width_cm), depth_cm=COALESCE($4,depth_cm),
        height_cm=COALESCE($5,height_cm), size_label=CASE WHEN $6 THEN $7 ELSE size_label END,
        previous_model_id=model_id, previous_info=CASE WHEN model_id IS NULL THEN NULL ELSE $8::jsonb END,
        draft_model_id=NULL, draft_info=NULL, updated_at=now() WHERE id=$1`,
      [id, n.status || 'escaneado', n.widthCm ?? null, n.depthCm ?? null, n.heightCm ?? null, n.medido === true, sizeText(n.widthCm, n.heightCm), JSON.stringify(infoOf(d))]);
    await recordVersion(id, { id: d.draft_model_id }, n.scan ? { id: n.scan } : null, n.run);
    await deleteOrphanMedia([d.previous_model_id]);
    return { id, approved: true };
  });
}

export async function rejectModel(id) {
  const d = await one('SELECT draft_model_id FROM dishes WHERE id=$1', [id]);
  if (!d) throw new UploadError('Ese plato no existe', 404);
  if (!d.draft_model_id) throw new UploadError('No hay ningún modelo pendiente de aprobar', 409);
  await q('UPDATE dishes SET draft_model_id=NULL, draft_info=NULL, updated_at=now() WHERE id=$1', [id]);
  await deleteOrphanMedia([d.draft_model_id]);
  return { id, approved: false };
}

/** Intercambia el modelo actual y el anterior: se puede deshacer. */
export async function restorePrevious(id) {
  return tx(async () => {
    const d = await one('SELECT * FROM dishes WHERE id=$1 FOR UPDATE', [id]);
    if (!d) throw new UploadError('Ese plato no existe', 404);
    if (!d.previous_model_id) throw new UploadError('Este plato no tiene un modelo anterior guardado', 409);
    const n = d.previous_info || {};
    await q(`UPDATE dishes SET model_id=previous_model_id, model_status=COALESCE($2,model_status), width_cm=COALESCE($3,width_cm), depth_cm=COALESCE($4,depth_cm),
        height_cm=COALESCE($5,height_cm), size_label=COALESCE($6,size_label), previous_model_id=model_id, previous_info=$7::jsonb, updated_at=now() WHERE id=$1`,
      [id, n.status ?? null, n.widthCm ?? null, n.depthCm ?? null, n.heightCm ?? null, n.sizeLabel ?? null, JSON.stringify(infoOf(d))]);
    return { id };
  });
}

function sizeText(w, h) {
  if (!w) return '';
  const fmt = (n) => String(Math.round(n * 10) / 10).replace('.', ',');
  return h ? `${fmt(w)} cm · ${fmt(h)} cm de alto` : `${fmt(w)} cm`;
}

let running = null;

/** Consulta a KIRI el estado de los escaneos pendientes y descarga los terminados. */
export function syncScans() {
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
      if (err.code === 2001 || err.code === 2002 || err.code === 2006 || err.permanent || (err instanceof UploadError && !(err instanceof KiriError))) {
        await q(`UPDATE scans SET status = 'fallido', error = $2, updated_at = now() WHERE id = $1`, [scan.id, err.message]);
      } else {
        console.error('[kiri] error al sincronizar', scan.serialize, err.message);
      }
    }
  }
}

/** Revisión periódica, solo mientras haya escaneos pendientes (para no despertar la base de datos sin motivo). */
export function startScanWatcher(intervalMs = 60_000) {
  const t = setInterval(() => { if (pendingHint) syncScans().catch(() => {}); }, intervalMs);
  t.unref();
  return t;
}

export async function listScans(dishId) {
  return q(
    `SELECT id, dish_id, engine, status, frames, error, created_at, updated_at FROM scans
      WHERE ($1::text IS NULL OR dish_id = $1) ORDER BY id DESC LIMIT 50`,
    [dishId || null],
  );
}
