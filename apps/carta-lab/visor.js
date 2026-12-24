// La órbita es polar desde la vertical. Se evalúa la continuidad del perfil exterior
// por sectores; no es una puntuación de calidad de la comida ni de la textura.
export function limitePerfil(points){
  if(points.length<900)return 70;
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<points.length;i+=3)for(let j=0;j<3;j++){
    min[j]=Math.min(min[j],points[i+j]);max[j]=Math.max(max[j],points[i+j]);
  }
  const a=(max[0]-min[0])/2,b=(max[2]-min[2])/2;
  if(!(a>0&&b>0))return 55;
  const n=72,rad=new Float32Array(n),heights=new Float32Array(n);
  for(let i=0;i<points.length;i+=3){
    const x=(points[i]-min[0])/a-1,z=(points[i+2]-min[2])/b-1;
    const k=Math.floor((Math.atan2(z,x)+Math.PI)*n/(2*Math.PI))%n;
    const d=Math.hypot(x,z);
    if(d>rad[k]){rad[k]=d;heights[k]=(points[i+1]-min[1])/(a+b);}
  }
  // Un labio regular puede esconder picos en la cara inferior.
  const lower=new Float32Array(n).fill(Infinity);
  for(let i=0;i<points.length;i+=3){
    const x=(points[i]-min[0])/a-1,z=(points[i+2]-min[2])/b-1;
    const k=Math.floor((Math.atan2(z,x)+Math.PI)*n/(2*Math.PI))%n;
    if(Math.hypot(x,z)>.94*rad[k])lower[k]=Math.min(lower[k],(points[i+1]-min[1])/(a+b));
  }
  let gaps=0,jumps=0;
  for(let i=0;i<n;i++){
    const j=(i+1)%n;
    if(rad[i]<.85)gaps++;
    if(Math.abs(rad[i]-rad[j])>.065||Math.abs(heights[i]-heights[j])>.033||Math.abs(lower[i]-lower[j])>.021)jumps++;
  }
  const faults=gaps*2+jumps;
  return faults>=22?55:faults>=11?65:faults>=4?70:75;
}

function evaluarPerfil(viewer,dish){
  if(dish.bottle||perspectiva(dish,viewer.getDimensions?.())['max-camera-orbit'].includes('89deg'))return;
  // Adaptador para el model-viewer incluido. Ignorar sombras y elementos auxiliares.
  const scene=viewer[Object.getOwnPropertySymbols(viewer).find(s=>s.description==='scene')];
  const root=scene?.model;
  if(!root?.traverse)return;
  const points=[];
  root.updateWorldMatrix(true,true);
  const inverse=scene.scenePivot.matrixWorld.clone().invert();
  root.traverse(node=>{
    const p=node.geometry?.attributes?.position;
    if(!node.isMesh||!p||!node.visible)return;
    const m=inverse.clone().multiply(node.matrixWorld).elements;
    const stride=Math.max(1,Math.ceil(p.count/180000));
    for(let i=0;i<p.count;i+=stride){
      const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
      for(let j=0;j<3;j++)points.push(m[j]*x+m[4+j]*y+m[8+j]*z+m[12+j]);
    }
  });
  if(points.length)dish.rimLimit=limitePerfil(points);
}
// Ángulo polar desde la vertical. Las medidas de la malla prevalecen sobre fichas antiguas.
export function perspectiva(dish, size) {
  const {widthCm, depthCm, heightCm}=dish.dimensions || {};
  const w=size?.x ?? widthCm, d=size?.z ?? (depthCm || w), h=size?.y ?? heightCm;
  const diameter=Math.max(w,d);
  const ratio=diameter>0 && h>0 ? h/diameter : .24;
  const bottle=dish.bottle === true || (ratio>=1.37 && Math.min(w,d)>=.82*diameter);
  const limit=[55,65,70,75].includes(dish.rimLimit)?dish.rimLimit:75;
  const initial=bottle ? 72 : Math.min(limit-2,Math.round(Math.min(63, 41+ratio*36)));
  return {
    'min-camera-orbit':'auto 5deg auto',
    'max-camera-orbit':bottle?'auto 89deg 240%':'auto '+limit+'deg 240%',
    'camera-orbit':'30deg '+initial+'deg auto',
    'shadow-intensity':bottle?'0.82':'0.94',
    'shadow-softness':bottle?'0.72':ratio<.18?'0.56':'0.68',
    exposure:bottle?'1.00':'1.04', 'environment-image':'neutral',
  };
}

