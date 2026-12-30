/**
 * Gastro IQ · Motor 3D — app de escritorio.
 *
 * Una ventana en el propio ordenador (Edge en modo aplicación) para controlar el motor 3D:
 *   - ver las peticiones que llegan desde el panel (cola, en proceso, historial),
 *   - decidir qué procesar y cuándo (o dejar que procese la cola solo),
 *   - ver el progreso y el registro,
 *   - revisar cada modelo en 3D antes de publicarlo en la carta (o repetir con IA, descartar,
 *     devolver a la cola).
 *
 * Solo escucha en 127.0.0.1. Las acciones exigen la cabecera X-Gastro-App (otra web abierta en el
 * navegador no puede enviarla sin permiso CORS, que este servidor nunca da).
 */
import {randomUUID,createHash} from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { promisify } from 'node:util';
import { controlCalidad, puntuar } from '../movil.mjs';
import http from 'node:http';
import { readFile, writeFile, mkdir, rm, readdir, rename } from 'node:fs/promises';
import { existsSync, createReadStream, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { hostname, cpus, totalmem, freemem, homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ico': 'image/x-icon', '.png': 'image/png', '.glb': 'model/gltf-binary' };
const PUBLIC_FILES = new Set(['index.html', 'app.js', 'app.css', 'icono.png', 'vendor/model-viewer.min.js']);
const KEEP_EVERY = 10 * 60_000; // el servidor devuelve a la cola lo reservado sin señales en 3 h
const LOG_LINES = 600;

const runFile=promisify(execFile);
const bound=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));

export function cpuUsage(prev,next){
  const delta=next.total-prev.total;
  return delta>0?Math.round(bound(100*(1-(next.idle-prev.idle)/delta),0,100)):null;
}
function ticks(){
  let total=0,idle=0;
  for(const {times} of cpus()){
    idle+=times.idle;
    for(const t of Object.values(times))total+=t;
  }
  return {total,idle};
}

export function gpuReading(stdout){
  const values=stdout.trim().split(/\r?\n/).filter(x=>/^\d+(\.\d+)?$/.test(x.trim())).map(Number).filter(x=>x<=100);
  return values.length?Math.round(Math.max(...values)):null;
}
async function sampleGpu(){
  const opts={windowsHide:true,timeout:4500,maxBuffer:65536};
  try{
    const {stdout}=await runFile('nvidia-smi',['--query-gpu=utilization.gpu','--format=csv,noheader,nounits'],opts);
    const gpu=gpuReading(stdout);
    if(gpu!==null)return {gpu,source:'NVIDIA · GPU más activa'};
  }catch{/* Sin NVIDIA o controlador no disponible. */}
  if(process.platform==='win32'){
    // Sumar los procesos de cada motor físico antes de elegir el más ocupado.
    const script=`$ErrorActionPreference='Stop'
      $loads=@{}
      Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | ForEach-Object {
        $key=$_.Name -replace '^pid_[0-9]+_', ''
        $loads[$key]+=[double]$_.UtilizationPercentage
      }
      if($loads.Count){[int][math]::Min(100.0,[double](($loads.Values | Measure-Object -Maximum).Maximum))}`;
    try{
      const {stdout}=await runFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],opts);
      const gpu=gpuReading(stdout);
      if(gpu!==null)return {gpu,source:'Windows · motor más activo'};
    }catch{/* Contadores WDDM no disponibles. */}
  }
  return {gpu:null,source:'Sin lectura de GPU'};
}
function monitor(){
  let prev=ticks(),nextGpu=0,busy=false,hardware={cpu:null,gpu:null,source:'Consultando GPU'};
  function sample(){
    const now=Date.now(),next=ticks(),total=totalmem(),used=total-freemem();
    Object.assign(hardware,{cpu:cpuUsage(prev,next),ram:Math.round(used/total*100),
      used:Math.round(used*10/2**30)/10,total:Math.round(total*10/2**30)/10,at:now});
    prev=next;
    if(!busy && now>=nextGpu){
      busy=true;
      sampleGpu().then(data=>{
        Object.assign(hardware,data,{gpuAt:Date.now()});
        nextGpu=Date.now()+(data.gpu===null?60000:data.source.startsWith('Windows')?10000:3000);
      }).finally(()=>{busy=false});
    }
  }
  sample();
  const timer=setInterval(sample,2000);
  timer.unref();
  return {hardware,stop:()=>clearInterval(timer)};
}

