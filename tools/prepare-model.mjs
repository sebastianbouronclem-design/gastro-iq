#!/usr/bin/env node
/**
 * prepare-model.mjs — Prepara un modelo 3D escaneado para la carta de Gastro IQ.
 *
 *  1. Lo pone en vertical (+Y arriba) si el escaneo viene con Z arriba.
 *  2. Lo escala a su TAMAÑO REAL usando la medida del plato (diámetro o lado mayor).
 *  3. Lo centra y apoya la base en el suelo (y = 0), para que en AR quede sobre la mesa.
 *  4. Lo optimiza para móvil: limpia duplicados, une mallas, simplifica (opcional),
 *     usa JPEG para texturas opacas y PNG para transparencias, sin cuantizar posiciones.
 *
 * Uso:
 *   node prepare-model.mjs --in escaneo.glb --out ../apps/carta-lab/models/pizza.glb --diameter-cm 32
 *
 * Opciones:
 *   --in <archivo>         GLB o glTF de entrada (export de Scaniverse, KIRI, TripoSR, etc.)
 *   --out <archivo>        GLB de salida
 *   --diameter-cm <n>      Lado mayor en planta (diámetro del plato o largo de la bandeja), en cm
 *   --height-cm <n>        Alternativa: altura total real, en cm (si no hay diámetro)
 *   --up <y|z>             Eje vertical del archivo de entrada (por defecto: y)
 *   --flip                 Gira 180° si el modelo queda boca abajo
 *   --texture <px>         Tamaño máximo de textura (por defecto 2048)
 *   --simplify <0-1>       Proporción de triángulos a conservar (p. ej. 0.5). Por defecto no simplifica
 *   --max-mb <n>           Tamaño objetivo; avisa si se supera (por defecto 5)
 */
import { NodeIO, getBounds, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  dedup, prune, weld, flatten, join, simplify, dequantize, textureCompress,
} from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { statSync } from 'node:fs';

function parseArgs(argv) {
  const args = { up: 'y', texture: 2048, maxMb: 5, flip: false };
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i];
    const next = () => argv[++i];
    switch (key) {
      case '--in': args.in = next(); break;
      case '--out': args.out = next(); break;
      case '--diameter-cm': args.diameterCm = Number(next()); break;
      case '--height-cm': args.heightCm = Number(next()); break;
      case '--up': args.up = next().toLowerCase(); break;
      case '--flip': args.flip = true; break;
      case '--texture': args.texture = Number(next()); break;
      case '--simplify': args.simplify = Number(next()); break;
      case '--max-mb': args.maxMb = Number(next()); break;
      case '-h': case '--help': args.help = true; break;
      default: throw new Error(`Opción desconocida: ${key}`);
    }
  }
  return args;
}

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

function quatX(angleRad) {
  return [Math.sin(angleRad / 2), 0, 0, Math.cos(angleRad / 2)];
}

