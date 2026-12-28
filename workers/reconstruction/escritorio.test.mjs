import test from 'node:test';
import assert from 'node:assert/strict';
import {cpuUsage,gpuReading,etapa,estimacion} from './app/servidor.mjs';
import {puntuar} from './movil.mjs';

test('CPU por diferencia entre muestras y lectura ausente',()=>{
 const a={total:800,idle:200};
 assert.equal(cpuUsage(a,{total:1000,idle:250}),75);
 assert.equal(cpuUsage(a,a),null);
});
test('GPU más ocupada, cero válido y controlador sin datos',()=>{
 assert.equal(gpuReading(' 0\r\n83\r\n'),83);
 assert.equal(gpuReading('0'),0);
 for(const s of ['','[N/A]','101','-5'])assert.equal(gpuReading(s),null);
});
test('RealityScan y COLMAP avanzan hasta el control final',()=>{
 for(const [total,tool] of [[3,'RealityScan'],[8,'COLMAP']]){
  let previous=0;
  for(let i=1;i<=total;i++){
    const s=etapa('11:45:21 📐 '+i+'/'+total+' tarea…');
    assert.equal(s.tool,tool);
    assert.ok(s.pct>previous);
    previous=s.pct;
  }
  assert.ok(previous<etapa('🔬 Control de calidad').pct);
 }
 assert.equal(etapa('✂ 3/3 enderezando el plato…').stage,3);
 assert.equal(etapa('│ 3/8 mensaje externo'),null);
 assert.equal(etapa('🤖 generando').tool,'TripoSR');
 assert.equal(etapa('🧩 Meshroom').tool,'Meshroom');
 assert.equal(etapa('⬇ descargando').stage,0);
 assert.equal(etapa('🔎 Seleccionando').stage,1);
});
test('tiempo estimado sin historial, con trabajos similares y al exceder la referencia',()=>{
 const job={startedAt:new Date(0).toISOString(),pct:.5,scan:{engine:'real',frames:60}};
 const h={engine:'real',frames:56,bottle:false,seconds:300};
 const history=[h,{...h,bottle:true},{...h,engine:'ia'},{...h,frames:10}];
 assert.equal(estimacion(job,[],150000).learned,0);
 assert.deepEqual(estimacion(job,history,150000),{elapsed:150,remaining:150,learned:1});
 assert.equal(estimacion(job,history,400000).remaining,400);
});
test('puntuación desglosada sin modificar las advertencias',()=>{
 const q={triangles:6000,openRatio:0,irregular:0,detail:6,clipped:0,estimatedCm:24,review:true};
 const scan={engine:'real',bottle:true,heightCm:24};
 const calc=(patch={},mb=2)=>puntuar({...q,...patch},scan,'real',mb);
 assert.equal(calc().score,100);
 assert.equal(calc({estimatedCm:30}).score,90);
 assert.equal(calc({detail:null}).score,65);
 assert.equal(calc({edgesChecked:false}).score,85);
 assert.equal(calc({openRatio:2,irregular:.5,triangles:0,detail:null,estimatedCm:50},8).score,0);
 assert.equal(puntuar(null,scan,'real',1),null);
 assert.equal(q.review,true);
});

import {meter,canPublish,deCaptura} from './app/servidor.mjs';
test('control de calidad y muestras tomadas solo durante el procesamiento',()=>{
 const hw={at:10,gpuAt:5,cpu:40,gpu:77,used:8};
 const finish=meter(hw,6);
 const record=finish({engine:'ia'},null,2506);
 assert.equal(record.seconds,2.5);
 assert.equal(record.cpu,40);
 assert.equal(record.gpu,null);
 assert.equal(record.ram,8);
 assert.equal(canPublish({score:40,likeness:60}),true);
 // Un local que revisa recibe también los que llevan avisos, nunca los que no se parecen.
 assert.equal(canPublish({likeness:70,warning:true},true),true);
 assert.equal(canPublish({likeness:null},true),true);
 assert.equal(canPublish({likeness:59},true),false);
 assert.equal(canPublish({failed:true},true),false);
 // La nota técnica no basta: sin parecido medido decide una persona.
 for(const x of [{score:100},{score:99,likeness:59},{likeness:92,warning:true},{likeness:99,failed:true},{likeness:null}])assert.equal(canPublish(x),false);
});
test('solo se devuelve al restaurante lo que se arregla repitiendo la toma',()=>{
 for(const m of ['No se pudo situar la cámara en las fotos','No se ve ningún plato sobre el tapete. Colócalo','Quedó muy poco del plato'])assert.equal(deCaptura(m),true);
 for(const m of ['spawn RealityScan.exe ENOENT','out of memory','No se puede conectar con https://x',undefined])assert.equal(deCaptura(m),false);
});

import {copiar,conservar,ultimaCopia} from './app/servidor.mjs';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const sha=b=>createHash('sha256').update(b).digest('hex');

