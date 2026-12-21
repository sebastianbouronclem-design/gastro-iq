import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {join,dirname} from 'node:path';
import {readFileSync as read, writeFileSync as write, existsSync, lstatSync, mkdtempSync, mkdirSync, renameSync, unlinkSync} from 'node:fs';

// La raíz de confianza es la rama motor-estable del repositorio oficial, vía HTTPS.
// Nunca se acepta una URL, comando o ruta suministrada por el servidor de la carta.
const base='https://raw.githubusercontent.com/sebastianbouronclem-design/gastro-iq/motor-estable/workers/reconstruction/';
export const paths=['motor.mjs','historial-botella.mjs','revisar-botella.bat','ia/botella.py','ia/limpiar_escena.py','ia/perfil.py','ia/calidad_3d.py','ia/reparar_plato.py','movil.mjs','seleccion-fotos.mjs','app/app.js','app/index.html','app/servidor.mjs'];
const digest=b=>createHash('sha256').update(b).digest('hex');
const valid=v=>typeof v==='string' && /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(v);
const number=v=>v.split('.').reduce((n,x)=>n*100000+Number(x),0);
export const version=b=>b.toString().match(/^const VERSION = '([^']+)';/m)?.[1];
export function manifest(root) {
  const v=version(read(join(root,'motor.mjs')));
  if(!valid(v)) throw Error('Versión inválida');
  return {format:1,version:v,files:Object.fromEntries(paths.map(p=>[p,digest(read(join(root,p)))]))};
}
async function download(path) {
  const r=await fetch(base+path,{redirect:'error',signal:AbortSignal.timeout(15000),cache:'no-store'});
  if(!r.ok) throw Error('GitHub HTTP '+r.status);
  const chunks=[];
  let size=0;
  for await(const chunk of r.body){
    size+=chunk.length;
    if(size>1024*1024)throw Error('Archivo demasiado grande');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export async function check(current,get=download) {
  const m=JSON.parse((await get('estable.json')).toString());
  if(m.format!==1 || !valid(m.version) || !valid(current))throw Error('Versión incompatible');
  if(number(m.version)<=number(current))return null;
  if(Object.keys(m.files).length!==paths.length || paths.some(p=>!/^[a-f0-9]{64}$/.test(m.files[p])))throw Error('Paquete incompatible');
  const data=new Map();
  for(const p of paths){
    const b=await get(p);
    if(digest(b)!==m.files[p])throw Error('Archivo no verificado: '+p);
    if(p==='motor.mjs' && version(b)!==m.version)throw Error('Versión incoherente');
    if(p.endsWith('.mjs')||p.endsWith('.js'))execFileSync(process.execPath,['--input-type=module','--check'],{input:b,windowsHide:true,stdio:['pipe','ignore','pipe']});
    data.set(p,b);
  }
  return {version:m.version,data};
}
const marker='.gastro-pendiente.json';
function safe(root){
  for(const p of ['app','ia',...paths]){
    const f=lstatSync(join(root,p));
    if(f.isSymbolicLink() || (paths.includes(p) && !f.isFile()))throw Error('Ruta no válida: '+p);
  }
}
function replace(root,p,bytes){
  const dest=join(root,p),temp=dest+'.gastro-tmp';
  if(existsSync(temp))unlinkSync(temp);
  write(temp,bytes,{flag:'wx'});
  renameSync(temp,dest);
}
export function recover(root){
  const file=join(root,marker);
  if(!existsSync(file))return false;
  safe(root);
  const {backup,failed}=JSON.parse(read(file));
  if(!/^respaldo-auto-[a-zA-Z0-9]{6}$/.test(backup)||!valid(failed))throw Error('Respaldo inválido');
  const old=join(root,backup);
  safe(old);
  for(const p of paths)replace(root,p,read(join(old,p)));
  unlinkSync(file);
  return failed;
}
export function install(root,release){
  safe(root);
  const dir=mkdtempSync(join(root,'respaldo-auto-'));
  for(const p of paths){
    mkdirSync(dirname(join(dir,p)),{recursive:true});
    write(join(dir,p),read(join(root,p)));
  }
  const file=join(root,marker);
  const backup=dir.slice(join(root,'respaldo-auto-').length);
  write(file,JSON.stringify({backup:'respaldo-auto-'+backup,failed:release.version}),{flag:'wx'});
  try{
    for(const p of paths)replace(root,p,release.data.get(p));
    if(version(read(join(root,'motor.mjs')))!==release.version)throw Error('Versión incorrecta');
  }catch(err){ recover(root); throw err; }
  return ()=>unlinkSync(file);
}
