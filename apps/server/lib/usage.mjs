import {one,q,tx,inRestaurant,getSetting,setSetting,restaurant} from './db.mjs';
import {UploadError,getMedia} from './media.mjs';

const period="date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'";
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const number=(n,max,whole=false)=>Number.isFinite(n)&&n>=0&&n<=max&&(!whole||Number.isInteger(n))?n:null;
export async function recordRun(scanId,data){
  if(!data?.id || !uuid.test(data.id))throw new UploadError('Medición no válida.');
  const scan=await one("SELECT dish_id,frames FROM scans WHERE id=$1 AND status='procesando'",[scanId]);
  if(!scan)throw new UploadError('Reserva no disponible.',409);
  const engine=['RealityScan','COLMAP','TripoSR','Meshroom','Ejemplo'].includes(data.engine)?data.engine:null;
  const texture=/^\d{1,5}x\d{1,5}$/.test(data.texture)?data.texture:null;
  await q(`INSERT INTO production_runs(run_id,scan_id,dish_id,seconds,score,cpu,gpu,ram,frames,selected,texture,engine,failed,warning,likeness,mat_error_mm)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT(run_id) DO NOTHING`,
    [data.id,scanId,scan.dish_id,number(data.seconds,604800),number(data.score,100,true),number(data.cpu,100),
      number(data.gpu,100),number(data.ram,65536),scan.frames,number(data.selected,scan.frames,true),texture,engine,
      data.failed===true,data.warning===true,number(data.likeness,100,true),number(data.matErrorMm,100)]);
}
export async function recordVersion(dish,model,scan=null,run=null){
  if(!model)return;
  await q(`INSERT INTO model_versions(model_id,dish_id,dish_created,created_at,size_bytes,input_bytes,triangles,engine,scan_id)
    SELECT m.id,d.id,d.created_at,m.created_at,m.size_bytes,m.input_bytes,m.triangles,d.model_status,$3
    FROM dishes d JOIN media m ON d.model_id=m.id WHERE d.id=$1 AND m.id=$2 ON CONFLICT DO NOTHING`,
    [dish,model.id,scan?.id??null]);
  if(scan&&run&&uuid.test(run))await q('UPDATE production_runs SET model_id=$1 WHERE run_id=$2 AND scan_id=$3 AND model_id IS NULL AND NOT failed',[model.id,run,scan.id]);
}
async function settings(){return JSON.parse(await getSetting('usage_limits')||'{}');}
async function saveLimits(body){
  const limits={};
  for(const key of ['models','minutes','repeats','mb','watts','tariff']){
    const n=body?.[key]??0;
    if(number(n,1e9,['models','repeats'].includes(key))===null)throw new UploadError('Valor no válido para '+key);
    limits[key]=n;
  }
  limits.currency=body?.currency==='PEN'?'PEN':'EUR';
  await setSetting('usage_limits',JSON.stringify(limits));
  return limits;
}
async function report(internal,details){
  const limits=await settings();
  const {watts,tariff,currency,...publicLimits}=limits;
  const totals=await one(`SELECT
    (SELECT count(*)::int FROM dishes) AS products,
    (SELECT count(*)::int FROM dishes WHERE model_id IS NOT NULL) AS inventory,
    (SELECT count(*)::int FROM model_versions WHERE created_at>=${period}) AS models,
    (SELECT count(*)::int FROM model_versions v WHERE created_at>=${period}
      AND EXISTS(SELECT 1 FROM model_versions x WHERE x.dish_id=v.dish_id AND x.dish_created=v.dish_created AND x.created_at<v.created_at)) AS repeats,
    (SELECT count(*)::int FROM scans WHERE status='fallido' AND updated_at>=${period}) AS failures,
    (SELECT COALESCE(sum(size_bytes),0) FROM media)::float8 AS media,
    (SELECT COALESCE(sum(octet_length(bytes)),0) FROM mobile_models)::float8 AS mobile,
    (SELECT COALESCE(sum(octet_length(bytes)),0) FROM scan_frames)::float8 AS inputs,
    count(*)::int AS attempts, count(*) FILTER(WHERE failed)::int AS errors,
    sum(seconds)::float8 AS seconds,round(avg(likeness) FILTER(WHERE model_id IS NOT NULL))::int AS quality,
    round(avg(cpu))::int AS cpu, round(avg(gpu))::int AS gpu,max(ram) AS ram
    FROM production_runs WHERE recorded_at>=${period}`);
  totals.mb=(totals.media+totals.mobile+totals.inputs)/1e6;
  totals.minutes=totals.seconds===null?null:totals.seconds/60;
  if(internal)totals.cost=watts&&tariff&&totals.seconds!=null?totals.seconds*watts*tariff/3600000:null;
  else for(const k of ['cpu','gpu','ram'])delete totals[k];
  const alerts=Object.entries(publicLimits).filter(([k,n])=>n>0&&totals[k]>=.8*n).map(([key,n])=>({key,level:totals[key]>=n?100:80}));
  const out={name:await getSetting('name')||'Carta principal',slug:restaurant()?.slug||'',totals,alerts,limits:internal?limits:publicLimits};
  if(!details)return out;
  out.products=await q(`SELECT d.id,d.name,d.created_at,d.published,d.width_cm,d.depth_cm,d.height_cm,
    d.model_id,d.photo_id IS NOT NULL AS photo,m.size_bytes,m.input_bytes,m.triangles,m.created_at AS processed,
    octet_length(mm.bytes) AS mobile_bytes,v.reviewed_at,coalesce(r.engine,d.model_status) AS engine,
    r.score,r.likeness,r.mat_error_mm,r.seconds,r.frames,r.selected,r.texture,r.warning ${internal?',r.cpu,r.gpu,r.ram':''},
    (SELECT bottle FROM scans WHERE dish_id=d.id ORDER BY id DESC LIMIT 1) AS bottle
    FROM dishes d LEFT JOIN media m ON m.id=d.model_id LEFT JOIN mobile_models mm ON mm.model_id=m.id
    LEFT JOIN model_versions v ON v.model_id=m.id LEFT JOIN production_runs r ON r.model_id=m.id ORDER BY d.created_at DESC`);
  out.versions=await q(`SELECT v.dish_id,v.created_at,v.size_bytes,coalesce(r.engine,v.engine) AS engine,r.score,r.likeness,r.seconds
    FROM model_versions v JOIN dishes d ON d.id=v.dish_id AND d.created_at=v.dish_created
    LEFT JOIN production_runs r ON r.model_id=v.model_id ORDER BY v.created_at DESC`);
  out.scans=await q(`SELECT dish_id,created_at,updated_at,status,engine,frames,error FROM scans ORDER BY id DESC`);
  out.runs=await q(`SELECT dish_id,recorded_at,engine,failed,warning,seconds,score,likeness,mat_error_mm,frames,selected ${internal?',cpu,gpu,ram':''}
    FROM production_runs WHERE recorded_at>=${period} ORDER BY recorded_at DESC`);
  return out;
}

