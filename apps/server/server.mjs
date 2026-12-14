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
import { createWorkerToken, revokeWorkerToken, workerInfo, requireWorker, heartbeat, claimScan, framesZip, submitResult, failScan, cancelScan } from './lib/worker.mjs';
import { reorientDish } from './lib/dishes.mjs';
import { configureI18n, languageSettings, saveLanguageSettings, translateMissing, saveCategoryTranslations, exchangeRates } from './lib/i18n.mjs';
import { designInfo, saveTheme, saveLogo, deleteLogo, currentThemeCss } from './lib/design.mjs';
import { configureKiri, kiriInfo, saveKiriSettings, startScan, syncScans, listScans, startScanWatcher, MAX_FRAMES } from './lib/kiri.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CARTA_DIR = join(here, '../carta-lab');
const PANEL_DIR = join(here, 'public/panel');

export async function createApp(env = process.env) {
  await initDb(env.DATABASE_URL);
  if (env.SEED !== 'false' && await seedIfEmpty(CARTA_DIR)) console.log('[seed] cargados los platos de demostración');

  configureI18n({ translateUrl: env.TRANSLATE_URL, translateEmail: env.TRANSLATE_EMAIL, ratesUrl: env.RATES_URL });
  configureKiri({ secret: env.SESSION_SECRET, envKey: env.KIRI_API_KEY, baseUrl: env.KIRI_BASE_URL });
  if (env.NODE_ENV !== 'test') startScanWatcher();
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
    limits: { fileSize: LIMITS.modelBytes, files: 2, fields: 120, fieldSize: 8 * 1024 },
  }).fields([{ name: 'photo', maxCount: 1 }, { name: 'model', maxCount: 1 }]);
  const withUpload = (req, res, next) => upload(req, res, (err) => {
    if (!err) return next();
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Archivo demasiado grande (máximo 30 MB)' : 'No se pudo leer la subida';
    res.status(413).json({ error: msg });
  });
  const framesUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2.5 * 1024 * 1024, files: MAX_FRAMES, fields: 10, fieldSize: 1024 },
  }).array('frames', MAX_FRAMES);
  const withFrames = (req, res, next) => framesUpload(req, res, (err) => {
    if (!err) return next();
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Alguna foto es demasiado grande (máx. 2,5 MB)'
      : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? `Máximo ${MAX_FRAMES} fotos por escaneo` : 'No se pudo leer la subida';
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
    res.json(await publicMenu(typeof req.query.lang === 'string' ? req.query.lang : undefined));
  });
  app.get('/api/rates', wrap(async (req, res) => {
    const r = await exchangeRates();
    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ base: 'EUR', date: r.date, rates: r.values || {} });
  }));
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

  // KIRI avisa aquí cuando termina un escaneo. No se confía en el contenido: solo sirve para despertar
  // el servidor y volver a consultar el estado a KIRI con nuestra clave.
  app.post('/api/kiri/webhook', rateLimit({ windowMs: 60_000, max: 30 }), (req, res) => {
    syncScans().catch(() => {});
    res.status(200).json({ ok: true });
  });

  // ---------- Ordenador del propietario (motor 3D local) ----------
  const workerRouter = express.Router();
  workerRouter.use(rateLimit({ windowMs: 60_000, max: 120 }), requireWorker);
  workerRouter.post('/heartbeat', json, wrap(async (req, res) => res.json(await heartbeat(req.body))));
  workerRouter.post('/claim', wrap(async (req, res) => {
    const scan = await claimScan();
    if (!scan) return res.status(204).end();
    res.json(scan);
  }));
  workerRouter.get('/scans/:id/frames.zip', wrap(async (req, res) => {
    const zip = await framesZip(Number(req.params.id));
    res.set({ 'Content-Type': 'application/zip', 'Content-Length': String(zip.length) });
    res.send(zip);
  }));
  workerRouter.post('/scans/:id/result', withUpload, wrap(async (req, res) => res.json(await submitResult(Number(req.params.id), req.files?.model?.[0], req.body))));
  workerRouter.post('/scans/:id/fail', json, wrap(async (req, res) => { await failScan(Number(req.params.id), req.body); res.json({ ok: true }); }));
  app.use('/api/worker', workerRouter);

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
  admin.get('/kiri', wrap(async (req, res) => res.json(await kiriInfo({ withBalance: true }))));
  admin.put('/kiri', json, wrap(async (req, res) => res.json(await saveKiriSettings(req.body))));
  admin.post('/dishes/:id/scan', withFrames, wrap(async (req, res) => res.status(202).json(await startScan(req.params.id, req.body, req.files))));
  admin.get('/scans', wrap(async (req, res) => {
    await syncScans().catch(() => {});
    res.json(await listScans(typeof req.query.dish === 'string' ? req.query.dish : null));
  }));
  admin.get('/worker', wrap(async (req, res) => res.json(await workerInfo())));
  admin.post('/worker/token', wrap(async (req, res) => res.json({ token: await createWorkerToken() })));
  admin.delete('/worker/token', wrap(async (req, res) => { await revokeWorkerToken(); res.status(204).end(); }));
  admin.post('/scans/:id/cancel', wrap(async (req, res) => { await cancelScan(Number(req.params.id)); res.json({ ok: true }); }));
  admin.post('/dishes/:id/reorient', json, wrap(async (req, res) => res.json(await reorientDish(req.params.id, req.body))));
  admin.get('/languages', wrap(async (req, res) => res.json(await languageSettings())));
  admin.put('/languages', json, wrap(async (req, res) => res.json(await saveLanguageSettings(req.body))));
  admin.put('/categories/i18n', json, wrap(async (req, res) => { await saveCategoryTranslations(req.body); res.json({ ok: true }); }));
  admin.post('/translate-missing', wrap(async (req, res) => {
    try {
      res.json(await translateMissing());
    } catch (err) {
      if (err.partial !== undefined) return res.status(err.status || 502).json({ error: err.message, translated: err.partial });
      throw err;
    }
  }));
  admin.get('/design', wrap(async (req, res) => res.json(await designInfo())));
  admin.put('/design', json, wrap(async (req, res) => res.json(await saveTheme(req.body))));
  admin.post('/design/logo', withUpload, wrap(async (req, res) => res.json(await saveLogo(req.files?.photo?.[0]?.buffer))));
  admin.delete('/design/logo', wrap(async (req, res) => res.json(await deleteLogo())));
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
  // Diseño elegido en el panel. no-cache + ETag: los cambios se ven en la siguiente visita.
  app.get('/theme.css', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.type('text/css').send(await currentThemeCss());
  }));
  app.use('/fonts', express.static(join(CARTA_DIR, 'fonts'), { maxAge: '30d', immutable: true }));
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
