import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsUnlit } from '@gltf-transform/extensions';
import sharp from 'sharp';
import { inclinacion, cobertura } from '../public/panel/angles.mjs';
import { compactModel } from '../lib/modelos3d/movil.mjs';

test('ángulo en horizontal y vertical, sensores ausentes y huecos en la vuelta', () => {
  assert.equal(inclinacion(null, 0), null);
  assert.ok(Math.abs(inclinacion(0, -65)-65) < 1e-6);
  assert.ok(Math.abs(inclinacion(65, 0)-65) < 1e-6);
  const a = Array(24).fill(1);
  a[23] = a[0] = 0;
  assert.equal(cobertura(a,20), false);
  a[0] = 1;
  assert.equal(cobertura(a,23), true);
});

test('modelo móvil con textura, normales, escala y base en cero', async () => {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const input = await readFile(new URL('../../carta-lab/models/pizza.glb', import.meta.url));
  assert.equal(await compactModel(input), null);
  const doc = await io.readBinary(input);
  const image = await sharp({create:{width:2048,height:2048,channels:3,background:'orange'}}).composite([{input:Buffer.from([10,35,80]),raw:{width:1,height:1,channels:3},left:0,top:0}]).png({compressionLevel:0}).toBuffer();
  const tex = doc.createTexture().setImage(image).setMimeType('image/png');
  const mat = doc.createMaterial().setBaseColorTexture(tex)
    .setExtension('KHR_materials_unlit',doc.createExtension(KHRMaterialsUnlit).createUnlit());
  for (const mesh of doc.getRoot().listMeshes()) for (const p of mesh.listPrimitives()) {
    const pos = p.getAttribute('POSITION');
    p.setMaterial(mat).setAttribute('TEXCOORD_0',doc.createAccessor().setBuffer(pos.getBuffer())
      .setType('VEC2').setArray(Float32Array.from({ length: pos.getCount()*2 }, (_,i) => (i%31)/31)));
  }
  const bytes = await io.writeBinary(doc);
  const {data} = await compactModel(bytes);
  const out = (await io.readBinary(data)).getRoot();
  assert.ok(data.length < bytes.length);
  assert.ok(Math.abs(getBounds(out.listScenes()[0]).min[1]) < 1e-5);
  assert.equal(out.listExtensionsUsed().length,0);
  assert.ok(out.listMeshes()[0].listPrimitives()[0].getAttribute('NORMAL'));
  assert.ok(out.listTextures()[0].getSize()[0] <= 1536);
});