export function ajustarVista(viewer,dish){
  const size=viewer.getDimensions?.();
  const attrs=perspectiva(dish,size);
  for(const [k,v] of Object.entries(attrs))viewer.setAttribute(k,v);
  return parseInt(attrs['max-camera-orbit'].split(' ')[1],10);
}

export function anguloXR(camera,center) {
  return Math.atan2(Math.hypot(camera[12]-center[12],camera[14]-center[14]),camera[13]-center[13])*180/Math.PI;
}

// La luz estimada puede faltar o proceder de una dirección casi horizontal.
export function sombraContacto(limit, intensity, elevation) {
  const bottle=limit>75;
  const clip=x=>Math.max(0,Math.min(1,x));
  const direct=Number.isFinite(intensity)&&Number.isFinite(elevation)
    ? clip(intensity/(1+Math.max(0,intensity)))*clip(elevation) : .4;
  return {strength:(bottle?.59:.68)+.36*direct, softness:(bottle?.83:.76)-.34*direct};
}

// Adaptador para la versión local de model-viewer. El visor nativo no comparte su cámara.
export function escalaXR(viewer,scene,overlay,label){
  let xr;
  for(let p=viewer;p && !xr;p=Object.getPrototypeOf(p)){
    const key=Object.getOwnPropertySymbols(p).find(k=>k.description==='renderer');
    if(key)xr=viewer[key]?.arRenderer;
  }
  if(!xr || xr.presentedScene!==scene || typeof xr.setScale!=='function')return ()=>{};
  // Solo en la primera colocación de cada sesión. No modificar el GLB ni su escala.
  xr.goalScale=1;
  scene.scenePivot?.scale?.setScalar?.(1);
  const original=xr.setScale,own=Object.hasOwn(xr,'setScale');
  function pinch(distance){
    if(this.presentedScene!==scene || this.isWorldSpaceReady?.())return original.call(this,distance);
    const factor=distance/this.firstRatio;
    if(Number.isFinite(factor) && factor>0)this.goalScale=Math.min(5,Math.max(.2,factor));
  }
  const reset=document.createElement('button');
  reset.type='button';
  reset.textContent='↺ 1:1';
  reset.setAttribute('aria-label',label);
  reset.style.cssText='position:absolute;bottom:calc(22px + env(safe-area-inset-bottom));right:16px;z-index:30;color:white;background:#14251fec;border:1px solid #fff6;border-radius:28px;padding:0 16px;height:48px;font:600 16px system-ui;pointer-events:auto;touch-action:manipulation';
  reset.addEventListener('beforexrselect',e=>e.preventDefault());
  reset.addEventListener('click',e=>{
    e.stopPropagation();
    if(xr.presentedScene===scene)xr.goalScale=1;
  });
  overlay.append(reset);
  xr.setScale=pinch;
  return ()=>{
    if(xr.setScale===pinch){
      if(own)xr.setScale=original;
      else delete xr.setScale;
    }
    reset.remove();
  };
}

