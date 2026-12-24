import { test } from 'node:test';
import assert from 'node:assert/strict';
import { medirVideo, Selector } from '../public/panel/video-selection.mjs';

function image(fn) {
  const rgba = new Uint8ClampedArray(160*160*4);
  for (let i=0;i<160*160;i++) rgba.fill(fn(i%160,Math.floor(i/160)), i*4, i*4+3);
  return medirVideo(rgba,160);
}
const view = image((x,y) => ((x>>3)+(y>>3))%2 ? 185 : 70);

test('rechaza negro, blanco y una imagen plana',()=>{
  for (const n of [0,255,140]) assert.equal(image(()=>n),null);
  assert.ok(view.score > 2);
});

test('compara candidatos y conserva el mejor antes de cambiar de sector',()=>{
  const s=new Selector();
  assert.equal(s.evaluar(view,1,100),'guardar');
  assert.equal(s.evaluar({...view,score:view.score*1.2},1,180),'guardar');
  assert.equal(s.evaluar(view,1,225),'esperar');
  assert.equal(s.cerrar(230,1),null);
  const win=s.cerrar(260,2);
  assert.equal(win.sector,1);
  assert.equal(win.score,view.score*1.2);
  s.confirmar(win);
  assert.equal(s.evaluar(view,2,300),'repetido');
  s.reset();
  assert.equal(s.evaluar(view,2,400),'guardar');
});

test('una vista fugaz o borrosa no completa un sector',()=>{
  const s=new Selector();
  s.evaluar(view,5,0);
  assert.equal(s.evaluar({...view,score:1},5,50),'calidad');
  assert.equal(s.cerrar(150,6),null);
  assert.equal(s.best,null);
});

test('sin brújula selecciona por tiempo y rechaza duplicados incluso con cambios de luz',()=>{
  const s=new Selector();
  s.evaluar(view,null,0);
  s.evaluar(view,null,500);
  assert.equal(s.cerrar(780,null),null);
  s.confirmar(s.cerrar(880,null));
  const brighter=image((x,y)=>((x>>3)+(y>>3))%2 ? 205 : 90);
  assert.equal(s.evaluar(brighter,null,920),'repetido');
});

test('72 fotogramas por tandas llegan ordenados a la cola de fotogrametría', async () => {
  const { createApp } = await import('../server.mjs');
  const { closeDb, q } = await import('../lib/db.mjs');
  const { createWorkerToken, heartbeat, startCapture, addCaptureFrames, finishCapture } = await import('../lib/worker.mjs');
  const { default: sharp } = await import('sharp');
  await createApp({ DATABASE_URL:'pglite:memory', ADMIN_PASSWORD:'test', SESSION_SECRET:'test' });
  try {
    await createWorkerToken();
    await heartbeat({engines:['real','ia']});
    const [dish]=await q('SELECT id FROM dishes LIMIT 1');
    const capture=await startCapture(dish.id);
    for (let i=0;i<72;i+=8) {
      const batch=[];
      for(let j=i;j<Math.min(i+8,72);j++) {
        const buffer=await sharp({create:{width:64,height:64,channels:3,background:{r:j*3,g:50,b:70}}}).jpeg().toBuffer();
        batch.push({buffer});
      }
      await addCaptureFrames(capture.id,batch,i);
      if(!i){
        assert.equal((await addCaptureFrames(capture.id,batch,0)).frames,8);
        await assert.rejects(addCaptureFrames(capture.id,batch.slice(4),0),/Conflicto/);
        await assert.rejects(finishCapture(capture.id,{expected:72}),/incompleta/);
      }
    }
    await assert.rejects(addCaptureFrames(capture.id,[{buffer:Buffer.from('x')}]),/Máximo/);
    const result=await finishCapture(capture.id,{widthCm:26,expected:72});
    assert.equal((await finishCapture(capture.id,{expected:72})).frames,72);
    assert.equal(result.engine,'real');
    assert.equal(result.frames,72);
    assert.equal(result.status,'en_cola');
    const frames=await q('SELECT idx,bytes FROM scan_frames WHERE scan_id=$1 ORDER BY idx',[capture.id]);
    assert.equal(frames.length,72);
    for (const [i,row] of frames.entries()) {
      assert.equal(row.idx,i);
      const data=await sharp(Buffer.from(row.bytes)).raw().toBuffer();
      assert.ok(Math.abs(data[0]-i*3)<5);
    }
  } finally { await closeDb(); }
});

