// Entrar al panel: con Google, con contraseña, con una invitación o con el enlace de activación. El comensal nunca pasa por aquí.
import { randomBytes } from 'node:crypto';
import express from 'express';
import { inRestaurant, one, restaurant, tx } from '../lib/base/db.mjs';
import { isActive } from '../lib/acceso/cuentas.mjs';
import { AppError } from '../lib/base/errores.mjs';
import { createGoogle } from '../lib/acceso/google.mjs';
import { cookie, failureCount, guessLimit, rateLimit, sameOrigin } from '../lib/base/http.mjs';
import { accountsByGoogle, accountsByPassword, linkGoogle } from '../lib/acceso/identidades.mjs';
import { platformOwner, registerSite, resolveSite } from '../lib/servicio/locales.mjs';
import { seal, open } from '../lib/base/cifrado.mjs';

const MINUTES = 10;
const NONCE = 'giq_google';
const CHOICE = 'giq_elegir';
const LAST = 'giq_ultimo'; // último panel usado en este dispositivo; no da acceso a nada, solo dice dónde mirar
const LAST_MS = 90 * 24 * 3600_000;

export const meOut = (u) => ({ email: u.email, name: u.name, isOwner: u.is_owner, twoStep: Boolean(u.totp_secret), password: Boolean(u.hash), google: u.google_email || null });