export function protegerXR(viewer,limit,message,label='1:1') {
  const key=Object.getOwnPropertySymbols(viewer).find(s=>s.description==='scene');
  const scene=viewer[key], pivot=scene?.scenePivot;
  const overlay=viewer.shadowRoot?.querySelector('div.default');
  if(!pivot?.matrixWorld || !overlay || !scene.xrCamera)return ()=>{};
  const hint=document.createElement('div');
  hint.setAttribute('role','status');
  hint.style.cssText='position:absolute;top:22%;left:10%;width:80%;padding:12px;box-sizing:border-box;border-radius:14px;background:#152720e8;color:white;font:500 16px system-ui;text-align:center;pointer-events:none;z-index:20';
  hint.textContent=message;
  hint.hidden=true;
  overlay.append(hint);
  const restoreScale=escalaXR(viewer,scene,overlay,label);
  const previous=scene.onBeforeRender, visible=pivot.visible;
  const originalStrength=Number(viewer.getAttribute?.('shadow-intensity')??.94);
  const originalSoftness=Number(viewer.getAttribute?.('shadow-softness')??.68);
  let blocked=false,frames=0,active=true,changed=false;
  let strength=.8,softness=originalSoftness;
  function contact(){
    if(!scene.setShadowIntensity || !scene.setShadowSoftness || scene.shadowIntensity<.05)return;
    const sun=scene.children?.find(x=>x.lightProbe && x.directionalLight)?.directionalLight;
    const target=sombraContacto(limit,sun?.intensity,sun?.position?.y);
    strength+=.27*(target.strength-strength);
    softness+=.27*(target.softness-softness);
    if(Math.abs(strength-scene.shadowIntensity)>.012 || !changed)scene.setShadowIntensity(strength);
    if(Math.abs(softness-scene.shadowSoftness)>.025 || !changed)scene.setShadowSoftness(softness);
    changed=true;
  }
  function update(...args){
    previous?.apply(this,args);
    if(!blocked && frames++%12===0)contact();
    const camera=scene.xrCamera?.matrixWorld?.elements;
    if(!camera)return;
    const angle=anguloXR(camera,pivot.matrixWorld.elements);
    const next=angle>(blocked?limit-1:limit);
    if(next===blocked)return;
    blocked=next;
    pivot.visible=visible && !blocked;
    hint.hidden=!blocked;
  }
  scene.onBeforeRender=update;
  return ()=>{
    if(!active)return;
    active=false;
    if(changed){
      scene.setShadowIntensity(originalStrength);
      scene.setShadowSoftness(originalSoftness);
    }
    if(scene.onBeforeRender===update)scene.onBeforeRender=previous;
    pivot.visible=visible;
    restoreScale();
    hint.remove();
  };
}

export function modeloInicial(dish) {
  const detalle = !dish.ignoreDetail && new URLSearchParams(window.location?.search).get('detalle') === '1';
  const tactil = window.matchMedia?.('(any-pointer: coarse)')?.matches;
  const ahorro = window.navigator?.connection?.saveData;
  return !detalle && (tactil || ahorro) && dish.mobileModel ? dish.mobileModel : dish.model;
}

