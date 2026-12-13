// Prepara un GLB para la carta: orientación, escala real, centrado, base en el suelo y optimización.
// Misma lógica que tools/prepare-model.mjs (CLI), en forma de función para el servidor.
import { NodeIO, getBounds, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, weld, flatten, join, simplify, quantize, textureCompress } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const quatX = (a) => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
function mulQuat(a, b) {
  const [ax, ay, az, aw] = a; const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export class ModelError extends Error {}

/**
 * @param {Uint8Array} glb  Archivo GLB de entrada
 * @param {{ diameterCm?: number, heightCm?: number, up?: 'y'|'z', flip?: boolean,
 *           texture?: number, simplifyRatio?: number }} opts
 * @returns {Promise<{ glb: Uint8Array, widthCm: number, depthCm: number, heightCm: number, triangles: number }>}
 */
export async function prepareModel(glb, opts) {
  const { diameterCm, heightCm, up = 'y', flip = false, texture = 2048, simplifyRatio } = opts;
  if (!(diameterCm > 0) && !(heightCm > 0)) throw new ModelError('Indica el diámetro o la altura real del plato');

  await MeshoptSimplifier.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  let doc;
  try {
    doc = await io.readBinary(glb);
  } catch {
    throw new ModelError('El archivo no es un GLB válido');
  }
  doc.setLogger(new Logger(Logger.Verbosity.ERROR));
  const root = doc.getRoot();
  const scene = root.getDefaultScene() || root.listScenes()[0];
  if (!scene || root.listMeshes().length === 0) throw new ModelError('El GLB no contiene ninguna malla');

  const wrapper = doc.createNode('GastroIQ_Root');
  for (const child of scene.listChildren()) { scene.removeChild(child); wrapper.addChild(child); }
  scene.addChild(wrapper);

  let rotation = [0, 0, 0, 1];
  if (up === 'z') rotation = mulQuat(quatX(-Math.PI / 2), rotation);
  if (flip) rotation = mulQuat(quatX(Math.PI), rotation);
  wrapper.setRotation(rotation);

  let b = getBounds(scene);
  const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
  if (size.some((s) => !Number.isFinite(s)) || Math.max(...size) === 0) throw new ModelError('No se pudo medir el modelo');
  const footprint = Math.max(size[0], size[2]);
  const factor = diameterCm > 0 ? (diameterCm / 100) / footprint : (heightCm / 100) / size[1];
  wrapper.setScale([factor, factor, factor]);

  b = getBounds(scene);
  wrapper.setTranslation([-(b.min[0] + b.max[0]) / 2, -b.min[1], -(b.min[2] + b.max[2]) / 2]);

  const steps = [dedup(), flatten(), join(), weld()];
  if (simplifyRatio > 0 && simplifyRatio < 1) {
    steps.push(simplify({ simplifier: MeshoptSimplifier, ratio: simplifyRatio, error: 0.001 }));
  }
  steps.push(prune(), quantize(), textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [texture, texture] }));
  await doc.transform(...steps);

  const out = await io.writeBinary(doc);
  const finalScene = doc.getRoot().getDefaultScene() || doc.getRoot().listScenes()[0];
  b = getBounds(finalScene);
  let triangles = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      const pos = prim.getAttribute('POSITION');
      triangles += idx ? idx.getCount() / 3 : (pos ? pos.getCount() / 3 : 0);
    }
  }
  const cm = (v) => Math.round(v * 1000) / 10;
  return {
    glb: out,
    widthCm: cm(b.max[0] - b.min[0]),
    depthCm: cm(b.max[2] - b.min[2]),
    heightCm: cm(b.max[1] - b.min[1]),
    triangles: Math.round(triangles),
  };
}
