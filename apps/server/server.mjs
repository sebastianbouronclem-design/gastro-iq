import {pipeline} from 'node:stream/promises';
// Gastro IQ · servidor de laboratorio
//   /                 carta pública (apps/carta-lab), con los platos de la base de datos
//   /panel/           panel del restaurante (subir platos, fotos y modelos 3D)
//   /api/...          API (carta, eventos, cuestionario, administración)
//   /media/<id>.ext   fotos y modelos guardados
import express from 'express';
import {quickRoute,sendRanges} from './lib/quicklook.mjs';
import multer from 'multer';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { platformOwner, platformRoutes, registerSite, prefix, resolveSite } from './lib/restaurants.mjs';
import { accessRoutes, accountsByPassword } from './lib/acceso.mjs';
import { initDb, q, one, tx, restaurant, inRestaurant } from './lib/db.mjs';
import { createAuth, rateLimit, sameOrigin, AuthError, userOut } from './lib/auth.mjs';
import { UploadError, LIMITS, getMobile, mediaHead, mediaBytes, savePhoto, deleteOrphanMedia, backfillMobile } from './lib/media.mjs';
import { approveModel, rejectModel, restorePrevious } from './lib/kiri.mjs';
import { auditRequests, recentActivity } from './lib/audit.mjs';
import { configureAvisos, publicKey, addDevice, removeDevice, testNotice, noticeReady, noticeFailed, watchMotor, watchUpload, uploadDone } from './lib/avisos.mjs';
import { listPlates, renamePlate, removePlate } from './lib/vajilla.mjs';
import {
  publicMenu, adminDishes, createDish, updateDish, deleteDish, setPublished, getSettings, saveSettings, seedIfEmpty,
} from './lib/dishes.mjs';
import { recordEvent, stats, saveFeedback, listFeedback } from './lib/insights.mjs';
import {usageRoutes,overview,recordRun} from './lib/usage.mjs';
import { backupRoutes } from './lib/copia.mjs';
import {fleetClaim,fleetQueue,bindJob,queueChanged} from './lib/fleet.mjs';
import { createWorkerToken, revokeWorkerToken, workerInfo, requireWorker, heartbeat, framesZip, frameBytes, submitResult, failScan, cancelScan, keepScan, releaseScan, startPhotoScan, startCapture, captureStatus, addCaptureFrames, finishCapture, cancelCapture } from './lib/worker.mjs';
import { reorientDish, legalInfo, mediaUrl } from './lib/dishes.mjs';
import { configureI18n, languageSettings, saveLanguageSettings, translateMissing, saveCategoryTranslations, exchangeRates } from './lib/i18n.mjs';
import { designInfo, saveTheme, saveLogo, deleteLogo, currentThemeCss } from './lib/design.mjs';
import { configureKiri, kiriInfo, saveKiriSettings, startScan, syncScans, listScans, startScanWatcher, MAX_FRAMES } from './lib/kiri.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CARTA_DIR = join(here, '../carta-lab');
const PANEL_DIR = join(here, 'public/panel');

const VERSION = '0.19.0';
const FOTOS_POR_ENVIO = 6;
// Sin caché ni hilos extra de imagen: en 512 MB la memoria importa más que unos milisegundos.
sharp.cache(false);
sharp.concurrency(1);