/** Gastro IQ simulado: sirve la copia y sus archivos y cuenta lo que se le pide. */
function servidor(archivos){
  const pedidos=[],estado={archivos,fin:true,estropear:false,cabecera:null};
  const api=async(path,{method='GET',json}={})=>{
    pedidos.push(method+' '+path);
    if(json)estado.hecha=json;
    if(path.endsWith('/hecha'))return new Response('{}');
    if(path==='/api/worker/copia'){
      const lineas=[{gastroCopia:1},...estado.archivos.map((b,i)=>({s:i%2,t:'media',r:{id:'id-'+i,sha256:sha(b),size_bytes:b.length}})),{s:0,t:'dishes',r:{name:'"t":"media"'}},{fin:estado.fin}];
      const gz=gzipSync(lineas.map(x=>JSON.stringify(x)).join('\n'));
      return new Response(gz,{headers:{'x-sha256':estado.cabecera||sha(gz)}});
    }
    const i=Number(path.split('id-')[1]);
    return estado.archivos[i]?new Response(estado.estropear?Buffer.from('otra cosa'):estado.archivos[i]):new Response('',{status:404});
  };
  return {api,pedidos,estado};
}
test('copia diaria: guarda datos y archivos, no repite descargas y repara lo dañado',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'copias-'));
  try{
    const a=Buffer.from('foto uno'),b=Buffer.from('modelo dos');
    const s=servidor([a,b]);
    const r=await copiar({api:s.api,dir,now:new Date(2026,11,28,9)});
    assert.equal(r.archivos,2);
    assert.deepEqual((await readdir(dir)).sort(),['2026-12-28.json','2026-12-28.ndjson.gz','LEEME.txt','archivos']);
    assert.deepEqual(await readFile(join(dir,'archivos',sha(a).slice(0,2),sha(a))),a);
    assert.ok(s.pedidos.includes('GET /api/worker/copia/archivo/1/id-1'));
    assert.equal(s.estado.hecha.files,2);
    assert.equal((await ultimaCopia(dir)).archivos,2);
    s.pedidos.length=0;
    await writeFile(join(dir,'archivos',sha(b).slice(0,2),sha(b)),'roto');
    await copiar({api:s.api,dir,now:new Date(2026,11,29,9)});
    assert.deepEqual(s.pedidos.filter(p=>p.includes('archivo')),['GET /api/worker/copia/archivo/1/id-1'],'solo el dañado');
    assert.deepEqual(await readFile(join(dir,'archivos',sha(b).slice(0,2),sha(b))),b);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('una copia dañada, cortada o con un archivo alterado no se da por buena ni pisa la anterior',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'copias-'));
  try{
    const s=servidor([Buffer.from('x')]),now=new Date(2026,11,28,9);
    s.estado.cabecera='0'.repeat(64);await assert.rejects(copiar({api:s.api,dir,now}),/dañada/);
    s.estado.cabecera=null;s.estado.fin=false;await assert.rejects(copiar({api:s.api,dir,now}),/incompleta/);
    s.estado.fin=true;s.estado.estropear=true;await assert.rejects(copiar({api:s.api,dir,now}),/archivo llegó dañado/);
    assert.equal(await ultimaCopia(dir),null);
    await assert.rejects(copiar({api:async()=>new Response('',{status:404}),dir,now}),/todavía no ofrece/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('conserva 14 días y el primero de cada mes; solo borra archivos suyos que ya no usa nadie',async()=>{
  const dias=[];for(let d=new Date(2025,8,1);d<new Date(2026,11,29);d.setDate(d.getDate()+1))dias.push(d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'));
  const quedan=conservar(dias);
  assert.ok(quedan.has('2026-12-15')&&quedan.has('2026-12-28')&&quedan.has('2026-12-01')&&quedan.has('2026-01-01'));
  assert.ok(!quedan.has('2026-12-14')&&!quedan.has('2025-12-01')&&!quedan.has('2026-06-02'));
  assert.equal(quedan.size,14+12);
  const dir=await mkdtemp(join(tmpdir(),'copias-'));
  try{
    const vieja=Buffer.from('plato retirado'),actual=Buffer.from('plato actual'),s=servidor([vieja]);
    const hay=b=>readFile(join(dir,'archivos',sha(b).slice(0,2),sha(b))).then(()=>true,()=>false);
    await copiar({api:s.api,dir,now:new Date(2026,0,2)}); // primero de su mes: se queda
    s.estado.archivos=[actual];
    await writeFile(join(dir,'mis-notas.txt'),'no tocar');
    for(let i=1;i<=20;i++)await copiar({api:s.api,dir,now:new Date(2026,11,i)});
    assert.equal(await hay(vieja),true);
    for(let m=1;m<=12;m++)await copiar({api:s.api,dir,now:new Date(2027,m,3)});
    assert.equal(await hay(vieja),false,'ninguna copia conservada la usa');
    assert.equal(await hay(actual),true);
    assert.equal(await readFile(join(dir,'mis-notas.txt'),'utf8'),'no tocar');
    // Un manifiesto ilegible: no se borra nada por si acaso.
    await writeFile(join(dir,'2027-12-01.json'),'{');s.estado.archivos=[vieja];
    await copiar({api:s.api,dir,now:new Date(2027,11,20)});
    assert.equal(await hay(actual),true);
  }finally{await rm(dir,{recursive:true,force:true});}
});
