import test from 'node:test';
import assert from 'node:assert/strict';
import { Document, NodeIO } from '@gltf-transform/core';
import { unzipSync } from 'fflate';
import express from 'express';
import sharp from 'sharp';
import { quickLook } from '../lib/modelos3d/usdz.mjs';
import { quickRoute } from '../lib/carta/entrega.mjs';

async function fixture(){
  const d=new Document(),b=d.createBuffer();
  const attr=(type,data)=>d.createAccessor().setType(type).setBuffer(b).setArray(new Float32Array(data));
  const img=await sharp({create:{width:8,height:8,channels:3,background:'red'}}).jpeg().toBuffer();
  const tex=d.createTexture().setMimeType('image/jpeg').setImage(img);
  const mat=d.createMaterial().setBaseColorTexture(tex).setMetallicFactor(0).setMetallicRoughnessTexture(tex);
  const p=d.createPrimitive().setMaterial(mat).setAttribute('POSITION',attr('VEC3',[0,0,0,1,0,0,0,1,0]))
    .setAttribute('NORMAL',attr('VEC3',[0,0,1,0,0,1,0,0,1]))
    .setAttribute('TEXCOORD_0',attr('VEC2',[0,0,1,0,0,1]))
    .setIndices(d.createAccessor().setBuffer(b).setType('SCALAR').setArray(new Uint16Array([0,1,2])));
  d.createScene().addChild(d.createNode().setScale([.25,.25,.25]).setTranslation([-.125,0,0]).setMesh(d.createMesh().addPrimitive(p)));
  return new NodeIO().writeBinary(d);
}

test('USDZ sin compresión, alineación, escala, textura y rugosidad',async()=>{
  const z=await quickLook(await fixture());
  let i=0;
  for(let k=0;k<2;k++){
    assert.equal(z.readUInt16LE(i+8),0);
    const start=i+30+z.readUInt16LE(i+26)+z.readUInt16LE(i+28);
    assert.equal(start%64,0);
    i=start+z.readUInt32LE(i+18);
  }
  const files=unzipSync(z);
  assert.deepEqual(Object.keys(files),['modelo.usda','t0.jpg']);
  const scene=Buffer.from(files['modelo.usda']).toString();
  assert.ok(scene.includes('(-0.125,0,0),(0.125,0,0),(-0.125,0.25,0)'));
  assert.ok(scene.includes('roughness.connect') && scene.includes('[(0,1),(1,1),(0,0)]'));
});

test('Quick Look admite HEAD y lecturas parciales sin reconstruir el modelo',async t=>{
  let hits=0;
  const bytes=await fixture();
  const server=express().get('/quick/:id.usdz',quickRoute(async()=>{hits++;return {bytes}},quickLook)).listen(0);
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/quick/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.usdz';
  const r=await fetch(url,{method:'HEAD'});
  assert.equal(r.headers.get('content-type'),'model/vnd.usdz+zip');
  const part=await fetch(url,{headers:{range:'bytes=0-3'}});
  assert.equal(part.status,206);
  assert.equal(Buffer.from(await part.arrayBuffer()).readUInt32LE(),0x04034b50);
  assert.equal(part.headers.get('etag'),r.headers.get('etag'));
  const full=await fetch(url,{headers:{range:'bytes=0-3','if-range':'"antiguo"'}});
  assert.equal(full.status,200);
  assert.equal(hits,1);
  assert.equal((await fetch(url.replace('aaaa','xxx'))).status,404);
});
