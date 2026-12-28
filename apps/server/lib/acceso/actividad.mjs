// Registro de acciones del panel: quién, qué y sobre qué. Nunca guarda contraseñas, códigos ni contenido.
import { q } from '../base/db.mjs';

const NAMES = [
  [/^POST \/dishes$/, 'Añadió un plato'], [/^PUT \/dishes\/[^/]+$/, 'Editó un plato'], [/^DELETE \/dishes\/[^/]+$/, 'Eliminó un plato'],
  [/^PATCH \/dishes\/[^/]+\/published$/, 'Mostró u ocultó un plato'],
  [/^POST \/dishes\/[^/]+\/modelo\/aprobar$/, 'Aprobó un modelo 3D'], [/^POST \/dishes\/[^/]+\/modelo\/rechazar$/, 'Rechazó un modelo 3D'],
  [/^POST \/dishes\/[^/]+\/modelo\/anterior$/, 'Recuperó el modelo 3D anterior'], [/^POST \/dishes\/[^/]+\/reorient$/, 'Giró un modelo 3D'],
  [/^POST \/capturas\/[^/]+\/listo$/, 'Envió un escaneo'], [/^POST \/scans\/[^/]+\/cancel$/, 'Canceló un escaneo'],
  [/^POST \/users$/, 'Invitó a una persona'], [/^POST \/users\/[^/]+\/invite$/, 'Restableció un acceso'],
  [/^PATCH \/users\/[^/]+$/, 'Cambió permisos'], [/^DELETE \/users\/[^/]+$/, 'Quitó un acceso'],
  [/^POST \/password$/, 'Cambió su contraseña'], [/^POST \/sesiones\/cerrar$/, 'Cerró sus sesiones en otros dispositivos'], [/^POST \/2fa$/, 'Activó la verificación en dos pasos'], [/^DELETE \/2fa$/, 'Desactivó la verificación en dos pasos'],
  [/^PUT \/(design|settings|languages)$/, 'Cambió los ajustes'], [/^(POST|DELETE) \/design\/logo$/, 'Cambió el logo'],
  [/^(POST|DELETE) \/worker\/token$/, 'Cambió la clave del motor'],
  [/^POST \/restaurants$/, 'Creó un restaurante'], [/^PATCH \/restaurants\/[^/]+$/, 'Suspendió o reactivó un restaurante'],
  [/^POST \/restaurants\/[^/]+\/invite$/, 'Generó un enlace de acceso'], [/^PUT \/restaurants\/[^/]+\/motor$/, 'Cambió el motor de un restaurante'],
];

export function auditRequests(req, res, next) {
  if (['GET', 'HEAD'].includes(req.method)) return next();
  const path = req.path.replace(/\/+$/, '') || '/';
  const name = NAMES.find(([re]) => re.test(`${req.method} ${path}`))?.[1];
  if (!name) return next();
  let target = path.split('/')[2] || null;
  try { target = target && decodeURIComponent(target).slice(0, 80); } catch { target = null; }
  // La respuesta espera al registro: así la anotación usa el esquema del local que hizo la petición.
  const json = res.json.bind(res); const end = res.end.bind(res);
  let done = false;
  const note = async () => {
    if (done || res.statusCode >= 400) return;
    done = true;
    await q('INSERT INTO audit(actor,action,target) VALUES($1,$2,$3)', [req.user.email, name, target]).catch((err) => console.error('[actividad]', err.message));
  };
  res.json = (body) => { note().finally(() => json(body)); return res; };
  res.end = (...args) => { if (done || res.headersSent) return end(...args); note().finally(() => end(...args)); return res; };
  next();
}

export const recentActivity = () => q("SELECT at,actor,action,target FROM audit WHERE at > now()-interval '180 days' ORDER BY id DESC LIMIT 60");
