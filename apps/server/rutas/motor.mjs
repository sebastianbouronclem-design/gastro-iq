// /api/worker: lo que usa Gastro IQ Motor desde la laptop. Se identifica con su propia clave, no con una sesión.
import { createReadStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import { noticeFailed, noticeReady } from '../lib/servicio/avisos.mjs';
import { changed } from '../lib/base/cambios.mjs';
import { backupDone, writeBackup } from '../lib/servicio/copia.mjs';
import { UUID } from '../lib/base/comun.mjs';
import { inRestaurant, one } from '../lib/base/db.mjs';
import { bindJob, fleetClaim, fleetQueue } from '../lib/modelos3d/cola.mjs';
import { rateLimit, uploads } from '../lib/base/http.mjs';
import { saveEvents } from '../lib/carta/medicion.mjs';
import { getFile, LIMITS } from '../lib/carta/archivos.mjs';
import { overview, recordRun } from '../lib/modelos3d/consumo.mjs';
import { failScan, frameBytes, framesZip, keepScan, releaseScan, submitResult } from '../lib/modelos3d/trabajos.mjs';
import { heartbeat, requireWorker } from '../lib/modelos3d/motor.mjs';

export function motorRoutes({ wrap, json, version, secret }) {
  const router = express.Router();
  const ok = (res) => res.json({ ok: true });
  router.use(rateLimit({ windowMs: 60_000, max: 300 }), requireWorker, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  // Preguntar no cambia nada. Reservar, terminar o devolver un trabajo, sí: la cola y la carta se vuelven a leer.
  router.use((req, res, next) => {
    if (['GET', 'HEAD'].includes(req.method) || req.path === '/heartbeat' || req.path.startsWith('/copia')) return next();
    changed();
    res.once('finish', changed);
    next();
  });
  router.get('/usage', wrap(async (req, res) => res.json(await overview(req, true))));
  router.post('/heartbeat', json, wrap(async (req, res) => res.json(await heartbeat(req.body))));
  router.get('/queue', wrap(async (req, res) => res.json(await fleetQueue(req))));
  router.post('/claim', json, wrap(async (req, res) => {
    const scan = await fleetClaim(req);
    if (scan) res.json(scan); else res.status(204).end();
  }));

  /* ---------- Copia de seguridad: solo el motor central. El motor propio de un local no puede pedirla ---------- */
  router.use('/copia', (req, res, next) => (req.rootMotor && !req.giqSite ? next() : res.status(404).json({ error: 'No encontrado' })));
  let copying = false;
  router.get('/copia', wrap(async (_req, res) => {
    if (copying) return res.status(409).json({ error: 'Ya hay una copia en marcha.' });
    copying = true;
    let file;
    try {
      await saveEvents();
      const out = await writeBackup(version, secret); file = out.file;
      res.set({ 'Content-Type': 'application/gzip', 'X-Sha256': out.sha256 });
      await pipeline(createReadStream(file), res);
    } finally { copying = false; if (file) await rm(file, { force: true }); }
  }));
  router.get('/copia/archivo/:site/:id', wrap(async (req, res) => {
    const n = Number(req.params.site);
    if (!UUID.test(req.params.id) || !Number.isSafeInteger(n) || n < 0) return res.sendStatus(404);
    const local = n ? await one('SELECT id,slug FROM public.giq_restaurants WHERE id=$1', [n]) : null;
    const file = n && !local ? null : await inRestaurant(local, () => getFile(req.params.id));
    if (!file) return res.sendStatus(404);
    res.type('application/octet-stream').end(file.bytes);
  }));
  router.post('/copia/hecha', json, wrap(async (req, res) => { await backupDone(req.body); ok(res); }));

  /* ---------- Trabajos ---------- */
  router.use('/scans/:id', wrap(bindJob));
  router.post('/scans/:id/usage', json, wrap(async (req, res) => { await recordRun(req.scanId, req.body); ok(res); }));
  router.post('/scans/:id/keep', wrap(async (req, res) => { await keepScan(req.scanId); ok(res); }));
  router.post('/scans/:id/release', wrap(async (req, res) => { await releaseScan(req.scanId); ok(res); }));
  router.get('/scans/:id/frames.zip', wrap(async (req, res) => {
    const zip = await framesZip(req.scanId);
    res.type('application/zip');
    await pipeline(zip, res);
  }));
  router.get('/scans/:id/frames/:idx', wrap(async (req, res) => res.type('application/octet-stream').end(await frameBytes(req.scanId, Number(req.params.idx)))));
  router.post('/scans/:id/result', uploads({ fields: [{ name: 'model', maxCount: 1 }], fileMb: LIMITS.modelMb, maxFields: 30, fieldKb: 16 }), wrap(async (req, res) => {
    const out = await submitResult(req.scanId, req.files?.model?.[0], req.body);
    await (out.kept ? noticeFailed(req.scanId) : noticeReady(out));
    res.json(out);
  }));
  router.post('/scans/:id/fail', json, wrap(async (req, res) => { await failScan(req.scanId, req.body); await noticeFailed(req.scanId); ok(res); }));
  return router;
}