test('botella exige medidas y motor compatible y entrega altura y diámetro sin heredar el plato', async () => {
  const {createApp} = await import('../server.mjs');
  const {closeDb,q} = await import('../lib/db.mjs');
  const w = await import('../lib/worker.mjs');
  const {default:sharp} = await import('sharp');
  await createApp({DATABASE_URL:'pglite:memory', ADMIN_PASSWORD:'test', SESSION_SECRET:'test'});
  try {
    await w.createWorkerToken();
    const [dish]=await q('SELECT id FROM dishes LIMIT 1');
    const {id}=await w.startCapture(dish.id);
    const buffer=await sharp({create:{width:40,height:40,channels:3,background:'orange'}}).jpeg().toBuffer();
    await w.addCaptureFrames(id,Array(20).fill({buffer}));
    const dims={bottle:true,widthCm:7,heightCm:21};
    await assert.rejects(w.finishCapture(id,{bottle:true}),/diámetro/);
    await w.heartbeat({engines:['real']});
    await assert.rejects(w.finishCapture(id,dims),/Actualiza/);
    await w.heartbeat({engines:['real'],bottle:true});
    await w.finishCapture(id,dims);
    const job=await w.claimScan(['real'],id);
    assert.equal(job.bottle,true);
    assert.equal(job.widthCm,7);
    assert.equal(job.heightCm,21);
    await assert.rejects(w.submitResult(id,{buffer},{engineUsed:'ia'}),/fotogrametría/);
  } finally {await closeDb();}
});

test('negocia el máximo sin perder la resolución original y descarta candidatas repetidas',async()=>{
  const {maximaResolucion,mejorVista}=await import('../public/panel/video-selection.mjs');
  const calls=[];
  const track={getCapabilities:()=>({width:{max:7680},height:{max:4320}}),
    getSettings:()=>calls.length?{width:1280,height:720}:{width:3840,height:2160},
    applyConstraints:async c=>calls.push(c)};
  await maximaResolucion(track);
  assert.deepEqual(calls.map(c=>c.width.ideal),[7680,3840]);
  const other={score:20,signature:new Float32Array(256).fill(10)};
  const best={...other,score:30};
  assert.equal(mejorVista([null,view,other,best],[{...view,score:15}]),best);
  assert.equal(mejorVista([null,other],[best]),undefined);
});

test('la cola y el ZIP conservan 4K, orientación, orden y tamaño de fuentes pequeñas',async()=>{
  const {createApp}=await import('../server.mjs');
  const {closeDb,q}=await import('../lib/db.mjs');
  const w=await import('../lib/worker.mjs');
  const {unzipSync}=await import('fflate');
  const {default:sharp}=await import('sharp');
  await createApp({DATABASE_URL:'pglite:memory', ADMIN_PASSWORD:'test', SESSION_SECRET:'test'});
  try {
    await w.createWorkerToken();
    await w.heartbeat({engines:['real']});
    const [dish]=await q('SELECT id FROM dishes LIMIT 1');
    const {id}=await w.startCapture(dish.id);
    const jpeg=(width,height)=>sharp({create:{width,height,channels:3,background:'salmon'}}).jpeg().toBuffer();
    const small=await jpeg(320,180);
    await w.addCaptureFrames(id,[await jpeg(3840,2160),await jpeg(2160,3840),await jpeg(5120,2880),...Array(17).fill(small)].map(buffer=>({buffer})));
    await w.finishCapture(id,{widthCm:18});
    await w.claimScan(['real'],id);
    const chunks=[];
    for await(const chunk of await w.framesZip(id))chunks.push(chunk);
    const files=unzipSync(Buffer.concat(chunks));
    assert.equal(Object.keys(files).length,20);
    for(const [i,size] of [[1,[3840,2160]],[2,[2160,3840]],[3,[4096,2304]],[20,[320,180]]]){
      const meta=await sharp(files['foto-'+String(i).padStart(3,'0')+'.jpg']).metadata();
      assert.deepEqual([meta.width,meta.height],size);
    }
  }finally{await closeDb();}
});

import {diagnostico,regionGuia,suficiente} from '../public/panel/video-selection.mjs';
test('retículo dentro del vídeo en ambas orientaciones',()=>{
  for(const [w,h] of [[3840,2160],[1080,1920]])for(const [vw,vh] of [[390,844],[844,390]])for(const bottle of [true,false]){
    const [x,y,a,b]=regionGuia(w,h,vw,vh,bottle);
    assert.ok(x>=0&&y>=0&&x+a<=w&&y+b<=h);
    assert.ok(bottle?b>a:a===b);
    assert.equal(x+a/2,w/2);
  }
});
test('contraluz, detalle por altura y sombras',()=>{
  const p=new Uint8ClampedArray(160*160*4);
  assert.equal(diagnostico(p,160,true).alert,'Más luz');
  for(let i=0;i<160*160;i++)p.fill(i<160*54?115:i%2?65:165,i*4,i*4+4);
  assert.equal(diagnostico(p,160,true).alert,'Revisa · Tapón');
  assert.equal(diagnostico(p,160,false).alert,'');
  p.fill(255,0,160*45*4);
  assert.equal(diagnostico(p,160,true).alert,'Evita reflejos');
});
test('la vía rápida exige una vista distinta, nítida y sin alertas',()=>{
  const h=Array(5).fill({score:12,signature:[1]});
  const f=[{score:10,signature:[8]},{score:14,signature:[11]}];
  assert.ok(suficiente(f,h));
  assert.ok(!suficiente(f,h.slice(1)));
  assert.ok(!suficiente(f,[...h,f[1]]));
  f[1].alert='Evita reflejos';
  assert.ok(!suficiente(f,h));
});
import {rumbo} from '../public/panel/video-selection.mjs';
test('ruta más corta, cruce por cero y ausencia de brújula',()=>{
  assert.deepEqual(rumbo([1,1,1,0],0),{destino:3,grados:90,sentido:'antihorario'});
  assert.equal(rumbo([0,1,1,1],3).destino,0);
  assert.equal(rumbo([1,1],0),null);
  assert.equal(rumbo([1,0],null),null);
  assert.equal(rumbo([1,0],1),null);
});

