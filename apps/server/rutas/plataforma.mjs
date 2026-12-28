// Administración de la plataforma: solo la cuenta de SUPERADMIN_USER_ID, desde la raíz.
import { inRestaurant, tx } from '../lib/base/db.mjs';
import { AppError } from '../lib/base/errores.mjs';
import { legalInfo, saveLegal } from '../lib/carta/ajustes.mjs';
import { lastBackup } from '../lib/servicio/copia.mjs';
import { configureMotor } from '../lib/modelos3d/cola.mjs';
import { saveEvents, stats } from '../lib/carta/medicion.mjs';
import { createSite, inviteOwner, listSites, platformOwner, resolveSite, setActive } from '../lib/servicio/locales.mjs';

export function platformRoutes(admin, { env, auth, wrap, json, publicBase }) {
  admin.use('/restaurants', (req, res, next) => (platformOwner(req.user, env) ? next() : res.status(403).json({ error: 'Solo administración de plataforma.' })));
  const links = (req, slug) => { const menu = `${publicBase(req)}/r/${slug}/`; return { menu, panel: `${menu}panel/` }; };

  admin.get('/restaurants/legal', wrap(async (_req, res) => res.json(await legalInfo())));
  admin.put('/restaurants/legal', json, wrap(async (req, res) => res.json(await saveLegal(req.body || {}))));
  admin.get('/restaurants', wrap(async (req, res) => {
    await saveEvents();
    res.json({ restaurants: (await listSites()).map((s) => ({ ...s, ...links(req, s.slug) })), backup: await lastBackup() });
  }));
  admin.post('/restaurants', json, wrap(async (req, res) => {
    const { slug, code } = await createSite(auth, req.body, env.DEFAULT_CURRENCY);
    const urls = links(req, slug);
    res.status(201).json({ ...urls, slug, link: `${urls.panel}#invitacion=${code}` });
  }));
  admin.patch('/restaurants/:slug', json, wrap(async (req, res) => res.json(await setActive(req.params.slug, req.body?.active))));
  admin.post('/restaurants/:slug/invite', json, wrap(async (req, res) => {
    const site = await resolveSite(req.params.slug);
    const code = await inviteOwner(auth, site, req.body?.id, req.body?.reset);
    res.json({ link: `${links(req, site.slug).panel}#invitacion=${code}` });
  }));
  admin.put('/restaurants/:slug/motor', json, wrap(async (req, res) => res.json(await configureMotor(await resolveSite(req.params.slug), req.body?.enabled))));
  admin.get('/restaurants/:slug/stats', wrap(async (req, res) => {
    const site = await resolveSite(req.params.slug);
    if (!site) throw new AppError('Establecimiento desconocido.', 404);
    await saveEvents();
    res.json(await inRestaurant(site, () => tx(() => stats(req.query.days))));
  }));
}
