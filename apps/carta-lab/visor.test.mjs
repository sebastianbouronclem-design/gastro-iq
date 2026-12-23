import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('./visor.js', import.meta.url),'utf8');
const { limitePerfil, montarVisor, compararCm, perspectiva, protegerXR, sombraContacto, escalaXR } = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
function setup(gpu=()=>true,mobileModel,quick=false) {
  globalThis.document=new EventTarget();globalThis.window=new EventTarget();window.matchMedia=()=>({matches:true});
  if(quick)document.createElement=()=>({relList:{supports:t=>t==='ar'}});
  function el(tag, attrs={}) {
    return Object.assign(new EventTarget(), attrs, {
      tag, classList:{add(){},remove(){}},focus(){},children:[], append(...nodes){this.children.push(...nodes)},
      setAttribute(k,v){this[k]=v}, removeAttribute(k){delete this[k]}, remove(){this.removed=true},
      emit(type,detail={}){this.dispatchEvent(Object.assign(new Event(type),{detail}))},
    });
  }
  const box=el('div'), note=el('p');
  montarVisor({box,note,el,gpu,dish:{id:1,poster:'foto',model:'modelo',mobileModel},track(){},t:k=>k,spinModel(){}});
  return {box,note,nodes:box.children};
}
test('sin WebGL queda foto, aviso y reintento',()=>{
  const {nodes,note}=setup(()=>false);
  assert.equal(nodes.length,4);
  assert.ok(!nodes[0].hidden && !nodes[2].hidden);
  assert.equal(note.textContent,'viewerError');
});
test('la foto permanece hasta la carga, se puede recuperar y hay respaldo al fallar',()=>{
  const {nodes}=setup();
  const [photo,status,retry,toggle,v]=nodes;
  assert.ok(!photo.hidden && v.children[0].disabled);
  v.emit('progress',{totalProgress:.51});
  assert.match(status.textContent,/50%/);
  v.emit('load');
  assert.ok(photo.hidden && status.hidden && !v.children[0].disabled);
  toggle.emit('click');
  assert.ok(!photo.hidden);
  v.emit('error');
  assert.ok(!retry.hidden && v.removed && !photo.hidden);
  retry.emit('click');
  v.emit('load');
  assert.ok(!photo.hidden);
  nodes.at(-1).emit('load');
  assert.ok(photo.hidden);
});
test('AR fallida devuelve el control al comensal',async()=>{
  globalThis.document=new EventTarget();
  globalThis.window=new EventTarget();window.matchMedia=()=>({matches:true});
  const {nodes,note}=setup();
  const v=nodes.at(-1),button=v.children[0];
  v.canActivateAR=true;
  let calls=0;
  v.activateAR=()=>{calls++};
  v.emit('load');button.emit('click');button.emit('click');await Promise.resolve();
  assert.equal(calls,1);
  assert.ok(button.disabled);
  v.emit('ar-status',{status:'failed'});
  assert.ok(!button.disabled && !note.hidden);
  assert.equal(note.textContent,'arFailed');
});
test('comparación con regla física y coma decimal',()=>{
  assert.equal(compararCm(26.5,'26,5').porcentaje,0);
  assert.equal(compararCm(25,26).diferencia,-1);
  for(const v of ['',0,-3,'sin medir','Infinity']) assert.equal(compararCm(26,v),null);
});
test('la escala AR permite pellizcar y solo permite superficies horizontales',()=>{
  const v=setup().nodes.at(-1);
  assert.equal(v['ar-scale'],'auto');
  assert.equal(v['ar-placement'],'floor');
  v.emit('load');
});
test('en móvil carga solo la copia y vuelve al original si falla',()=>{
  const {nodes}=setup(()=>true,'ligero');
  assert.equal(nodes.at(-1).src,'ligero');
  nodes.at(-1).emit('error');
  assert.equal(nodes.at(-1).src,'modelo');
  nodes.at(-1).emit('load');
});
test('si la conversión AR rechaza la apertura se puede reintentar sin esperar',async()=>{
  const {nodes,note}=setup();
  const v=nodes.at(-1),button=v.children[0];
  v.canActivateAR=true;
  v.activateAR=async()=>{throw Error('export')};
  v.emit('load');
  button.emit('click');
  await Promise.resolve();
  assert.equal(note.textContent,'arFailed');
  assert.equal(button.disabled,false);
});

test('Safari usa el USDZ verificado y vuelve a conversión local tras error',async t=>{
  const id='01234567-89ab-cdef-1234-567890abcdef';
  const prev=globalThis.fetch;
  t.after(()=>{globalThis.fetch=prev});
  globalThis.fetch=async(url,opts)=>{
    assert.equal(url,'quick/'+id+'.usdz');
    assert.equal(opts.method,'HEAD');
    return new Response(null,{headers:{'Content-Type':'model/vnd.usdz+zip'}});
  };
  const v=setup(()=>true,'mobile/'+id+'.glb',true).nodes.at(-1);
  v.emit('load');
  await Promise.resolve();
  assert.equal(v['ios-src'],'quick/'+id+'.usdz');
  v.emit('ar-status',{status:'failed'});
  assert.equal(v['ios-src'],undefined);
  assert.equal(v.children[0].disabled,false);
  globalThis.fetch=async()=>new Response(null,{status:404});
  const other=setup(()=>true,'mobile/'+id+'.glb',true).nodes.at(-1);
  other.emit('load');
  await Promise.resolve();
  assert.equal(other['ios-src'],undefined);
});