// El modo Objeto usa el mismo visor y la misma órbita, sin volver a descargar el GLB.
function modoObjeto(box, viewer, dish, el, t, toggle, foto) {
  const pedido=new URLSearchParams(window.location?.search).has('objeto');
  const open=el('button',{type:'button',class:'object-open'+(pedido?'':' oculto'),text:t('objectView'),'aria-haspopup':'dialog'});
  const close=el('button',{type:'button',class:'object-close',text:'×','aria-label':t('closeObject')});
  const reset=el('button',{type:'button',class:'object-reset',text:'↺','aria-label':t('resetView'),title:t('resetView')});
  const title=el('strong',{text:dish.name});
  const bar=el('div',{class:'object-bar',hidden:true});
  bar.append(close,title);
  box.append(open,bar,reset);
  const restore=[];
  const onKey=e=>{
    if(e.key==='Escape'){e.preventDefault();leave();}
  };
  function leave(dispose=false){
    if(bar.hidden)return;
    document.removeEventListener('keydown',onKey);
    for(const node of restore.splice(0))node.inert=false;
    box.classList.remove('object-mode');
    for(const attr of ['role','aria-modal','aria-label'])box.removeAttribute(attr);
    bar.hidden=true;
    open.hidden=false;
    viewer.setAttribute('touch-action','pan-y');
    if(!dispose){
      resetView();
      open.focus({preventScroll:true});
    }
  }
  open.addEventListener('click',()=>{
    if(!bar.hidden)return;
    if(foto){foto.hidden=true;toggle.textContent=t('photoToggle');}
    clearTimeout(viewer._spinTimer);
    viewer.removeAttribute('auto-rotate');
    viewer.setAttribute('touch-action','none');
    for(let node=box;node && node!==document.body;node=node.parentElement){
      for(const sibling of node.parentElement?.children||[]){
        if(sibling!==node && !sibling.inert){sibling.inert=true;restore.push(sibling);}
      }
    }
    box.setAttribute('role','dialog');
    box.setAttribute('aria-modal','true');
    box.setAttribute('aria-label',dish.name);
    box.classList.add('object-mode');
    open.hidden=true;
    bar.hidden=false;
    document.addEventListener('keydown',onKey);
    close.focus({preventScroll:true});
  });
  close.addEventListener('click',()=>leave());
  function resetView(){
    const target=perspectiva(dish,viewer.getDimensions?.());
    clearTimeout(viewer._spinTimer);
    viewer.removeAttribute('auto-rotate');
    viewer.cameraOrbit=target['camera-orbit'];
    viewer.fieldOfView='auto';
    viewer.cameraTarget='auto auto auto';
    viewer.resetTurntableRotation?.();
    viewer.jumpCameraToGoal?.();
  }
  reset.addEventListener('click',resetView);
  // La caché de navegación puede restaurar el mismo visor con el zoom anterior.
  // Cambiar de pestaña o soltar los dedos sigue siendo la misma visita.
  const onReturn=e=>{if(e.persisted)resetView();};
  window.addEventListener('pageshow',onReturn);
  if(new URLSearchParams(window.location?.search).get('objeto')==='1')open.click();
  return ()=>{
    window.removeEventListener('pageshow',onReturn);
    leave(true);open.remove();bar.remove();reset.remove();
  };
}

