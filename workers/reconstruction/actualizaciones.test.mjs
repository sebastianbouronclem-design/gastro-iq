import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {paths,manifest,check,recover,install} from './actualizaciones.mjs';
function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'giq-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  function build(name,v){
    const dir=join(root,name);
    for(const p of paths){
      mkdirSync(dirname(join(dir,p)),{recursive:true});
      writeFileSync(join(dir,p),p==='motor.mjs'?"const VERSION = '"+v+"';":"// "+v);
    }
    writeFileSync(join(dir,'estable.json'),JSON.stringify(manifest(dir)));
    return dir;
  }
  const local=build('local','0.7.1'), remote=build('remote','0.7.2');
  return {local,remote,get:async p=>readFileSync(join(remote,p))};
}
test('solo avanza a una versión superior y verifica cada archivo',async t=>{
  const {get,remote}=fixture(t);
  assert.equal(await check('0.7.2',get),null);
  assert.equal(await check('0.10.0',get),null);
  writeFileSync(join(remote,'app/app.js'),'corrupto');
  await assert.rejects(check('0.7.1',get),/verificado/);
});
test('rechaza rutas adicionales y errores de red antes de instalar',async t=>{
  const {remote,get}=fixture(t);
  const m=manifest(remote);
  m.files['../.env']='0'.repeat(64);
  writeFileSync(join(remote,'estable.json'),JSON.stringify(m));
  await assert.rejects(check('0.7.1',get),/incompatible/);
  await assert.rejects(check('0.7.1',async()=>{throw Error('offline')}),/offline/);
});
test('restaura tras interrupción y conserva configuración al confirmar',async t=>{
  const {local,get}=fixture(t);
  const before=manifest(local);
  writeFileSync(join(local,'.env'),'config');
  const release=await check('0.7.1',get);
  install(local,release);
  assert.equal(recover(local),'0.7.2');
  assert.deepEqual(manifest(local),before);
  install(local,release)();
  assert.equal(recover(local),false);
  assert.equal(manifest(local).version,'0.7.2');
  assert.equal(readFileSync(join(local,'.env'),'utf8'),'config');
});
test('revierte un fallo de escritura a mitad de instalación',async t=>{
  const {local,get}=fixture(t);
  const before=manifest(local);
  const release=await check('0.7.1',get);
  release.data.delete('app/app.js');
  assert.throws(()=>install(local,release));
  assert.deepEqual(before,manifest(local));
  assert.equal(existsSync(join(local,'.gastro-pendiente.json')),false);
});

import {spawn} from 'node:child_process';
import {copyFileSync} from 'node:fs';

for(const broken of [false,true])test(broken?'revierte si el nuevo proceso falla al arrancar':'reinicia y confirma al quedar libre', async t=>{
  const {local,remote}=fixture(t);
  for(const name of ['actualizaciones.mjs','gastro-worker.mjs'])
    copyFileSync(new URL(name,import.meta.url),join(local,name));
  const childCode=`
    process.send({ready:VERSION,enabled:VERSION==='0.7.1'});
    process.on('message',msg=>{
      if(msg.pending)process.send({idle:msg.pending});
      if(msg.restart)process.exit(75);
      if(msg.status?.startsWith('Restaurada'))process.exit(0);
    });
    if(VERSION==='0.7.2')setTimeout(()=>process.exit(0),100);
  `;
  writeFileSync(join(local,'motor.mjs'),"const VERSION = '0.7.1';\n"+childCode);
  writeFileSync(join(remote,'motor.mjs'),"const VERSION = '0.7.2';\n"+(broken?'process.exit(1);':childCode));
  writeFileSync(join(remote,'estable.json'),JSON.stringify(manifest(remote)));
  writeFileSync(join(local,'mock.mjs'),`
    import {readFileSync} from 'node:fs';
    globalThis.fetch=async url=>{
      const name=url.split('/workers/reconstruction/')[1];
      return new Response(readFileSync(new URL('../remote/'+name,import.meta.url)));
    };`);
  const proc=spawn(process.execPath,['--import','./mock.mjs','gastro-worker.mjs','--app'],{cwd:local,timeout:14000});
  let error='';
  proc.stderr.on('data',s=>error+=s);
  const code=await new Promise(resolve=>proc.once('exit',resolve));
  assert.equal(code,0,error);
  assert.equal(manifest(local).version,broken?'0.7.1':'0.7.2');
  assert.equal(existsSync(join(local,'.gastro-pendiente.json')),false);
});
