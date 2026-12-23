// Exportación acotada de las copias móviles estáticas de Gastro IQ.
import {NodeIO} from '@gltf-transform/core';
import {zipSync, strToU8} from 'fflate';

function pack(files) {
  const entries={};
  let offset=0;
  for(const [name,data] of Object.entries(files)){
    // Cada entrada USDZ empieza en un múltiplo de 64, sin compresión.
    offset+=30+name.length+4;
    const padding=(64-offset%64)%64;
    entries[name]=[data,{extra:{1986:new Uint8Array(padding)}}];
    offset+=padding+data.length;
  }
  return Buffer.from(zipSync(entries,{level:0,mtime:new Date(2020,0,1)}));
}

function requireValid(ok){if(!ok)throw Error('Usar conversión local');}
function num(n,digits=7){requireValid(Number.isFinite(n));return Number(n.toFixed(digits));}
function tuples(a,convert,digits=5){
  const values=[],v=[];
  for(let i=0;i<a.getCount();i++)values.push('('+convert(a.getElement(i,v)).map(n=>num(n,digits)).join(',')+')');
  return '['+values.join(',')+']';
}

export async function quickLook(bytes){
  requireValid(bytes.length<=3000000);
  const doc=await new NodeIO().readBinary(bytes);
  const root=doc.getRoot(), scene=root.getDefaultScene()||root.listScenes()[0];
  const files={}, textures=new Map();
  let count=0, vertices=0, triangles=0;
  let usd=`#usda 1.0
(
 defaultPrim = "Gastro"
 metersPerUnit = 1
 upAxis = "Y"
)
def Xform "Gastro" {
`;
  function texture(t){
    requireValid(t?.getMimeType()==='image/jpeg');
    if(!textures.has(t)){
      const name='t'+textures.size+'.jpg';
      files[name]=t.getImage();
      textures.set(t,name);
    }
    return textures.get(t);
  }
  scene.traverse(node=>{
    if(!node.getMesh())return;
    const m=node.getWorldMatrix();
    // Los GLB compactados tienen escala uniforme positiva y traslación.
    requireValid([1,2,4,6,8,9].every(i=>Math.abs(m[i])<1e-7) && m[0]>0 &&
      Math.abs(m[0]-m[5])+Math.abs(m[5]-m[10])<1e-7);
    for(const p of node.getMesh().listPrimitives()){
      const mat=p.getMaterial(), idx=p.getIndices(), pos=p.getAttribute('POSITION'),
        normal=p.getAttribute('NORMAL'), uv=p.getAttribute('TEXCOORD_0');
      requireValid(++count<=16 && p.getMode()===4 && idx && pos && normal && uv && mat &&
        mat.getAlphaMode()==='OPAQUE' && mat.getBaseColorFactor().every(c=>c===1) &&
        mat.getMetallicFactor()===0 && !mat.getNormalTexture() && !mat.getEmissiveTexture());
      vertices+=pos.getCount(); triangles+=idx.getCount()/3;
      requireValid(vertices<=45000 && triangles<=30000 && Number.isInteger(triangles));
      const base='/Gastro/M'+count, rgb=texture(mat.getBaseColorTexture());
      const rough=mat.getMetallicRoughnessTexture();
      requireValid(!rough||mat.getRoughnessFactor()===1);
      const sampler=(name,img,space)=>`
  def Shader "${name}" {
   uniform token info:id = "UsdUVTexture"
   asset inputs:file = @${img}@
   token inputs:sourceColorSpace = "${space}"
   float2 inputs:st.connect = <${base}/UV.outputs:result>
   float3 outputs:rgb
   float outputs:g
  }`;
      usd+=` def Mesh "Objeto${count}" (
  prepend apiSchemas = ["MaterialBindingAPI"]
 ) {
  uniform token subdivisionScheme = "none"
  bool doubleSided = true
  int[] faceVertexCounts = [${'3,'.repeat(idx.getCount()/3).slice(0,-1)}]
  int[] faceVertexIndices = [${idx.getArray().join(',')}]
  point3f[] points = ${tuples(pos,v=>v.map((x,i)=>x*m[5*i]+m[12+i]))}
  normal3f[] normals = ${tuples(normal,v=>v,4)} (interpolation = "vertex")
  texCoord2f[] primvars:st = ${tuples(uv,([u,v])=>[u,1-v])} (interpolation = "vertex")
  rel material:binding = <${base}>
 }
 def Material "M${count}" {
  token outputs:surface.connect = <${base}/PBR.outputs:surface>
  def Shader "PBR" {
   uniform token info:id = "UsdPreviewSurface"
   color3f inputs:diffuseColor.connect = <${base}/Color.outputs:rgb>
   float inputs:metallic = 0
   float inputs:roughness${rough?'.connect = <'+base+'/R.outputs:g>':' = '+num(mat.getRoughnessFactor())}
   token outputs:surface
  }
  def Shader "UV" {
   uniform token info:id = "UsdPrimvarReader_float2"
   string inputs:varname = "st"
   float2 outputs:result
  }${sampler('Color',rgb,'sRGB')}${rough?sampler('R',texture(rough),'raw'):''}
 }
`;
    }
  });
  requireValid(count>0);
  return pack({'modelo.usda':strToU8(usd+'}\n'),...files});
}

// Una conversión por modelo. Memoria limitada y sin escribir en Neon.
export function quickRoute(getMobile){
  const cache=new Map(),pending=new Map();
  let size=0;
  async function build(id,key){
    const media=await getMobile(id);
    if(!media)return null;
    const data=await quickLook(media.bytes);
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
    if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))return res.status(404).end();
    const key=(req.baseUrl||'')+'/'+id;
    let data=cache.get(key);
    if(!data){
      if(!pending.has(key)){
        if(pending.size>=2)return res.status(503).end();
        pending.set(key,build(id,key).catch(()=>null).finally(()=>pending.delete(key)));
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
