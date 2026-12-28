// Entrega de modelos 3D: versión para iPhone (Quick Look) y descargas que se pueden reanudar.
import { UUID } from '../base/comun.mjs';
import { toBuffer } from '../base/db.mjs';

// Una conversión por modelo. Memoria limitada y sin escribir en Neon.
export function quickRoute(getMobile,convert){
  const cache=new Map(),pending=new Map();
  let size=0;
  async function build(id,key){
    const media=await getMobile(id);
    if(!media)return null;
    const data=toBuffer(await convert(media.bytes));
    if(data.length>6000000)return null;
    cache.set(key,data);
    size+=data.length;
    while(size>12000000||cache.size>16){
      const key=cache.keys().next().value;
      size-=cache.get(key).length;
      cache.delete(key);
    }
    return data;
  }
  return async(req,res)=>{
    const id=req.params.id;
    if(!UUID.test(id))return res.status(404).end();
    const key=(req.baseUrl||'')+'/'+id;
    let data=cache.get(key);
    if(!data){
      if(!pending.has(key)){
        if(pending.size>=2)return res.status(503).end();
        pending.set(key,build(id,key).catch(err=>{console.warn('[iphone] sin versión para Quick Look:',err.message);return null;}).finally(()=>pending.delete(key)));
      }
      data=await pending.get(key);
    }
    if(!data)return res.status(404).end();
    // El identificador del GLB es inmutable. No usar el ETag de un rango parcial.
    res.set('ETag','"usdz-v2-'+id+'"');
    res.set({'Content-Type':'model/vnd.usdz+zip','Cache-Control':res.locals?.mediaCache||'public, max-age=86400','Accept-Ranges':'bytes'});
    sendRanges(req,res,data);
  };
}

// Android y Quick Look pueden reanudar una descarga con el ETag de la pieza completa.
export function sendRanges(req,res,data){
    if(req.fresh)return res.status(304).end();
    if(req.headers.range && (!req.headers['if-range'] || req.headers['if-range']===res.get('ETag'))){
      const ranges=req.range(data.length);
      if(ranges===-1)return res.status(416).set('Content-Range','bytes */'+data.length).end();
      if(ranges.type==='bytes' && ranges.length===1){
        const {start,end}=ranges[0];
        return res.status(206).set('Content-Range',`bytes ${start}-${end}/${data.length}`).send(data.subarray(start,end+1));
      }
    }
    res.send(data);
}
