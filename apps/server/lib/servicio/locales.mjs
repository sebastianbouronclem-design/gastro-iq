// Registro de restaurantes. Cada local tiene su dirección (/r/<slug>/), su esquema de PostgreSQL y su propia clave de sesión (epoch).
import { randomBytes } from 'node:crypto';
import { one, q, tx, inRestaurant, provision, restaurant } from '../base/db.mjs';
import { normalizeEmail, checkNewPassword, hashPassword } from '../acceso/cuentas.mjs';
import { saveSettings, getSettings } from '../carta/ajustes.mjs';
import { memory } from '../base/cambios.mjs';
import { slug as slugOf } from '../base/comun.mjs';
import { AppError } from '../base/errores.mjs';

const slugPattern=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const prefix=()=>restaurant()?'/r/'+restaurant().slug:'';
export function platformOwner(user,env){
  return !restaurant() && !!user?.is_owner && String(user.id)===String(env.SUPERADMIN_USER_ID||'');
}

// Cada archivo de una carta pregunta de qué local es. Suspender un local olvida lo leído al momento; el minuto cubre los
// segundos en que conviven la versión que sale y la que entra al publicar.
const remember=memory({ttl:60_000,keep:true});
export async function resolveSite(slug){
  if(typeof slug!=='string'||!slugPattern.test(slug)||slug.length>48)return null;
  return remember(slug,()=>one('SELECT id,slug,active,epoch,qr_key FROM public.giq_restaurants WHERE slug=$1',[slug]));
}

/** Resumen para la administración: lo mínimo de cada local para saber si funciona. */
export async function listSites(){
  const rows=await q(`SELECT id,slug,active,motor_hash IS NOT NULL AS central,
    COALESCE(motor_hash=(SELECT value FROM public.settings WHERE key='worker_token_hash'),false) AS connected
    FROM public.giq_restaurants ORDER BY created_at DESC`);
  const out=[];
  for(const site of rows)out.push(await inRestaurant(site,()=>tx(async()=>({
    slug:site.slug,active:site.active,central:site.central,connected:site.connected,name:(await getSettings()).name,
    ...await one(`SELECT
      (SELECT count(*)::int FROM dishes WHERE published) dishes,
      (SELECT count(*)::int FROM scans WHERE status='en_cola') waiting,
      (SELECT count(*)::int FROM events WHERE type='menu_open' AND created_at>now()-interval '30 days') opens,
      (SELECT count(*)::int FROM events WHERE type='ar_click' AND created_at>now()-interval '30 days') clicks,
      (SELECT count(*)::int FROM users WHERE hash IS NOT NULL OR google_sub IS NOT NULL) members`),
    owners:await q('SELECT id,email,(hash IS NOT NULL OR google_sub IS NOT NULL) AS activated FROM users WHERE is_owner ORDER BY id'),
  }))));
  return out;
}

/** Alta con invitación para su primer propietario. → { slug, code } */
export async function createSite(auth,body,currency){
  const name=String(body?.name||'').trim(), slug=String(body?.slug||'').trim().toLowerCase();
  const email=normalizeEmail(body?.email);
  if(!name || name.length>80 || slug.length<2 || slug.length>48 || !slugPattern.test(slug))
    throw new AppError('Indica un nombre y una dirección de 2 a 48 caracteres con letras, números o guiones.');
  return tx(async()=>{
    const site=await one('INSERT INTO public.giq_restaurants(slug,name) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id,slug,epoch',[slug,name]);
    if(!site)throw new AppError('Esta dirección ya existe.',409);
    return provision(site,async()=>{
      await saveSettings({name,demo:false,currency:currency||'PEN'});
      return {slug,code:(await auth.inviteUser({email,isOwner:true})).code};
    });
  });
}

/** Suspender cierra también todas las sesiones del local (epoch). */
export async function setActive(slug,active){
  if(typeof active!=='boolean')throw new AppError('Estado no válido.');
  const row=await one(`UPDATE public.giq_restaurants SET epoch=epoch+CASE WHEN active<>$1 THEN 1 ELSE 0 END,
    active=$1 WHERE slug=$2 RETURNING slug,active`,[active,slug]);
  if(!row)throw new AppError('Restaurante desconocido.',404);
  return row;
}

/** Enlace nuevo para un propietario. reset: ya entraba y perdió su acceso; se anula el anterior y se cierran sus sesiones. */
export async function inviteOwner(auth,site,userId,reset){
  if(!site?.active)throw new AppError('Restaurante no disponible.',404);
  const id=Number(userId);
  if(!Number.isSafeInteger(id)||id<=0)throw new AppError('Cuenta no válida.');
  return inRestaurant(site,()=>tx(async()=>{
    const owner=await one('SELECT id FROM users WHERE id=$1 AND is_owner AND ((hash IS NULL AND google_sub IS NULL) OR $2) FOR UPDATE',[id,reset===true]);
    if(!owner)throw new AppError('La invitación ya no está pendiente.',409);
    return (await auth.resetUser({id:0},id)).code;
  }));
}

// El registro público siempre crea un local nuevo. Ni el nombre ni el correo permiten reclamar uno existente.
export async function registerSite(body){
  const email=normalizeEmail(body?.email);
  checkNewPassword(body?.password,email);
  const name=typeof body.name==='string'&&body.name.trim()?body.name.trim():'Mi restaurante';
  if(name.length>80)throw new AppError('Usa un nombre de hasta 80 caracteres.');
  const slug=(slugOf(name).slice(0,35).replace(/-$/,'')||'carta')+'-'+randomBytes(6).toString('hex');
  const hash=await hashPassword(body.password);
  return tx(async()=>{
    // Usar la identidad actual del motor de la plataforma, nunca credenciales enviadas por el navegador.
    const site=await one(`INSERT INTO public.giq_restaurants(slug,name,signup_email,motor_hash)
      VALUES ($1,$2,$3,COALESCE((SELECT value FROM public.settings WHERE key='worker_token_hash'),'pending'))
      ON CONFLICT DO NOTHING RETURNING id,slug,epoch`,[slug,name,email]);
    if(!site)throw new AppError('No se pudo crear la cuenta. Si ya te registraste, pulsa «Entrar».',409);
    return provision(site,async()=>{
      await saveSettings({name,demo:false,currency:'PEN'});
      const user=await one(`INSERT INTO users(email,hash,is_owner,last_login_at)
        VALUES($1,$2,true,now()) RETURNING id,email,name,is_owner,session_version`,[email,hash]);
      return {site,user};
    });
  });
}