// La foto funciona incluso si el módulo 3D no se registra o falla la GPU.
export function montarVisor({ box, dish, note, el, t, track, spinModel, gpu = admiteWebGL }) {
  const foto = dish.poster && el('img', { class: 'dish-photo', src: dish.poster,
    alt: dish.name, fetchpriority: 'high', decoding: 'async' });
  const estado = el('span', { class: 'dish-loading', role: 'status', text: t('loading3d') });
  const retry = el('button', { class: 'btn btn-sm retry-3d', type: 'button', text: t('retry3d'), hidden: true });
  if (foto) {
    box.append(foto);
    foto.addEventListener('error', () => { foto.hidden = toggle.hidden = true; });
  }
  const toggle = el('button', { class: 'photo-toggle', type: 'button', text: t('photoToggle'), hidden: true });
  toggle.addEventListener('click', () => {
    foto.hidden = !foto.hidden;
    toggle.textContent = foto.hidden ? t('photoToggle') : '3D';
  });
  box.append(estado, retry, toggle);
  let current;
  let src = modeloInicial(dish);
  function iniciar() {
    retry.hidden = note.hidden = true;
    estado.hidden = false;
    estado.textContent = t('loading3d');
    let timer, arTimer, done = false;
    const inicio = performance.now();
    const viewer = el('model-viewer', {
      alt: t('model3dOf', { name: dish.name }), ar: true,
      'ar-modes': 'webxr scene-viewer quick-look', 'ar-scale': 'auto', 'ar-placement': 'floor',
      'camera-controls': true, 'touch-action': 'pan-y', 'interaction-prompt': 'auto',
      ...perspectiva(dish), 'xr-environment': true, 'disable-pan': true, loading: 'eager',
    });
    let limit=75, resetXR=null, removeObject=()=>{};
    let select,swapping=null,baseline,immersive=false,autoFailed=false,zoomTimer;
    const distinct=dish.mobileModel && dish.mobileModel!==dish.model;
    const saveData=()=>window.navigator?.connection?.saveData || /^(slow-2g|2g)$/.test(window.navigator?.connection?.effectiveType);
    function snapshot(){
      const o=viewer.getCameraOrbit?.(),f=viewer.getFieldOfView?.();
      if(!o || !(o.radius>0) || !(f>0))return null;
      return {target:viewer.getCameraTarget?.(),theta:o.theta,phi:o.phi,radius:o.radius,f,yaw:viewer.turntableRotation};
    }
    function change(next){
      if(!done||immersive||arTimer||swapping||next===src||current!==viewer)return;
      const camera=snapshot();
      clearTimeout(viewer._spinTimer);
      viewer.removeAttribute('auto-rotate');
      viewer.removeAttribute('ios-src');
      swapping={previous:src,camera};
      src=next;
      select.disabled=ar.disabled=true;
      estado.textContent=t('loading3d');
      estado.hidden=false;
      timer=setTimeout(fallo,30000);
      viewer.setAttribute('src',src);
    }
    function automatic(){
      if(!select||select.value!=='auto'||saveData()||autoFailed||src===dish.model||!baseline)return;
      const o=snapshot();
      if(!o)return;
      const scale=c=>c.radius*Math.tan(c.f*Math.PI/360);
      if(scale(o)<.83*scale(baseline))change(dish.model);
    }
    function qualityControl(){
      if(!distinct)return;
      const q=new URLSearchParams(window.location?.search);
      select=el('select',{class:'viewer-quality'+(q.has('calidad')||q.has('detalle')?'':' oculto'),'aria-label':t('quality')});
      for(const [value,key] of [['auto','automatic'],['standard','standard'],['hd','highDefinition']]){
        select.append(el('option',{value,text:t(key)}));
      }
      select.value=new URLSearchParams(window.location?.search).get('detalle')==='1'?'hd':'auto';
      select.addEventListener('change',()=>{
        autoFailed=false;
        const mode=select.value;
        if(mode==='auto' && !saveData() && src===dish.model)return;
        change(mode==='auto'?modeloInicial({...dish,ignoreDetail:true}):mode==='hd'?dish.model:dish.mobileModel);
        if(mode==='auto')automatic();
      });
      // El cambio a alta definición es automático al acercarse. El selector queda para pruebas (?calidad=1).
      box.append(select);
    }
    function finishChange(){
      const {camera,rollback}=swapping;
      clearTimeout(timer);
      swapping=null;
      select.disabled=ar.disabled=false;
      estado.hidden=true;
      if(src===dish.model)readAngle();
      if(camera){
        if(camera.target)viewer.cameraTarget=camera.target.toString();
        viewer.cameraOrbit=camera.theta+'rad '+Math.min(camera.phi,limit*Math.PI/180)+'rad '+camera.radius+'m';
        const aspect=viewer.clientWidth / viewer.clientHeight;
        const factor=aspect>0?Math.max(1,(viewer.getIdealAspect?.()||aspect)/aspect):1;
        viewer.fieldOfView=(360/Math.PI*Math.atan(Math.tan(camera.f*Math.PI/360)/factor))+'deg';
        if(Number.isFinite(camera.yaw))viewer.resetTurntableRotation?.(camera.yaw);
        viewer.jumpCameraToGoal?.();
      }
      if(rollback)aviso('qualityError');
      else if(viewer.canActivateAR)avisoAngle();
    }
    function readAngle(){
      try{evaluarPerfil(viewer,dish);}catch{/* Mantener el límite anterior si cambia el adaptador. */}
      limit=ajustarVista(viewer,dish);
    }
    function avisoAngle(){
      if(limit>=70){note.hidden=true;return;} // solo si el modelo tiene el borde incompleto
      note.textContent=t('arAngle',{angle:limit});
      note.hidden=false;
    }
    function endXR(){
      resetXR?.();
      resetXR=null;
    }
    current = viewer;
    // Safari puede recibir el USDZ ya preparado. Nunca bloquear la vista GLB.
    const match = /^mobile\/([a-f0-9-]{36})\.glb(?:\?|$)/.exec(src);
    if (match && document.createElement?.('a')?.relList?.supports?.('ar')) {
      const url = 'quick/' + match[1] + '.usdz';
      fetch(url, {method:'HEAD', signal:window.AbortSignal?.timeout?.(8000)}).then(response => {
        if (current === viewer && src===dish.mobileModel && response.ok && !arTimer &&
            response.headers.get('content-type')?.startsWith('model/vnd.usdz+zip')) {
          viewer.setAttribute('ios-src', url);
        }
      }).catch(() => {}); // El visor conserva su conversión local.
    }
    const ar = el('button', { class: 'btn ar-btn', slot: 'ar-button', type: 'button',
      text: t('viewOnTable'), disabled: true });
    viewer.append(ar);
    function aviso(key) {
      note.textContent = t(key);
      note.hidden = false;
    }
    function finalizarAR() {
      clearTimeout(arTimer);
      arTimer = null;
      document.removeEventListener('visibilitychange', visibilidad);
      window.removeEventListener('pagehide', finalizarAR);
      ar.textContent = t('viewOnTable');
      ar.disabled = false;
    }
    function visibilidad() { if (document.hidden) finalizarAR(); }
    function fallo() {
      if (current !== viewer) return;
      clearTimeout(timer);
      if(swapping&&!swapping.rollback){
        autoFailed=true;
        swapping.rollback=true;
        src=swapping.previous;
        select.value=src===dish.model?'hd':'standard';
        timer=setTimeout(fallo,30000);
        viewer.setAttribute('src',src);
        return;
      }
      clearTimeout(zoomTimer);
      select?.remove();
      endXR();
      removeObject();
      current = null;
      clearTimeout(timer);
      clearTimeout(viewer._spinTimer);
      finalizarAR();
      viewer.remove();
      estado.hidden = true;
      if (foto && (!foto.complete || foto.naturalWidth)) foto.hidden = false;
      toggle.hidden = true;
      if (!swapping && src !== dish.model) {
        src = dish.model;
        iniciar();
        return;
      }
      retry.hidden = false;
      aviso('viewerError');
      track('model_error', dish.id);
    }
    if (!gpu()) { fallo(); return; }
    viewer.addEventListener('camera-change', e => {
      if (e.detail?.source === 'user-interaction') {
        clearTimeout(zoomTimer);
        if(select)zoomTimer=setTimeout(automatic,220);
        clearTimeout(viewer._spinTimer);
        viewer.removeAttribute('auto-rotate');
      }
    });
    viewer.addEventListener('progress', e => {
      if (done || current !== viewer) return;
      const n = Math.floor(10 * e.detail.totalProgress) * 10;
      if (n > 0 && n < 100) estado.textContent = t('loading3d') + ' ' + n + '%';
    });
    viewer.addEventListener('load', () => {
      if(current!==viewer)return;
      if(swapping){finishChange();return;}
      if(done)return;
      done = true;
      clearTimeout(timer);
      estado.hidden = true;
      if (foto) {
        foto.hidden = true;
        toggle.hidden = foto.complete && !foto.naturalWidth;
        toggle.textContent = t('photoToggle');
      }
      ar.disabled = false;
      readAngle();
      baseline=snapshot();
      viewer.updateComplete?.then(()=>{if(!swapping&&current===viewer)baseline=snapshot();});
      qualityControl();
      removeObject=modoObjeto(box,viewer,dish,el,t,toggle,foto);
      spinModel(viewer);
      diagnostico(viewer, note, el, inicio);
      if (!viewer.canActivateAR) aviso('noAR');
      else avisoAngle();
    });
    function falloAR() {
      if (current !== viewer || !arTimer) return;
      finalizarAR();
      viewer.removeAttribute?.('ios-src');
      aviso('arFailed');
      track('model_error', dish.id);
    }
    ar.addEventListener('click', event => {
      // Una sola apertura desde el gesto del usuario, sin reenviar al botón del visor.
      event.stopPropagation();
      if (!done || ar.disabled || arTimer) return;
      track('ar_click', dish.id);
      note.hidden = true;
      ar.textContent = t('openingAR');
      ar.disabled = true;
      document.addEventListener('visibilitychange', visibilidad);
      window.addEventListener('pagehide', finalizarAR);
      arTimer = setTimeout(() => {
        finalizarAR();
        if (!document.hidden && current === viewer) { viewer.removeAttribute?.('ios-src'); aviso('arHelp'); }
      }, 15000);
      try {
        Promise.resolve(viewer.activateAR()).catch(falloAR);
      } catch { falloAR(); }
    });
    viewer.addEventListener('ar-status', e => {
      if (current !== viewer) return;
      finalizarAR();
      immersive=['session-started','object-placed'].includes(e.detail.status);
      if(select)select.disabled=immersive||!!swapping;
      if(e.detail.status==='object-placed' && !resetXR){
        resetXR=protegerXR(viewer,limit,t('raisePhone',{angle:limit}),t('resetView'));
      } else if(['session-started','not-presenting','failed'].includes(e.detail.status))endXR();
      if (e.detail.status === 'session-started') track('ar_session', dish.id);
      if (e.detail.status === 'failed') {
        viewer.removeAttribute?.('ios-src');
        aviso('arFailed');
        track('model_error', dish.id);
      }
    });
    viewer.addEventListener('error', fallo);
    timer = setTimeout(fallo, 30000);
    box.append(viewer);
    viewer.setAttribute('src', src);
  }
  retry.addEventListener('click', iniciar);
  iniciar();
}

