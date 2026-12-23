import sharp from 'sharp';
import { readdir, copyFile, mkdtemp } from 'node:fs/promises';
import { join, basename } from 'node:path';

export async function medir(path) {
  const {data, info: {width:w, height:h}} = await sharp(path).rotate()
    .resize(320,320,{fit:'inside'}).removeAlpha().greyscale().raw().toBuffer({resolveWithObject:true});
  if (Math.min(w,h)<8) return null;
  let n=0, sum=0, square=0, clipped=0, detail=0;
  // Zona central para que la veta de la mesa no domine la puntuación.
  for(let y=Math.ceil(.12*h); y<Math.floor(.88*h); y++) {
    for(let x=Math.ceil(.12*w); x<Math.floor(.88*w); x++) {
      const i=y*w+x, v=data[i];
      n++; sum+=v; square+=v*v;
      if(v<6 || v>249) clipped++;
      const lap=4*v-data[i-1]-data[i+1]-data[i-w]-data[i+w];
      detail+=Math.min(lap*lap,4096);
    }
  }
  const mean=sum/n, contrast=Math.sqrt(Math.max(0,square/n-mean**2));
  if(mean<15 || mean>247 || contrast<6) return null;
  return {score:Math.sqrt(detail/n)*(1-.9*clipped/n), data,w,h};
}

function similar(a,b) {
  if(a.w!==b.w || a.h!==b.h) return false;
  let d=0;
  for(let i=0;i<a.data.length;i+=7) d+=Math.abs(a.data[i]-b.data[i]);
  return d/Math.ceil(a.data.length/7)<1.5;
}

export function elegir(frames) {
  if(!frames.length) throw Error('Sin fotos utilizables. Repite el escaneo con más luz y enfoque.');
  const best = list => list.reduce((a,b)=>a.score>=b.score?a:b);
  const groups = n => Array.from({length:n},(_,i)=>
    frames.slice(Math.floor(i*frames.length/n),Math.floor((i+1)*frames.length/n)));
  const ai=groups(Math.min(12,frames.length)).map(best);
  const keep=new Set(ai);
  for(const group of groups(Math.ceil(frames.length/4))) {
    const top=best(group);
    keep.add(top);
    for(const frame of group) {
      if(!similar(frame,top)) keep.add(frame);
    }
  }
  // No bajar de 20 tomas válidas si las había, ni descartar más del 25%.
  const floor=Math.min(frames.length,Math.max(20,Math.ceil(.75*frames.length)));
  for(const f of [...frames].sort((a,b)=>b.score-a.score)) {
    if(keep.size>=floor) break;
    keep.add(f);
  }
  return {ai,real:frames.filter(f=>keep.has(f))};
}

export async function seleccionar(dir) {
  const names=(await readdir(dir)).filter(n=>/\.(jpe?g|png|webp|avif|heic)$/i.test(n)).sort();
  // Limitar la presión de memoria de imágenes 4K y mantener el orden temporal.
  const valid=new Array(names.length);
  let next=0;
  async function medirSiguiente(){
   while(next<names.length){
    const index=next++, name=names[index];
    const path=join(dir,name);
    let quality;
    try { quality=await medir(path); }
    catch(e) { if(e.code) throw e; continue; }
    // El ZIP del servidor usa foto-001 para el índice 0. En trabajos
    // antiguos pueden faltar imágenes eliminadas por el motor anterior.
    const number=Number(/^foto-(\d+)\./i.exec(name)?.[1]);
    if(quality) valid[index]={path,index:number>0?number-1:index,...quality};
   }
  }
  await Promise.all(Array.from({length:Math.min(3,names.length)},medirSiguiente));
  const {ai,real}=elegir(valid.filter(Boolean));
  const ref=({path,index})=>({path,index});
  return {ai:ai.map(ref),real:real.map(ref),total:names.length};
}

export async function prepararFotos(selection,work) {
  const dir=await mkdtemp(join(work,'seleccion-'));
  for(let i=0;i<selection.real.length;i+=3){
    await Promise.all(selection.real.slice(i,i+3).map(({path})=>copyFile(path,join(dir,basename(path)))));
  }
  return dir;
}

export async function generarIA(selection,dir,generate) {
  const result=await generate(selection.ai.map(f=>f.path),dir);
  const chosen=selection.ai[result.bestFrame];
  if(!chosen) throw Error('Índice de foto de IA fuera de rango.');
  return {...result,bestFrame:chosen.index,engineUsed:'ia'};
}
