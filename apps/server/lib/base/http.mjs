// Lo que comparten todas las rutas: quién llama, cuántas veces y qué puede subir.
import { isIP } from 'node:net';
import multer from 'multer';
import { inRestaurant } from './db.mjs';

/** Ejecuta la ruta dentro del local de la petición y manda cualquier error al manejador común. */
export const wrap = (fn) => (req, res, next) => {
  const run = () => Promise.resolve(fn(req, res, next)).catch(next);
  return req.giqSite ? inRestaurant(req.giqSite, run) : run();
};

export function sameOrigin(req) {
  try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
}

export function cookie(req, name) {
  const part = (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  try { return part && decodeURIComponent(part.slice(name.length + 1)); } catch { return undefined; }
}

/* ---------- Quién llama ----------
 * Render está detrás de Cloudflare, que escribe la dirección real en CF-Connecting-IP y no deja falsificarla. En cambio
 * X-Forwarded-For lo puede rellenar quien llama, y su último valor puede ser un intermediario que comparten todos los visitantes. */
let cloudflare = false; let told = false;
export function configureHttp({ behindCloudflare }) { cloudflare = behindCloudflare; told = false; }
export function clientIp(req) {
  const real = cloudflare ? String(req.headers['cf-connecting-ip'] || '').trim() : '';
  if (cloudflare && !told) { told = true; console.log(`[red] dirección real de quien llama: ${isIP(real) ? 'sí' : 'no'} · coincide con el último intermediario: ${real === req.ip ? 'sí' : 'no'}`); }
  return isIP(real) ? real : req.ip || 'desconocida';
}
/** En IPv6 cada casa o móvil tiene una red /64 entera: contar por dirección permitiría cambiarla en cada intento. */
export function network(ip) {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4 || isIP(ip) !== 6) return v4 || ip;
  const [left, right] = ip.split('%')[0].split('::').map((p) => p.split(':').filter(Boolean));
  const all = right ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${all.slice(0, 4).map((h) => parseInt(h, 16).toString(16)).join(':')}::/64`;
}

/* ---------- Cuántas veces ---------- */
const MAX_KEYS = 20_000; // tope de memoria: con más, se olvidan los más antiguos
function counter(windowMs) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, windowMs).unref();
  return {
    of(key) {
      const now = Date.now(); let entry = hits.get(key);
      if (!entry || entry.reset < now) {
        if (hits.size >= MAX_KEYS) hits.delete(hits.keys().next().value);
        entry = { count: 0, reset: now + windowMs }; hits.set(key, entry);
      }
      return entry;
    },
    forget: (key) => hits.delete(key),
  };
}

/**
 * Límite por red, en memoria. failuresOnly: solo cuentan las respuestas con error, para que un equipo que comparte la
 * Wi-Fi del restaurante pueda entrar sin bloquearse y los intentos a ciegas sí se frenen.
 */
export function rateLimit({ windowMs, max, message = 'Demasiadas peticiones. Espera un poco.', failuresOnly = false }) {
  const hits = counter(windowMs);
  return (req, res, next) => {
    const entry = hits.of(network(clientIp(req)));
    if (entry.count >= max) {
      res.set('Retry-After', String(Math.ceil((entry.reset - Date.now()) / 1000)));
      return res.status(429).json({ error: message });
    }
    if (failuresOnly) res.on('finish', () => { if (res.statusCode >= 400) entry.count += 1; });
    else entry.count += 1;
    next();
  };
}
const QUARTER = 15 * 60_000;
/** Para contraseñas, códigos e invitaciones. */
export const guessLimit = (max = 10) => rateLimit({ windowMs: QUARTER, max, failuresOnly: true, message: 'Demasiados intentos fallidos. Espera 15 minutos.' });

/** Fallos por cuenta, vengan de donde vengan: frena a quien prueba contraseñas de un correo desde muchas redes. */
export function failureCount({ windowMs = QUARTER, max }) {
  const hits = counter(windowMs);
  return { full: (key) => hits.of(key).count >= max, add: (key) => { hits.of(key).count += 1; }, clear: hits.forget };
}

/* ---------- Qué puede subir ----------
 * El servidor tiene 512 MB y las subidas pasan por memoria: como mucho dos a la vez. */
const SLOTS = 2;
let busy = 0; const line = [];
function release() { const next = line.shift(); if (next) next(); else busy -= 1; }
function occupy(res) { let done = false; const free = () => { if (!done) { done = true; release(); } }; res.once('finish', free); res.once('close', free); }
/** wait: segundos que puede esperar su turno. Con 0 se contesta 429 al momento y quien llama lo repite. */
const turn = (wait) => (req, res, next) => {
  if (busy < SLOTS) { busy += 1; occupy(res); return next(); }
  const full = () => { res.set('Retry-After', '2'); res.status(429).json({ error: 'Hay otras fotos subiéndose. Inténtalo en unos segundos.' }); };
  if (!wait) return full();
  const go = () => { clearTimeout(timer); res.off('close', leave); occupy(res); next(); };
  const leave = () => { clearTimeout(timer); const i = line.indexOf(go); if (i >= 0) line.splice(i, 1); };
  const timer = setTimeout(() => { res.off('close', leave); leave(); full(); }, wait * 1000);
  res.once('close', leave);
  line.push(go);
};

/** fields: [{ name, maxCount }]. Los archivos quedan en req.files[name]. */
export function uploads({ fields, fileMb, maxFields = 10, fieldKb = 1, wait = 30 }) {
  const files = fields.reduce((n, f) => n + f.maxCount, 0); const size = String(fileMb).replace('.', ',');
  const read = multer({ storage: multer.memoryStorage(), limits: { fileSize: fileMb * 1024 * 1024, files, fields: maxFields, fieldSize: fieldKb * 1024 } }).fields(fields);
  const take = turn(wait);
  return (req, res, next) => take(req, res, () => read(req, res, (err) => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE' ? `Archivo demasiado grande (máximo ${size} MB)`
      : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? `Demasiados archivos (máximo ${files})` : 'No se pudo leer la subida';
    res.status(413).json({ error: message });
  }));
}
