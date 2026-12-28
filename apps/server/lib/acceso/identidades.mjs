// ¿De quién es este correo o esta cuenta de Google, y en qué locales? Solo encuentra cuentas o invitaciones que ya existen:
// ni Google ni la contraseña crean accesos nuevos.
import { inRestaurant, namespace, q, one } from '../base/db.mjs';
import { normalizeEmail, wasteTime } from './cuentas.mjs';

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
