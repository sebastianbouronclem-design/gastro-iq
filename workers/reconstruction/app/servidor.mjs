/**
 * Gastro IQ · Motor 3D — app de escritorio.
 *
 * Una ventana en el propio ordenador (Edge en modo aplicación) para controlar el motor 3D:
 *   - ver las peticiones que llegan desde el panel (cola, en proceso, historial),
 *   - decidir qué procesar y cuándo (o dejar que procese la cola solo),
 *   - ver el progreso y el registro,
 *   - revisar cada modelo en 3D antes de publicarlo en la carta (o repetir con IA, descartar,
 *     devolver a la cola).
 *
 * Solo escucha en 127.0.0.1. Las acciones exigen la cabecera X-Gastro-App (otra web abierta en el
 * navegador no puede enviarla sin permiso CORS, que este servidor nunca da).
 */
import { controlCalidad } from '../movil.mjs';
import http from 'node:http';
import { readFile, writeFile, mkdir, rm, readdir, rename } from 'node:fs/promises';
import { existsSync, createReadStream, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ico': 'image/x-icon', '.png': 'image/png', '.glb': 'model/gltf-binary' };
const PUBLIC_FILES = new Set(['index.html', 'app.js', 'app.css', 'icono.png', 'vendor/model-viewer.min.js']);
const KEEP_EVERY = 10 * 60_000; // el servidor devuelve a la cola lo reservado sin señales en 3 h
const LOG_LINES = 600;

export async function startApp(ctx) {
  const { cfg, api, log } = ctx;
  const base = join(cfg.workDir, 'app');
  await mkdir(base, { recursive: true });
  const settingsFile = join(base, 'ajustes.json');
  const settings = { updates: true, auto: false, autoPublish: false };
  try { Object.assign(settings, JSON.parse(await readFile(settingsFile, 'utf8'))); } catch { /* primera vez */ }

  /** Trabajos de este ordenador: id → { scan, state, step, pct, startedAt, seconds, log[], result, error } */
  const jobs = new Map();
  const wanted = [];          // ids que el propietario pidió procesar, en orden
  let current = null;          // id en proceso (uno a la vez: la GPU es una)
  let queue = { pending: [], processing: [], recent: [] };
  let online = false;
  let lastError = null;
  let lastContact = null;

  const jobDir = (id) => join(base, `trabajo-${id}`);
  const metaFile = (id) => join(jobDir(id), 'estado.json');
  const glbFile = (id) => join(jobDir(id), 'modelo.glb');

  async function save(job) {
    const { log: _l, result, ...rest } = job;
    await writeFile(metaFile(job.scan.id), JSON.stringify({ ...rest, result: result ? { ...result, glb: undefined } : null }));
  }

  // Trabajos que quedaron pendientes de revisar al cerrar la app.
  for (const name of await readdir(base).catch(() => [])) {
    if (!name.startsWith('trabajo-')) continue;
    try {
      const job = JSON.parse(await readFile(join(base, name, 'estado.json'), 'utf8'));
      if (job.state === 'procesando') { job.state = 'error'; job.error = 'La app se cerró mientras se procesaba. Pulsa «Reintentar».'; }
      job.log = [];
      jobs.set(job.scan.id, job);
    } catch { /* carpeta incompleta */ }
  }

  ctx.onLog((line) => {
    const job = current && jobs.get(current);
    if (!job) return;
    job.log.push(line);
    if (job.log.length > LOG_LINES) job.log.splice(0, job.log.length - LOG_LINES);
    // Paso actual y porcentaje aproximado
    const clean = line.replace(/^\S+\s+/, '');
    const step = /(\d)\/8 ([^…]+)/.exec(clean);
    if (step) { job.step = step[2].trim(); job.pct = Math.max(job.pct, (Number(step[1]) - 1) / 8); }
    else if (/^⬇/.test(clean)) { job.step = 'Descargando las fotos'; job.pct = Math.max(job.pct, 0.03); }
    else if (/^✂/.test(clean)) { job.step = clean.replace(/^✂\s*/, '').replace(/…$/, ''); }
    else if (/\[ia\]/.test(clean) && job.scan.engine === 'ia') { job.step = clean.replace(/^.*\[ia\]\s*/, ''); job.pct = Math.min(0.9, job.pct + 0.15); }
    else if (/^\s*│/.test(clean)) { /* salida de COLMAP o de la IA: solo al registro */ }
  });

  async function refreshQueue() {
    try {
      const res = await api('/api/worker/queue');
      if (!res.ok) throw new Error(`Gastro IQ respondió ${res.status}`);
      queue = await res.json();
      online = true; lastError = null; lastContact = new Date().toISOString();
    } catch (err) {
      online = false; lastError = err.message;
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function processJob(id) {
    current = id; // se marca enseguida: el bucle no lanza otro mientras tanto
    try {
      let job = jobs.get(id);
      let scan = job?.scan;
      if (!job || job.state !== 'error') {
        scan = await ctx.claim(id);
        if (!scan) { lastError = `La petición #${id} ya no está en la cola (se canceló o la procesó otro).`; return; }
        job = { scan, state: 'procesando', step: 'Empezando', pct: 0, log: [], result: null, error: null };
        jobs.set(id, job);
      }
      Object.assign(job, { state: 'procesando', step: 'Empezando', pct: 0, startedAt: new Date().toISOString(), error: null });
      await mkdir(jobDir(id), { recursive: true });
      await save(job);
      const t0 = Date.now();
      try {
        const out = await ctx.buildResult(scan, join(jobDir(id), 'proceso'));
        await finishBuild(job, out, t0);
      } catch (err) {
        log(`❌ ${err.message}`);
        Object.assign(job, { state: 'error', error: err.message.split('\n')[0], seconds: Math.round((Date.now() - t0) / 1000) });
        await save(job);
      }
    } catch (err) {
      lastError = err.message;
    } finally {
      current = null;
      refreshQueue();
    }
  }

  async function finishBuild(job, out, t0) {
    const quality=out.quality ?? await controlCalidad(out.glb,job.scan,out.engineUsed||job.scan.engine);
    await writeFile(glbFile(job.scan.id), out.glb);
    job.result = {
      sizeMB: +(out.glb.length / 1048576).toFixed(2), bestFrame: out.bestFrame, engineUsed: out.engineUsed || job.scan.engine,
      note: out.note || null, quality,
    };
    Object.assign(job, { state: 'revision', step: 'Listo para revisar', pct: 1, seconds: Math.round((Date.now() - t0) / 1000), keptAt: Date.now() });
    log(`👀 «${job.scan.dishName}» listo para revisar (${job.result.sizeMB} MB, ${Math.round(job.seconds / 60)} min)`);
    await save(job);
    if (settings.autoPublish && !quality.review) await publishJob(job.scan.id);
  }

  // Copia de los últimos trabajos (fotos y modelo) para poder revisarlos o mejorar el proceso.
  const HISTORY = 8;
  async function keepCopy(job, result) {
    try {
      const slug = job.scan.dishName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'plato';
      const dest = join(base, 'historial', `${job.scan.id}-${slug}`);
      await rm(dest, { recursive: true, force: true });
      await mkdir(dest, { recursive: true });
      const fotos = join(jobDir(job.scan.id), 'proceso', 'fotos');
      if (existsSync(fotos)) await rename(fotos, join(dest, 'fotos')).catch(() => {});
      if (existsSync(glbFile(job.scan.id))) await rename(glbFile(job.scan.id), join(dest, 'modelo.glb')).catch(() => {});
      const { log: lines = [], ...meta } = job;
      await writeFile(join(dest, 'estado.json'), JSON.stringify({ ...meta, resultado: result, fecha: new Date().toISOString() }, null, 2));
      await writeFile(join(dest, 'registro.txt'), lines.join('\n'));
      const all = (await readdir(join(base, 'historial'))).map((n) => ({ n, id: Number(n.split('-')[0]) || 0 })).sort((x, y) => y.id - x.id);
      for (const old of all.slice(HISTORY)) await rm(join(base, 'historial', old.n), { recursive: true, force: true });
    } catch (err) {
      log(`⚠ no se pudo guardar la copia del trabajo: ${err.message}`);
    }
  }

  async function publishJob(id) {
    const job = jobs.get(id);
    if (!job || job.state !== 'revision') throw new Error('Ese trabajo no está listo para publicar');
    job.state = 'publicando';
    try {
      const glb = await readFile(glbFile(id));
      await ctx.publish(job.scan, { glb, bestFrame: job.result.bestFrame, engineUsed: job.result.engineUsed });
      await keepCopy(job, 'publicado');
      jobs.delete(id);
      await rm(jobDir(id), { recursive: true, force: true });
    } catch (err) {
      job.state = 'revision';
      throw err;
    } finally {
      refreshQueue();
    }
  }

  async function retryWithAi(id) {
    const job = jobs.get(id);
    if (!job || !['revision', 'error'].includes(job.state)) throw new Error('Ese trabajo no se puede repetir ahora');
    if (current) throw new Error('Espera a que termine el trabajo en proceso');
    current = id;
    Object.assign(job, { state: 'procesando', step: 'Repitiendo con IA', pct: 0.3, error: null });
    const t0 = Date.now();
    try {
      await finishBuild(job, await ctx.aiFromJob(join(jobDir(id), 'proceso')), t0);
    } catch (err) {
      Object.assign(job, { state: 'error', error: err.message.split('\n')[0] });
      await save(job);
    } finally {
      current = null;
    }
  }

  async function drop(id, how) {
    const job = jobs.get(id);
    if (!job || job.state === 'procesando' || job.state === 'publicando') throw new Error('Ese trabajo está ocupado');
    if (how === 'liberar') {
      const r = await api(`/api/worker/scans/${id}/release`, { method: 'POST' });
      if (!r.ok && r.status !== 409) throw new Error(`Gastro IQ respondió ${r.status}`);
      log(`↩ «${job.scan.dishName}» vuelve a la cola`);
    } else {
      await ctx.failRemote(job.scan, how === 'descartar' ? '' : job.error || 'No se pudo crear el 3D', { discarded: how === 'descartar' });
      log(how === 'descartar' ? `🗑 «${job.scan.dishName}» descartado: el panel pedirá escanearlo de nuevo` : `✗ «${job.scan.dishName}» marcado como fallido`);
      await keepCopy(job, how === 'descartar' ? 'descartado' : 'fallido');
    }
    jobs.delete(id);
    await rm(jobDir(id), { recursive: true, force: true });
    refreshQueue();
  }

  if (process.send) process.once('disconnect',()=>{ if(!current) process.exit(0); });
  let updateStatus=settings.updates?'Pendiente de comprobar':'Actualización automática desactivada';
  let pendingVersion=null, restarting=false, actions=0;
  const idle=()=> !current && !wanted.length && !actions && ![...jobs.values()].some(j=>['procesando','publicando'].includes(j.state));
  const notify=msg=>{ if(process.connected)process.send(msg,()=>{}); };
  process.on('message',msg=>{
    if(msg.status)updateStatus=msg.status;
    if(msg.pending && settings.updates)pendingVersion=msg.pending;
    if(msg.restart && msg.restart===pendingVersion && settings.updates && idle()){
      restarting=true;
      server.close(()=>process.exit(75));
      server.closeIdleConnections();
    }
  });
  // ---------- Bucle de fondo ----------
  let lastBeat = 0;
  async function loop() {
    for (;;) {
      try {
        if (restarting) return;
        if (pendingVersion && settings.updates && idle()) {
          notify({idle:pendingVersion});
        } else if (!ctx.problem()) {
          if (Date.now() - lastBeat > 60_000) { await ctx.heartbeat(); lastBeat = Date.now(); }
          await refreshQueue();
          // Mantener reservados los que esperan revisión
          for (const job of jobs.values()) {
            if (job.state !== 'procesando' && Date.now() - (job.keptAt || 0) > KEEP_EVERY) {
              const r = await api(`/api/worker/scans/${job.scan.id}/keep`, { method: 'POST' }).catch(() => null);
              if (r?.status === 409) { job.state = 'caducado'; job.error = 'Gastro IQ ya no lo tiene reservado para este ordenador (se canceló o pasó a la cola). Descártalo aquí.'; }
              job.keptAt = Date.now();
            }
          }
          if (!current && !restarting) {
            const ownIds = new Set(jobs.keys());
            let next = wanted.shift();
            if (!next && settings.auto) next = queue.pending.find((s) => !ownIds.has(s.id))?.id;
            if (next) processJob(next); // en segundo plano: la cola y la ventana siguen al día
          }
        }
      } catch (err) {
        lastError = err.message;
      }
      await sleep(current ? 1000 : 4000);
    }
  }

  // ---------- HTTP ----------
  const allowedHosts = new Set([`127.0.0.1:${ctx.port}`, `localhost:${ctx.port}`]);
  const send = (res, code, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const readJson = (req) => new Promise((ok) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 10_000) req.destroy(); });
    req.on('end', () => { try { ok(JSON.parse(data || '{}')); } catch { ok({}); } });
  });

  const state = () => ({
    version: ctx.version, machine: hostname(), server: cfg.url, online, lastContact, lastError,
    problem: ctx.problem(), engines: ctx.engineLabel(), canReal: ctx.engines.includes('real'), canIa: ctx.engines.includes('ia'),
    settings, current, wanted, updateStatus,
    queue,
    jobs: [...jobs.values()].map(({ log: l, ...j }) => ({ ...j, logLines: l?.length || 0 })),
  });

  const server = http.createServer(async (req, res) => {
    try {
      if (!allowedHosts.has(req.headers.host)) return send(res, 421, { error: 'host' });
      const url = new URL(req.url, `http://${req.headers.host}`);
      const path = url.pathname;
      if (req.method === 'GET') {
        if (path === '/api/estado') return send(res, 200, state());
        let m = /^\/api\/trabajos\/(\d+)\/registro$/.exec(path);
        if (m) return send(res, 200, { lines: jobs.get(Number(m[1]))?.log || [] });
        m = /^\/api\/trabajos\/(\d+)\/modelo\.glb$/.exec(path);
        if (m && existsSync(glbFile(Number(m[1])))) {
          res.writeHead(200, { 'Content-Type': TYPES['.glb'], 'Content-Length': statSync(glbFile(Number(m[1]))).size, 'Cache-Control': 'no-store' });
          return createReadStream(glbFile(Number(m[1]))).pipe(res);
        }
        const file = path === '/' ? 'index.html' : path.slice(1);
        if (PUBLIC_FILES.has(file)) return send(res, 200, await readFile(join(here, file)), TYPES[extname(file)] || 'application/octet-stream');
        return send(res, 404, { error: 'no existe' });
      }
      if (req.method !== 'POST' || req.headers['x-gastro-app'] !== '1') return send(res, 403, { error: 'no permitido' });
      if(restarting)return send(res,503,{error:'Actualizando el motor'});
      actions++;
      res.once('close',()=>{actions--;});
      const body = await readJson(req);
      if(path==='/api/actualizar'){
        notify({check:true});
        return send(res,200,{ok:true});
      }
      if (path === '/api/procesar') {
        const id = Number(body.id);
        if (!Number.isInteger(id) || id <= 0) return send(res, 400, { error: 'Petición no válida' });
        if (!wanted.includes(id) && current !== id) wanted.push(id);
        return send(res, 200, { ok: true });
      }
      if (path === '/api/procesar-todo') {
        for (const s of queue.pending) if (!wanted.includes(s.id) && !jobs.has(s.id)) wanted.push(s.id);
        return send(res, 200, { ok: true });
      }
      if (path === '/api/quitar') {
        const i = wanted.indexOf(Number(body.id));
        if (i >= 0) wanted.splice(i, 1);
        return send(res, 200, { ok: true });
      }
      if (path === '/api/ajustes') {
        if (typeof body.updates === 'boolean') {
          settings.updates=body.updates;
          if(!settings.updates)pendingVersion=null;
          notify({toggle:settings.updates});
        }
        if (typeof body.auto === 'boolean') settings.auto = body.auto;
        if (typeof body.autoPublish === 'boolean') settings.autoPublish = body.autoPublish;
        await writeFile(settingsFile, JSON.stringify(settings));
        return send(res, 200, settings);
      }
      if (path === '/api/apagar') {
        send(res, 200, { ok: true });
        log('Motor apagado desde la app.');
        setTimeout(() => process.exit(0), 300);
        return;
      }
      const m = /^\/api\/trabajos\/(\d+)\/(publicar|repetir-ia|descartar|liberar|fallido|reintentar)$/.exec(path);
      if (m) {
        const id = Number(m[1]);
        const action = m[2];
        if (action === 'publicar') await publishJob(id);
        else if (action === 'repetir-ia') { retryWithAi(id); }
        else if (action === 'reintentar') { if (!wanted.includes(id)) wanted.unshift(id); }
        else await drop(id, action);
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'no existe' });
    } catch (err) {
      return send(res, 500, { error: err.message });
    }
  });

  const open = () => {
    if (!ctx.openWindow) return;
    const url = `http://127.0.0.1:${ctx.port}/`;
    const child = process.platform === 'win32'
      ? spawn('cmd', ['/c', 'start', '', 'msedge', `--app=${url}`, '--window-size=1280,880'], { detached: true, stdio: 'ignore', windowsHide: true })
      : spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  };

  await new Promise((ok, ko) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        // Ya está abierta: solo se muestra la ventana.
        open();
        console.log('La app ya estaba en marcha: se abre su ventana.');
        setTimeout(() => process.exit(0), 500);
        return;
      }
      ko(err);
    });
    server.listen(ctx.port, '127.0.0.1', ok);
  });
  log(`App del motor 3D en http://127.0.0.1:${ctx.port}/`);
  notify({ready:ctx.version,enabled:settings.updates});
  loop();
  open();
}