test('alturas, cobertura y encuadre según tipo de captura',async()=>{
  const {planCaptura}=await import('../public/panel/angles.mjs');
  const {encuadrePlato}=await import('../public/panel/video-selection.mjs');
  assert.deepEqual(planCaptura(),{target:72,sectors:24,tilts:[[10,25],[40,55],[70,80]]});
  assert.deepEqual(planCaptura(true),{target:72,sectors:24,tilts:[[36,55],[56,74],[75,90]]});
  for(const [loop,ratio] of [1.05,1.42,2.8].entries()){
    function sample(width,center=.5){
      const p=new Uint8ClampedArray(160*160*4);
      for(let i=0;i<160*160;i++){
        if(Math.hypot(i%160-160*center,ratio*(Math.floor(i/160)-80))<width*80)p.fill(185,i*4,i*4+3);
      }
      return encuadrePlato(p,160,loop).alert;
    }
    assert.equal(sample(.8),'');
    assert.equal(sample(.94),'Aléjate un poco');
    assert.equal(sample(.65),'Acércate un poco');
    assert.equal(sample(.76,.57),'Centra el plato');
    assert.equal(sample(0),'');
  }
});

test('24 sectores sin repeticiones, cierre angular y visual obligatorio',async()=>{
  const {Orbit,sectorDe}=await import('../public/panel/angles.mjs');
  assert.equal(sectorDe(359),0);
  assert.equal(sectorDe(7),0);
  assert.equal(sectorDe(8),1);
  const o=new Orbit();
  for(let i=0;i<24;i++)if(i!==8)assert.ok(o.add(i,[i,i]));
  assert.equal(o.add(2,[80,80]),false);
  assert.equal(o.closure(0,[0,0]),false);
  o.add(8,[8,8]);
  assert.equal(o.closure(null,[0,0]),false);
  assert.equal(o.closure(349,[0,0]),false);
  assert.equal(o.closure(359,[23,23]),false);
  assert.ok(o.closure(359,[1,1]));
  const fixed=new Orbit();
  for(let i=0;i<24;i++)fixed.add(i,[0,0]);
  assert.equal(fixed.closure(0,[0,0]),false);
});

test('108 capturas locales con el primer envío detenido, borrado solo tras confirmar',async()=>{
  const {uploadQueue}=await import('../public/panel/upload.mjs');
  const memory=new Map(),received=[];
  let release;
  const hold=new Promise(resolve=>{release=resolve;});
  const queue=uploadQueue({put:(i,b)=>memory.set(i,b),get:i=>memory.get(i),remove:i=>memory.delete(i),close(){}},
    async(batch,offset)=>{
      await hold;
      assert.equal(offset,received.length);
      received.push(...batch);
      return {frames:received.length};
    },()=>{});
  for(let i=0;i<108;i++)await queue.add(i);
  assert.equal(memory.size,108);
  release();await queue.finish();await queue.close();
  assert.equal(memory.size,0);
  assert.deepEqual(received,Array.from({length:108},(_,i)=>i));
});

test('reintentos para desconexión y 503, sin bucle en conflictos ni al cancelar',async()=>{
  const {retryUpload}=await import('../public/panel/upload.mjs');
  const controller=new AbortController();
  let n=0;
  const result=await retryUpload(async()=>{
    if(++n===1)throw Error('offline');
    if(n===2)throw Object.assign(Error(),{status:503});
    return true;
  },controller.signal,()=>{},1);
  assert.equal(result,true);
  await assert.rejects(retryUpload(()=>{throw Object.assign(Error('conflicto'),{status:409});},controller.signal,()=>{},1),/conflicto/);
  controller.abort();
  await assert.rejects(retryUpload(()=>true,controller.signal,()=>{}),/abort/i);
});
