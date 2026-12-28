import {test,after,before} from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import QRCode from 'qrcode';
import { createApp } from '../server.mjs';
import { closeDb } from '../lib/base/db.mjs';
import { PRESETS } from '../../carta-lab/theme.mjs';

let base,server,root,a,b;
const email='persona@example.test';
const password='clave-privada';
const admin='/api/admin/';
const registry=admin+'restaurants';
function request(path,cookie='',method='GET',data){
  const headers={Origin:base,Cookie:cookie};
  let body=data;
  if(data && !(data instanceof FormData)){
    headers['Content-Type']='application/json';
    body=JSON.stringify(data);
  }
  return fetch(base+path,{headers,body,method});
}
async function ok(response,status=200){
  const r=await response;
  if(r.status!==status)assert.fail(r.url+' '+r.status+' '+(await r.text()).slice(0,200));
  return r;
}
const json=async(...args)=>(await ok(...args)).json();
const cookieOf=async response=>(await ok(response)).headers.get('set-cookie').split(';')[0];
const activate=(path,link,pw=password)=>request(path+admin+'invite','','POST',{code:link.split('=')[1],password:pw});
const create=slug=>request(registry,root,'POST',{slug,name:'Local '+slug,email});
before(async()=>{
  const app=await createApp({DATABASE_URL:'pglite:memory',NODE_ENV:'test',SEED:'false',
    SESSION_SECRET:'solo-pruebas',ADMIN_PASSWORD:password,SUPERADMIN_USER_ID:'1',REGISTRO_ABIERTO:'1'});
  server=app.listen(0);
  base='http://127.0.0.1:'+server.address().port;
  root=await cookieOf(request(admin+'login','','POST',{email,password}));
});
after(async()=>{server.close();await closeDb();});
const A='/r/sol',B='/r/luna';

test('alta privada, renovación, uso único y sesiones por local',async()=>{
  await ok(request(registry),401);
  const sol=await json(create('sol'),201);
  const luna=await json(create('luna'),201);
  await ok(create('sol'),409);
  assert.equal(sol.menu,base+A+'/');
  assert.ok(sol.link.startsWith(sol.panel+'#invitacion='));
  await ok(request(A+admin+'login','','POST',{email,password}),401);
  await ok(request(A+admin+'setup','','POST',{}),404);
  const rows=(await json(request(registry,root))).restaurants;
  assert.equal(rows.length,2);
  const id=rows.find(x=>x.slug==='sol').owners[0].id;
  const fresh=await json(request(registry+'/sol/invite',root,'POST',{id}));
  assert.equal((await activate(A,sol.link)).ok,false);
  assert.equal((await activate(B,fresh.link)).ok,false);
  const both=await Promise.all([activate(A,fresh.link),activate(A,fresh.link)]);
  assert.equal(both.filter(x=>x.ok).length,1);
  a=await cookieOf(both.find(x=>x.ok));
  b=await cookieOf(activate(B,luna.link,'distinta-123'));
  await ok(request(registry+'/sol/invite',root,'POST',{id}),409);
  await ok(request(A+registry,a),403);
  await ok(request(A+admin+'users',root),401);
  await ok(request(B+admin+'users',a),401);
  await ok(request(B+admin+'users',b.split('=')[0]+'='+a.split('=')[1]),401);
  await ok(request(B+admin+'login','','POST',{email,password}),401);
  await ok(request('/r/ausente/menu.json'),404);
  await ok(request('/r/sol/panel/'));
});

test('el equipo edita platos, sin privilegios de propietario ni de plataforma',async()=>{
  const invite=await json(request(A+admin+'users',a,'POST',{email:'chef@example.test'}),201);
  const staff=await cookieOf(activate(A,invite.link));
  await ok(request(A+admin+'dishes',staff));
  await ok(request(A+admin+'users',staff),403);
  for(const path of ['settings','design','languages'])await ok(request(A+admin+path,staff,'PUT',{}),403);
  await ok(request(A+admin+'worker/token',staff,'POST'),403);
  const {token}=await json(request(A+admin+'worker/token',a,'POST'));
  const headers={Authorization:'Bearer '+token};
  await ok(fetch(base+A+'/api/worker/queue',{headers}));
  assert.equal((await fetch(base+B+'/api/worker/queue',{headers})).ok,false);
  const other=await json(request(admin+'users',root,'POST',{email:'otro@example.test',isOwner:true}),201);
  const owner=await cookieOf(activate('',other.link));
  await ok(request(registry,owner),403);
  await ok(request(admin+'users/1/invite',owner,'POST'),403);
  await ok(request(A+admin+'users/'+invite.user.id,a,'DELETE'),204);
  await ok(request(A+admin+'dishes',staff),401);
});

