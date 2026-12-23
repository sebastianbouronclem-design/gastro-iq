import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {elegir,seleccionar,prepararFotos,generarIA,medir} from './seleccion-fotos.mjs';

const frames=n=>Array.from({length:n},(_,index)=>({index,score:index%4===2?10:1,data:Buffer.alloc(10)}));
test('selección temporal y límite de descartes',()=>{
  const {ai,real}=elegir(frames(48));
  assert.deepEqual(ai.map(f=>f.index),Array.from({length:12},(_,i)=>4*i+2));
  assert.equal(real.length,36);
  assert.equal(elegir(frames(20)).real.length,20);
  assert.equal(elegir(frames(1)).ai.length,1);
});
test('sin imágenes válidas',()=>assert.throws(()=>elegir([]),/Sin fotos/));
test('índice desconocido',async()=>{
  await assert.rejects(generarIA(elegir(frames(3)),'.',async()=>({bestFrame:8})),/Índice/);
});
test('nitidez, exposición, archivos auxiliares, originales e índice para la carta',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'gastro-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const image=()=>sharp(Buffer.from(Array.from({length:320*320},(_,i)=>
    (Math.floor(i/3200)+Math.floor(i%320/10))%2?175:55)),{raw:{width:320,height:320,channels:1}});
  await writeFile(join(dir,'00.jpg'),'dañada');
  await writeFile(join(dir,'02.xmp'),'metadata');
  await sharp({create:{width:320,height:320,channels:3,background:'black'}}).jpeg().toFile(join(dir,'01.jpg'));
  await image().jpeg().toFile(join(dir,'02.jpg'));
  await image().blur(2).jpeg().toFile(join(dir,'03.jpg'));
  const sel=await seleccionar(dir);
  assert.deepEqual(sel.real.map(f=>f.index),[2,3]);
  assert.ok((await medir(sel.real[0].path)).score>(await medir(sel.real[1].path)).score);
  const target=await prepararFotos(sel,dir);
  assert.deepEqual((await readdir(target)).sort(),['02.jpg','03.jpg']);
  assert.ok((await readdir(dir)).includes('00.jpg'));
  assert.equal((await generarIA(sel,dir,async()=>({bestFrame:1}))).bestFrame,3);
});
test('trabajo histórico con huecos en la numeración del servidor',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'gastro-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await sharp({create:{width:160,height:160,channels:3,background:'white'}})
    .composite([{input:{create:{width:80,height:80,channels:3,background:'brown'}}}])
    .png().toFile(join(dir,'foto-008.png'));
  const sel=await seleccionar(dir);
  assert.equal(sel.ai[0].index,7);
});
test('conserva una vista lateral diferente aunque tenga bajo contraste',()=>{
  const tomas=frames(48);
  tomas[15].data=Buffer.alloc(10,55);
  tomas[15].score=.01;
  assert.ok(elegir(tomas).real.includes(tomas[15]));
});

test('preparación concurrente mantiene el orden del vídeo y los índices',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'gastro-order-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const n of [4,7,2,6,1,5,3]){
    const width=n===1?1850:140;
    await sharp({create:{width,height:160,channels:3,background:'gray'}})
      .composite([{input:{create:{width:Math.floor(width/2),height:80,channels:3,background:'black'}}}])
      .jpeg().toFile(join(dir,'foto-00'+n+'.jpg'));
  }
  const sel=await seleccionar(dir);
  assert.deepEqual(sel.real.map(x=>x.index),[0,1,2,3,4,5,6]);
  const target=await prepararFotos(sel,dir);
  assert.equal((await readdir(target)).length,7);
});
