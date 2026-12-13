#!/usr/bin/env node
// Meshroom simulado para probar el motor local sin GPU: acepta los mismos argumentos que
// meshroom_batch (-i, -o, --cache…) y escribe en -o un OBJ texturizado pesado (como el real).
// Uso en .env:  MESHROOM_BATCH=<ruta a node>   MESHROOM_ARGS=test/fake-meshroom.mjs -i {input} -o {output}
import { writeFile, readdir, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

const argv = process.argv.slice(2);
const get = (flag) => argv[argv.indexOf(flag) + 1];
const input = get('-i'); const output = get('-o');
const photos = (await readdir(input)).filter((f) => /\.jpe?g$/i.test(f));
console.log(`[fake-meshroom] ${photos.length} fotos → ${output}`);
if (photos.length < 20) { console.error('Pocas fotos'); process.exit(1); }
await mkdir(output, { recursive: true });

// Semiesfera achatada (cúpula sobre un plato) con ~300.000 triángulos y coordenadas UV, eje Z arriba como AliceVision.
const N = 390; const lines = ['mtllib texturedMesh.mtl', 'usemtl material0'];
for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
  const th = (i / N) * Math.PI / 2; const ph = (j / N) * Math.PI * 2;
  lines.push(`v ${(Math.cos(ph) * Math.cos(th) * 1.3).toFixed(5)} ${(Math.sin(ph) * Math.cos(th) * 1.3).toFixed(5)} ${(Math.sin(th) * 0.4).toFixed(5)}`);
  lines.push(`vt ${(j / N).toFixed(5)} ${(i / N).toFixed(5)}`);
}
const id = (i, j) => i * (N + 1) + j + 1;
for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
  const a = id(i, j), b = id(i + 1, j), c = id(i + 1, j + 1), d = id(i, j + 1);
  lines.push(`f ${a}/${a} ${c}/${c} ${b}/${b}`, `f ${a}/${a} ${d}/${d} ${c}/${c}`);
}
await writeFile(join(output, 'texturedMesh.obj'), lines.join('\n'));
await writeFile(join(output, 'texturedMesh.mtl'), 'newmtl material0\nKd 1 1 1\nmap_Kd texture_1001.png\n');
await sharp({ create: { width: 4096, height: 4096, channels: 3, background: '#d9a066' } })
  .composite([{ input: Buffer.from('<svg width="4096" height="4096"><circle cx="2048" cy="2048" r="1500" fill="#b5462b"/></svg>') }])
  .png().toFile(join(output, 'texture_1001.png'));
console.log('[fake-meshroom] listo: texturedMesh.obj + texture_1001.png');