export async function createApp(env = process.env) {
  await initDb(env.DATABASE_URL);
  if (env.SEED !== 'false' && await seedIfEmpty(CARTA_DIR)) console.log('[seed] cargados los platos de demostración');

  configureI18n({ translateUrl: env.TRANSLATE_URL, translateEmail: env.TRANSLATE_EMAIL, ratesUrl: env.RATES_URL });
  configureKiri({ secret: env.SESSION_SECRET, envKey: env.KIRI_API_KEY, baseUrl: env.KIRI_BASE_URL });
  configureAvisos({ secret: env.SESSION_SECRET, contact: env.PUBLIC_URL || 'https://gastro-iq.onrender.com', admin: env.SUPERADMIN_USER_ID || '', ...env.AVISOS });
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
      // Todo se sirve desde el propio sitio. El visor 3D usa WebAssembly y archivos temporales (blob:).
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self' blob: data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
    });
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
    next();
  });

  const json = express.json({ limit: '20kb' });
  // El servidor tiene 512 MB: como mucho dos subidas de fotos a la vez. El panel reintenta solo si recibe 429.
  let subiendo = 0;
  const turno = (req, res, next) => {
    if (subiendo >= 2) { res.set('Retry-After', '2'); return res.status(429).json({ error: 'Hay otras fotos subiéndose. Se reintenta solo.' }); }
    subiendo += 1;
    let libre = false;
    const soltar = () => { if (!libre) { libre = true; subiendo -= 1; } };
    res.once('finish', soltar); res.once('close', soltar);
    next();
  };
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
  const wrap = (fn) => (req,res,next) => {
    const run=()=>Promise.resolve(fn(req,res,next)).catch(next);
    return req.giqSite?inRestaurant(req.giqSite,run):run();
  };

  const site=express.Router();
  // El QR apunta a una identidad permanente. La redirección se resuelve en cada visita.
  const tableLabel=m=>typeof m==='string' && /^[a-zA-Z0-9_-]{1,10}$/.test(m)?m:'';
  app.get('/q/:key',wrap(async(req,res)=>{
    res.set('Cache-Control','no-store');
    const key=req.params.key;
    let path='/';
    if(key!=='carta'){
      if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key))return res.sendStatus(404);
      const row=await one('SELECT slug,active FROM public.giq_restaurants WHERE qr_key=$1',[key]);
      if(!row)return res.sendStatus(404);
      if(!row.active)return res.status(403).send('Restaurante no disponible.');
      path='/r/'+row.slug+'/';
    }
    const mesa=tableLabel(req.query.mesa);
    res.redirect(302,path+'?qr=1'+(mesa?'&mesa='+mesa:''));
  }));
  app.use('/r/:slug',wrap(async(req,res,next)=>{
    const local=await resolveSite(req.params.slug);
    if(!local || req.baseUrl!=='/r/'+local.slug)return res.status(404).end();
    if(!local.active)return res.status(403).send('Restaurante no disponible.');
    if(req.originalUrl.split('?')[0]===req.baseUrl)return res.redirect(308,req.baseUrl+'/'+req.originalUrl.slice(req.baseUrl.length));
    req.giqSite=local;
    return inRestaurant(local,()=>site(req,res,err=>err?next(err):res.status(404).end()));
  }));
  // Los restaurantes entran por invitación. El alta libre dejaba enviar trabajos al motor a cualquiera.
  const signupOpen=env.REGISTRO_ABIERTO==='1';
  app.get('/api/legal',wrap(async(_req,res)=>res.set('Cache-Control','public, max-age=300').json(await legalInfo())));
  app.get('/privacidad',(_req,res)=>res.redirect(302,'/privacidad.html'));
  app.get('/registro',(_req,res)=>res.redirect(302,signupOpen?'/panel/?registro':'/restaurantes.html'));
  app.get('/entrar',(_req,res)=>res.redirect(302,'/panel/?entrar'));
  const publicBase = (req) => (env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const access=accessRoutes(app,{env,auth,wrap,publicBase});
  app.use(site);
  site.use('/api/admin',(req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(!['GET','HEAD'].includes(req.method)){queueChanged();res.once('finish',queueChanged);}
    next();
  });
  // Los pilotos nunca usan la clave KIRI ni los enlaces de activación del laboratorio.
  site.use(['/api/kiri','/api/admin/setup','/api/admin/kiri','/api/admin/dishes/:id/scan'],(req,res,next)=>{
    if(!restaurant())return next();
    if(req.method==='GET' && req.baseUrl.endsWith('/kiri'))return res.json({configured:false});
    res.status(404).end();
  });
  // ---------- Público ----------
  site.get('/healthz', wrap(async (req, res) => {
    await q('SELECT 1');
    res.json({ ok: true, version:VERSION });
  }));

  const sendMenu = wrap(async (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.json(await tx(()=>publicMenu(typeof req.query.lang === 'string' ? req.query.lang : undefined)));
  });
  site.get('/api/rates', wrap(async (req, res) => {
    const r = await exchangeRates();
    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ base: 'EUR', date: r.date, rates: r.values || {} });
  }));
  site.get('/api/menu', sendMenu);
  site.get('/menu.json', sendMenu); // la carta lee menu.json: aquí sale de la base de datos

  const visibleMedia = wrap(async(req,res,next)=>{
    if(!restaurant())return next();
    const id=req.params.id || req.params.file.split('.')[0];
    if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))return res.status(404).end();
    const visible=await one(`SELECT 1 FROM dishes WHERE published AND (photo_id=$1::uuid OR model_id=$1::uuid)
      UNION ALL SELECT 1 FROM settings WHERE key='logo_id' AND value=$1::uuid::text LIMIT 1`,[id]);
    if(!visible && !await auth.sessionUser(req))return res.status(404).end();
    res.locals.mediaCache=visible?'public, no-cache':'private, no-store';
    next();
  });
  site.get('/quick/:id.usdz', visibleMedia, rateLimit({ windowMs: 60000, max: 100 }), quickRoute(getMobile));
  site.get(['/media/:file', '/mobile/:file'], visibleMedia, wrap(async (req, res) => {
    const m = /^([0-9a-f-]{36})\.(glb|webp)$/.exec(req.params.file);
    if (!m) return res.status(404).end();
    const mobile = req.path.startsWith('/mobile/');
    if (mobile && m[2] !== 'glb') return res.status(404).end();
    const media = await mediaHead(m[1], mobile);
    if (!media) return res.status(404).end();
    const etag = `"${media.sha256}"`;
    res.set({ 'Content-Type': media.mime, 'Cache-Control': res.locals.mediaCache || 'public, max-age=31536000, immutable', ETag: etag });
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    const bytes = await mediaBytes(m[1], media.sha256, mobile);
    if (!bytes) return res.status(404).end();
    if(media.mime==='model/gltf-binary'){
      res.set('Accept-Ranges','bytes');
      return sendRanges(req,res,bytes);
    }
    res.send(bytes);
  }));

  const eventsLimit = rateLimit({ windowMs: 60_000, max: 120 });
  site.post('/api/events', eventsLimit, json, wrap(async (req, res) => {
    await recordEvent(req.body);
    res.status(204).end();
  }));

  const feedbackLimit = rateLimit({ windowMs: 3_600_000, max: 10, message: 'Has enviado varias respuestas. Prueba más tarde.' });
  site.post('/api/feedback', feedbackLimit, json, wrap(async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Envía el cuestionario desde la página de Gastro IQ.' });
    await saveFeedback(req.body);
    res.status(201).json({ ok: true });
  }));

  // KIRI avisa aquí cuando termina un escaneo. No se confía en el contenido: solo sirve para despertar
  // el servidor y volver a consultar el estado a KIRI con nuestra clave.
  site.post('/api/kiri/webhook', rateLimit({ windowMs: 60_000, max: 30 }), (req, res) => {
    syncScans().catch(() => {});
    res.status(200).json({ ok: true });
  });

  // ---------- Ordenador del propietario (motor 3D local) ----------
  const workerRouter = express.Router();
  workerRouter.use(rateLimit({ windowMs: 60_000, max: 300 }), requireWorker);
  const changesQueue = (req, res, next) => {
    if (['GET', 'HEAD'].includes(req.method) || req.path === '/heartbeat' || req.path.startsWith('/copia')) return next();
    queueChanged();
    res.once('finish', queueChanged);
    next();
  };
  workerRouter.use(changesQueue);
  workerRouter.get('/usage',wrap(async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    res.json(await overview(req,true));
  }));
  backupRoutes(workerRouter,{wrap,json,version:VERSION,secret:env.SESSION_SECRET});
  workerRouter.post('/heartbeat', json, wrap(async (req, res) => res.json(await heartbeat(req.body))));
  workerRouter.post('/claim', json, wrap(async (req, res) => {
    const scan = await fleetClaim(req);
    if (!scan) return res.status(204).end();
    res.json(scan);
  }));
  workerRouter.get('/queue', wrap(async (req, res) => res.json(await fleetQueue(req))));
  workerRouter.use('/scans/:id',wrap(bindJob));
  workerRouter.post('/scans/:id/usage',json,wrap(async(req,res)=>{
    await recordRun(req.scanId,req.body);
    res.json({ok:true});
  }));
  workerRouter.post('/scans/:id/keep', wrap(async (req, res) => { await keepScan(req.scanId); res.json({ ok: true }); }));
  workerRouter.post('/scans/:id/release', wrap(async (req, res) => { await releaseScan(req.scanId); res.json({ ok: true }); }));
  workerRouter.get('/scans/:id/frames.zip', wrap(async (req, res) => {
    const zip = await framesZip(req.scanId);
    res.set({ 'Content-Type': 'application/zip', 'Cache-Control': 'no-store' });
    await pipeline(zip,res);
  }));
  workerRouter.get('/scans/:id/frames/:idx', wrap(async (req, res) => {
    const bytes = await frameBytes(req.scanId, Number(req.params.idx));
    res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(bytes);
  }));
  workerRouter.post('/scans/:id/result', withUpload, wrap(async (req, res) => {
    const out = await submitResult(req.scanId, req.files?.model?.[0], req.body);
    await noticeReady(out);
    res.json(out);
  }));
  workerRouter.post('/scans/:id/fail', json, wrap(async (req, res) => { await failScan(req.scanId, req.body); await noticeFailed(req.scanId); res.json({ ok: true }); }));
  site.use('/api/worker', workerRouter);

  // ---------- Panel ----------
  const loginLimit = rateLimit({ windowMs: 15 * 60_000, max: 10, failuresOnly: true, message: 'Demasiados intentos fallidos. Espera 15 minutos.' });
  const setupLimit = rateLimit({ windowMs: 15 * 60_000, max: 10, failuresOnly: true, message: 'Demasiados intentos fallidos. Espera 15 minutos.' });
  const inviteLimit = rateLimit({ windowMs: 15 * 60_000, max: 20, failuresOnly: true, message: 'Demasiados intentos fallidos. Espera 15 minutos.' });
  const meOut = (u) => ({ email: u.email, name: u.name, isOwner: u.is_owner, twoStep: Boolean(u.totp_secret), password: Boolean(u.hash), google: u.google_email || null });
  const guard = (req, res) => {
    if (!auth.enabled) { res.status(503).json({ error: 'El panel no está configurado.' }); return false; }
    if (!sameOrigin(req)) { res.status(403).json({ error: 'Petición rechazada.' }); return false; }
    return true;
  };

  const signupLimit=rateLimit({windowMs:15*60_000,max:8,message:'Demasiados registros desde esta red. Inténtalo en 15 minutos.'});
  function enterSite(req,res,{site:local,user},status=200){
    inRestaurant(local,()=>auth.issue(res,user,req.secure));
    res.status(status).json({ok:true,panel:'/r/'+local.slug+'/panel/'});
  }
  site.post('/api/admin/register',signupLimit,json,wrap(async(req,res)=>{
    if(restaurant())return res.sendStatus(404);
    if(!guard(req,res))return;
    if(!signupOpen)return res.status(403).json({error:'Las altas son por invitación. Pide tu enlace a Gastro IQ.'});
    enterSite(req,res,await registerSite(req.body),201);
  }));
  site.post('/api/admin/login', loginLimit, json, wrap(async (req, res) => {
    if (!guard(req, res)) return;
    const user = !restaurant() && req.body?.directory===true ? null : await auth.login(req.body?.email, req.body?.password, req.body?.otp);
    if(!user && !restaurant()){
      const found=await accountsByPassword(auth,req.body?.email,req.body?.password,req.body?.otp);
      if(found.length)return res.json({ok:true,panel:await access.finish(req,res,found)});
    }
    if (!user) return res.status(401).json({ error: 'Correo o contraseña incorrectos' });
    auth.issue(res, user, req.secure);
    res.json({ ok: true, user: meOut(user) });
  }));
  // Enlace de activación (primer propietario o recuperación de su cuenta).
  site.post('/api/admin/setup', setupLimit, json, wrap(async (req, res) => {
    if (!guard(req, res)) return;
    const user = await auth.setup(req.body?.code, req.body?.email, req.body?.password, req.body?.name);
    auth.issue(res, user, req.secure);
    res.json({ ok: true, user: meOut(user) });
  }));
  // Invitación de un miembro del equipo: ver para quién es y crear la contraseña.
  site.get('/api/admin/invite', inviteLimit, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const user = await auth.findInvite(req.query.code);
    if (!user) return res.status(404).json({ error: 'La invitación no es válida o ha caducado. Pide un enlace nuevo.' });
    res.json({ email: user.email, name: user.name });
  }));
  site.post('/api/admin/invite', inviteLimit, json, wrap(async (req, res) => {
    if (!guard(req, res)) return;
    const user = await auth.acceptInvite(req.body?.code, req.body?.password);
    auth.issue(res, user, req.secure);
    res.json({ ok: true, user: meOut(user) });
  }));
  site.post('/api/admin/logout', (req, res) => { auth.clear(res); res.json({ ok: true }); });
  site.get('/api/admin/session', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const user = await auth.sessionUser(req);
    res.json({
      signup: signupOpen, google: access.google, enabled: auth.enabled, loggedIn: Boolean(user), needsSetup: auth.enabled && !await auth.configured(),
      user: user ? {...meOut(user),superadmin:platformOwner(user,env)} : null,
    });
  }));

  const admin = express.Router();
  admin.use(auth.requireAdmin, auditRequests);
  const slowTry = rateLimit({ windowMs: 15 * 60_000, max: 10, failuresOnly: true, message: 'Demasiados intentos fallidos. Espera 15 minutos.' });
  admin.get('/2fa', wrap(async (req, res) => {
    if (req.user.totp_secret) return res.json({ enabled: true });
    const { key, uri, token } = auth.startTotp(req.user);
    res.json({ enabled: false, key, token, qr: await QRCode.toDataURL(uri, { margin: 1, width: 240 }) });
  }));
  admin.post('/2fa', slowTry, json, wrap(async (req, res) => {
    auth.issue(res, await auth.enableTotp(req.user, req.body?.token, req.body?.code, req.body?.password), req.secure);
    res.json({ enabled: true });
  }));
  admin.delete('/2fa', slowTry, json, wrap(async (req, res) => { await auth.disableTotp(req.user, req.body?.password); res.json({ enabled: false }); }));
  admin.get('/avisos', wrap(async (req, res) => res.json({ key: await publicKey() })));
  admin.post('/avisos', json, wrap(async (req, res) => { await addDevice(req.user, req.body); res.status(201).json({ ok: true }); }));
  admin.post('/avisos/prueba', rateLimit({ windowMs: 60_000, max: 5 }), json, wrap(async (req, res) => { await testNotice(req.user, req.body?.endpoint); res.json({ ok: true }); }));
  admin.delete('/avisos', json, wrap(async (req, res) => { await removeDevice(req.user, req.body?.endpoint); res.status(204).end(); }));
  admin.get('/actividad', auth.requireOwner, wrap(async (req, res) => res.json(await recentActivity())));
  admin.get('/vajilla', wrap(async (req, res) => res.json({ plates: await listPlates() })));
  admin.patch('/vajilla/:id', json, wrap(async (req, res) => { await renamePlate(req.params.id, req.body?.name); res.json({ ok: true }); }));
  admin.delete('/vajilla/:id', wrap(async (req, res) => { await removePlate(req.params.id); res.status(204).end(); }));
  usageRoutes(admin,{wrap,json,superUser:user=>platformOwner(user,env),resolveSite,regenerate:startPhotoScan});
  platformRoutes(admin,{env,auth,wrap,json,publicBase});
  admin.use(['/worker/token','/kiri'],auth.requireOwner);
  admin.use(['/design','/settings','/languages','/categories/i18n','/translate-missing'],(req,res,next)=>
    restaurant() && req.method!=='GET'?auth.requireOwner(req,res,next):next());
  admin.get('/dishes', wrap(async (req, res) => res.json(await adminDishes())));
  // Foto nueva sin modelo: antes se pedía solo un 3D con IA. Desde el 14-12-2026 el 3D se hace solo con
  // el escaneo guiado (decisión del propietario); se puede reactivar con AUTO_FOTO_3D=1.
  const autoPhoto3dOn = env.AUTO_FOTO_3D === '1';
  const autoPhoto3d = async (req, id) => (autoPhoto3dOn && req.files?.photo?.[0] && !req.files?.model?.[0]
    ? startPhotoScan(id, {}, { auto: true }).catch(() => null) : null);
  admin.post('/dishes', withUpload, wrap(async (req, res) => {
    const out = await createDish(req.body, req.files);
    res.status(201).json({ ...out, foto3d: await autoPhoto3d(req, out.id) });
  }));
  admin.put('/dishes/:id', withUpload, wrap(async (req, res) => {
    const out = await updateDish(req.params.id, req.body, req.files);
    res.json({ ...out, foto3d: await autoPhoto3d(req, out.id) });
  }));
  admin.patch('/dishes/:id/published', json, wrap(async (req, res) => res.json(await setPublished(req.params.id, req.body?.published === true))));
  admin.post('/password', rateLimit({ windowMs: 15 * 60_000, max: 10, failuresOnly: true, message: 'Demasiados intentos fallidos. Espera 15 minutos.' }), json, wrap(async (req, res) => {
    const user = await auth.changePassword(req.user, req.body?.current, req.body?.next);
    auth.issue(res, user, req.secure); // las demás sesiones de este usuario se cierran
    res.json({ ok: true });
  }));
  // Equipo: solo propietarios. Las invitaciones son enlaces que el propietario comparte (no se envían correos).
  const inviteLink = (req, code) => `${publicBase(req)}${prefix()}/panel/#invitacion=${code}`;
  // Otra cuenta del laboratorio no puede regenerar el acceso del administrador de plataforma.
  admin.use('/users/:id',(req,res,next)=>{
    if(!restaurant() && env.SUPERADMIN_USER_ID && Number(req.params.id)===Number(env.SUPERADMIN_USER_ID))
      return res.status(403).json({error:'Cuenta de plataforma protegida.'});
    next();
  });
  admin.get('/users', auth.requireOwner, wrap(async (req, res) => res.json({ users: await auth.listUsers(req.user) })));
  admin.post('/users', auth.requireOwner, json, wrap(async (req, res) => {
    const { user, code } = await auth.inviteUser(req.body || {});
    res.status(201).json({ user: userOut(user, req.user), link: inviteLink(req, code) });
  }));
  admin.post('/users/:id/invite', auth.requireOwner, wrap(async (req, res) => {
    const { user, code } = await auth.resetUser(req.user, req.params.id);
    res.json({ user: userOut(user, req.user), link: inviteLink(req, code) });
  }));
  admin.patch('/users/:id', auth.requireOwner, json, wrap(async (req, res) => res.json({ user: userOut(await auth.updateUser(req.user, req.params.id, req.body || {}), req.user) })));
  admin.delete('/users/:id', auth.requireOwner, wrap(async (req, res) => { await auth.removeUser(req.user, req.params.id); res.status(204).end(); }));
  admin.delete('/dishes/:id', wrap(async (req, res) => { await deleteDish(req.params.id); res.status(204).end(); }));
  admin.get('/kiri', wrap(async (req, res) => res.json(await kiriInfo({ withBalance: true }))));
  admin.put('/kiri', json, wrap(async (req, res) => res.json(await saveKiriSettings(req.body))));
  // 3D desde una foto, varias o fotogramas de un vídeo (campo «fotos», en tandas pequeñas).
  const fotosUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 8 * 1024 * 1024, files: FOTOS_POR_ENVIO, fields: 10, fieldSize: 1024 },
  }).array('fotos', FOTOS_POR_ENVIO);
  const withFotos = (req, res, next) => turno(req, res, () => fotosUpload(req, res, (err) => {
    if (!err) return next();
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Alguna foto es demasiado grande (máx. 8 MB)'
      : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? `Máximo ${FOTOS_POR_ENVIO} fotos por envío` : 'No se pudo leer la subida';
    res.status(413).json({ error: msg });
  }));
  admin.post('/dishes/:id/scan-foto', json, withFotos, wrap(async (req, res) => {
    const out = await startPhotoScan(req.params.id, req.body || {}, { photos: req.files || [] });
    await watchMotor(req.params.id);
    res.status(202).json(out);
  }));
  // Captura por tandas (el panel sube mientras saca fotos del vídeo): abrir → fotos (varias veces) → listo.
  admin.post('/dishes/:id/captura', wrap(async (req, res) => res.status(201).json(await startCapture(req.params.id))));
  admin.post('/capturas/:id/fotos', withFotos, wrap(async (req, res) => {
    const out = await addCaptureFrames(req.params.id, req.files || [], req.body?.offset);
    watchUpload(req.params.id, out.frames);
    res.json(out);
  }));
  admin.get('/capturas/:id', wrap(async (req, res) => res.json(await captureStatus(req.params.id))));
  admin.post('/capturas/:id/listo', json, wrap(async (req, res) => {
    const out = await finishCapture(req.params.id, req.body || {});
    uploadDone(req.params.id);
    await watchMotor(out.dishId);
    res.status(202).json(out);
  }));
  admin.delete('/capturas/:id', wrap(async (req, res) => { await cancelCapture(req.params.id); uploadDone(req.params.id); res.status(204).end(); }));
  admin.post('/dishes/:id/scan', withFrames, wrap(async (req, res) => res.status(202).json(await startScan(req.params.id, req.body, req.files))));
  admin.get('/scans', wrap(async (req, res) => {
    if(!restaurant())await syncScans().catch(() => {});
    res.json(await listScans(typeof req.query.dish === 'string' ? req.query.dish : null));
  }));
  admin.get('/worker', wrap(async (req, res) => res.json(await workerInfo())));
  admin.post('/worker/token', wrap(async (req, res) => res.json({ token: await createWorkerToken() })));
  admin.delete('/worker/token', wrap(async (req, res) => { await revokeWorkerToken(); res.status(204).end(); }));
  admin.post('/scans/:id/cancel', wrap(async (req, res) => { await cancelScan(Number(req.params.id)); res.json({ ok: true }); }));
  admin.post('/dishes/:id/modelo/aprobar', wrap(async (req, res) => res.json(await approveModel(req.params.id))));
  admin.post('/dishes/:id/modelo/rechazar', wrap(async (req, res) => res.json(await rejectModel(req.params.id))));
  admin.post('/dishes/:id/modelo/anterior', wrap(async (req, res) => res.json(await restorePrevious(req.params.id))));
  admin.post('/dishes/:id/foto', withUpload, wrap(async (req, res) => {
    const dish = await one('SELECT photo_id FROM dishes WHERE id=$1', [req.params.id]);
    if (!dish) return res.status(404).json({ error: 'Ese plato no existe' });
    if (!req.files?.photo?.[0]) return res.status(400).json({ error: 'Falta la foto' });
    const id = await savePhoto(req.files.photo[0].buffer);
    await q('UPDATE dishes SET photo_id=$2, updated_at=now() WHERE id=$1', [req.params.id, id]);
    await deleteOrphanMedia([dish.photo_id]);
    res.json({ poster: mediaUrl(id, 'webp') });
  }));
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
  admin.put('/settings', json, wrap(async (req, res) => res.json(await tx(()=>saveSettings(req.body)))));
  admin.get('/stats', wrap(async (req, res) => res.json(await stats(req.query.days))));
  admin.get('/feedback', wrap(async (req, res) => res.json(await listFeedback())));
  const qrBase=req=>publicBase(req)+'/q/'+(restaurant()?.qr_key||'carta');
  admin.get('/qr/link',(req,res)=>res.json({url:qrBase(req)}));
  admin.get('/qr', wrap(async (req, res) => {
    const mesa=tableLabel(req.query.mesa);
    if(req.query.mesa!==undefined&&!mesa)return res.status(400).json({error:'Mesa no válida.'});
    const url=qrBase(req)+(mesa?'?mesa='+mesa:'');
    const options={errorCorrectionLevel:'H',margin:2,width:1024};
    const svg=req.query.format==='svg';
    const filename='qr-'+(restaurant()?.slug||'carta')+(mesa?'-mesa-'+mesa:'')+(svg?'.svg':'.png');
    res.set({'Content-Disposition':'inline; filename="'+filename+'"','Cache-Control':'private, no-store'});
    if(svg)return res.type('image/svg+xml').send(await QRCode.toString(url,{...options,type:'svg'}));
    res.type('image/png').send(await QRCode.toBuffer(url,options));
  }));
  site.use('/api/admin', admin);

  // ---------- Archivos estáticos ----------
  // Diseño elegido en el panel. no-cache + ETag: los cambios se ven en la siguiente visita.
  site.get('/theme.css', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.type('text/css').send(await currentThemeCss());
  }));
  site.use('/fonts', express.static(join(CARTA_DIR, 'fonts'), { maxAge: '30d', immutable: true }));
  // El panel se puede poner en la pantalla de inicio (en iPhone es la única forma de recibir avisos).
  site.get('/panel/manifest.webmanifest', wrap(async (req, res) => {
    const start = `${prefix()}/panel/`;
    const name = (await getSettings()).name;
    res.set('Cache-Control', 'no-cache').type('application/manifest+json').send(JSON.stringify({
      id: start, start_url: start, scope: start, name: `Mi carta · ${name}`, short_name: 'Mi carta', lang: 'es', display: 'standalone', background_color: '#f4f4f2', theme_color: '#141414',
      icons: [{ src: 'icono-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icono-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
    }));
  }));
  site.use('/panel', express.static(PANEL_DIR, { maxAge: 0 }));
  site.use(express.static(CARTA_DIR, { maxAge: '5m', index: 'index.html' }));

  site.use('/api', (req, res) => res.status(404).json({ error: 'No encontrado' }));

  // ---------- Errores ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof UploadError || err instanceof AuthError) return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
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
  app.listen(port, () => {
    console.log(`Gastro IQ escuchando en http://localhost:${port}`);
    // Una vez: los modelos antiguos pasan al formato compatible con la realidad aumentada.
    import('./lib/media.mjs').then((m) => m.migrateModelsForAr()).then(backfillMobile).catch((err) => console.error('[modelo] migración AR:', err.message));
  });
}
