// Lanzador estable. Las actualizaciones nunca reemplazan este archivo ni el instalador.
import {fork} from 'node:child_process';
import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {check,install,recover,version} from './actualizaciones.mjs';
const root=dirname(fileURLToPath(import.meta.url));
const args=process.argv.slice(2);
const app=args.includes('--app');
const lock=join(root,'.gastro-supervisor');
function ownLock(){
  try { writeFileSync(lock,String(process.pid),{flag:'wx'}); }
  catch(e){
    if(e.code!=='EEXIST')throw e;
    const pid=Number(readFileSync(lock));
    if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Revisa el bloqueo del motor');
    try{ process.kill(pid,0); return false; }
    catch(err){ if(err.code!=='ESRCH')throw err; }
    unlinkSync(lock);
    writeFileSync(lock,String(process.pid),{flag:'wx'});
  }
  process.on('exit',()=>{try{unlinkSync(lock);}catch{}});
  return true;
}
if(!app){
  await import('./motor.mjs');
}else if(!ownLock()){
  console.log('El motor ya está abierto.');
  if(process.platform==='win32' && !args.includes('--sin-ventana')){
    const {spawn}=await import('node:child_process');
    const port=Number(process.env.APP_PUERTO)||4545;
    spawn('cmd',['/c','start','','msedge','--app=http://127.0.0.1:'+port+'/'],{detached:true,stdio:'ignore',windowsHide:true}).unref();
  }
}else{
  const blocked=recover(root);
  let previous;
  try { previous=readFileSync(join(root,'.gastro-fallida'),'utf8'); } catch {}
  run(null,blocked||previous);
}

function run(confirm,failed,background=false){
  if(failed)writeFileSync(join(root,'.gastro-fallida'),failed);
  const entry=join(root,'motor.mjs');
  const current=version(readFileSync(entry));
  const child=fork(entry,background?[...args,'--sin-ventana']:args,{windowsHide:true});
  let pending=null,checking=false,ready=false,enabled=false,changing=false;
  const send=message=>{if(child.connected) child.send(message,()=>{});};
  const status=text=>send({status:text});
  async function search(){
    if(!ready||checking||!enabled||changing||pending)return;
    checking=true;
    status('Consultando GitHub…');
    try{
      pending=await check(current);
      if(!enabled){ pending=null;return; }
      if(pending && pending.version===failed){pending=null;status('Versión anterior restaurada. Se omitirá '+failed);return;}
      if(pending){
        status('Versión '+pending.version+' lista. Esperando a que el motor esté libre.');
        send({pending:pending.version});
      }else status('Al día · '+current);
    }catch(err){
      console.warn('Actualización:',err.message);
      if(enabled)status('No se pudo verificar GitHub. Se reintentará más tarde.');
    }finally{checking=false;}
  }
  const timer=setInterval(search,6*3600000);
  const timeout=confirm?setTimeout(()=>{if(!ready)child.kill();},45000):null;
  child.on('message',msg=>{
    if(msg.ready===current && !ready){
      clearTimeout(timeout);
      if(confirm){
        confirm();
        try{unlinkSync(join(root,'.gastro-fallida'));}catch{}
      }
      ready=true;
      enabled=msg.enabled===true;
      if(failed)status('Restaurada la versión '+current+' tras un fallo de '+failed);
      if(enabled)search();
    }
    if(msg.toggle!==undefined){
      enabled=msg.toggle===true;
      if(!enabled){ pending=null; status('Actualización automática desactivada'); }
      else search();
    }
    if(msg.check)search();
    if(msg.idle && enabled && pending && !checking && pending.version===msg.idle && pending.version!==failed){
      changing=true;
      send({restart:pending.version});
    }
  });
  child.on('exit',code=>{
    clearInterval(timer);clearTimeout(timeout);
    if(!ready && confirm){run(null,recover(root),true);return;}
    if(code!==75||!changing||!pending){process.exitCode=code??1;return;}
    let commit;
    try{commit=install(root,pending);}
    catch(err){console.error(err.message);recover(root);run(null,pending.version,true);return;}
    run(commit,null,true);
  });
}