// Hitos reales del proceso. El porcentaje es una estimación ponderada de trabajo.
export function etapa(line){
  const s=line.replace(/^\d{1,2}:\d\d:\d\d\s+/,'').trim();
  const step=/^(?:📐|✂)\s*(\d)\/(3|8) (.+?)(?:…)?$/.exec(s);
  if(step){
    const n=Number(step[1]),rs=step[2]==='3';
    const pct=rs&&/^creando la superficie/.test(step[3])?.24:(rs?[.14,.73,.89]:[.14,.20,.26,.32,.38,.65,.72,.79])[n-1];
    if(pct!==undefined)return {step:step[3],pct,stage:pct<.73?2:3,tool:rs?'RealityScan':'COLMAP'};
  }
  if(/^⬇/.test(s))return {step:'Descargando fotos',pct:.02,stage:0};
  if(/comprobando las fotos/.test(s))return {step:'Comprobando que las fotos sirven',pct:.21,stage:2,tool:'RealityScan'};
  if(/^🔎/.test(s))return {step:'Seleccionando las tomas más nítidas',pct:.08,stage:1};
  if(/^🤖/.test(s))return {step:'Reconstruyendo con IA',pct:.19,stage:2,tool:'TripoSR'};
  if(/^🧩/.test(s))return {step:'Reconstruyendo con Meshroom',pct:.14,stage:2,tool:'Meshroom'};
  if(/^✂/.test(s))return {step:s.slice(1).replace(/…$/,'').trim(),stage:/enderezando/.test(s)?3:2,pct:/enderezando/.test(s)?.89:.69};
  if(/^📦 Optimizando/.test(s))return {step:'Optimizando el modelo móvil',stage:3,pct:.92};
  if(/^🔬/.test(s))return {step:'Comprobando geometría y textura',stage:4,pct:.97};
  if(/^⬆/.test(s))return {step:'Publicando en la carta',stage:4,pct:.99};
  return null;
}
export function estimacion(job,history,now=Date.now()){
  const elapsed=Math.max(0,Math.floor((now-Date.parse(job.startedAt))/1000));
  const kind=job.tool==='TripoSR'?'ia':job.scan.engine;
  const times=history.filter(h=>h.engine===kind && h.bottle===!!job.scan.bottle &&
    h.seconds>0 && Math.abs(h.frames-job.scan.frames)<=Math.max(2,job.scan.frames*.35))
    .map(h=>h.seconds).sort((a,b)=>a-b);
  const base=times.length?times[Math.floor(times.length/2)]:({real:900,ia:60,local:1800}[kind]||900);
  const remaining=Math.max(0,base-elapsed);
  // Si se supera la referencia, ajustar el ritmo al último hito observado.
  const timed=elapsed>base ? (job.pct>.05 ? Math.ceil(elapsed*(1-job.pct)/job.pct) : null)
    : Math.max(1,Math.round(.65*remaining+.35*base*(1-job.pct)));
  return {elapsed,remaining:timed,learned:times.length};
}


// Muestras del equipo durante la reconstrucción. El tiempo de revisión humana queda fuera.
export function meter(hardware={},start=Date.now()){
  const id=randomUUID();
  let used=null, cpu=0, gpu=0, n=0, g=0, lastCpu=start, lastGpu=start;
  function sample(){
    if(hardware.at>lastCpu){
      lastCpu=hardware.at;
      if(Number.isFinite(hardware.cpu)){ cpu+=hardware.cpu; n++; }
      if(Number.isFinite(hardware.used))used=Math.max(used||0,hardware.used);
    }
    if(hardware.gpuAt>lastGpu && Number.isFinite(hardware.gpu)){
      lastGpu=hardware.gpuAt; gpu+=hardware.gpu; g++;
    }
  }
  const timer=setInterval(sample,1000);
  timer.unref();
  return (scan,out,now=Date.now())=>{
    clearInterval(timer);
    sample();
    const engine=out?.engineUsed||scan.engine;
    const q=out?.quality;
    const rating=q?puntuar(q,scan,engine,out.glb.length/1048576):null;
    return {id,seconds:Math.max(0,now-start)/1000,failed:!out,
      cpu:n?Math.round(cpu/n):null,gpu:g?Math.round(gpu/g):null,ram:used,
      texture:q?.texture,score:rating?.score??null,likeness:out?.likeness,matErrorMm:out?.matErrorMm,warning:q?.review===true,
      selected:out?.selected??(out&&engine==='ia'?1:null),
      engine:out?.note==='Ejemplo'?'Ejemplo':engine==='ia'?'TripoSR':engine==='local'?'Meshroom':out?.note};
  };
}
// Decide el parecido con las fotos, no la nota técnica: una esfera de ruido sacaba 100 en la técnica.
export function canPublish(usage,review=false){
  // Si el restaurante lo revisa antes de ponerlo en la carta, los avisos se le muestran a él.
  if(review)return !!usage && !usage.failed && (usage.likeness==null || usage.likeness>=60);
  return !!usage && Number.isInteger(usage.likeness) && usage.likeness>=60 && usage.likeness<=100 && !usage.warning && !usage.failed;
}

/* ---------- Copia de seguridad diaria ----------
 * Un archivo de datos por día y las fotos y modelos aparte, por su huella: no cambian nunca, así que cada uno se
 * descarga una vez y se comparte entre días. Se restaura con apps/server/scripts/restaurar-copia.mjs. */
