// Monta la aplicación. Una carta en la raíz y otra por restaurante en /r/<slug>/, con las mismas rutas:
//   /                 carta pública (apps/carta-lab) con los platos de la base de datos        rutas/publico.mjs
//   /panel/           panel del restaurante                                                    public/panel
//   /api/admin/…      lo que hace el panel; exige sesión                                        rutas/panel.mjs
//   /api/worker/…     lo que usa el motor 3D de la laptop; exige su clave                       rutas/motor.mjs
//   /auth, /entrar…   entrar                                                                    rutas/acceso.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { legalInfo } from './lib/carta/ajustes.mjs';
import { createAuth } from './lib/acceso/cuentas.mjs';
import { configureAvisos } from './lib/servicio/avisos.mjs';
import { changed } from './lib/base/cambios.mjs';
import { initDb, inRestaurant, restaurant } from './lib/base/db.mjs';
import { seedIfEmpty } from './lib/carta/platos.mjs';
import { AppError, describe } from './lib/base/errores.mjs';
import { configureFrames } from './lib/modelos3d/fotogramas.mjs';
import { configureHttp, wrap } from './lib/base/http.mjs';
import { configureI18n } from './lib/carta/idiomas.mjs';
import { configureKiri } from './lib/modelos3d/kiri.mjs';
import { resolveSite } from './lib/servicio/locales.mjs';
import { commonAccess, siteAccess } from './rutas/acceso.mjs';
import { motorRoutes } from './rutas/motor.mjs';
import { panelRoutes } from './rutas/panel.mjs';
import { commonRoutes, publicRoutes, staticFiles } from './rutas/publico.mjs';

export const VERSION = '0.23.0';
const here = dirname(fileURLToPath(import.meta.url));
const cartaDir = join(here, '../carta-lab');
const panelDir = join(here, 'public/panel');

const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'geolocation=(), microphone=()',
  // Todo se sirve desde el propio sitio. El visor 3D usa WebAssembly y archivos temporales (blob:).
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self' blob: data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
};

export async function createApp(env = process.env) {
  await initDb(env.DATABASE_URL);
  if (env.SEED !== 'false' && await seedIfEmpty(cartaDir)) console.log('[seed] cargados los platos de demostración');
  changed(); // nada leído antes vale para esta base de datos
  configureHttp({ behindCloudflare: Boolean(env.RENDER) });
  configureFrames({ dbMaxMb: env.DB_MAX_MB });
  configureI18n({ translateUrl: env.TRANSLATE_URL, translateEmail: env.TRANSLATE_EMAIL });
  configureKiri({ secret: env.SESSION_SECRET, envKey: env.KIRI_API_KEY, baseUrl: env.KIRI_BASE_URL });
  configureAvisos({ secret: env.SESSION_SECRET, contact: env.PUBLIC_URL || 'https://gastro-iq.onrender.com', admin: env.SUPERADMIN_USER_ID || '', ...env.AVISOS });
  const auth = createAuth({ envPassword: env.ADMIN_PASSWORD, secret: env.SESSION_SECRET });
  const json = express.json({ limit: '20kb' });
  const signupOpen = env.REGISTRO_ABIERTO === '1'; // los restaurantes entran por invitación
  const publicBase = (req) => (env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set(HEADERS);
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
    next();
  });

  // Con dominio propio (PUBLIC_URL), quien llegue por la dirección de Render sigue en el dominio: los QR ya impresos
  // funcionan. Solo páginas: el motor de la laptop y los paneles abiertos siguen usando /api donde estaban.
  const home = env.PUBLIC_URL ? new URL(env.PUBLIC_URL) : null;
  app.use((req, res, next) => {
    if (!home || req.hostname === home.hostname || !req.hostname.endsWith('.onrender.com')) return next();
    if (!['GET', 'HEAD'].includes(req.method) || !(req.path.startsWith('/q/') || req.accepts(['json', 'html']) === 'html') || /^\/(r\/[^/]+\/)?(api|media|mobile|quick|healthz)(\/|$)/.test(req.path)) return next();
    res.set('Cache-Control', 'no-store').redirect(302, home.origin + req.originalUrl);
  });

  // Las mismas rutas sirven a todos los locales: `site` se ejecuta dentro del local que indique la dirección.
  const site = express.Router();
  app.use('/r/:slug', wrap(async (req, res, next) => {
    const local = await resolveSite(req.params.slug);
    if (!local || req.baseUrl !== `/r/${local.slug}`) return res.status(404).end();
    if (!local.active) return res.status(403).send('Restaurante no disponible.');
    if (req.originalUrl.split('?')[0] === req.baseUrl) return res.redirect(308, `${req.baseUrl}/${req.originalUrl.slice(req.baseUrl.length)}`);
    req.giqSite = local;
    return inRestaurant(local, () => site(req, res, (err) => (err ? next(err) : res.status(404).end())));
  }));
  commonRoutes(app, { wrap, legalInfo, signupOpen });
  const access = commonAccess(app, { env, auth, wrap, publicBase });
  app.use(site);

  site.use('/api/admin', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Cualquier cambio del panel olvida lo que el servidor tenía leído, antes y después de hacerse.
    if (!['GET', 'HEAD'].includes(req.method)) { changed(); res.once('finish', changed); }
    next();
  });
  // Los locales nunca usan la clave de KIRI ni los enlaces de activación de la raíz.
  site.use(['/api/kiri', '/api/admin/setup', '/api/admin/kiri', '/api/admin/dishes/:id/scan'], (req, res, next) => {
    if (!restaurant()) return next();
    if (req.method === 'GET' && req.baseUrl.endsWith('/kiri')) return res.json({ configured: false });
    res.status(404).end();
  });
  publicRoutes(site, { auth, wrap, json, version: VERSION });
  site.use('/api/worker', motorRoutes({ wrap, json, version: VERSION, secret: env.SESSION_SECRET }));
  siteAccess(site, { env, auth, wrap, json, access, signupOpen });
  site.use('/api/admin', panelRoutes({ env, auth, wrap, json, publicBase }));
  staticFiles(site, { wrap, cartaDir, panelDir });

  // Express reconoce el manejador de errores por sus cuatro parámetros.
  app.use((err, req, res, _next) => {
    if (res.headersSent) { console.error('[error]', req.method, req.path, describe(err)); return res.destroy(); }
    if (err instanceof AppError) return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Petición demasiado grande' });
    if (err?.type?.startsWith('entity.') || err instanceof URIError) return res.status(400).json({ error: 'Datos no válidos' });
    console.error('[error]', req.method, req.path, describe(err));
    res.status(500).json({ error: 'Error interno. Inténtalo de nuevo.' });
  });
  return app;
}
