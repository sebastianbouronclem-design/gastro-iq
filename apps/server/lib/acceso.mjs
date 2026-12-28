// Una sola puerta de entrada para todos los locales. Solo entra quien ya tiene cuenta o invitación en alguno:
// ni Google ni la contraseña crean accesos nuevos.
import { randomBytes } from 'node:crypto';
import express from 'express';
import { inRestaurant, namespace, q, one, tx } from './db.mjs';
import { AuthError, isActive, normalizeEmail, rateLimit, sameOrigin, wasteTime } from './auth.mjs';
import { createGoogle } from './google.mjs';
import { resolveSite } from './restaurants.mjs';
import { seal, open } from './totp.mjs';

const MINUTES = 10;
const NONCE = 'giq_google';
const CHOICE = 'giq_elegir';

/** Cuentas de todos los locales activos (y de la raíz) que cumplen la condición. Una sola consulta. */
async function everywhere(where, params) {
  const sites = await q('SELECT id,slug,epoch FROM public.giq_restaurants WHERE active ORDER BY id');
  const cols = 'id,email,google_sub,hash IS NOT NULL AS has_password,totp_secret IS NOT NULL AS two_step';
  const parts = [`SELECT 0::bigint AS site,${cols} FROM public.users WHERE ${where}`,
    ...sites.map((s) => `SELECT ${Number(s.id)}::bigint,${cols} FROM ${namespace(s)}.users WHERE ${where}`)];
  const rows = await q(parts.join(' UNION ALL '), params);
  const byId = new Map(sites.map((s) => [Number(s.id), s]));
  return rows.map((r) => ({ ...r, id: Number(r.id), site: byId.get(Number(r.site)) || null }));
}

const MAILBOX = `CASE WHEN split_part(email,'@',2) IN ('gmail.com','googlemail.com')
  THEN replace(split_part(split_part(email,'@',1),'+',1),'.','')||'@gmail.com' ELSE email END`;

export const accountsByGoogle = async ({ sub, mailbox }) => (await everywhere(`google_sub=$1 OR ($2::text IS NOT NULL AND ${MAILBOX}=$2)`, [sub, mailbox]))
  .filter((r) => r.google_sub === sub || !r.google_sub)
  // Dentro de un mismo local manda la cuenta ya vinculada.
  .filter((r, _i, all) => r.google_sub === sub || !all.some((o) => o !== r && o.site === r.site && o.google_sub === sub));

/** Correo y contraseña en la entrada común: prueba en cada local donde ese correo tiene contraseña. */
export async function accountsByPassword(auth, emailRaw, password, otp) {
  const email = normalizeEmail(emailRaw);
  const rows = (await everywhere('email=$1 AND hash IS NOT NULL', [email])).slice(0, 8);
  const found = [];
  for (const row of rows) {
    const user = await inRestaurant(row.site, () => auth.login(email, password, otp));
    if (user) found.push({ ...row, user });
  }
  if (!rows.length) await wasteTime(password);
  return found;
}

/** Primer acceso con Google: la cuenta queda unida a esa identidad y la invitación, usada. */
export const linkGoogle = (id, who) => one(
  `UPDATE users SET google_sub=$2, google_email=$3, invite_hash=NULL, invite_expires=NULL, last_login_at=now(),
     name=CASE WHEN name='' THEN $4 ELSE name END
   WHERE id=$1 AND (google_sub IS NULL OR google_sub=$2) RETURNING *`, [id, who.sub, who.email, who.name || '']);

export function accessRoutes(app, { env, auth, wrap, publicBase }) {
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
  const cookie = (req, name) => (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
  const panelOf = (site) => (site ? `/r/${site.slug}/panel/` : '/panel/');
  const enter = (req, res, site, user) => { inRestaurant(site, () => auth.issue(res, user, req.secure)); return panelOf(site); };
  /** Una cuenta: entra. Varias: se elige en una pantalla; la lista viaja cifrada en una cookie corta. */
  async function finish(req, res, list) {
    if (list.length === 1) return enter(req, res, list[0].site, list[0].user);
    res.cookie(CHOICE, box({ a: list.map((r) => [r.site ? Number(r.site.id) : 0, r.id, r.user.session_version]) }),
      { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: MINUTES * 60_000, path: '/api/acceso' });
    return '/panel/?entrar&elegir';
  }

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
    try { who = await google.identity(req.body.id_token, nonce); } catch (err) { if (!(err instanceof AuthError)) throw err; return back(err.status === 503 ? 'google' : 'caducado'); }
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
