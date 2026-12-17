import { NodeIO, Logger, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsUnlit } from '@gltf-transform/extensions';
import { dequantize, dedup, prune, weld, flatten, join, simplify, textureCompress } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

export function medidas(b) {
  const size=b.max.map((x,i)=>x-b.min[i]);
  if(size.some(n=>!Number.isFinite(n)||n<=0)) throw Error('Malla vacía o sin volumen');
  return size;
}

function contar(doc) {
  let total=0;
  for(const mesh of doc.getRoot().listMeshes()) for(const p of mesh.listPrimitives()) {
    if(p.getMode()!==4) throw Error('Se requiere una malla de triángulos');
    total+=(p.getIndices()||p.getAttribute('POSITION')).getCount()/3;
  }
  if(!Number.isInteger(total)||!total) throw Error('Malla sin triángulos válidos');
  return total;
}

export async function optimizar(glb,{unlit=false, maxTriangles=120000,texture=2048,
    objetivo=3200000,limite=4999999,log=()=>{}}={}) {
  await MeshoptSimplifier.ready;
  const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
  let mejor;
  // Cada intento parte del original para no acumular pérdidas de compresión.
  for(const [tris,px,q] of [[120000,2048,89],[88000,2048,86],[65000,1536,85],[42000,1024,82]]) {
    const doc=await io.readBinary(glb);
    doc.setLogger(new Logger(Logger.Verbosity.ERROR));
    const root=doc.getRoot(), scene=root.getDefaultScene()||root.listScenes()[0];
    if(!scene) throw Error('GLB sin escena');
    const original=medidas(getBounds(scene));
    await doc.transform(dequantize(),dedup(),flatten(),join(),weld());
    const ratio=Math.min(1,Math.min(tris,maxTriangles)/contar(doc));
    if(ratio<1) await doc.transform(simplify({simplifier:MeshoptSimplifier,ratio,error:.002}));
    const lado=Math.min(texture,px);
    await doc.transform(prune(),textureCompress({encoder:sharp,targetFormat:'jpeg',quality:q,resize:[lado,lado]}));
    if(unlit) {
      const ext=doc.createExtension(KHRMaterialsUnlit).setRequired(false).createUnlit();
      for(const m of root.listMaterials()) m.setExtension('KHR_materials_unlit',ext)
        .setBaseColorFactor([1,1,1,1]).setMetallicFactor(0).setRoughnessFactor(1);
    }
    const bytes=await io.writeBinary(doc);
    const check=await io.readBinary(bytes);
    const r=check.getRoot();
    const final=medidas(getBounds(r.getDefaultScene()||r.listScenes()[0]));
    const drift=Math.max(...final.map((n,i)=>Math.abs(n/original[i]-1)));
    const count=contar(check);
    log(`GLB: ${count} triángulos, ${bytes.length} bytes, variación máxima ${(100*drift).toFixed(2)}%`);
    if(drift>.015 || count>maxTriangles || bytes.length>limite) continue;
    if(!mejor || mejor.length>bytes.length) mejor=bytes;
    if(bytes.length<=objetivo) break;
  }
  if(!mejor) throw Error('No se pudo respetar el tamaño, el límite de triángulos y la forma del plato. Revisa la malla.');
  return mejor;
}
