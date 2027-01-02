// /api/admin: todo lo que exige haber entrado. Cada ruta comprueba aquí los permisos; las reglas están en lib/.
import express from 'express';
import QRCode from 'qrcode';
import { one, restaurant, tx } from '../lib/base/db.mjs';
import { getSettings, saveSettings } from '../lib/carta/ajustes.mjs';
import { auditRequests, recentActivity } from '../lib/acceso/actividad.mjs';
import { userOut } from '../lib/acceso/cuentas.mjs';
import { addDevice, publicKey, removeDevice, testNotice, uploadDone, watchMotor, watchUpload, noticeFull } from '../lib/servicio/avisos.mjs';
import { deleteLogo, designInfo, saveLogo, saveTheme } from '../lib/carta/diseno.mjs';
import { adminDishes, createDish, deleteDish, setPhoto, setPublished, updateDish } from '../lib/carta/platos.mjs';
import { guessLimit, rateLimit, uploads } from '../lib/base/http.mjs';
import { languageSettings, saveCategoryTranslations, saveLanguageSettings, translateMissing } from '../lib/carta/idiomas.mjs';
import { listFeedback, saveEvents, stats } from '../lib/carta/medicion.mjs';
import { kiriInfo, listScans, MAX_FRAMES, saveKiriSettings, startScan, syncScans } from '../lib/modelos3d/kiri.mjs';
import { platformOwner, prefix } from '../lib/servicio/locales.mjs';
import { LIMITS } from '../lib/carta/archivos.mjs';
import { approveModel, rejectModel, reorientDish, restorePrevious } from '../lib/modelos3d/modelos.mjs';
import { listPlates, removePlate, renamePlate } from '../lib/modelos3d/vajilla.mjs';
import { addCaptureFrames, cancelCapture, captureStatus, finishCapture, startCapture, startPhotoScan, recalculate } from '../lib/modelos3d/captura.mjs';
import { cancelScan } from '../lib/modelos3d/trabajos.mjs';
import { createWorkerToken, revokeWorkerToken, workerInfo } from '../lib/modelos3d/motor.mjs';
import { usageRoutes } from './consumo.mjs';
import { platformRoutes } from './plataforma.mjs';
import { tableLabel } from './publico.mjs';

const PHOTOS_PER_REQUEST = 6;