test('dos cartas concurrentes con igual plato, temas, logo, QR y fotos privados',async()=>{
  const photo=await sharp({create:{width:100,height:100,channels:3,background:'red'}}).jpeg().toBuffer();
  async function publish(path,c,price,theme){
    const f=new FormData();
    f.set('name','Tarta');
    f.set('price',price);
    f.set('published','true');
    f.set('noAllergens','true');
    f.set('photo',new Blob([photo],{type:'image/jpeg'}),'tarta.jpg');
    await json(request(path+admin+'dishes',c,'POST',f),201);
    await json(request(path+admin+'design',c,'PUT',theme));
    return json(request(path+'/menu.json'));
  }
  const [sol,luna]=await Promise.all([publish(A,a,'12',PRESETS.fresco),publish(B,b,'8',PRESETS.bistro)]);
  assert.equal(sol.restaurant.name,'Local sol');
  assert.equal(luna.restaurant.name,'Local luna');
  assert.equal(sol.dishes.length,1);
  assert.equal(luna.dishes.length,1);
  assert.equal(sol.dishes[0].id,luna.dishes[0].id);
  assert.notEqual(sol.dishes[0].priceCents,luna.dishes[0].priceCents);
  assert.equal((await json(request('/menu.json'))).dishes.length,0);
  assert.notEqual(await (await request(A+'/theme.css')).text(),await (await request(B+'/theme.css')).text());
  const form=new FormData();
  form.set('photo',new Blob([photo]),'logo.jpg');
  const {logo}=await json(request(A+admin+'design/logo',a,'POST',form));
  await ok(request(A+logo));
  await ok(request(B+logo,b),404);
  assert.equal((await json(request(B+'/menu.json'))).restaurant.logo,null);
  const qr=await ok(request(A+admin+'qr?mesa=3',a));
  const {url}=await json(request(A+admin+'qr/link',a));
  assert.ok(url.startsWith(base+'/q/'));
  assert.deepEqual(Buffer.from(await qr.arrayBuffer()),await QRCode.toBuffer(url+'?mesa=3',{errorCorrectionLevel:'H',margin:2,width:1024}));
  const photoPath=A+'/'+sol.dishes[0].poster;
  await ok(request(photoPath));
  await ok(request(A+admin+'dishes/'+sol.dishes[0].id+'/published',a,'PATCH',{published:false}));
  await ok(request(photoPath),404);
  assert.match((await ok(request(photoPath,a))).headers.get('cache-control'),/no-store/);
  assert.equal((await json(request(B+'/menu.json'))).dishes.length,1);
});

test('la suspensión conserva la carta e invalida las sesiones antiguas',async()=>{
  const toggle=active=>ok(request(registry+'/sol',root,'PATCH',{active}));
  await toggle(false);
  await ok(request(A+'/menu.json'),403);
  await ok(request(A+admin+'dishes',a),403);
  await ok(request(B+admin+'dishes',b));
  await toggle(true);
  await ok(request(A+admin+'dishes',a),401);
  await ok(request(A+admin+'login','','POST',{email,password}));
  assert.equal((await json(request(A+'/menu.json'))).restaurant.name,'Local sol');
});