test('clasifica por malla, respeta el modo botella y deja el giro horizontal libre',()=>{
  const dish={dimensions:{heightCm:6.8,widthCm:26}};
  const ome=perspectiva(dish,{x:.18,z:.18,y:.0202});
  assert.equal(ome['max-camera-orbit'],'auto 75deg 240%');
  assert.equal(ome['camera-orbit'],'30deg 45deg auto');
  assert.equal(perspectiva(dish,{x:.25,z:.26,y:.746})['max-camera-orbit'],'auto 89deg 240%');
  assert.equal(perspectiva({bottle:true})['max-camera-orbit'],'auto 89deg 240%');
  assert.equal(perspectiva({}, {x:.12,z:.03,y:.2})['max-camera-orbit'],'auto 75deg 240%');
});

test('WebXR oculta la pieza al exceder el límite, recupera la vista y limpia al salir',()=>{
  const matrix=()=>({elements:new Float32Array(16)});
  const pivot={visible:true,matrixWorld:matrix()};
  const camera=matrix(),before=()=>{};
  const scene={scenePivot:pivot,xrCamera:{matrixWorld:camera},onBeforeRender:before,
    shadowIntensity:.8,shadowSoftness:.68,children:[{lightProbe:{},directionalLight:{intensity:4,position:{y:1}}}],
    setShadowIntensity(x){this.shadowIntensity=x},setShadowSoftness(x){this.shadowSoftness=x}};
  const hint={style:{},setAttribute(){},remove(){this.removed=true}};
  globalThis.document={createElement:()=>hint};
  const viewer={[Symbol('scene')]:scene,shadowRoot:{querySelector:()=>({append(){}})}};
  for(const limit of [75,89]){
    const reset=protegerXR(viewer,limit,'Sube el teléfono');
    const move=angle=>{
      camera.elements[12]=Math.sin(angle*Math.PI/180);
      camera.elements[13]=Math.cos(angle*Math.PI/180);
      scene.onBeforeRender();
    };
    move(limit-2);assert.ok(pivot.visible);assert.notEqual(scene.shadowIntensity,.8);
    move(limit+.5);assert.ok(!pivot.visible && !hint.hidden);
    move(limit-.5);assert.ok(!pivot.visible);
    move(limit-2);assert.ok(pivot.visible && hint.hidden);
    move(92);reset();assert.ok(pivot.visible && hint.removed);
    assert.equal(scene.onBeforeRender,before);assert.equal(scene.shadowIntensity,.94);assert.equal(scene.shadowSoftness,.68);
  }
  assert.doesNotThrow(()=>protegerXR({},75,'')());
});

test('Objeto conserva el visor y el límite al abrir, restablecer y cerrar',()=>{
  for(const [height,max,initial] of [[.02,75,45],[.54,89,72]]){
    const {nodes}=setup();
    const viewer=nodes.at(-1);
    viewer.getDimensions=()=>({x:.18,y:height,z:.18});
    viewer.emit('load');
    const [open,bar,reset]=nodes.slice(-3);
    open.emit('click');
    assert.equal(viewer['max-camera-orbit'],'auto '+max+'deg 240%');
    assert.equal(viewer['touch-action'],'none');
    assert.ok(open.hidden && !bar.hidden);
    viewer.cameraOrbit='30deg 42deg 1.5m';
    viewer.emit('camera-change',{source:'user-interaction'});
    assert.equal(viewer.cameraOrbit,'30deg 42deg 1.5m');
    reset.emit('click');
    assert.equal(viewer.cameraOrbit,'30deg '+initial+'deg auto');
    bar.children[0].emit('click');
    assert.ok(!open.hidden && bar.hidden);
    assert.equal(viewer['touch-action'],'pan-y');
    assert.equal(nodes.filter(n=>n.tag==='model-viewer').length,1);
  }
});

test('Contacto XR con luz difusa, directa y estimaciones inválidas',()=>{
  const dim=sombraContacto(75,0,1), sun=sombraContacto(75,5,1);
  assert.ok(dim.strength<sun.strength && dim.softness>sun.softness);
  assert.deepEqual(sombraContacto(75,NaN,1),sombraContacto(75));
  assert.deepEqual(sombraContacto(75,2,-1),dim);
  assert.ok(sombraContacto(89,5,1).strength<sun.strength);
});