export function panelRoutes({ env, auth, wrap, json, publicBase }) {
  const admin = express.Router();
  const owner = auth.requireOwner;
  const ok = (res) => res.json({ ok: true });
  const gone = (res) => res.status(204).end();
  const isPlatform = (user) => platformOwner(user, env);
  admin.use(auth.requireAdmin, auditRequests);

  /* ---------- Comerciales ----------
   * Quien entra en la carta principal sin ser propietario es un comercial: solo ve y cambia los platos que añadió, y no
   * elimina ninguno. En los locales, todo el equipo comparte la carta. */
  const seller = (req) => (!restaurant() && !req.user.is_owner ? Number(req.user.id) : null);
  const reserved = (req, res, next) => (seller(req) ? res.status(403).json({ error: 'Solo la administración.' }) : next());
  const mine = (find) => wrap(async (req, res, next) => {
    if (seller(req) && Number((await find(req.params.id))?.created_by) !== seller(req)) return res.status(404).json({ error: 'Ese plato no existe' });
    next();
  });
  const scanDish = (id) => (/^\d{1,15}$/.test(id) ? one('SELECT d.created_by FROM scans s JOIN dishes d ON d.id=s.dish_id WHERE s.id=$1', [id]) : null);
  admin.use('/dishes/:id', mine((id) => one('SELECT created_by FROM dishes WHERE id=$1', [id])));
  admin.use(['/capturas/:id', '/scans/:id'], mine(scanDish));
  admin.use(['/stats', '/usage'], reserved);
  admin.use('/vajilla', (req, res, next) => (req.method === 'GET' ? next() : reserved(req, res, next)));

  /* ---------- Mi cuenta ---------- */
  const slowTry = guessLimit();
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
  // Cambiar la contraseña o cerrar las sesiones deja abierta solo la de este dispositivo.
  admin.post('/password', slowTry, json, wrap(async (req, res) => { auth.issue(res, await auth.changePassword(req.user, req.body?.current, req.body?.next), req.secure); ok(res); }));
  admin.post('/sesiones/cerrar', wrap(async (req, res) => { auth.issue(res, await auth.closeSessions(req.user), req.secure); ok(res); }));
  admin.get('/avisos', wrap(async (_req, res) => res.json({ key: await publicKey() })));
  admin.post('/avisos', json, wrap(async (req, res) => { await addDevice(req.user, req.body); res.status(201).json({ ok: true }); }));
  admin.post('/avisos/prueba', rateLimit({ windowMs: 60_000, max: 5 }), json, wrap(async (req, res) => { await testNotice(req.user, req.body?.endpoint); ok(res); }));
  admin.delete('/avisos', json, wrap(async (req, res) => { await removeDevice(req.user, req.body?.endpoint); gone(res); }));

  /* ---------- Equipo: solo propietarios ----------
   * Las invitaciones son enlaces que el propietario comparte (no se envían correos). El código va tras «#»: el navegador no lo manda al servidor. */
  const inviteLink = (req, code) => `${publicBase(req)}${prefix()}/panel/#invitacion=${code}`;
  admin.use('/users', owner);
  // Otra cuenta de la raíz no puede regenerar el acceso de la administración de la plataforma.
  admin.use('/users/:id', (req, res, next) => (!restaurant() && env.SUPERADMIN_USER_ID && Number(req.params.id) === Number(env.SUPERADMIN_USER_ID)
    ? res.status(403).json({ error: 'Cuenta de plataforma protegida.' }) : next()));
  admin.get('/users', wrap(async (req, res) => res.json({ users: await auth.listUsers(req.user) })));
  admin.post('/users', json, wrap(async (req, res) => {
    const { user, code } = await auth.inviteUser(req.body || {});
    res.status(201).json({ user: userOut(user, req.user), link: inviteLink(req, code) });
  }));
  admin.post('/users/:id/invite', wrap(async (req, res) => {
    const { user, code } = await auth.resetUser(req.user, req.params.id);
    res.json({ user: userOut(user, req.user), link: inviteLink(req, code) });
  }));
  admin.patch('/users/:id', json, wrap(async (req, res) => res.json({ user: userOut(await auth.updateUser(req.user, req.params.id, req.body || {}), req.user) })));
  admin.delete('/users/:id', wrap(async (req, res) => { await auth.removeUser(req.user, req.params.id); gone(res); }));
  admin.get('/actividad', owner, wrap(async (_req, res) => res.json(await recentActivity())));

  /* ---------- Platos ---------- */
  const dishFiles = uploads({ fields: [{ name: 'photo', maxCount: 1 }, { name: 'model', maxCount: 1 }], fileMb: LIMITS.modelMb, maxFields: 120, fieldKb: 8 });
  // 3D con IA al subir una foto: apagado desde el 14-12-2026 (decisión del propietario). Se reactiva con AUTO_FOTO_3D=1.
  const autoPhoto3d = async (req, id) => (env.AUTO_FOTO_3D === '1' && req.files?.photo?.[0] && !req.files?.model?.[0]
    ? startPhotoScan(id, {}, { auto: true }).catch(() => null) : null);
  admin.get('/dishes', wrap(async (req, res) => res.json(await adminDishes(seller(req)))));
  admin.post('/dishes', dishFiles, wrap(async (req, res) => {
    const out = await createDish(req.body, req.files, req.user.id);
    res.status(201).json({ ...out, foto3d: await autoPhoto3d(req, out.id) });
  }));
  admin.put('/dishes/:id', dishFiles, wrap(async (req, res) => {
    const out = await updateDish(req.params.id, req.body, req.files);
    res.json({ ...out, foto3d: await autoPhoto3d(req, out.id) });
  }));
  admin.delete('/dishes/:id', reserved, wrap(async (req, res) => { await deleteDish(req.params.id); gone(res); }));
  admin.patch('/dishes/:id/published', json, wrap(async (req, res) => res.json(await setPublished(req.params.id, req.body?.published === true))));
  admin.post('/dishes/:id/foto', dishFiles, wrap(async (req, res) => res.json(await setPhoto(req.params.id, req.files?.photo?.[0]?.buffer))));
  admin.post('/dishes/:id/reorient', json, wrap(async (req, res) => res.json(await reorientDish(req.params.id, req.body))));
  admin.post('/dishes/:id/modelo/aprobar', wrap(async (req, res) => res.json(await approveModel(req.params.id))));
  admin.post('/dishes/:id/modelo/rechazar', wrap(async (req, res) => res.json(await rejectModel(req.params.id))));
  admin.post('/dishes/:id/modelo/anterior', wrap(async (req, res) => res.json(await restorePrevious(req.params.id))));
  admin.get('/vajilla', wrap(async (_req, res) => res.json({ plates: await listPlates() })));
  admin.patch('/vajilla/:id', json, wrap(async (req, res) => { await renamePlate(req.params.id, req.body?.name); ok(res); }));
  admin.delete('/vajilla/:id', wrap(async (req, res) => { await removePlate(req.params.id); gone(res); }));

  /* ---------- Escaneos ----------
   * Captura por tandas: abrir → fotos (varias veces) → listo. El móvil repite solo lo que falle, así que las fotos no esperan turno. */
  const scanPhotos = uploads({ fields: [{ name: 'fotos', maxCount: PHOTOS_PER_REQUEST }], fileMb: 8, wait: 0 });
  /** Sin sitio en la base de datos el móvil insiste solo; quien puede arreglarlo es la administración. */
  const whenFull = (fn) => wrap(async (req, res) => { try { await fn(req, res); } catch (err) { if (err.status === 507) noticeFull(); throw err; } });
  admin.post('/dishes/:id/captura', json, whenFull(async (req, res) => res.status(201).json(await startCapture(req.params.id, req.body || {}))));
  // Volver a calcular con las fotos que ya guarda la laptop (el motor nuevo puede mejorar un 3D antiguo).
  admin.post('/dishes/:id/recalcular', wrap(async (req, res) => {
    const out = await recalculate(req.params.id);
    await watchMotor(out.dishId);
    res.status(202).json(out);
  }));
  admin.get('/capturas/:id', wrap(async (req, res) => res.json(await captureStatus(req.params.id))));
  admin.post('/capturas/:id/fotos', scanPhotos, wrap(async (req, res) => {
    const out = await addCaptureFrames(req.params.id, req.files?.fotos || [], req.body?.offset);
    watchUpload(req.params.id, out.frames);
    res.json(out);
  }));
  admin.post('/capturas/:id/listo', json, wrap(async (req, res) => {
    const out = await finishCapture(req.params.id, req.body || {});
    uploadDone(req.params.id);
    await watchMotor(out.dishId);
    res.status(202).json(out);
  }));
  admin.delete('/capturas/:id', wrap(async (req, res) => { await cancelCapture(req.params.id); uploadDone(req.params.id); gone(res); }));
  admin.post('/dishes/:id/scan-foto', json, scanPhotos, whenFull(async (req, res) => {
    const out = await startPhotoScan(req.params.id, req.body || {}, { photos: req.files?.fotos || [] });
    await watchMotor(req.params.id);
    res.status(202).json(out);
  }));
  admin.get('/scans', wrap(async (req, res) => {
    if (!restaurant()) await syncScans().catch(() => {});
    res.json(await listScans(typeof req.query.dish === 'string' ? req.query.dish : null, seller(req)));
  }));
  admin.post('/scans/:id/cancel', wrap(async (req, res) => { await cancelScan(Number(req.params.id)); ok(res); }));
  // Grabación para Meshroom o KIRI: solo en la raíz.
  admin.post('/dishes/:id/scan', uploads({ fields: [{ name: 'frames', maxCount: MAX_FRAMES }], fileMb: 2.5 }), whenFull(async (req, res) => res.status(202).json(await startScan(req.params.id, req.body, req.files?.frames))));
  admin.get('/worker', wrap(async (_req, res) => res.json(await workerInfo())));
  admin.post('/worker/token', owner, wrap(async (_req, res) => res.json({ token: await createWorkerToken() })));
  admin.delete('/worker/token', owner, wrap(async (_req, res) => { await revokeWorkerToken(); gone(res); }));
  admin.use('/kiri', owner);
  admin.get('/kiri', wrap(async (_req, res) => res.json(await kiriInfo({ withBalance: true }))));
  admin.put('/kiri', json, wrap(async (req, res) => res.json(await saveKiriSettings(req.body))));

  /* ---------- Ajustes de la carta: los ve todo el equipo, los cambian los propietarios ---------- */
  admin.use(['/design', '/settings', '/languages', '/categories/i18n', '/translate-missing'], (req, res, next) => (req.method === 'GET' ? next() : owner(req, res, next)));
  admin.get('/settings', wrap(async (_req, res) => res.json(await getSettings())));
  admin.put('/settings', json, wrap(async (req, res) => res.json(await tx(() => saveSettings(req.body)))));
  admin.get('/languages', wrap(async (_req, res) => res.json(await languageSettings())));
  admin.put('/languages', json, wrap(async (req, res) => res.json(await saveLanguageSettings(req.body))));
  admin.put('/categories/i18n', json, wrap(async (req, res) => { await saveCategoryTranslations(req.body); ok(res); }));
  admin.post('/translate-missing', wrap(async (_req, res) => {
    try { res.json(await translateMissing()); } catch (err) {
      if (err.partial === undefined) throw err;
      res.status(err.status || 502).json({ error: err.message, translated: err.partial });
    }
  }));
  admin.get('/design', wrap(async (_req, res) => res.json(await designInfo())));
  admin.put('/design', json, wrap(async (req, res) => res.json(await saveTheme(req.body))));
  admin.post('/design/logo', dishFiles, wrap(async (req, res) => res.json(await saveLogo(req.files?.photo?.[0]?.buffer))));
  admin.delete('/design/logo', wrap(async (_req, res) => res.json(await deleteLogo())));

  /* ---------- QR y números ---------- */
  const qrBase = (req) => `${publicBase(req)}/q/${restaurant()?.qr_key || 'carta'}`;
  admin.get('/qr/link', (req, res) => res.json({ url: qrBase(req) }));
  admin.get('/qr', wrap(async (req, res) => {
    const mesa = tableLabel(req.query.mesa);
    if (req.query.mesa !== undefined && !mesa) return res.status(400).json({ error: 'Mesa no válida.' });
    const url = qrBase(req) + (mesa ? `?mesa=${mesa}` : '');
    const options = { errorCorrectionLevel: 'H', margin: 2, width: 1024 };
    const svg = req.query.format === 'svg';
    res.set('Content-Disposition', `inline; filename="qr-${restaurant()?.slug || 'carta'}${mesa ? `-mesa-${mesa}` : ''}.${svg ? 'svg' : 'png'}"`);
    if (svg) return res.type('image/svg+xml').send(await QRCode.toString(url, { ...options, type: 'svg' }));
    res.type('image/png').send(await QRCode.toBuffer(url, options));
  }));
  admin.get('/stats', wrap(async (req, res) => { await saveEvents(); res.json(await stats(req.query.days)); }));
  // El cuestionario puede llevar el contacto de quien respondió.
  admin.get('/feedback', owner, wrap(async (_req, res) => res.json(await listFeedback())));
  platformRoutes(admin, { env, auth, wrap, json, publicBase }); // primero: cierra todo /restaurants a quien no es la administración
  usageRoutes(admin, { wrap, json, isPlatform });
  return admin;
}