/** Entrada común a todos los locales. Va antes que las rutas de cada local. */
export function commonAccess(app, { env, auth, wrap, publicBase }) {
  const google = createGoogle(env);
  const secret = env.SESSION_SECRET;
  const on = google.enabled && auth.enabled;
  const box = (data) => Buffer.from(seal(Buffer.from(JSON.stringify({ ...data, exp: Date.now() + MINUTES * 60_000 })), secret, 'acceso')).toString('base64url');
  const unbox = (text) => {
    try {
      const data = JSON.parse(open(Buffer.from(String(text || ''), 'base64url').toString(), secret, 'acceso').toString());
      return data.exp > Date.now() ? data : null;
    } catch { return null; }
  };
  const panelOf = (site) => (site ? `/r/${site.slug}/panel/` : '/panel/');
  const enter = (req, res, site, user) => { inRestaurant(site, () => auth.issue(res, user, req.secure)); return panelOf(site); };
  /** Una cuenta: entra. Varias: se elige en una pantalla; la lista viaja cifrada en una cookie corta. */
  async function finish(req, res, list) {
    if (list.length === 1) return enter(req, res, list[0].site, list[0].user);
    res.cookie(CHOICE, box({ a: list.map((r) => [r.site ? Number(r.site.id) : 0, r.id, r.user.session_version]) }),
      { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: MINUTES * 60_000, path: '/api/acceso' });
    return '/panel/?entrar&elegir';
  }

  // Entrada común con la sesión abierta: directo al panel. La cookie de cada local solo llega a su dirección, así que
  // se pregunta allí (`/r/<slug>/entrar`) y, si ya no vale, se vuelve aquí sin esa pista.
  app.get(['/entrar', '/panel/'], wrap(async (req, res, next) => {
    const form = req.path !== '/entrar';
    if (form && (req.query.entrar === undefined || req.query.elegir !== undefined || req.query.acceso !== undefined)) return next();
    res.set('Cache-Control', 'no-store');
    const last = cookie(req, LAST);
    const site = last && last !== '-' ? await resolveSite(last) : null;
    if (site?.active) return res.redirect(302, `/r/${site.slug}/entrar`);
    if (await auth.sessionUser(req)) return res.redirect(302, '/panel/');
    if (form) return next();
    res.redirect(302, '/panel/?entrar');
  }));

  // Holgado: todo el equipo de un local comparte la misma Wi-Fi. Una identidad falsa no entra por mucho que se repita.
  const limit = () => rateLimit({ windowMs: 15 * 60_000, max: 90, message: 'Demasiados intentos. Espera 15 minutos.' });
  app.get('/auth/google', limit(), wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!on) return res.redirect(302, '/panel/?entrar');
    const site = typeof req.query.local === 'string' ? await resolveSite(req.query.local) : null;
    const nonce = randomBytes(24).toString('base64url');
    const invite = typeof req.query.invitacion === 'string' && req.query.invitacion.length <= 100 ? req.query.invitacion : undefined;
    // Google contesta con un formulario desde su dominio: la cookie tiene que admitirlo (SameSite=None exige Secure).
    res.cookie(NONCE, nonce, { httpOnly: true, sameSite: req.secure ? 'none' : 'lax', secure: req.secure, maxAge: MINUTES * 60_000, path: '/auth/google' });
    res.redirect(302, google.url({ redirect: `${publicBase(req)}/auth/google/vuelta`, nonce, state: box({ s: site?.slug, i: invite }) }));
  }));

  app.post('/auth/google/vuelta', limit(), express.urlencoded({ extended: false, limit: '20kb' }), wrap(async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!on) return res.redirect(303, '/panel/?entrar');
    const nonce = cookie(req, NONCE);
    res.clearCookie(NONCE, { path: '/auth/google', httpOnly: true, sameSite: req.secure ? 'none' : 'lax', secure: req.secure });
    const state = unbox(req.body?.state);
    const site = state?.s ? await resolveSite(state.s) : null;
    const back = (why) => res.redirect(303, site ? `${panelOf(site)}?acceso=${why}` : `/panel/?entrar&acceso=${why}`);
    if (!state) return back('caducado');
    if (req.body.error) return back('cancelado');
    let who;
    try { who = await google.identity(req.body.id_token, nonce); } catch (err) { if (!(err instanceof AppError)) throw err; return back(err.status === 503 ? 'google' : 'caducado'); }
    if (state.s && !site?.active) return back('sin-acceso');

    // Con el enlace de invitación vale cualquier cuenta de Google: el enlace ya permitía crear una contraseña.
    if (site && state.i) {
      const user = await inRestaurant(site, () => tx(async () => {
        const mine = await one('SELECT * FROM users WHERE google_sub=$1', [who.sub]);
        if (mine) return mine;
        const invited = await auth.findInvite(state.i);
        return invited && linkGoogle(invited.id, who);
      }));
      if (user) return user.totp_secret ? back('dos-pasos') : res.redirect(303, enter(req, res, site, user));
      // Si el enlace ya no vale, todavía puede entrar por su correo.
    }
    let rows = await accountsByGoogle(who);
    if (site) rows = rows.filter((r) => r.site && Number(r.site.id) === Number(site.id));
    if (!rows.length) return back('sin-acceso');
    const list = [];
    for (const row of rows.filter((r) => !r.two_step)) {
      const user = await inRestaurant(row.site, () => linkGoogle(row.id, who));
      if (user) list.push({ ...row, user });
    }
    if (!list.length) return back('dos-pasos');
    res.redirect(303, await finish(req, res, list));
  }));

  app.get('/api/acceso/locales', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const choice = unbox(cookie(req, CHOICE));
    if (!choice) return res.status(401).json({ error: 'Vuelve a entrar.' });
    const out = [];
    for (const [siteId] of choice.a) {
      const site = siteId ? await one('SELECT id,slug,name FROM public.giq_restaurants WHERE id=$1 AND active', [siteId]) : null;
      if (siteId && !site) continue;
      const name = await inRestaurant(site, () => one("SELECT value FROM settings WHERE key='name'"));
      out.push({ id: siteId, name: name?.value || site?.name || 'Gastro IQ', root: !siteId });
    }
    res.json({ locales: out });
  }));

  app.post('/api/acceso/entrar', express.json({ limit: '2kb' }), wrap(async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Petición rechazada.' });
    const chosen = unbox(cookie(req, CHOICE))?.a.find(([id]) => id === Number(req.body?.id));
    if (!chosen) return res.status(401).json({ error: 'Vuelve a entrar.' });
    const site = chosen[0] ? await one('SELECT id,slug,epoch FROM public.giq_restaurants WHERE id=$1 AND active', [chosen[0]]) : null;
    if (chosen[0] && !site) return res.status(404).json({ error: 'Restaurante no disponible.' });
    const user = await inRestaurant(site, () => one('SELECT * FROM users WHERE id=$1', [chosen[1]]));
    if (!isActive(user) || user.session_version !== chosen[2]) return res.status(401).json({ error: 'Vuelve a entrar.' });
    res.json({ panel: enter(req, res, site, user) });
  }));

  return { google: on, finish };
}