let disponible;
function admiteWebGL() {
  if (disponible) return true;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    disponible = true;
    return true;
  } catch { return false; }
}

// Control manual de laboratorio. No se envían medidas ni se cambia la escala del cliente.
export function compararCm(valor, referencia) {
  const cm = Number(String(referencia).trim().replace(',', '.'));
  if (!Number.isFinite(cm) || cm <= 0 || !Number.isFinite(valor) || valor <= 0) return null;
  return { cm, diferencia: valor - cm, porcentaje: 100 * (valor / cm - 1) };
}

function diagnostico(viewer, nota, el, inicio) {
  if (new URLSearchParams(window.location?.search).get('validarAR') !== '1') return;
  const d = viewer.getDimensions();
  const centro = viewer.getBoundingBoxCenter();
  const ancho = 100 * Math.max(d.x, d.z);
  const base = 1000 * (centro.y - d.y / 2);
  const espera = ((performance.now() - inicio) / 1000).toFixed(2);
  const panel = el('section', { class: 'block ar-check', lang: 'es' });
  panel.append(el('h2', { text: 'Validación de escala' }),
    el('p', { text: 'Modelo en cm (ancho × fondo × alto) · ' +
      [d.x,d.z,d.y].map(n => (n*100).toFixed(2)).join(' × ') }),
    el('p', { text: 'Base respecto a cero · ' + base.toFixed(2) + ' mm. Carga del visor · ' + espera + ' s.' }),
    el('p', { text: 'Mide el lado mayor del conjunto completo, incluida la base. En AR coloca el modelo junto a una regla plana sin cambiar el zoom. Repite desde dos ángulos.' }));
  const campo = nombre => {
    const input = el('input', { type:'text', inputmode:'decimal', placeholder:'cm', autocomplete:'off' });
    panel.append(el('label', {}, nombre, input));
    return input;
  };
  const real = campo('Plato físico (cm)');
  const mesa = campo('Medición en AR (cm)');
  const salida = el('output', { 'aria-live':'polite' });
  function calcular() {
    const format = (titulo, valor) => {
      const dato = compararCm(valor, real.value);
      return dato ? titulo + ' frente al plato físico · ' + dato.diferencia.toFixed(2) +
        ' cm (' + dato.porcentaje.toFixed(1) + ' %)' : '';
    };
    salida.textContent = [format('GLB', ancho), format('AR', Number(mesa.value.replace(',','.')))]
      .filter(Boolean).join(' · ') || 'Introduce la medida real para comparar.';
  }
  real.addEventListener('input', calcular);
  mesa.addEventListener('input', calcular);
  calcular();
  panel.append(salida);
  nota.after(panel);
  viewer.addEventListener('error', () => panel.remove(), {once:true});
}