const DIAS = 14, MESES = 12;
const huella = (b) => createHash('sha256').update(b).digest('hex');
const fechaLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const LEEME = `Copias de seguridad de Gastro IQ

Cada archivo AAAA-MM-DD.ndjson.gz tiene los datos de ese día. La carpeta «archivos» guarda las fotos y los modelos 3D.
Las dos cosas van juntas: no borres ni muevas solo una parte. El motor quita solo las copias viejas
(conserva ${DIAS} días y la primera de cada mes durante un año).
Contienen correos de los restaurantes: no compartas esta carpeta.
`;
async function guardar(file, bytes) { const tmp = `${file}.parcial`; await writeFile(tmp, bytes); await rename(tmp, file); }
const manifiestos = async (dir) => (await readdir(dir).catch(() => [])).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort();

/** Qué días se conservan: los últimos 14 y el primero de cada uno de los últimos 12 meses. */
export function conservar(dias) {
  const sorted = [...dias].sort(); const primero = new Map();
  for (const d of sorted) if (!primero.has(d.slice(0, 7))) primero.set(d.slice(0, 7), d);
  return new Set([...sorted.slice(-DIAS), ...[...primero.values()].slice(-MESES)]);
}

export async function copiar({ api, dir, now = new Date(), log = () => {} }) {
  const archivos = join(dir, 'archivos'); await mkdir(archivos, { recursive: true });
  const pedir = async (path) => {
    for (let i = 0; ; i++) {
      const res = await api(`/api/worker/copia${path}`);
      if (res.status === 429 && i < 12) { await new Promise((r) => setTimeout(r, 10_000)); continue; } // demasiadas seguidas: se espera
      return res;
    }
  };
  const res = await pedir('');
  if (res.status === 404) throw new Error('El servidor todavía no ofrece copias de seguridad.');
  if (!res.ok) throw new Error(`Gastro IQ respondió ${res.status} al pedir la copia.`);
  const datos = Buffer.from(await res.arrayBuffer());
  if (huella(datos) !== res.headers.get('x-sha256')) throw new Error('La copia llegó dañada. Se repetirá.');
  const lineas = gunzipSync(datos).toString('utf8').trim().split('\n');
  if (JSON.parse(lineas.at(-1)).fin !== true) throw new Error('La copia llegó incompleta. Se repetirá.');
  const media = new Map(); // huella → local e identificador
  for (const l of lineas) if (l.startsWith('{"s":') && l.includes('"t":"media"')) { const { s, r } = JSON.parse(l); media.set(r.sha256, { s, id: r.id, size: r.size_bytes }); }

  let nuevos = 0, bytes = datos.length;
  for (const [sha, m] of media) {
    if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error('Huella no válida en la copia.');
    const carpeta = join(archivos, sha.slice(0, 2)), file = join(carpeta, sha);
    bytes += m.size;
    const hay = await readFile(file).catch(() => null);
    if (hay && huella(hay) === sha) continue; // uno dañado en el disco se vuelve a descargar
    const r = await pedir(`/archivo/${m.s}/${m.id}`);
    if (!r.ok) throw new Error(r.status === 404 ? 'La carta cambió mientras se copiaba. Se repetirá.' : `Gastro IQ respondió ${r.status} al copiar un archivo.`);
    const b = Buffer.from(await r.arrayBuffer());
    if (huella(b) !== sha) throw new Error('Un archivo llegó dañado. Se repetirá.');
    await mkdir(carpeta, { recursive: true }); await guardar(file, b); nuevos++;
  }
  const dia = fechaLocal(now);
  await guardar(join(dir, `${dia}.ndjson.gz`), datos);
  await guardar(join(dir, `${dia}.json`), JSON.stringify({ fecha: now.toISOString(), sha256: huella(datos), bytes, archivos: [...media.keys()] }));
  await writeFile(join(dir, 'LEEME.txt'), LEEME);

  // Limpieza: solo archivos con el nombre exacto de una copia. Si no se entiende un manifiesto, no se borra nada.
  const dias = (await manifiestos(dir)).map((f) => f.slice(0, 10)), quedan = conservar(dias);
  const usados = new Set(); let seguro = true;
  for (const d of quedan) { try { for (const s of JSON.parse(await readFile(join(dir, `${d}.json`), 'utf8')).archivos) usados.add(s); } catch { seguro = false; } }
  if (seguro) {
    for (const d of dias) if (!quedan.has(d)) for (const ext of ['ndjson.gz', 'json']) await rm(join(dir, `${d}.${ext}`), { force: true });
    for (const sub of await readdir(archivos)) if (/^[a-f0-9]{2}$/.test(sub)) for (const f of await readdir(join(archivos, sub))) if (/^[a-f0-9]{64}$/.test(f) && !usados.has(f)) await rm(join(archivos, sub, f), { force: true });
  }
  await api('/api/worker/copia/hecha', { method: 'POST', json: { files: media.size, bytes } }).catch(() => {});
  log(`💾 Copia de seguridad guardada: ${media.size} archivos (${nuevos} nuevos), ${(bytes / 1048576).toFixed(0)} MB en total`);
  return { fecha: now.toISOString(), archivos: media.size, bytes, dias: quedan.size };
}
export async function ultimaCopia(dir) {
  const all = await manifiestos(dir);
  try { const m = JSON.parse(await readFile(join(dir, all.at(-1)), 'utf8')); return { fecha: m.fecha, archivos: m.archivos.length, bytes: m.bytes, dias: all.length }; } catch { return null; }
}

