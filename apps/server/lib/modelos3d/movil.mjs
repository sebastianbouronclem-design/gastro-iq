// Derivado de un escaneo estático. El GLB de detalle permanece intacto.
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prepareModel } from './preparar.mjs';

// Normales suaves ponderadas por área, sin duplicar tres vértices por cara.
function addNormals(doc, p) {
  if (p.getAttribute('NORMAL')) return;
  const pos = p.getAttribute('POSITION');
  const xyz = pos.getArray(), idx = p.getIndices()?.getArray();
  const out = new Float32Array(xyz.length);
  for (let i = 0; i < (idx?.length ?? pos.getCount()); i += 3) {
    const a = 3 * (idx?.[i] ?? i), b = 3 * (idx?.[i+1] ?? i+1), c = 3 * (idx?.[i+2] ?? i+2);
    const x = xyz[b]-xyz[a], y = xyz[b+1]-xyz[a+1], z = xyz[b+2]-xyz[a+2];
    const u = xyz[c]-xyz[a], v = xyz[c+1]-xyz[a+1], w = xyz[c+2]-xyz[a+2];
    for (const j of [a,b,c]) {
      out[j] += y*w-z*v;
      out[j+1] += z*u-x*w;
      out[j+2] += x*v-y*u;
    }
  }
  for (let i = 0; i < out.length; i += 3) {
    const n = Math.hypot(out[i],out[i+1],out[i+2]);
    if (n) for (let j = i; j < i+3; j++) out[j] /= n;
    else out[i+1] = 1;
  }
  p.setAttribute('NORMAL', doc.createAccessor().setBuffer(pos.getBuffer()).setType('VEC3').setArray(out));
}

// 13.500 triángulos y 896 px se quedaban cortos al acercar el plato en un móvil actual.
export const MOBILE = { triangles: 26_000, texture: 1536 };

const sceneOf = doc => doc.getRoot().getDefaultScene() || doc.getRoot().listScenes()[0];

export async function compactModel(bytes) {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const source = await io.readBinary(bytes);
  const root = source.getRoot();
  if (root.listAnimations().length || root.listSkins().length || !root.listTextures().length ||
      root.listMeshes().some(m => m.listPrimitives().some(p => p.getMode() !== 4 || p.listTargets().length))) return null;
  const original = getBounds(sceneOf(source));
  const { glb, triangles } = await prepareModel(bytes, { keepScale: true, maxTriangles: MOBILE.triangles, texture: MOBILE.texture });
  const doc = await io.readBinary(glb);
  const scene = sceneOf(doc);
  const b = getBounds(scene);
  for (let i = 0; i < 3; i++) {
    const size = original.max[i]-original.min[i];
    if (!(size > 0) || Math.abs((b.max[i]-b.min[i])/size - 1) > 0.015) return null;
  }
  const base = doc.createNode('Mesa').setTranslation([-(b.min[0]+b.max[0])/2,-b.min[1],-(b.min[2]+b.max[2])/2]);
  for (const child of scene.listChildren()) { scene.removeChild(child); base.addChild(child); }
  scene.addChild(base);
  for (const mesh of doc.getRoot().listMeshes()) for (const p of mesh.listPrimitives()) addNormals(doc,p);
  for (const m of doc.getRoot().listMaterials()) {
    if (m.getExtension('KHR_materials_unlit')) m.setMetallicFactor(0).setRoughnessFactor(1).setDoubleSided(true);
  }
  for (const e of doc.getRoot().listExtensionsUsed()) e.dispose();
  const data = Buffer.from(await io.writeBinary(doc));
  return data.length < bytes.length ? { data, triangles } : null;
}
