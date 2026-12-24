// Un único motor en la raíz. Cada reserva conserva su local incluso si se reinicia el servidor.
import {inRestaurant,restaurant,q,one,tx,getSetting} from './db.mjs';
import {UploadError} from './media.mjs';
import {workerQueue,claimScan,forgetWorkers} from './worker.mjs';

// El Motor 0.13 usa identificadores numéricos en disco y en las rutas HTTP.
// Se reserva el bloque 0 para los trabajos originales de la raíz.
const BLOCK=1_000_000_000;
function externalId(site,id){
  const n=Number(site?.id||0)*BLOCK+id;
  if(!Number.isSafeInteger(n)||!Number.isInteger(id)||id<1||id>=BLOCK)
    throw new UploadError('Identificador de trabajo fuera de rango.',409);
  return n;
}
function identify(site,item){
  return {...item,id:externalId(site,item.id),restaurant:site?.slug||null,
    dishName:site?site.slug+' · '+item.dishName:item.dishName,
    ...(site && item.poster?{poster:'/r/'+site.slug+item.poster}:{})};
}

export async function configureMotor(site,enabled){
  if(!site?.active)throw new UploadError('Restaurante no disponible.',404);
  if(typeof enabled!=='boolean')throw new UploadError('Elige el modo de procesamiento.');
  const hash=enabled?await getSetting('worker_token_hash'):null;
  if(enabled&&!hash)throw new UploadError('Conecta primero la laptop en Ajustes y QR.',409);
  return inRestaurant(site,()=>tx(async()=>{
    await one('SELECT id FROM public.giq_restaurants WHERE id=$1 FOR UPDATE',[site.id]);
    if(enabled&&await getSetting('worker_token_hash'))
      throw new UploadError('Desconecta primero el motor propio del establecimiento.',409);
    if(await one("SELECT id FROM scans WHERE status='procesando' AND locked_at>now()-interval '3 hours' LIMIT 1"))
      throw new UploadError('Espera a que termine el trabajo en curso.',409);
    await q('UPDATE public.giq_restaurants SET motor_hash=$2 WHERE id=$1',[site.id,hash]);
    return {central:enabled};
  }));
}

async function enrolled(req){
  if(restaurant()||!req.rootMotor)return [];
  return q('SELECT id,slug FROM public.giq_restaurants WHERE active AND motor_hash=$1 ORDER BY id',[req.rootMotor]);
}
// Última cola calculada. Se descarta con cualquier cambio del panel o del motor, y cada 10 minutos por si acaso.
const snapshots=new Map();
export function queueChanged(){snapshots.clear();forgetWorkers();}
export async function fleetQueue(req){
  const key=(restaurant()?.id||0)+'/'+(req.rootMotor||'');
  const last=snapshots.get(key);
  if(last && Date.now()-last.at<600_000)return structuredClone(last.queue);
  const queue=await computeQueue(req);
  snapshots.set(key,{at:Date.now(),queue:structuredClone(queue)});
  return queue;
}
async function computeQueue(req){
  const queue=await workerQueue();
  if(restaurant())return queue;
  for(const key of Object.keys(queue))queue[key]=queue[key].map(item=>identify(null,item));
  for(const site of await enrolled(req)){
    const part=await inRestaurant(site,workerQueue);
    for(const key of Object.keys(queue))queue[key].push(...part[key].map(item=>identify(site,item)));
  }
  queue.pending.sort((a,b)=>new Date(a.createdAt)-new Date(b.createdAt)||a.id-b.id);
  queue.recent.sort((a,b)=>new Date(b.updatedAt)-new Date(a.updatedAt));
  queue.recent=queue.recent.slice(0,30);
  return queue;
}
async function resolveJob(req,raw){
  const n=Number(raw);
  if(!Number.isSafeInteger(n)||n<=0||n%BLOCK===0)throw new UploadError('Trabajo no válido.',404);
  const group=Math.floor(n/BLOCK);
  if(!group)return {site:req.giqSite,id:n};
  if(!req.rootMotor||req.giqSite)throw new UploadError('Trabajo no disponible.',404);
  const site=await one('SELECT id,slug FROM public.giq_restaurants WHERE active AND id=$1 AND motor_hash=$2',[group,req.rootMotor]);
  if(!site)throw new UploadError('Trabajo no disponible.',404);
  return {site,id:n%BLOCK};
}
export async function bindJob(req,res,next){
  const job=await resolveJob(req,req.params.id);
  req.giqSite=job.site;
  req.scanId=job.id;
  next();
}
// La asignación y un cambio de motor se serializan sobre la misma fila del registro.
async function reserve(req,site,engines,id){
  if(!site)return claimScan(engines,id);
  return inRestaurant(site,()=>tx(async()=>{
    const row=await one('SELECT active,motor_hash FROM public.giq_restaurants WHERE id=$1 FOR SHARE',[site.id]);
    if(!row?.active || row.motor_hash!==(req.rootMotor||null))return null;
    return claimScan(engines,id);
  }));
}
export async function fleetClaim(req){
  const {scanId,engines}=req.body||{};
  if(restaurant()){
    if(scanId!=null)await resolveJob(req,scanId);
    return reserve(req,restaurant(),engines,scanId);
  }
  if(scanId!=null){
    const {site,id}=await resolveJob(req,scanId);
    const scan=await reserve(req,site,engines,id);
    return scan?identify(site,scan):null;
  }
  // Clientes de línea de comandos sin selección explícita.
  const {pending}=await fleetQueue(req);
  for(const item of pending){
    if(!(Array.isArray(engines)?engines:['local']).includes(item.engine))continue;
    const {site,id}=await resolveJob(req,item.id);
    const scan=await reserve(req,site,engines,id);
    if(scan)return identify(site,scan);
  }
  return null;
}