/** ¿El fallo se arregla repitiendo la toma? Un problema del ordenador no debe gastar escaneos del restaurante. */
export const deCaptura = (msg) => /situ(ar|aron)|no se ve|no se distingue|quedó muy poco|repite|sin fotos utilizables/i.test(String(msg || ''));

export async function startApp(ctx) {
  const { cfg, api, log } = ctx;
  const base = join(cfg.workDir, 'app');
  await mkdir(base, { recursive: true });
  const settingsFile = join(base, 'ajustes.json');
  const settings = { updates: true, auto: false, autoPublish: false, copias: true };
  try { Object.assign(settings, JSON.parse(await readFile(settingsFile, 'utf8'))); } catch { /* primera vez */ }

  /** Trabajos de este ordenador: id → { scan, state, step, pct, startedAt, seconds, log[], result, error } */
  const jobs = new Map();
  const {hardware,stop}=monitor();
  const history=[];
  async function measured(job,build){
    const finish=meter(hardware);
    let out;
    try {
      out=await build();
      out.quality??=await controlCalidad(out.glb,job.scan,out.engineUsed||job.scan.engine);
    }catch(err){
      await ctx.sendUsage(job.scan,finish(job.scan,null));
      throw err;
    }
    out.usage=finish(job.scan,out);
    await ctx.sendUsage(job.scan,out.usage);
    return out;
  }
  function remember(job){
    const result=job.result,scan=job.scan;
    if(!result || !scan || history.some(h=>h.id===scan.id))return;
    history.unshift({id:scan.id,engine:result.engineUsed||scan.engine,bottle:!!scan.bottle,
      frames:scan.frames,seconds:job.seconds,quality:puntuar(result.quality,scan,result.engineUsed,result.sizeMB)?.score});
    history.splice(32);
  }
  // Hasta la 0.20 estaba en la carpeta temporal, que Windows puede vaciar.
  const folder=cfg.historial||join(base,'historial');
  await mkdir(folder,{recursive:true});
  if(folder!==join(base,'historial'))for(const name of await readdir(join(base,'historial')).catch(()=>[]))
    if(!existsSync(join(folder,name)))await rename(join(base,'historial',name),join(folder,name)).catch(err=>log('⚠ no se pudo mover '+name+': '+err.message));
  for(const name of (await readdir(folder).catch(()=>[])).slice(-8)){
    try{
      const saved=JSON.parse(await readFile(join(folder,name,'estado.json'),'utf8'));
      if(saved.resultado==='publicado')remember(saved);
    }catch{/* No hay datos de este trabajo anterior. */}
  }
  const copias = { dir: process.env.COPIAS_DIR || join(homedir(), 'Gastro IQ copias'), ultima: null, copiando: false, error: null, siguiente: 0 };
  copias.ultima = await ultimaCopia(copias.dir);
  /** Una al día. Si falla, se reintenta en una hora; nunca a la vez que una reconstrucción. */
  async function hacerCopia() {
    if (copias.copiando) return;
    copias.copiando = true; copias.error = null;
    try { copias.ultima = await copiar({ api, dir: copias.dir, log }); } catch (err) { copias.error = err.message; log(`⚠ copia de seguridad: ${err.message}`); } finally { copias.copiando = false; copias.siguiente = Date.now() + 3600_000; }
  }
  const tocaCopia = () => settings.copias && !copias.copiando && Date.now() > copias.siguiente && !(Date.now() - Date.parse(copias.ultima?.fecha) < 20 * 3600_000);

  const wanted = [];          // ids que el propietario pidió procesar, en orden
  let current = null;          // id en proceso (uno a la vez: la GPU es una)
  let queue = { pending: [], processing: [], recent: [] };
  let online = false;
  let lastError = null;
  let lastContact = null;

  const jobDir = (id) => join(base, `trabajo-${id}`);
  const metaFile = (id) => join(jobDir(id), 'estado.json');
  const glbFile = (id) => join(jobDir(id), 'modelo.glb');

  async function save(job) {
    const { log: _l, result, ...rest } = job;
    await writeFile(metaFile(job.scan.id), JSON.stringify({ ...rest, result: result ? { ...result, glb: undefined } : null }));
    await writeFile(join(jobDir(job.scan.id), 'registro.txt'), (_l || []).join('\n')); // si se cierra la app no se pierden los tiempos
  }

  // Trabajos que quedaron pendientes de revisar al cerrar la app.
  for (const name of await readdir(base).catch(() => [])) {
    if (!name.startsWith('trabajo-')) continue;
    try {
      const job = JSON.parse(await readFile(join(base, name, 'estado.json'), 'utf8'));
      if (job.state === 'procesando') { job.state = 'error'; job.error = 'La app se cerró mientras se procesaba. Pulsa «Reintentar».'; }
      job.log = (await readFile(join(base, name, 'registro.txt'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
      jobs.set(job.scan.id, job);
    } catch { /* carpeta incompleta */ }
  }

  ctx.onLog((line) => {
    const job = current && jobs.get(current);
    if (!job) return;
    job.log.push(line);
    if (job.log.length > LOG_LINES) job.log.splice(0, job.log.length - LOG_LINES);
    const phase=etapa(line);
    if(phase && job.state==='procesando')Object.assign(job,phase);

  });

  async function refreshQueue() {
    try {
      const res = await api('/api/worker/queue');
      if (!res.ok) throw new Error(`Gastro IQ respondió ${res.status}`);
      queue = await res.json();
      online = true; lastError = null; lastContact = new Date().toISOString();
    } catch (err) {
      online = false; lastError = err.message;
    }
  }

  /** Escaneos que todavía se pueden completar: los que conservan sus fotos. */
  async function conFotos() {
    const ids = [];
    for (const n of await readdir(folder).catch(() => [])) {
      const fotos = (await readdir(join(folder, n, 'fotos')).catch(() => [])).filter((f) => /^foto-\d+\./.test(f)).length;
      if (fotos >= 12 && Number.parseInt(n, 10) > 0) ids.push(Number.parseInt(n, 10));
    }
    return ids.sort((a, b) => b - a);
  }
  /** Baja las fotos mientras el móvil las envía o mientras se calcula otro plato. De una en una y sin estorbar. */
  let bajando = false;
  async function adelantarFotos() {
    if (bajando || !ctx.adelantar || !online) return;
    bajando = true;
    try {
      const lista = [...(queue.uploading || []), ...queue.pending.filter((s) => s.id !== current)].filter((s) => !jobs.has(s.id) && s.engine !== 'local' && s.frames > 0);
      for (const s of lista.slice(0, 3)) await ctx.adelantar(s);
      const vivos = new Set([...lista.map((s) => s.id), ...jobs.keys(), current, ...wanted]);
      for (const n of await readdir(base)) if (n.startsWith('adelanto-') && !vivos.has(Number(n.slice(9)))) await rm(join(base, n), { recursive: true, force: true });
    } catch { /* se bajan al empezar, como siempre */ } finally { bajando = false; }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function processJob(id) {
    current = id; // se marca enseguida: el bucle no lanza otro mientras tanto
    try {
      let job = jobs.get(id);
      let scan = job?.scan;
      if (!job || job.state !== 'error') {
        scan = await ctx.claim(id);
        if (!scan) { lastError = `La petición #${id} ya no está en la cola (se canceló o la procesó otro).`; return; }
        job = { scan, state: 'procesando', step: 'Empezando', pct: 0, log: [], result: null, error: null };
        jobs.set(id, job);
      }
      Object.assign(job, { state: 'procesando', step: 'Empezando', stage:0, tool:null, pct: 0, startedAt: new Date().toISOString(), error: null });
      await mkdir(jobDir(id), { recursive: true });
      await save(job);
      const t0 = Date.now();
      try {
        const out = await measured(job,()=>ctx.buildResult(scan, join(jobDir(id), 'proceso')));
        await finishBuild(job, out, t0);
      } catch (err) {
        log(`❌ ${err.message}`);
        Object.assign(job, { state: 'error', error: err.message.split('\n')[0], seconds: Math.round((Date.now() - t0) / 1000) });
        await save(job);
        // En automático el restaurante debe enterarse ya, no cuando alguien abra esta ventana. Las fotos quedan en el historial.
        // Si lo que falla son las fotos no hay nada que revisar aquí: se avisa aunque la entrega sea a mano.
        if (settings.auto && (err.captura || (settings.autoPublish && job.scan.mat && deCaptura(err.message)))) await drop(id, 'fallido', job.scan.mat || job.scan.base ? true : false).catch(() => {});
      }
    } catch (err) {
      lastError = err.message;
    } finally {
      current = null;
      refreshQueue();
    }
  }

  async function finishBuild(job, out, t0) {
    const quality=out.quality ?? await controlCalidad(out.glb,job.scan,out.engineUsed||job.scan.engine);
    await writeFile(glbFile(job.scan.id), out.glb);
    job.result = {
      sizeMB: +(out.glb.length / 1048576).toFixed(2), bestFrame: out.bestFrame, engineUsed: out.engineUsed || job.scan.engine,
      note: out.note || null, quality, usage:out.usage,
      likeness: out.likeness, measured: out.measured === true, plate: out.plate, size: out.size, matErrorMm: out.matErrorMm,
    };
    Object.assign(job, { state: 'revision', step: 'Listo para revisar', pct: 1, seconds: Math.round((Date.now() - t0) / 1000), keptAt: Date.now() });
    log(`👀 «${job.scan.dishName}» listo para revisar (${job.result.sizeMB} MB, ${Math.round(job.seconds / 60)} min)`);
    await save(job);
    // Sin nadie delante: lo que se parece a las fotos se entrega; lo que no, se devuelve con el motivo.
    if (settings.autoPublish && canPublish(out.usage, job.scan.review)) await publishJob(job.scan.id,true);
    else if (settings.autoPublish && settings.auto && job.scan.mat && Number.isInteger(out.likeness) && out.likeness < 60) {
      job.error = `El 3D no salió fiel al plato (parecido ${out.likeness}/100). Repite el escaneo con más luz, sin reflejos y despacio.`;
      await drop(job.scan.id, 'fallido');
    }
  }

  // Copia de los últimos trabajos (fotos y modelo) para poder revisarlos o mejorar el proceso.
  // Guardar las fotos de los trabajos permite rehacerlos cuando el motor mejore, sin volver a cocinar el plato.
  const HISTORY = Math.max(8, Number(process.env.HISTORIAL) || 60);
  async function keepCopy(job, result) {
    try {
      const slug = job.scan.dishName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'plato';
      const dest = join(folder, `${job.scan.id}-${slug}`);
      await rm(dest, { recursive: true, force: true });
      await mkdir(dest, { recursive: true });
      const fotos = join(jobDir(job.scan.id), 'proceso', 'fotos');
      if (existsSync(fotos)) await rename(fotos, join(dest, 'fotos')).catch(() => {});
      if (existsSync(glbFile(job.scan.id))) await rename(glbFile(job.scan.id), join(dest, 'modelo.glb')).catch(() => {});
      const { log: lines = [], ...meta } = job;
      await writeFile(join(dest, 'estado.json'), JSON.stringify({ ...meta, resultado: result, fecha: new Date().toISOString() }, null, 2));
      await writeFile(join(dest, 'registro.txt'), lines.join('\n'));
      const all = (await readdir(folder)).map((n) => ({ n, id: Number(n.split('-')[0]) || 0 })).sort((x, y) => y.id - x.id);
      for (const old of all.slice(HISTORY)) await rm(join(folder, old.n), { recursive: true, force: true });
    } catch (err) {
      log(`⚠ no se pudo guardar la copia del trabajo: ${err.message}`);
    }
  }

  async function publishJob(id,automatic=false) {
    const job = jobs.get(id);
    if (!job || job.state !== 'revision') throw new Error('Ese trabajo no está listo para publicar');
    job.state = 'publicando';
    try {
      const glb = await readFile(glbFile(id));
      await ctx.publish(job.scan, { glb, bestFrame: job.result.bestFrame, engineUsed: job.result.engineUsed, usage:job.result.usage, automatic,
        measured: job.result.measured, plate: job.result.plate });
      remember(job);
      await keepCopy(job, 'publicado');
      jobs.delete(id);
      await rm(jobDir(id), { recursive: true, force: true });
    } catch (err) {
      job.state = 'revision';
      throw err;
    } finally {
      refreshQueue();
    }
  }

  async function retryWithAi(id) {
    const job = jobs.get(id);
    if (!job || !['revision', 'error'].includes(job.state)) throw new Error('Ese trabajo no se puede repetir ahora');
    if (job.scan.bottle)throw new Error('La botella requiere fotogrametría.');
    if (current) throw new Error('Espera a que termine el trabajo en proceso');
    current = id;
    Object.assign(job, { state: 'procesando', step: 'Repitiendo con IA', startedAt:new Date().toISOString(), tool:'TripoSR',stage:2,pct:.19, error: null });
    const t0 = Date.now();
    try {
      await finishBuild(job, await measured(job,()=>ctx.aiFromJob(join(jobDir(id), 'proceso'))), t0);
    } catch (err) {
      Object.assign(job, { state: 'error', error: err.message.split('\n')[0] });
      await save(job);
    } finally {
      current = null;
    }
  }

  async function drop(id, how, capture = false) {
    const job = jobs.get(id);
    if (!job || job.state === 'procesando' || job.state === 'publicando') throw new Error('Ese trabajo está ocupado');
    if (how === 'liberar') {
      const r = await api(`/api/worker/scans/${id}/release`, { method: 'POST' });
      if (!r.ok && r.status !== 409) throw new Error(`Gastro IQ respondió ${r.status}`);
      log(`↩ «${job.scan.dishName}» vuelve a la cola`);
    } else {
      await ctx.failRemote(job.scan, how === 'descartar' ? '' : job.error || 'No se pudo crear el 3D', { discarded: how === 'descartar', capture });
      log(how === 'descartar' ? `🗑 «${job.scan.dishName}» descartado: el panel pedirá escanearlo de nuevo` : `✗ «${job.scan.dishName}» marcado como fallido`);
      await keepCopy(job, how === 'descartar' ? 'descartado' : 'fallido');
    }
    jobs.delete(id);
    await rm(jobDir(id), { recursive: true, force: true });
    refreshQueue();
  }

  if (process.send) process.once('disconnect',()=>{ if(!current) process.exit(0); });
  let updateStatus=settings.updates?'Pendiente de comprobar':'Actualización automática desactivada';
  let pendingVersion=null, restarting=false, actions=0;
  const idle=()=> !current && !wanted.length && !actions && !copias.copiando && ![...jobs.values()].some(j=>['procesando','publicando'].includes(j.state));
  const notify=msg=>{ if(process.connected)process.send(msg,()=>{}); };
  process.on('message',msg=>{
    if(msg.status)updateStatus=msg.status;
    if(msg.pending && settings.updates)pendingVersion=msg.pending;
    if(msg.restart && msg.restart===pendingVersion && settings.updates && idle()){
      restarting=true;
      server.close(()=>process.exit(75));
      server.closeIdleConnections();
    }
  });
  // ---------- Bucle de fondo ----------
  let lastBeat = 0, viewed = Date.now(), quiet = 0;
  async function loop() {
    for (;;) {
      try {
        if (restarting) return;
        if (pendingVersion && settings.updates && idle()) {
          notify({idle:pendingVersion});
        } else if (!ctx.problem() && !current && !wanted.length && Date.now() - viewed > 60_000 && !(ctx.enHorario?.() ?? true) && Date.now() - quiet < 30 * 60_000) {
          // Fuera de horario y sin nadie mirando la ventana: una consulta cada media hora.
        } else if (!ctx.problem()) {
          quiet = Date.now();
          if (Date.now() - lastBeat > 60_000) { await ctx.heartbeat(settings.auto && settings.autoPublish, await conFotos()); lastBeat = Date.now(); }
          await refreshQueue();
          adelantarFotos(); // en segundo plano
          if (online && !current && !wanted.length && !(settings.auto && queue.pending.length) && tocaCopia()) hacerCopia(); // en segundo plano
          // Mantener reservados los que esperan revisión
          for (const job of jobs.values()) {
            if (job.state !== 'procesando' && Date.now() - (job.keptAt || 0) > KEEP_EVERY) {
              const r = await api(`/api/worker/scans/${job.scan.id}/keep`, { method: 'POST' }).catch(() => null);
              if (r?.status === 409) { job.state = 'caducado'; job.error = 'Gastro IQ ya no lo tiene reservado para este ordenador (se canceló o pasó a la cola). Descártalo aquí.'; }
              job.keptAt = Date.now();
            }
          }
          if (!current && !restarting) {
            const ownIds = new Set(jobs.keys());
            let next = wanted.shift();
            if (!next && settings.auto) next = queue.pending.find((s) => !ownIds.has(s.id))?.id;
            if (next) processJob(next); // en segundo plano: la cola y la ventana siguen al día
          }
        }
      } catch (err) {
        lastError = err.message;
      }
      await sleep(current ? 1000 : Date.now() - viewed < 60_000 || wanted.length || queue.uploading?.length ? 4000 : 20_000);
    }
  }

  // ---------- HTTP ----------
  const allowedHosts = new Set([`127.0.0.1:${ctx.port}`, `localhost:${ctx.port}`]);
  const send = (res, code, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const readJson = (req) => new Promise((ok) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 10_000) req.destroy(); });
    req.on('end', () => { try { ok(JSON.parse(data || '{}')); } catch { ok({}); } });
  });

  const state = () => ({
    version: ctx.version, machine: hostname(), server: cfg.url, online, lastContact, lastError,
    problem: ctx.problem(), engines: ctx.engineLabel(), canReal: ctx.engines.includes('real'), canIa: ctx.engines.includes('ia'),
    settings, current, wanted, updateStatus, hardware, copias,
    queue:{...queue,recent:queue.recent.map(row=>({...row,quality:history.find(h=>h.id===Number(row.id))?.quality}))},
    jobs: [...jobs.values()].map(({ log: l, ...j }) => ({ ...j, logLines:l?.length||0,
      timing:j.state==='procesando'?estimacion(j,history):null,
      rating:j.result?puntuar(j.result.quality,j.scan,j.result.engineUsed,j.result.sizeMB):null })),
  });

  const server = http.createServer(async (req, res) => {
    try {
      if (!allowedHosts.has(req.headers.host)) return send(res, 421, { error: 'host' });
      const url = new URL(req.url, `http://${req.headers.host}`);
      const path = url.pathname;
      if (req.method === 'GET') {
        if(path==='/api/consumo'){
          const upstream=await api('/api/worker/usage');
          if(!upstream.ok)return send(res,upstream.status,{error:'No se pudo consultar el consumo.'});
          return send(res,200,await upstream.json());
        }
        if (path === '/api/estado') { viewed = Date.now(); return send(res, 200, state()); }
        let m = /^\/api\/trabajos\/(\d+)\/registro$/.exec(path);
        if (m) return send(res, 200, { lines: jobs.get(Number(m[1]))?.log || [] });
        m = /^\/api\/trabajos\/(\d+)\/modelo\.glb$/.exec(path);
        if (m && existsSync(glbFile(Number(m[1])))) {
          res.writeHead(200, { 'Content-Type': TYPES['.glb'], 'Content-Length': statSync(glbFile(Number(m[1]))).size, 'Cache-Control': 'no-store' });
          return createReadStream(glbFile(Number(m[1]))).pipe(res);
        }
        const file = path === '/' ? 'index.html' : path.slice(1);
        if (PUBLIC_FILES.has(file)) return send(res, 200, await readFile(join(here, file)), TYPES[extname(file)] || 'application/octet-stream');
        return send(res, 404, { error: 'no existe' });
      }
      if (req.method !== 'POST' || req.headers['x-gastro-app'] !== '1') return send(res, 403, { error: 'no permitido' });
      if(restarting)return send(res,503,{error:'Actualizando el motor'});
      actions++;
      res.once('close',()=>{actions--;});
      const body = await readJson(req);
      if(path==='/api/actualizar'){
        notify({check:true});
        return send(res,200,{ok:true});
      }
      if (path === '/api/copiar') { hacerCopia(); return send(res, 200, { ok: true }); }
      if (path === '/api/procesar') {
        const id = Number(body.id);
        if (!Number.isInteger(id) || id <= 0) return send(res, 400, { error: 'Petición no válida' });
        if (!wanted.includes(id) && current !== id) wanted.push(id);
        return send(res, 200, { ok: true });
      }
      if (path === '/api/procesar-todo') {
        for (const s of queue.pending) if (!wanted.includes(s.id) && !jobs.has(s.id)) wanted.push(s.id);
        return send(res, 200, { ok: true });
      }
      if (path === '/api/quitar') {
        const i = wanted.indexOf(Number(body.id));
        if (i >= 0) wanted.splice(i, 1);
        return send(res, 200, { ok: true });
      }
      if (path === '/api/ajustes') {
        if (typeof body.updates === 'boolean') {
          settings.updates=body.updates;
          if(!settings.updates)pendingVersion=null;
          notify({toggle:settings.updates});
        }
        if (typeof body.copias === 'boolean') settings.copias = body.copias;
        if (typeof body.auto === 'boolean') { settings.auto = body.auto; lastBeat = 0; }
        if (typeof body.autoPublish === 'boolean') { settings.autoPublish = body.autoPublish; lastBeat = 0; }
        await writeFile(settingsFile, JSON.stringify(settings));
        return send(res, 200, settings);
      }
      if (path === '/api/apagar') {
        send(res, 200, { ok: true });
        log('Motor apagado desde la app.');
        setTimeout(() => process.exit(0), 300);
        return;
      }
      const m = /^\/api\/trabajos\/(\d+)\/(publicar|repetir-ia|descartar|liberar|fallido|reintentar)$/.exec(path);
      if (m) {
        const id = Number(m[1]);
        const action = m[2];
        if (action === 'publicar') await publishJob(id);
        else if (action === 'repetir-ia') { retryWithAi(id); }
        else if (action === 'reintentar') { if (!wanted.includes(id)) wanted.unshift(id); }
        else await drop(id, action);
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'no existe' });
    } catch (err) {
      return send(res, 500, { error: err.message });
    }
  });

  const open = () => {
    if (!ctx.openWindow) return;
    const url = `http://127.0.0.1:${ctx.port}/`;
    const child = process.platform === 'win32'
      ? spawn('cmd', ['/c', 'start', '', 'msedge', `--app=${url}`, '--window-size=1280,880'], { detached: true, stdio: 'ignore', windowsHide: true })
      : spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  };

  await new Promise((ok, ko) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        // Ya está abierta: solo se muestra la ventana.
        open();
        console.log('La app ya estaba en marcha: se abre su ventana.');
        setTimeout(() => process.exit(0), 500);
        return;
      }
      ko(err);
    });
    server.listen(ctx.port, '127.0.0.1', ok);
  });
  log(`App del motor 3D en http://127.0.0.1:${ctx.port}/`);
  server.once('close',stop);
  notify({ready:ctx.version,enabled:settings.updates});
  loop();
  open();
}
