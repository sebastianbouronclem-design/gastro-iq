import {test,after,before} from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import QRCode from 'qrcode';
import {createApp} from '../server.mjs';
import {closeDb} from '../lib/db.mjs';
import {PRESETS} from '../../carta-lab/theme.mjs';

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
    SESSION_SECRET:'solo-pruebas',ADMIN_PASSWORD:password,SUPERADMIN_USER_ID:'1'});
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
  assert.deepEqual(Buffer.from(await qr.arrayBuffer()),await QRCode.toBuffer(base+A+'/?mesa=3',{errorCorrectionLevel:'H',margin:2,width:1024}));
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
