import {randomBytes} from 'node:crypto';
// El registro es de plataforma. Las consultas de negocio se ejecutan dentro del esquema del local.
import {stats} from './insights.mjs';
import {configureMotor} from './fleet.mjs';
import {one,q,tx,inRestaurant,provision,restaurant} from './db.mjs';
import {AuthError,normalizeEmail,checkNewPassword,hashPassword} from './auth.mjs';
import {getSettings,saveSettings,legalInfo,saveLegal} from './dishes.mjs';

const slugPattern=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const prefix=()=>restaurant()?'/r/'+restaurant().slug:'';
export function platformOwner(user,env){
  return !restaurant() && !!user?.is_owner && String(user.id)===String(env.SUPERADMIN_USER_ID||'');
}
export async function resolveSite(slug){
  if(!slugPattern.test(slug)||slug.length>48)return null;
  return one('SELECT id,slug,active,epoch,qr_key FROM public.giq_restaurants WHERE slug=$1',[slug]);
}

export function platformRoutes(admin,{env,auth,wrap,json,publicBase}){
  const path='/restaurants';
  admin.use(path,(req,res,next)=>{
    if(!platformOwner(req.user,env))return res.status(403).json({error:'Solo administración de plataforma.'});
    next();
  });
  const links=(req,site)=>{
    const menu=publicBase(req)+'/r/'+site.slug+'/';
    return {menu,panel:menu+'panel/'};
  };
  admin.get(path+'/legal',wrap(async(_req,res)=>res.json(await legalInfo())));
  admin.put(path+'/legal',json,wrap(async(req,res)=>res.json(await saveLegal(req.body||{}))));
  admin.get(path+'/:slug/stats',wrap(async(req,res)=>{
    const site=await resolveSite(req.params.slug);
    if(!site)throw new AuthError('Establecimiento desconocido.',404);
    const report=await inRestaurant(site,()=>tx(()=>stats(req.query.days)));
    res.json(report);
  }));
  admin.put(path+'/:slug/motor',json,wrap(async(req,res)=>{
    res.json(await configureMotor(await resolveSite(req.params.slug),req.body?.enabled));
  }));
  admin.get(path,wrap(async(req,res)=>{
    const rows=await q(`SELECT id,slug,active,motor_hash IS NOT NULL AS central,
      COALESCE(motor_hash=(SELECT value FROM public.settings WHERE key='worker_token_hash'),false) AS connected
      FROM public.giq_restaurants ORDER BY created_at DESC`);
    const restaurants=[];
    for(const site of rows){
      const urls=links(req,site);
      restaurants.push(await inRestaurant(site,()=>tx(async()=>{
        const settings=await getSettings();
        const counts=await one(`SELECT
          (SELECT count(*)::int FROM dishes WHERE published) dishes,
          (SELECT count(*)::int FROM scans WHERE status='en_cola') waiting,
          (SELECT count(*)::int FROM events WHERE type='menu_open' AND created_at>now()-interval '30 days') opens,
          (SELECT count(*)::int FROM events WHERE type='ar_click' AND created_at>now()-interval '30 days') clicks,
          (SELECT count(*)::int FROM users WHERE hash IS NOT NULL) members`);
        const owners=await q('SELECT id,email,hash IS NOT NULL AS activated FROM users WHERE is_owner ORDER BY id');
        return {slug:site.slug,active:site.active,central:site.central,connected:site.connected,name:settings.name,...urls,...counts,owners};
      })));
    }
    res.json({restaurants});
  }));
  admin.post(path,json,wrap(async(req,res)=>{
    const name=String(req.body?.name||'').trim(), slug=String(req.body?.slug||'').trim().toLowerCase();
    const email=normalizeEmail(req.body?.email);
    if(!name || name.length>80 || slug.length<2 || slug.length>48 || !slugPattern.test(slug))
      throw new AuthError('Indica un nombre y una dirección de 2 a 48 caracteres con letras, números o guiones.');
    const result=await tx(async()=>{
      const site=await one('INSERT INTO public.giq_restaurants(slug,name) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id,slug,epoch',[slug,name]);
      if(!site)throw new AuthError('Esta dirección ya existe.',409);
      const urls=links(req,site);
      return provision(site,async()=>{
        await saveSettings({name,demo:false,currency:env.DEFAULT_CURRENCY||'PEN'});
        const {code}=await auth.inviteUser({email,isOwner:true});
        return {...urls,slug,link:urls.panel+'#invitacion='+code};
      });
    });
    res.status(201).json(result);
  }));
  admin.patch(path+'/:slug',json,wrap(async(req,res)=>{
    const active=req.body?.active;
    if(typeof active!=='boolean')throw new AuthError('Estado no válido.');
    const row=await one(`UPDATE public.giq_restaurants SET epoch=epoch+CASE WHEN active<>$1 THEN 1 ELSE 0 END,
      active=$1 WHERE slug=$2 RETURNING slug,active`,[active,req.params.slug]);
    if(!row)throw new AuthError('Restaurante desconocido.',404);
    res.json(row);
  }));
  admin.post(path+'/:slug/invite',json,wrap(async(req,res)=>{
    const site=await resolveSite(req.params.slug);
    if(!site?.active)throw new AuthError('Restaurante no disponible.',404);
    const urls=links(req,site);
    const id=Number(req.body?.id);
    if(!Number.isSafeInteger(id)||id<=0)throw new AuthError('Cuenta no válida.');
    // reset: un propietario que ya entraba perdió su contraseña. Se anula la anterior y se cierran sus sesiones.
    const reset=req.body?.reset===true;
    const {code}=await inRestaurant(site,()=>tx(async()=>{
      const owner=await one('SELECT id FROM users WHERE id=$1 AND is_owner AND (hash IS NULL OR $2) FOR UPDATE',[id,reset]);
      if(!owner)throw new AuthError('La invitación ya no está pendiente.',409);
      return auth.resetUser({id:0},id);
    }));
    res.json({link:urls.panel+'#invitacion='+code});
  }));
}

