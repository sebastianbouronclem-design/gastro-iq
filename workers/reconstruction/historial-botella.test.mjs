import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtemp, rm, mkdir, writeFile, readFile, readdir} from 'node:fs/promises';
import {Document,NodeIO,getBounds} from '@gltf-transform/core';
import sharp from 'sharp';
import {reprocesar} from './historial-botella.mjs';

test('historial local conserva originales, escala el resultado y aísla los fallos',async()=>{
  const root=await mkdtemp(join(tmpdir(),'historial-'));
  try {
    const src=join(root,'app','historial','8-prueba','fotos');
    await mkdir(src,{recursive:true});
    const image=await sharp({create:{width:160,height:160,channels:3,background:'orange'}})
      .composite([{input:Buffer.from('<svg width="160" height="160"><circle cx="80" cy="80" r="30"/></svg>')}]).jpeg().toBuffer();
    for(let i=0;i<20;i++) await writeFile(join(src,'foto-'+(i+1)+'.jpg'),image);
    await assert.rejects(reprocesar(root,8,0,20),/diámetro/);
    await assert.rejects(reprocesar(root,9,7,21),/copia/);
    await assert.rejects(reprocesar(root,8,7,21,()=>{throw Error('GPU')}),/GPU/);
    const io=new NodeIO();
    const result=await reprocesar(root,8,'7,0',21,async (dir,tmp,k)=>{
      assert.equal(k,3);
      assert.equal((await readdir(dir)).length,20);
      const doc=new Document(),buf=doc.createBuffer();
      const pos=doc.createAccessor().setType('VEC3').setBuffer(buf).setArray(new Float32Array([1,1,0,2,4,1,2,1,0]));
      const tex=doc.createTexture().setImage(image).setMimeType('image/jpeg');
      const prim=doc.createPrimitive().setAttribute('POSITION',pos).setMaterial(doc.createMaterial().setBaseColorTexture(tex));
      doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
      return io.writeBinary(doc);
    });
    const doc=await io.read(result);
    const {min,max}=getBounds(doc.getRoot().listScenes()[0]);
    assert.ok(Math.abs(min[1])<1e-6 && Math.abs(max[1]-.21)<1e-6);
    assert.deepEqual(await readFile(join(src,'foto-1.jpg')),image);
    assert.deepEqual((await readdir(root)).sort(),['app','revisiones']);
  }finally{await rm(root,{recursive:true,force:true});}
});
