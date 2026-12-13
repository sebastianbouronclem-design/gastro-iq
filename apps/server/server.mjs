// Gastro IQ · servidor de laboratorio
//   /                 carta pública (apps/carta-lab), con los platos de la base de datos
//   /panel/           panel del restaurante (subir platos, fotos y modelos 3D)
//   /api/...          API (carta, eventos, cuestionario, administración)
//   /media/<id>.ext   fotos y modelos guardados
import express from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { initDb, q } from './lib/db.mjs';
import { createAuth, rateLimit, sameOrigin, AuthError } from './lib/auth.mjs';
import { UploadError, LIMITS, getMedia } from './lib/media.mjs';
import {
  publicMenu, adminDishes, createDish, updateDish, deleteDish, setPublished, getSettings, saveSettings, seedIfEmpty,
} from './lib/dishes.mjs';
import { recordEvent, stats, saveFeedback, listFeedback } from './lib/insights.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CARTA_DIR = join(here, '../carta-lab');
const PANEL_DIR = join(here, 'public/panel');

export async function createApp(env = process.env) {
  await initDb(env.DATABASE_URL);
  if (env.SEED !== 'false' && await seedIfEmpty(CARTA_DIR)) console.log('[seed] cargados los platos de demostración');

  const auth = createAuth({ envPassword: env.ADMIN_PASSWORD, secret: env.SESSION_SECRET });
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'SAMEORIGIN',
      'Permissions-Policy': 'geolocation=(), microphone=()',
    });
    next();
  });

  const json = express.json({ limit: '20kb' });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: LIMITS.modelBytes, files: 2, fields: 40, fieldSize: 8 * 1024 },
  }).fields([{ name: 'photo', maxCount: 1 }, { name: 'model', maxCount: 1 }]);
  const withUpload = (req, res, next) => upload(req, res, (err) => {
    if (!err) return next();
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Archivo demasiado grande (máximo 30 MB)' : 'No se pudo leer la subida';
    res.status(413).json({ error: msg });
  });
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // ---------- Público ----------
  app.get('/healthz', wrap(async (req, res) => {
    await q('SELECT 1');
    res.json({ ok: true });
  }));

  const sendMenu = wrap(async (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.json(await publicMenu());
  });
  app.get('/api/menu', sendMenu);
  app.get('/menu.json', sendMenu); // la carta lee menu.json: aquí sale de la base de datos

  app.get('/media/:file', wrap(async (req, res) => {
    const m = /^([0-9a-f-]{36})\.(glb|webp)$/.exec(req.params.file);
    if (!m) return res.status(404).end();
    const media = await getMedia(m[1]);
    if (!media) return res.status(404).end();
    const etag = `"${media.sha256}"`;
    res.set({ 'Content-Type': media.mime, 'Cache-Control': 'public, max-age=31536000, immutable', ETag: etag });
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    res.send(Buffer.isBuffer(media.bytes) ? media.bytes : Buffer.from(media.bytes));
  }));

  const eventsLimit = rateLimit({ windowMs: 60_000, max: 120 });
  app.post('/api/events', eventsLimit, json, wrap(async (req, res) => {
    await recordEvent(req.body);
    res.status(204).end();
  }));

  const feedbackLimit = rateLimit({ windowMs: 3_600_000, max: 10, message: 'Has enviado varias respuestas. Prueba más tarde.' });
  app.post('/api/feedback', feedbackLimit, json, wrap(async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Envía el cuestionario desde la página de Gastro IQ.' });
    await saveFeedback(req.body);
    res.status(201).json({ ok: true });
  }));

  // ---------- Panel ----------
  const loginLimit = rateLimit({ windowMs: 15 * 60_000, max: 10, message: 'Demasiados intentos. Espera 15 minutos.' });
  app.post('/api/admin/login', loginLimit, json, wrap(async (req, res) => {
    if (!auth.enabled) return res.status(503).json({ error: 'El panel no está configurado.' });
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Petición rechazada.' });
    if (!await auth.checkPassword(req.body?.password)) return res.status(401).json({ error: 'Contraseña incorrecta' });
    auth.issue(res, req.secure);
    res.json({ ok: true });
  }));
  app.post('/api/admin/setup', rateLimit({ windowMs: 15 * 60_000, max: 10, message: 'Demasiados intentos. Espera 15 minutos.' }), json, wrap(async (req, res) => {
    if (!auth.enabled) return res.status(503).json({ error: 'El panel no está configurado.' });
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Petición rechazada.' });
    await auth.setup(req.body?.code, req.body?.password);
    auth.issue(res, req.secure);
    res.json({ ok: true });
  }));
  app.post('/api/admin/logout', (req, res) => { auth.clear(res); res.json({ ok: true }); });
  app.get('/api/admin/session', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ enabled: auth.enabled, loggedIn: auth.valid(req), needsSetup: auth.enabled && !await auth.configured() });
  }));

  const admin = express.Router();
  admin.use(auth.requireAdmin);
  admin.get('/dishes', wrap(async (req, res) => res.json(await adminDishes())));
  admin.post('/dishes', withUpload, wrap(async (req, res) => res.status(201).json(await createDish(req.body, req.files))));
  admin.put('/dishes/:id', withUpload, wrap(async (req, res) => res.json(await updateDish(req.params.id, req.body, req.files))));
  admin.patch('/dishes/:id/published', json, wrap(async (req, res) => res.json(await setPublished(req.params.id, req.body?.published === true))));
  admin.post('/password', rateLimit({ windowMs: 15 * 60_000, max: 10, message: 'Demasiados intentos. Espera 15 minutos.' }), json, wrap(async (req, res) => { await auth.changePassword(req.body?.current, req.body?.next); res.json({ ok: true }); }));
  admin.delete('/dishes/:id', wrap(async (req, res) => { await deleteDish(req.params.id); res.status(204).end(); }));
  admin.get('/settings', wrap(async (req, res) => res.json(await getSettings())));
  admin.put('/settings', json, wrap(async (req, res) => res.json(await saveSettings(req.body))));
  admin.get('/stats', wrap(async (req, res) => res.json(await stats(req.query.days))));
  admin.get('/feedback', wrap(async (req, res) => res.json(await listFeedback())));
  admin.get('/qr', wrap(async (req, res) => {
    const base = (env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    const mesa = typeof req.query.mesa === 'string' && /^[\w-]{1,10}$/.test(req.query.mesa) ? req.query.mesa : '';
    const url = mesa ? `${base}/?mesa=${encodeURIComponent(mesa)}` : `${base}/`;
    const png = await QRCode.toBuffer(url, { errorCorrectionLevel: 'H', margin: 2, width: 1024 });
    res.set({ 'Content-Type': 'image/png', 'Content-Disposition': `inline; filename="qr-${mesa ? `mesa-${mesa}` : 'carta'}.png"` });
    res.send(png);
  }));
  app.use('/api/admin', admin);

  // ---------- Archivos estáticos ----------
  app.use('/panel', express.static(PANEL_DIR, { maxAge: '5m' }));
  app.use(express.static(CARTA_DIR, { maxAge: '5m', index: 'index.html' }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'No encontrado' }));

  // ---------- Errores ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof UploadError || err instanceof AuthError) return res.status(err.status).json({ error: err.message });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Petición demasiado grande' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Datos no válidos' });
    console.error('[error]', req.method, req.path, err);
    res.status(500).json({ error: 'Error interno. Inténtalo de nuevo.' });
  });

  return app;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT) || 3000;
  const app = await createApp();
  app.listen(port, () => console.log(`Gastro IQ escuchando en http://localhost:${port}`));
}