export async function overview(req,worker=false){
  const local=restaurant();
  if(local)return [await tx(()=>report(false,true))];
  const result=[await tx(()=>report(true,worker))];
  const sites=worker?await q('SELECT id,slug FROM public.giq_restaurants WHERE active AND motor_hash=$1',[req.rootMotor])
    :await q('SELECT id,slug FROM public.giq_restaurants ORDER BY id');
  for(const site of sites)result.push(await inRestaurant(site,()=>tx(()=>report(true,worker))));
  return result;
}

export function usageRoutes(admin,{wrap,json,superUser,resolveSite,regenerate}){
  const isPlatform=req=>superUser(req.user);
  const target=async(req,fn)=>{
    if(!req.params.slug)return fn();
    if(!isPlatform(req))throw new UploadError('Acceso reservado.',403);
    const site=await resolveSite(req.params.slug);
    if(!site)throw new UploadError('Restaurante desconocido.',404);
    if(!site.active&&req.method!=='GET')throw new UploadError('Restaurante suspendido.',409);
    return inRestaurant(site,fn);
  };
  admin.get('/usage/all',wrap(async(req,res)=>{
    if(!isPlatform(req))throw new UploadError('Acceso reservado.',403);
    res.json(await overview(req));
  }));
  for(const base of ['/usage','/restaurants/:slug/usage']){
    admin.get(base,wrap(async(req,res)=>{
      const internal=isPlatform(req);
      res.json(await target(req,()=>tx(()=>report(internal,true))));
    }));
    admin.put(base+'/limits',json,wrap(async(req,res)=>{
      if(!isPlatform(req))throw new UploadError('Solo administración.',403);
      res.json(await target(req,()=>saveLimits(req.body)));
    }));
    admin.get(base+'/model/:id',wrap(async(req,res)=>{
      if(!uuid.test(req.params.id))return res.sendStatus(404);
      const file=await target(req,async()=>await one('SELECT id FROM dishes WHERE model_id=$1',[req.params.id])?getMedia(req.params.id):null);
      if(!file)return res.sendStatus(404);
      res.type('model/gltf-binary').send(Buffer.from(file.bytes));
    }));
    admin.post(base+'/review/:id',wrap(async(req,res)=>{
      if(!isPlatform(req)&&!req.user.is_owner)throw new UploadError('Solo propietarios.',403);
      if(!uuid.test(req.params.id))return res.sendStatus(404);
      const row=await target(req,()=>one('UPDATE model_versions SET reviewed_at=now() WHERE model_id=$1 AND EXISTS(SELECT 1 FROM dishes WHERE model_id=$1) RETURNING reviewed_at',[req.params.id]));
      if(!row)return res.sendStatus(404);
      res.json(row);
    }));
    admin.post(base+'/regenerate/:id',wrap(async(req,res)=>{
      if(!isPlatform(req)&&!req.user.is_owner)throw new UploadError('Solo propietarios.',403);
      const id=req.params.id;
      res.status(202).json(await target(req,async()=>{
        const row=await one('SELECT bottle FROM scans WHERE dish_id=$1 ORDER BY id DESC LIMIT 1',[id]);
        if(row?.bottle)throw new UploadError('Graba una nueva vuelta de la botella.',409);
        return regenerate(id,{});
      }));
    }));
  }
}
