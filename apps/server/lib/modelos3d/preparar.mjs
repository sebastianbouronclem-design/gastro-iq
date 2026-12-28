// Prepara un GLB para la carta: orientación, escala real, centrado, base en el suelo y optimización.
// Misma lógica que tools/prepare-model.mjs (CLI). Se ejecuta en un hilo aparte: ver taller.mjs.
import { NodeIO, getBounds, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, dequantize, prune, weld, flatten, join, simplify, textureCompress } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { AppError } from '../base/errores.mjs';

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

/**
 * @param {Uint8Array} glb  Archivo GLB de entrada
 * @param {{ diameterCm?: number, heightCm?: number, up?: 'y'|'z', flip?: boolean,
 *           texture?: number, simplifyRatio?: number }} opts
 * @returns {Promise<{ glb: Uint8Array, widthCm: number, depthCm: number, heightCm: number, triangles: number }>}
 */
// Compatibilidad con la realidad aumentada: el GLB final no exige ninguna extensión. Scene Viewer
// (Android) y la conversión a USDZ para Quick Look (iPhone) fallan con algunas, como las texturas
// WebP o los vértices cuantizados. Por eso: vértices normales, texturas JPEG y un máximo de triángulos
// para que pese poco igualmente.
export const MAX_TRIANGLES = 120_000;

export async function prepareModel(glb, opts) {
  const { diameterCm, heightCm, up = 'y', flip = false, texture = 2048, simplifyRatio, keepScale = false, maxTriangles = MAX_TRIANGLES } = opts;
  if (!keepScale && !(diameterCm > 0) && !(heightCm > 0)) throw new AppError('Indica el diámetro o la altura real del plato');

  await MeshoptSimplifier.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  let doc;
  try {
    doc = await io.readBinary(glb);
  } catch {
    throw new AppError('El archivo no es un GLB válido');
  }
  doc.setLogger(new Logger(Logger.Verbosity.ERROR));
  const root = doc.getRoot();
  const scene = root.getDefaultScene() || root.listScenes()[0];
  if (!scene || root.listMeshes().length === 0) throw new AppError('El GLB no contiene ninguna malla');

  const wrapper = doc.createNode('GastroIQ_Root');
  for (const child of scene.listChildren()) { scene.removeChild(child); wrapper.addChild(child); }
  scene.addChild(wrapper);

  let rotation = [0, 0, 0, 1];
  if (up === 'z') rotation = mulQuat(quatX(-Math.PI / 2), rotation);
  if (flip) rotation = mulQuat(quatX(Math.PI), rotation);
  wrapper.setRotation(rotation);

  let b = getBounds(scene);
  const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
  if (size.some((s) => !Number.isFinite(s)) || Math.max(...size) === 0) throw new AppError('No se pudo medir el modelo');
  const footprint = Math.max(size[0], size[2]);
  const factor = keepScale ? 1 : diameterCm > 0 ? (diameterCm / 100) / footprint : (heightCm / 100) / size[1];
  wrapper.setScale([factor, factor, factor]);

  b = getBounds(scene);
  wrapper.setTranslation([-(b.min[0] + b.max[0]) / 2, -b.min[1], -(b.min[2] + b.max[2]) / 2]);

  const countTriangles = () => {
    let n = 0;
    for (const mesh of doc.getRoot().listMeshes()) {
      for (const prim of mesh.listPrimitives()) {
        const idx = prim.getIndices();
        const pos = prim.getAttribute('POSITION');
        n += idx ? idx.getCount() / 3 : (pos ? pos.getCount() / 3 : 0);
      }
    }
    return n;
  };
  await doc.transform(dequantize(), dedup(), flatten(), join(), weld());
  const tris = countTriangles();
  let ratio = simplifyRatio > 0 && simplifyRatio < 1 ? simplifyRatio : 1;
  if (tris * ratio > maxTriangles) ratio = maxTriangles / tris;
  const steps = [];
  if (ratio < 1) steps.push(simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.01 }));
  // keepSolidTextures: buscar texturas de un solo color obliga a descomprimirlas enteras (4096 px son 64 MB).
  steps.push(prune({ keepSolidTextures: true }), textureCompress({ encoder: sharp, targetFormat: 'jpeg', quality: 88, resize: [texture, texture] }));
  await doc.transform(...steps);
  for (const ext of doc.getRoot().listExtensionsUsed()) {
    // Lo único que se conserva es «sin iluminar» (opcional: el que no lo entiende lo ignora).
    if (ext.extensionName !== 'KHR_materials_unlit') ext.dispose();
    else ext.setRequired(false);
  }

  const out = await io.writeBinary(doc);
  const finalScene = doc.getRoot().getDefaultScene() || doc.getRoot().listScenes()[0];
  b = getBounds(finalScene);
  const triangles = countTriangles();
  const cm = (v) => Math.round(v * 1000) / 10;
  return {
    glb: out,
    widthCm: cm(b.max[0] - b.min[0]),
    depthCm: cm(b.max[2] - b.min[2]),
    heightCm: cm(b.max[1] - b.min[1]),
    triangles: Math.round(triangles),
  };
}

const TARGET = 5_000_000; // regla 5: menos de 5 MB
const LIMIT = 8 * 1024 * 1024;

/** El modelo de la carta. Baja la textura, y luego los triángulos, solo si hace falta para que pese poco. */
export async function prepareForMenu(input, options) {
  let model;
  for (const size of [{ texture: 4096 }, { texture: 2048 }, { texture: 1024, simplifyRatio: 0.5 }]) {
    model = await prepareModel(input, { ...options, ...size });
    if (model.glb.length < TARGET) break;
  }
  if (model.glb.length > LIMIT) throw new AppError('El modelo sigue pesando más de 8 MB tras optimizarlo. Expórtalo con menos calidad.', 413);
  return model;
}