test('QR impreso conserva mesa y destino tras editar, suspender y reactivar',async()=>{
  a=await cookieOf(request(A+admin+'login','','POST',{email,password}));
  const {url}=await json(request(A+admin+'qr/link',a));
  const redirect=()=>fetch(url+'?mesa=Patio_4',{redirect:'manual'});
  assert.notEqual(url,(await json(request(B+admin+'qr/link',b))).url);
  await ok(request(A+admin+'settings',a,'PUT',{name:'Nueva terraza'}));
  assert.equal((await json(request(A+admin+'qr/link',a))).url,url);
  const response=await redirect();
  assert.equal(response.headers.get('location'),A+'/?qr=1&mesa=Patio_4');
  assert.match(response.headers.get('cache-control'),/no-store/);
  assert.match((await ok(request(A+admin+'qr?format=svg',a))).headers.get('content-type'),/svg/);
  await ok(request(A+admin+'qr?mesa=mesa%20larga',a),400);
  await ok(request(registry+'/sol',root,'PATCH',{active:false}));
  await ok(redirect(),403);
  await ok(request(registry+'/sol',root,'PATCH',{active:true}));
  assert.equal((await redirect()).headers.get('location'),A+'/?qr=1&mesa=Patio_4');
  a=await cookieOf(request(A+admin+'login','','POST',{email,password}));
});

test('estadísticas de QR, mesas y platos separadas por restaurante',async()=>{
  for(const type of ['menu_open','dish_view','ar_click']){
    await ok(request(B+'/api/events','','POST',{type,qr:true,dishId:'tarta',mesa:'6'}),204);
  }
  const report=await json(request(B+admin+'stats?days=7',b));
  assert.equal(report.days,7);
  assert.equal(report.totals.qr,1);
  assert.equal(report.previous.qr,0);
  assert.deepEqual(report.tables,[{mesa:'6',opens:1,qr:1,views:1,clicks:1}]);
  assert.equal(report.perDish[0].ar_clicks,1);
  assert.deepEqual(await json(request(registry+'/luna/stats?days=7',root)),report);
  assert.equal((await json(request(A+admin+'stats',a))).tables.length,0);
  await ok(request(A+registry+'/luna/stats',a),403);
});

