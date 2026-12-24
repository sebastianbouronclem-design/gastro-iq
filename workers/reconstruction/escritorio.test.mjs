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
