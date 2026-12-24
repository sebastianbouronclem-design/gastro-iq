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

export async function optimizar(glb,{unlit=false, maxTriangles=120000,texture=4096,
    objetivo=4600000,limite=4999999,log=()=>{}}={}) {
  await MeshoptSimplifier.ready;
  const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
  let mejor;
  // Cada intento parte del original para no acumular pérdidas de compresión.
  for(const [tris,px,q] of [[120000,4096,91],[120000,3072,90],[120000,2048,89],[88000,2048,86],[65000,1536,85],[42000,1024,82]]) {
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

// Auditoría de la malla final antes de la publicación automática de escritorio.
// Soldar por posición evita contar las costuras de textura como agujeros.
export function bordes(p) {
  const pos=p.getAttribute('POSITION'), idx=p.getIndices()?.getArray();
  const xyz=pos.getArray(), ids=new Map(), links=new Map(), vertices=[];
  let floor=Infinity, top=-Infinity, min=Infinity, max=-Infinity;
  const idsByVertex=new Uint32Array(pos.getCount());
  for(let i=0;i<pos.getCount();i++){
    const x=xyz[3*i], y=xyz[3*i+1], z=xyz[3*i+2];
    const key=x+','+y+','+z;
    if(!ids.has(key)){ids.set(key,ids.size);vertices.push([x,y,z]);}
    idsByVertex[i]=ids.get(key);
    floor=Math.min(floor,y); top=Math.max(top,y); min=Math.min(min,x); max=Math.max(max,x);
  }
  const n=vertices.length;
  for(let i=0;i<(idx?.length??pos.getCount());i+=3){
    for(let k=0;k<3;k++){
      const a=idsByVertex[idx?.[i+k]??i+k], b=idsByVertex[idx?.[i+(k+1)%3]??i+(k+1)%3];
      const key=Math.min(a,b)*n+Math.max(a,b);
      links.set(key,(links.get(key)||0)+1);
    }
  }
  const graph=new Map();
  let opened=0, nonManifold=0;
  for(const [key,count] of links){
    if(count>2)nonManifold++;
    if(count!==1)continue;
    const a=Math.floor(key/n), b=key%n;
    if(!graph.has(a))graph.set(a,[]);
    if(!graph.has(b))graph.set(b,[]);
    graph.get(a).push(b);
    graph.get(b).push(a);
  }
  // Medir cada abertura por separado. Ignorar la base y el contorno plano de apoyo.
  const visited=new Set();
  for(const first of graph.keys()){
    if(visited.has(first))continue;
    const pending=[first],lo=[Infinity,Infinity,Infinity],hi=lo.map(x=>-x);
    while(pending.length){
      const id=pending.pop();
      if(visited.has(id))continue;
      visited.add(id);
      for(let k=0;k<3;k++){
        lo[k]=Math.min(lo[k],vertices[id][k]);
        hi[k]=Math.max(hi[k],vertices[id][k]);
      }
      for(const other of graph.get(id))pending.push(other);
    }
    const width=max-min, height=top-floor;
    if(hi[1]<=floor+.025*height)continue;
    if(hi[1]<floor+.22*height && hi[1]-lo[1]<.025*height &&
       Math.min(hi[0]-lo[0],hi[2]-lo[2])>.8*width)continue;
    opened=Math.max(opened,hi[0]-lo[0],hi[1]-lo[1],hi[2]-lo[2]);
  }
  return {openRatio:opened/Math.max(max-min,top-floor,1e-9),irregular:nonManifold/Math.max(1,links.size)};
}

export async function controlCalidad(glb,scan,engine,medido={}){
  const doc=await new NodeIO().registerExtensions(ALL_EXTENSIONS).readBinary(glb);
  const root=doc.getRoot(), bounds=getBounds(root.getDefaultScene()||root.listScenes()[0]);
  const [x,y,z]=medidas(bounds), triangles=contar(doc);
  const warnings=[], width=Math.max(x,z), estimatedCm=scan.widthCm*y/width;
  if(scan.engine==='real' && engine==='ia')warnings.push('Se usó IA tras fallar la fotogrametría.');
  if(triangles<400)warnings.push('Geometría con muy poco detalle.');
  if(glb.length>4999999)warnings.push('El archivo supera el presupuesto móvil.');
  if(scan.bottle && (!scan.heightCm || Math.abs(estimatedCm-scan.heightCm)>Math.max(.15,scan.heightCm*.025)))
    warnings.push('La proporción no coincide con el diámetro y la altura de la botella.');
  let openRatio=0, irregular=0, detail=null, clipped=0;
  const textures=new Set();
  for(const mesh of root.listMeshes())for(const p of mesh.listPrimitives()){
    const tex=p.getMaterial()?.getBaseColorTexture();
    if(tex && p.getAttribute('TEXCOORD_0'))textures.add(tex);
    if(engine==='real' && root.listMeshes().length===1 && mesh.listPrimitives().length===1){
      ({openRatio,irregular}=bordes(p));
      // Con la vajilla medida, el borde rehecho se solapa a propósito: no es una abertura.
      if(!medido.plate && (openRatio>.30 || irregular>.01))warnings.push('Revisa las aberturas y los laterales de la malla.');
    }
  }
  if(engine==='real' && !textures.size)warnings.push('Falta textura fotográfica con coordenadas UV.');
  let texture=null,pixels=0;
  for(const t of textures){
    const {width,height}=await sharp(t.getImage()).metadata();
    if(width*height>pixels){pixels=width*height;texture=width+'x'+height;}
    const {data,info}=await sharp(t.getImage()).resize(512,512,{fit:'inside',withoutEnlargement:true}).removeAlpha().greyscale().raw().toBuffer({resolveWithObject:true});
    let sum=0, count=0, saturated=0;
    for(let i=info.width;i<data.length;i++){
      if(i%info.width===0 || data[i]<6)continue;
      count++;
      if(data[i]>=251)saturated++;
      sum+=Math.abs(data[i]-data[i-1])+Math.abs(data[i]-data[i-info.width]);
    }
    const gradient=sum/(2*Math.max(count,1));
    detail=Math.max(detail??0,gradient);
    clipped=Math.max(clipped,saturated/Math.max(count,1));
  }
  if(Number.isInteger(medido.likeness) && medido.likeness<60)warnings.push('El modelo se parece poco a las fotos ('+medido.likeness+'/100).');
  if(scan.mat && engine==='real' && !medido.measured)warnings.push('No se vio bien el tapete: el tamaño es aproximado.');
  if(detail!==null && detail<1.2)warnings.push('Textura con poco contraste. Comprueba el enfoque.');
  if(clipped>.28)warnings.push('Muchas zonas blancas. Comprueba la luz y los reflejos.');
  return {texture,edgesChecked:!medido.plate && engine==='real' && root.listMeshes().length===1 && root.listMeshes()[0].listPrimitives().length===1,warnings,triangles,detail,clipped,openRatio,irregular,estimatedCm,review:warnings.length>0};
}

// Indicador técnico, no una comparación perceptual con el plato original.
// No altera las reglas de publicación ni anula advertencias.
export function puntuar(q,scan,engine,sizeMB){
  if(!q || !Number.isFinite(q.triangles))return null;
  const clamp=x=>Math.max(0,Math.min(1,x));
  const geometry=Math.round(15*clamp(q.triangles/2500)+
    (q.edgesChecked===false?10:20*(1-clamp(q.openRatio)))+
    (q.edgesChecked===false?5:10*(1-clamp(q.irregular/.02))));
  const texture=q.detail==null?0:Math.round(25*clamp(q.detail/5)+10*(1-clamp(q.clipped/.4)));
  const scale=scan.bottle ? (scan.heightCm>0?Math.round(10*(1-clamp(Math.abs(q.estimatedCm/scan.heightCm-1)/.08))):0)
    : (scan.engine==='real' && engine==='ia'?0:10);
  const mobile=sizeMB>0?Math.round(10*clamp((6-sizeMB)/3)):0;
  const parts=[['Geometría',geometry,45],['Textura',texture,35],[scan.bottle?'Proporción':'Método solicitado',scale,10],['Peso móvil',mobile,10]];
  if(!parts.every(([,value])=>Number.isFinite(value)))return null;
  return {score:parts.reduce((n,[,value])=>n+value,0),parts};
}