test('una laptop recibe dos trabajos con el mismo ID local y devuelve cada resultado al local correcto',async()=>{
  const {token}=await json(request(admin+'worker/token',root,'POST'));
  const motor=(path,data)=>fetch(base+'/api/worker/'+path,{
    method:data?'POST':'GET',headers:{Authorization:'Bearer '+token,...(data instanceof FormData?{}:{'content-type':'application/json'})},
    body:data instanceof FormData?data:JSON.stringify(data)
  });
  const mode=(slug,enabled)=>request(registry+'/'+slug+'/motor',root,'PUT',{enabled});
  await ok(mode('sol',true),409);
  await ok(request(A+admin+'worker/token',a,'DELETE'),204);
  await ok(mode('sol',true));
  await ok(mode('luna',true));
  await ok(request(A+admin+'worker/token',a,'POST'),409);
  await ok(motor('heartbeat',{name:'privado',engines:['real','ia'],bottle:true}));
  const info=await json(request(A+admin+'worker',a));
  assert.equal(info.machine.name,'Gastro IQ');
  assert.equal(info.online,true);
  assert.equal(info.central,true);
  for(const [path,cookie] of [[A,a],[B,b]])await ok(request(path+admin+'dishes/tarta/scan-foto',cookie,'POST',{widthCm:23}),202);
  const [first,second]=(await json(motor('queue'))).pending;
  assert.equal(first.restaurant,'sol');
  assert.equal(second.restaurant,'luna');
  assert.notEqual(first.id,second.id);
  const engines=['ia'];
  const scan=await json(motor('claim',{engines}));
  assert.equal(scan.id,first.id);
  await ok(mode('sol',false),409);
  await ok(motor('claim',{engines,scanId:first.id}),204);
  const path='scans/'+first.id+'/';
  await ok(motor(path+'keep',{}));
  const zip=await ok(motor(path+'frames.zip'));
  assert.equal(Buffer.from(await zip.arrayBuffer()).subarray(0,2).toString(),'PK');
  await ok(motor(path+'release',{}));
  await ok(motor('claim',{engines,scanId:first.id}));
  const {readFile}=await import('node:fs/promises');
  const file=await readFile(new URL('../../carta-lab/models/postre.glb',import.meta.url));
  const f=new FormData();
  f.set('model',new Blob([file]),'modelo.glb');
  const usage={id:crypto.randomUUID(),engine:'TripoSR',seconds:360,cpu:45,gpu:83,ram:8.7,texture:'2048x2048',selected:1,score:74};
  await ok(motor(path+'usage',usage));
  await ok(motor(path+'usage',usage));
  // Sin nadie delante: lo que no se parece a sus fotos se rechaza; lo demás llega como borrador para el local.
  f.set('automatic','true');
  f.set('usage',JSON.stringify({...usage,likeness:40}));
  await ok(motor(path+'result',f),409);
  f.set('usage',JSON.stringify(usage));
  assert.equal((await json(motor(path+'result',f))).pending,true);
  let mine=(await json(request(A+admin+'dishes',a))).dishes[0];
  assert.equal(mine.model,null,'la carta no cambia hasta que el restaurante lo aprueba');
  assert.ok(mine.draft.model);
  await ok(request(B+admin+'dishes/tarta/modelo/aprobar',b,'POST'),409);
  await ok(request(A+'/'+mine.draft.model),404);
  await ok(request(A+'/'+mine.draft.model,a));
  await ok(request(A+admin+'dishes/tarta/modelo/aprobar',a,'POST'));
  const report=await json(motor('usage'));
  const local=report.find(r=>r.slug==='sol');
  assert.equal(local.totals.attempts,1);
  assert.equal(local.totals.seconds,360);
  assert.equal(local.products[0].score,74);
  assert.equal(local.products[0].gpu,83);
  assert.equal(local.products[0].input_bytes,file.length);
  assert.ok((await json(request(A+admin+'dishes',a))).dishes[0].model);
  assert.equal((await json(request(B+admin+'dishes',b))).dishes[0].model,null);
  await ok(request(registry+'/luna',root,'PATCH',{active:false}));
  assert.equal((await json(motor('queue'))).pending.length,0);
  await ok(motor('claim',{engines,scanId:second.id}),404);
  await ok(request(registry+'/luna',root,'PATCH',{active:true}));
  await ok(motor('claim',{engines,scanId:second.id}));
  await ok(motor('scans/'+second.id+'/fail',{discarded:true}));
  await ok(mode('luna',false));
  await ok(motor('scans/'+second.id+'/keep',{}),404);
});

test('consumo, alertas, límites informativos y archivos de revisión aislados',async()=>{
  b=await cookieOf(request(B+admin+'login','','POST',{email,password:'distinta-123'}));
  const path=registry+'/sol/usage';
  await ok(request(A+admin+'usage/all',a),403);
  await ok(request(A+admin+'usage/limits',a,'PUT',{models:9}),403);
  await ok(request(path+'/limits',root,'PUT',{models:-1}),400);
  await ok(request(path+'/limits',root,'PUT',{models:1,minutes:7,watts:200,tariff:0.5,currency:'PEN'}));
  const report=await json(request(path,root));
  assert.equal(report.totals.cost,0.01);
  assert.equal(report.totals.models,1);
  assert.equal(report.versions.length,1);
  assert.deepEqual(report.alerts.map(x=>x.level).sort(),[100,80]);
  const local=await json(request(A+admin+'usage',a));
  assert.equal(local.totals.minutes,6);
  assert.equal(local.products[0].score,74);
  assert.equal(local.products[0].texture,'2048x2048');
  for(const k of ['tariff','cpu','gpu','ram','watts','cost'])assert.ok(!JSON.stringify(local).includes('"'+k+'"'));
  const id=report.products[0].model_id;
  const file='/model/'+id;
  await ok(request(path+file,root));
  await ok(request(B+admin+'usage'+file,b),404);
  await ok(request(B+registry+'/sol/usage'+file,b),403);
  await ok(request(path+'/review/'+id,root,'POST'));
  assert.ok((await json(request(A+admin+'usage',a))).products[0].reviewed_at);
  const sites=await json(request(admin+'usage/all',root));
  assert.equal(sites.length,3);
  assert.equal(sites.find(r=>r.slug==='luna').totals.failures,1);
  await ok(request(path+'/regenerate/tarta',root,'POST'),202);
  assert.ok((await json(request(path,root))).totals.inputs>0);
});

