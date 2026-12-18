import { join } from 'node:path';
import { readdir, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { seleccionar, prepararFotos } from './seleccion-fotos.mjs';

// Solo lectura del historial. La nueva versión se guarda fuera de la rotación
// automática de las ocho carpetas. No reclama trabajos ni publica en la carta.
export async function reprocesar(root, id, ancho, alto, construir) {
  const d = Number(String(ancho).replace(',', '.'));
  const h = Number(String(alto).replace(',', '.'));
  if (!/^[1-9]\d*$/.test(String(id))) throw Error('Indica el número del escaneo.');
  if (!(d >= 1 && d <= 50 && h <= 150 && h/d >= 1.4 && h/d <= 9))
    throw Error('Indica diámetro máximo y altura reales en centímetros.');
  const historial = join(root,'app','historial');
  const entries = await readdir(historial,{withFileTypes:true}).catch(err=>{
    if (err.code==='ENOENT') return [];
    throw err;
  });
  const match = entries.filter(e=>e.isDirectory() && e.name.startsWith(id+'-'));
  if (match.length!==1) throw Error('No se encontró una copia única del escaneo en el historial.');
  const selection = await seleccionar(join(historial,match[0].name,'fotos'));
  if (selection.real.length<20) throw Error('Quedan menos de 20 fotos útiles. Repite el escaneo.');
  const tmp = await mkdtemp(join(root,'recalculo-'));
  try {
    const fotos = await prepararFotos(selection,tmp);
    const glb = await construir(fotos,tmp,h/d);
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
    const doc = await io.readBinary(glb);
    const scene = doc.getRoot().getDefaultScene() || doc.getRoot().listScenes()[0];
    const {min,max} = getBounds(scene);
    const size = max.map((v,i)=>v-min[i]);
    const factor = h/100/size[1];
    if (!doc.getRoot().listTextures().length || !size.every(x=>x>0 && Number.isFinite(x)) ||
        [0,2].some(i=>Math.abs(size[i]*factor*100/d-1)>.025))
      throw Error('Falta textura o el modelo no coincide con las medidas.');
    const pivot = doc.createNode('Base').setScale([factor,factor,factor])
      .setTranslation([-(min[0]+max[0])/2,-min[1],-(min[2]+max[2])/2].map(v=>v*factor));
    for (const child of scene.listChildren()) { scene.removeChild(child); pivot.addChild(child); }
    scene.addChild(pivot);
    const bytes = await io.writeBinary(doc);
    if (bytes.length>=5000000) throw Error('El modelo supera el presupuesto móvil de 5 MB.');
    const dir = join(root,'revisiones');
    await mkdir(dir,{recursive:true});
    const output = join(dir,`botella-${id}-${Date.now()}.glb`);
    await writeFile(output,bytes,{flag:'wx'});
    return output;
  } finally { await rm(tmp,{recursive:true,force:true}); }
}