/** Entrar en un local concreto (o en la raíz) sin Google. */
export function siteAccess(site, { env, auth, wrap, json, access, signupOpen }) {
  /** Todo lo que crea una sesión exige que la petición salga de nuestra propia página. */
  const guard = (req, res, next) => {
    if (!auth.enabled) return res.status(503).json({ error: 'El panel no está configurado.' });
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Petición rechazada.' });
    next();
  };
  const welcome = (req, res, user) => { auth.issue(res, user, req.secure); res.json({ ok: true, user: meOut(user) }); };

  site.post('/api/admin/register', rateLimit({ windowMs: 15 * 60_000, max: 8, message: 'Demasiados registros desde esta red. Inténtalo en 15 minutos.' }), json, wrap(async (req, res) => {
    if (restaurant()) return res.sendStatus(404);
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Petición rechazada.' });
    if (!signupOpen) return res.status(403).json({ error: 'Las altas son por invitación. Pide tu enlace a Gastro IQ.' });
    const { site: local, user } = await registerSite(req.body);
    inRestaurant(local, () => auth.issue(res, user, req.secure));
    res.status(201).json({ ok: true, panel: `/r/${local.slug}/panel/` });
  }));

  // Dos frenos: por red (guessLimit) y por correo, para quien prueba contraseñas de una cuenta desde muchas redes.
  // El segundo no cierra a nadie las sesiones abiertas ni impide entrar con Google.
  const misses = failureCount({ max: 20 });
  site.post('/api/admin/login', guessLimit(), json, guard, wrap(async (req, res) => {
    const { email, password, otp, directory } = req.body || {};
    const who = String(email || '').trim().toLowerCase().slice(0, 254);
    if (misses.full(who)) return res.status(429).json({ error: `Demasiados intentos con este correo. Espera 15 minutos${access.google ? ' o entra con Google' : ''}.` });
    let user; let found = [];
    try {
      user = !restaurant() && directory === true ? null : await auth.login(email, password, otp);
      if (!user && !restaurant()) found = await accountsByPassword(auth, email, password, otp);
    } catch (err) { if (otp && err.extra?.otp) misses.add(who); throw err; }
    if (!user && !found.length) { misses.add(who); return res.status(401).json({ error: 'Correo o contraseña incorrectos' }); }
    misses.clear(who);
    if (user) return welcome(req, res, user);
    res.json({ ok: true, panel: await access.finish(req, res, found) });
  }));

  // Enlace de activación (primer propietario o recuperación de su cuenta).
  site.post('/api/admin/setup', guessLimit(), json, guard, wrap(async (req, res) => welcome(req, res, await auth.setup(req.body?.code, req.body?.email, req.body?.password, req.body?.name))));

  // Invitación: ver para quién es y crear la contraseña. El código va siempre en el cuerpo: en la dirección quedaría en registros.
  const inviteLimit = guessLimit(20);
  site.post('/api/admin/invite/ver', inviteLimit, json, guard, wrap(async (req, res) => {
    const user = await auth.findInvite(req.body?.code);
    if (!user) return res.status(404).json({ error: 'La invitación no es válida o ha caducado. Pide un enlace nuevo.' });
    res.json({ email: user.email, name: user.name });
  }));
  site.post('/api/admin/invite', inviteLimit, json, guard, wrap(async (req, res) => welcome(req, res, await auth.acceptInvite(req.body?.code, req.body?.password))));

  site.post('/api/admin/logout', (req, res) => { auth.clear(res); res.clearCookie(LAST, { path: '/' }); res.json({ ok: true }); });
  site.get('/entrar', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (await auth.sessionUser(req)) return res.redirect(302, `/r/${restaurant().slug}/panel/`);
    res.clearCookie(LAST, { path: '/' });
    res.redirect(302, '/entrar');
  }));
  site.get('/api/admin/session', wrap(async (req, res) => {
    const user = await auth.sessionUser(req);
    if (user) res.cookie(LAST, restaurant()?.slug || '-', { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: LAST_MS, path: '/' });
    res.json({
      signup: signupOpen, google: access.google, enabled: auth.enabled, loggedIn: Boolean(user), needsSetup: auth.enabled && !await auth.configured(),
      user: user ? { ...meOut(user), superadmin: platformOwner(user, env) } : null,
    });
  }));
}