test('registro abierto, sesión aislada, reingreso y motor compartido sin credenciales para el local',async()=>{
  const {token}=await json(request(admin+'worker/token',root,'POST'));
  const motor=(path,data)=>fetch(base+'/api/worker/'+path,{
    method:data?'POST':'GET',headers:{Authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(data)
  });
  await ok(motor('heartbeat',{name:'equipo de prueba',engines:['real','ia'],bottle:true}));
  const register=admin+'register';
  const body={name:'Café Azul',email:'Propietario@ejemplo.test',password,slug:'sol',is_owner:false,superadmin:true};
  await ok(request('/registro'));
  await ok(request(A+register,a,'POST',body),404);
  await ok(request(register,'','POST',{...body,password:'123'}),400);
  await ok(fetch(base+register,{method:'POST'}),403);
  const responses=await Promise.all([request(register,'','POST',body),request(register,'','POST',{...body,email:body.email.toLowerCase()})]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[201,409]);
  const response=responses.find(r=>r.ok);
  const account=await response.json();
  assert.deepEqual(Object.keys(account).sort(),['ok','panel']);
  assert.match(account.panel,/^\/r\/cafe-azul-[a-f0-9]{12}\/panel\/$/);
  const path=account.panel.slice(0,-7);
  const cookie=response.headers.get('set-cookie').split(';')[0];
  assert.ok(response.headers.get('set-cookie').includes('Path='+path+'/;'));
  const session=await json(request(path+admin+'session',cookie));
  assert.equal(session.loggedIn,true);
  assert.equal(session.user.superadmin,false);
  assert.equal(session.user.isOwner,true);
  await ok(request(path+registry,cookie),403);
  await ok(request(A+admin+'dishes',cookie),401);
  await ok(request(admin+'dishes',cookie),401);
  const w=await json(request(path+admin+'worker',cookie));
  assert.ok(w.online&&w.paired&&w.central);
  assert.equal(w.machine.name,'Gastro IQ');
  await ok(request(path+admin+'worker/token',cookie,'POST'),409);
  const other=await ok(request(register,'','POST',{email:'otro@ejemplo.test',password}),201);
  const path2=(await other.json()).panel.slice(0,-7);
  await ok(request(path2+admin+'dishes',cookie),401);
  assert.equal((await json(request(path2+'/menu.json'))).restaurant.name,'Mi restaurante');
  const f=new FormData();
  f.set('name','Café');f.set('price','5');f.set('published','true');f.set('noAllergens','true');
  const dish=await json(request(path+admin+'dishes',cookie,'POST',f),201);
  const scan=await json(request(path+admin+'dishes/'+dish.id+'/captura',cookie,'POST'),201);
  const frames=new FormData();
  const photo=await sharp({create:{width:90,height:90,channels:3,background:'red'}}).jpeg().toBuffer();
  frames.set('fotos',new Blob([photo],{type:'image/jpeg'}),'foto.jpg');
  await ok(request(path+admin+'capturas/'+scan.id+'/fotos',cookie,'POST',frames));
  await ok(request(path+admin+'capturas/'+scan.id+'/listo',cookie,'POST',{expected:1}),202);
  assert.ok((await json(motor('queue'))).pending.some(r=>r.restaurant===path.slice(3)));
  assert.equal((await json(request(path2+'/menu.json'))).dishes.length,0);
  await ok(request(path+admin+'logout',cookie,'POST'));
  const login=()=>request(admin+'login','','POST',{...body,directory:true});
  await ok(request(admin+'login','','POST',{...body,password:'no-valida',directory:true}),401);
  const reentry=await ok(login());
  assert.equal((await reentry.json()).panel,account.panel);
  await ok(request(path+admin+'dishes',reentry.headers.get('set-cookie').split(';')[0]));
  await ok(request(registry+'/'+path.slice(3),root,'PATCH',{active:false}));
  await ok(login(),401);
});
