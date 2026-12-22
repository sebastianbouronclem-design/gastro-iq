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

test('control avisa sobre escala, falta de textura y sustitución por IA',async()=>{
  const {controlCalidad}=await import('./movil.mjs');
  const bytes=await muestra();
  const scan={bottle:true,widthCm:10,heightCm:30,engine:'real'};
  const q=await controlCalidad(bytes,scan,'real');
  assert.equal(q.review,true);
  assert.equal(q.triangles,4);
  assert.equal(q.openRatio,0);
  assert.match(q.warnings.join(' '),/proporción/);
  assert.match(q.warnings.join(' '),/textura/);
  const fallback=await controlCalidad(bytes,scan,'ia');
  assert.match(fallback.warnings.join(' '),/IA/);
});

test('una abertura superior grande requiere revisión',async()=>{
  const {bordes}=await import('./movil.mjs');
  const doc=await io.readBinary(await muestra());
  const p=doc.getRoot().listMeshes()[0].listPrimitives()[0];
  p.getIndices().setArray(new Uint16Array([0,1,2,1,3,2,2,3,0]));
  assert.ok(bordes(p).openRatio>.3);
});

test('conserva una textura 4K si cabe en el presupuesto y respeta el tope configurado',async()=>{
  const {default:sharp}=await import('sharp');
  const doc=await io.readBinary(await muestra());
  const img=await sharp({create:{width:4096,height:2048,channels:3,background:'salmon'}}).composite([{input:{create:{width:900,height:750,channels:3,background:'navy'}},left:400,top:300}]).jpeg().toBuffer();
  const tex=doc.createTexture().setMimeType('image/jpeg').setImage(img);
  doc.getRoot().listMaterials()[0].setBaseColorTexture(tex);
  const prim=doc.getRoot().listMeshes()[0].listPrimitives()[0];
  prim.setAttribute('TEXCOORD_0',doc.createAccessor().setBuffer(prim.getAttribute('POSITION').getBuffer()).setType('VEC2').setArray(new Float32Array([0,0,1,0,1,1,0,1])));
  const input=await io.writeBinary(doc);
  for(const cap of [4096,1024]){
    const out=await optimizar(input,cap===4096?{}:{texture:cap});
    const texture=(await io.readBinary(out)).getRoot().listTextures()[0];
    assert.equal(texture.getSize()[0],cap);
    assert.ok(out.length<5000000);
  }
});