test('WebXR conserva incluso ajustes pequeños, restaura 1:1 y limpia la sesión',()=>{
  const scene={},button=Object.assign(new EventTarget(),{style:{},setAttribute(){},remove(){this.removed=true}});
  globalThis.document={createElement:()=>button};
  const initial=function(){this.goalScale=1};
  const xr={presentedScene:scene,firstRatio:100,goalScale:1,setScale:initial};
  const viewer=Object.create({[Symbol('renderer')]:{arRenderer:xr}});
  const end=escalaXR(viewer,scene,{append(el){assert.equal(el,button)}},'Restablecer');
  for(const n of [92,110,50,210]){
    xr.setScale(n);
    assert.equal(xr.goalScale,n/100);
  }
  button.dispatchEvent(new Event('click'));
  assert.equal(xr.goalScale,1);
  end();
  assert.ok(button.removed);
  assert.equal(xr.setScale,initial);
});

test('cerrar, Escape y volver desde la caché restablecen la vista solo al terminar la visita',()=>{
  const {nodes}=setup(),viewer=nodes.at(-1);
  viewer.getDimensions=()=>({x:.18,y:.02,z:.18});
  viewer.emit('load');
  const [open,bar]=nodes.slice(-3);
  const zoom=()=>{viewer.cameraOrbit='50deg 25deg 1m';viewer.fieldOfView='20deg';};
  const clean=()=>{assert.equal(viewer.cameraOrbit,'30deg 45deg auto');assert.equal(viewer.fieldOfView,'auto');};
  open.emit('click'); zoom();
  window.dispatchEvent(new Event('pageshow'));
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(viewer.fieldOfView,'20deg');
  bar.children[0].emit('click');clean();
  open.emit('click');clean();zoom();
  document.dispatchEvent(Object.assign(new Event('keydown'),{key:'Escape'}));clean();
  zoom();window.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}));clean();
  viewer.emit('error');zoom();
  window.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}));
  assert.equal(viewer.fieldOfView,'20deg');
});

test('dos visores independientes y una colocación por sesión WebXR',()=>{
  const first=setup(),second=setup();
  const a=first.nodes.at(-1),b=second.nodes.at(-1);
  a.emit('load');b.emit('load');
  a.cameraOrbit='20deg 30deg 1m';
  assert.notEqual(a.cameraOrbit,b.cameraOrbit);
  globalThis.document.createElement=()=>Object.assign(new EventTarget(),{style:{},setAttribute(){},remove(){}});
  const scale={x:2,setScalar(n){this.x=n}};
  const scene={scenePivot:{scale,matrixWorld:{},visible:true},xrCamera:{}};
  const xr={presentedScene:scene,firstRatio:1,goalScale:2,setScale(){}};
  a[Symbol('scene')]=scene;a[Symbol('renderer')]={arRenderer:xr};
  a.shadowRoot={querySelector:()=>({append(){}})};
  const send=status=>a.emit('ar-status',{status});
  send('session-started');send('object-placed');
  assert.equal(scale.x,1);assert.equal(xr.goalScale,1);
  xr.setScale(1.13);send('object-placed');assert.equal(xr.goalScale,1.13);
  send('not-presenting');send('session-started');send('object-placed');
  assert.equal(xr.goalScale,1);
  send('not-presenting');
});

test('el perfil considera el borde inferior y mantiene los 89 grados de botellas',()=>{
  for(const [count,limit] of [[0,75],[3,70],[7,65],[14,55]]){
    const points=[];
    for(let i=0;i<72;i++){
      const angle=(i+.5)*Math.PI/36;
      for(const radius of [.2,.5,.8,.97,1]){
        points.push(radius*Math.sin(angle),radius===.97&&i%2===0&&i<2*count?0:.1,radius*Math.cos(angle));
      }
    }
    assert.equal(limitePerfil(points),limit);
    assert.equal(perspectiva({rimLimit:limit,bottle:true})['max-camera-orbit'],'auto 89deg 240%');
  }
});

test('HD conserva órbita, vuelve a Estándar si falla y permite reintentar',()=>{
  const {nodes}=setup(()=>true,'ligero');
  const v=nodes[4];
  v.getCameraOrbit=()=>({theta:1,phi:.7,radius:.4});
  v.getFieldOfView=()=>25;
  v.emit('load');
  const select=nodes.find(x=>x.tag==='select');
  select.value='hd';select.emit('change');
  assert.equal(v.src,'modelo');
  v.emit('error');
  assert.equal(v.src,'ligero');
  v.emit('load');
  assert.equal(select.value,'standard');
  select.value='hd';select.emit('change');v.emit('load');
  assert.equal(v.cameraOrbit,'1rad 0.7rad 0.4m');
  assert.ok(Math.abs(parseFloat(v.fieldOfView)-25)<1e-6);
  assert.equal(select.disabled,false);
});

test('zoom automático respeta el ahorro de datos',async()=>{
  const {nodes}=setup(()=>true,'ligero');
  const v=nodes[4];
  let radius=1;
  v.getCameraOrbit=()=>({theta:1,phi:.7,radius});
  v.getFieldOfView=()=>30;
  v.emit('load');
  window.navigator={connection:{saveData:true}};
  radius=.65;
  for(const saveData of [true,false]){
    window.navigator.connection.saveData=saveData;
    v.emit('camera-change',{source:'user-interaction'});
    await new Promise(resolve=>setTimeout(resolve,260));
    assert.equal(v.src,saveData?'ligero':'modelo');
  }
  v.emit('load');
});
