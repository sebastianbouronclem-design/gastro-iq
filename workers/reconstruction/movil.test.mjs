import test from 'node:test';
import assert from 'node:assert/strict';
import {Document,NodeIO,getBounds} from '@gltf-transform/core';
import {ALL_EXTENSIONS} from '@gltf-transform/extensions';
import {optimizar,medidas} from './movil.mjs';

const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
async function muestra() {
  const doc=new Document(), buffer=doc.createBuffer();
  const pos=doc.createAccessor().setBuffer(buffer).setType('VEC3')
    .setArray(new Float32Array([-.13,0,-.12,.13,0,-.12,0,0,.12,0,.045,0]));
  const idx=doc.createAccessor().setBuffer(buffer).setType('SCALAR')
    .setArray(new Uint16Array([0,1,2,0,3,1,1,3,2,2,3,0]));
  const prim=doc.createPrimitive().setAttribute('POSITION',pos).setIndices(idx).setMaterial(doc.createMaterial());
  doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  return io.writeBinary(doc);
}
test('conserva dimensiones, base y compatibilidad del GLB',async()=>{
  const bytes=await optimizar(await muestra(),{unlit:true});
  const root=(await io.readBinary(bytes)).getRoot();
  const b=getBounds(root.listScenes()[0]);
  assert.deepEqual(medidas(b).map(n=>Math.round(n*1000)),[260,45,240]);
  assert.equal(b.min[1],0);
  assert.equal(root.listExtensionsRequired().length,0);
});
test('impide publicar si se agota el presupuesto de bytes',async()=>{
  await assert.rejects(optimizar(await muestra(),{limite:10}),/límite/);
});
test('rechaza mallas vacías, planas o no finitas',()=>{
  for (const y of [0,NaN,Infinity]) assert.throws(()=>medidas({min:[0,0,0],max:[1,y,1]}));
});