// El registro público siempre crea un local nuevo. Ni el nombre ni el correo permiten reclamar uno existente.
export async function registerSite(body){
  const email=normalizeEmail(body?.email);
  checkNewPassword(body?.password);
  const name=typeof body.name==='string'&&body.name.trim()?body.name.trim():'Mi restaurante';
  if(name.length>80)throw new AuthError('Usa un nombre de hasta 80 caracteres.');
  const base=name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
    .replace(/[^a-z0-9]+/g,'-').slice(0,35).replace(/^-|-$/g,'')||'carta';
  const slug=base+'-'+randomBytes(6).toString('hex');
  const hash=await hashPassword(body.password);
  return tx(async()=>{
    // Usar la identidad actual del motor de la plataforma, nunca credenciales enviadas por el navegador.
    const site=await one(`INSERT INTO public.giq_restaurants(slug,name,signup_email,motor_hash)
      VALUES ($1,$2,$3,COALESCE((SELECT value FROM public.settings WHERE key='worker_token_hash'),'pending'))
      ON CONFLICT DO NOTHING RETURNING id,slug,epoch`,[slug,name,email]);
    if(!site)throw new AuthError('No se pudo crear la cuenta. Si ya te registraste, pulsa «Entrar».',409);
    return provision(site,async()=>{
      await saveSettings({name,demo:false,currency:'PEN'});
      const user=await one(`INSERT INTO users(email,hash,is_owner,last_login_at)
        VALUES($1,$2,true,now()) RETURNING id,email,name,is_owner,session_version`,[email,hash]);
      return {site,user};
    });
  });
}

export async function directoryLogin(auth,emailRaw,password,otp){
  const email=normalizeEmail(emailRaw);
  const site=await one('SELECT id,slug,epoch FROM public.giq_restaurants WHERE active AND signup_email=$1',[email]);
  if(!site)return null;
  const user=await inRestaurant(site,()=>auth.login(email,password,otp));
  return user?{site,user}:null;
}