function mulQuat(a, b) {
  const [ax, ay, az, aw] = a; const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

const cm = (m) => (m * 100).toFixed(1);

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.in || !args.out) {
    console.log('Uso: node prepare-model.mjs --in escaneo.glb --out salida.glb --diameter-cm 27 [--up z] [--simplify 0.5]');
    process.exit(args.help ? 0 : 1);
  }
  if ([args.diameterCm, args.heightCm].filter(x=>x !== undefined).length !== 1 ||
      !Number.isFinite(args.diameterCm ?? args.heightCm) || (args.diameterCm ?? args.heightCm) <= 0) fail('Indica la medida real: --diameter-cm o --height-cm');
  if (!['y', 'z'].includes(args.up)) fail('--up debe ser y o z');

  await MeshoptSimplifier.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.read(args.in);
  doc.setLogger(new Logger(Logger.Verbosity.WARN));
  const root = doc.getRoot();
  const scene = root.getDefaultScene() || root.listScenes()[0];
  if (!scene) fail('El archivo no tiene escena');

  // 1) Nodo envoltorio: orientación + escala + posición sin tocar la geometría original.
  const wrapper = doc.createNode('GastroIQ_Root');
  for (const child of scene.listChildren()) {
    scene.removeChild(child);
    wrapper.addChild(child);
  }
  scene.addChild(wrapper);

  let rotation = [0, 0, 0, 1];
  if (args.up === 'z') rotation = mulQuat(quatX(-Math.PI / 2), rotation);
  if (args.flip) rotation = mulQuat(quatX(Math.PI), rotation);
  wrapper.setRotation(rotation);

  // 2) Escala real.
  let b = getBounds(scene);
  const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
  if (size.some((s) => !Number.isFinite(s)) || Math.max(...size) === 0) fail('No se pudo medir el modelo (¿está vacío?)');
  const footprint = Math.max(size[0], size[2]);
  const factor = args.diameterCm
    ? (args.diameterCm / 100) / footprint
    : (args.heightCm / 100) / size[1];
  if (!Number.isFinite(factor) || factor <= 0) fail("Dimensión de referencia vacía");
  wrapper.setScale([factor, factor, factor]);

  // 3) Centrar en planta y apoyar la base en y = 0.
  b = getBounds(scene);
  wrapper.setTranslation([
    -(b.min[0] + b.max[0]) / 2,
    -b.min[1],
    -(b.min[2] + b.max[2]) / 2,
  ]);

  // 4) Optimización para móvil.
  const steps = [dequantize(), dedup(), flatten(), join(), weld()];
  if (args.simplify && args.simplify > 0 && args.simplify < 1) {
    steps.push(simplify({ simplifier: MeshoptSimplifier, ratio: args.simplify, error: 0.001 }));
  }
  steps.push(
    prune(),
    textureCompress({ encoder: sharp, targetFormat: root.listMaterials().some(m => m.getAlphaMode() !== 'OPAQUE') ? 'png' : 'jpeg', quality: 89, resize: [args.texture, args.texture] }),
  );
  await doc.transform(...steps);

  // La simplificación puede modificar extremos: corregir después y verificar el binario.
  const finalScene = root.getDefaultScene() || root.listScenes()[0];
  const anchor = doc.createNode('Base_AR');
  for (const child of [...finalScene.listChildren()]) {
    finalScene.removeChild(child);
    anchor.addChild(child);
  }
  finalScene.addChild(anchor);
  const objetivo = (args.diameterCm ?? args.heightCm) / 100;
  const medida = b => args.diameterCm ? Math.max(b.max[0]-b.min[0], b.max[2]-b.min[2]) : b.max[1]-b.min[1];
  const antes = getBounds(finalScene);
  const ajuste = objetivo / medida(antes);
  if (!Number.isFinite(ajuste) || ajuste <= 0) fail('Escala de salida inválida');
  anchor.setScale([ajuste, ajuste, ajuste]);
  const apoyo = getBounds(finalScene);
  anchor.setTranslation([-(apoyo.min[0]+apoyo.max[0])/2,-apoyo.min[1],-(apoyo.min[2]+apoyo.max[2])/2]);
  const binary = await io.writeBinary(doc);
  const copia = (await io.readBinary(binary)).getRoot();
  const ver = getBounds(copia.getDefaultScene() || copia.listScenes()[0]);
  const errores = [medida(ver)-objetivo, ver.min[1], (ver.min[0]+ver.max[0])/2, (ver.min[2]+ver.max[2])/2];
  if (errores.some(e => !Number.isFinite(e) || Math.abs(e) > .0005)) fail('Escala o apoyo fuera de tolerancia (0,5 mm)');
  if (copia.listExtensionsRequired().length) fail('El GLB requiere extensiones adicionales para AR');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(args.out, binary);

  // Informe.
  b = getBounds(doc.getRoot().getDefaultScene() || doc.getRoot().listScenes()[0]);
  let triangles = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      const pos = prim.getAttribute('POSITION');
      triangles += idx ? idx.getCount() / 3 : (pos ? pos.getCount() / 3 : 0);
    }
  }
  const mb = statSync(args.out).size / (1024 * 1024);
  console.log(`✓ ${args.out}`);
  console.log(`  Medidas: ${cm(b.max[0] - b.min[0])} × ${cm(b.max[2] - b.min[2])} cm de base, ${cm(b.max[1] - b.min[1])} cm de alto`);
  console.log(`  Triángulos: ${Math.round(triangles).toLocaleString('es-ES')} · Texturas: ${doc.getRoot().listTextures().length} · Peso: ${mb.toFixed(2)} MB`);
  if (mb > args.maxMb) {
    console.log(`  ⚠ Supera ${args.maxMb} MB. Prueba --texture 1024 y/o --simplify 0.5`);
  }
}

main().catch((err) => fail(err.message || String(err)));
