import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('./visor.js', import.meta.url),'utf8');
const { montarVisor, compararCm } = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
function setup(gpu=()=>true,mobileModel,quick=false) {
  globalThis.document=new EventTarget();globalThis.window=new EventTarget();window.matchMedia=()=>({matches:true});
  if(quick)document.createElement=()=>({relList:{supports:t=>t==='ar'}});
  function el(tag, attrs={}) {
    return Object.assign(new EventTarget(), attrs, {
      tag, children:[], append(...nodes){this.children.push(...nodes)},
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
test('la escala AR permanece fija y solo permite superficies horizontales',()=>{
  const v=setup().nodes.at(-1);
  assert.equal(v['ar-scale'],'fixed');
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
