// Gastro IQ · Motor 3D — ventana de control (habla solo con el programa de este ordenador).
const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
};
const post = async (path, body = {}) => {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Gastro-App': '1' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
};

const KIND = { real: '3D real', ia: 'IA', local: 'Meshroom' };
const ago = (iso) => {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'hace un momento';
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return new Date(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
};
const mins = (sec) => (sec == null ? '' : sec < 90 ? `${sec} s` : `${Math.round(sec / 60)} min`);
const estimate = (s) => (s.engine === 'real' ? '≈ 15 min' : s.engine === 'ia' ? '< 1 min' : '≈ 30 min');

let last = null;
let busyAction = false;
const flash = (msg) => { const a = $('alert'); a.textContent = msg; a.hidden = !msg; };

async function act(fn) {
  if (busyAction) return;
  busyAction = true;
  flash('');
  try { await fn(); } catch (err) { flash(err.message); } finally { busyAction = false; refresh(); }
}

function thumb(s) {
  return s.poster && last?.server
    ? el('img', { class: 'thumb', src: last.server + s.poster, alt: '', loading: 'lazy' })
    : el('div', { class: 'thumb', 'aria-hidden':'true', text:s.dishName?.trim().charAt(0).toUpperCase()||'3D' });
}

const metrics=['cpu','gpu','ram'].map(key=>{
  const node=el('article',{class:'metric'});
  const val=el('output',{'aria-label':key.toUpperCase()}), caption=el('small'), fill=el('i');
  const graph=document.createElementNS('http://www.w3.org/2000/svg','svg');
  graph.setAttribute('viewBox','0 0 160 52');
  graph.setAttribute('aria-hidden','true');
  const path=document.createElementNS(graph.namespaceURI,'polyline');
  path.setAttribute('fill','none');path.setAttribute('stroke','currentColor');
  path.setAttribute('stroke-width','2.4');path.setAttribute('stroke-linejoin','round');
  graph.append(path);
  node.append(el('b',{text:key.toUpperCase()}),val,graph,caption,el('div',{class:'track'},fill));
  $('metrics').append(node);
  let lastAt;
  const points=[];
  return hw=>{
    const n=hw[key],known=Number.isFinite(n);
    const at=key==='gpu'?hw.gpuAt:hw.at;
    if(lastAt===at && val.textContent)return;
    lastAt=at;
    val.textContent=known?n+' %':'—';
    caption.textContent=key==='cpu'?'Uso del procesador':key==='gpu'?hw.source:
      known?hw.used.toLocaleString('es-ES')+' de '+hw.total.toLocaleString('es-ES')+' GiB':'Consultando memoria';
    fill.style.width=(known?n:0)+'%';
    if(!known)points.length=0;
    else points.push(n);
    if(points.length>32)points.shift();
    path.setAttribute('points',points.map((v,j)=>[160*j/Math.max(1,points.length-1),50-v*.48].join(',')).join(' '));
  };
});
const fases=['Descarga','Selección','Geometría','Acabado','Control'];
const reloj=s=>Math.floor(s/60)+' min '+String(s%60).padStart(2,'0')+' s';
let activeKey;
function progreso(cur,st){
  const key=cur?cur.scan.id+'-'+cur.startedAt:'idle';
  if(key!==activeKey){
    activeKey=key;
    $('current').replaceChildren(
      el('div',{class:'row'},el('strong',{id:'tool'}),el('button',{class:'btn ghost small',text:'Ver registro',hidden:!cur,onclick:()=>openLog(cur)})),
      el('div',{class:'head'},el('div',{},el('h3',{id:'product'}),el('p',{id:'step',class:'step'})),
        el('div',{class:'eta'},el('b',{id:'eta'}),el('span',{id:'elapsed'}))),
      el('div',{class:'bar',role:'progressbar','aria-label':'Avance estimado',id:'progress',hidden:!cur},el('span',{id:'fill'})),
      el('div',{class:'stages'},fases.map((text,i)=>el('div',{class:'stage'},el('i',{text:String(i+1)}),text))));
  }
  $('tool').textContent=cur?(cur.tool||KIND[cur.scan.engine])+' · '+cur.scan.frames+' fotos':'Producción';
  $('product').textContent=cur?cur.scan.dishName:!st.online?'Esperando conexión':st.problem?'Revisa el motor':'Sin trabajos en curso';
  $('step').textContent=cur?cur.step:st.settings.auto?'La siguiente captura se procesará automáticamente.':'Elige una petición o activa la cola automática en Ajustes.';
  const pct=Math.round((cur?.pct||0)*100);
  $('progress').setAttribute('aria-valuenow',pct);
  $('fill').style.width=pct+'%';
  const t=cur?.timing;
  $('eta').textContent=!cur?'':cur.state==='publicando'?'Publicando':pct+' % · '+(t?.remaining==null?'Recalculando tiempo':'≈ '+mins(t.remaining)+' restantes');
  $('elapsed').textContent=t?reloj(t.elapsed)+' transcurridos · '+(t.learned?'según historial':'estimación inicial'):'';
  const stage=cur?.stage??-1;
  for(const [i,n] of [...$('current').querySelectorAll('.stage')].entries()){
    n.className='stage'+(i<stage?' done':i===stage?' active':'');
    n.firstChild.textContent=i<stage?'✓':String(i+1);
  }
}

function scorecard(job){
  const r=job.rating;
  if(!r)return el('p',{class:'muted',text:'Sin mediciones suficientes para puntuar.'});
  const like=job.result.likeness;
  return el('details',{class:'rating'+(job.result.quality.review?' warn':'')},
    el('summary',{},'Parecido con las fotos · ',el('b',{text:like==null?'sin medir':like+' / 100'})),
    el('div',{class:'row'},'Archivo (peso, malla y textura)',el('strong',{text:r.score+' / 100'})),
    r.parts.map(([title,n,max])=>el('div',{class:'row'},title,el('strong',{text:n+' / '+max}))),
    job.result.matErrorMm!=null?el('div',{class:'row'},'Error del tapete',el('strong',{text:job.result.matErrorMm+' mm'})):null,
    el('p',{text:'El parecido compara el modelo con las fotos reales. La nota del archivo no dice si se parece al plato.'}));
}

function renderStatus(st) {
  metrics.forEach(render=>render(st.hardware||{}));
  $('machine').textContent=st.machine+' · '+st.engines+' · v'+st.version;
  const s = $('status');
  s.replaceChildren(
    el('span', { class: `pill ${st.online ? 'ok' : 'bad'}`, text: st.online ? `Conectado a ${new URL(st.server).host}` : 'Sin conexión con Gastro IQ' }),
    el('span', { class: `pill ${st.current ? 'busy' : 'ok'}`, text: st.current ? 'Procesando' : 'En espera' }),
    el('span',{class:'pill',text:st.settings.auto?'Cola automática':'Cola manual'}),
  );
  $('updates').checked = st.settings.updates;
  $('checkUpdate').disabled = !st.settings.updates;
  $('updateStatus').textContent = st.updateStatus;
  const c = st.copias || {};
  $('copias').checked = st.settings.copias !== false;
  $('copyNow').disabled = !!c.copiando;
  $('copyStatus').textContent = c.copiando ? 'Copiando…'
    : (c.ultima ? `Última: ${ago(c.ultima.fecha)} · ${c.ultima.archivos} archivos, ${Math.max(1, Math.round(c.ultima.bytes / 1048576))} MB` : 'Todavía no hay ninguna.')
      + (c.error ? ` · No se pudo hacer: ${c.error}` : '') + (c.dir ? ` · Carpeta: ${c.dir}` : '');
  $('auto').checked = st.settings.auto;
  $('autoPublish').checked = st.settings.autoPublish;
  const problem = st.problem || (!st.online && st.lastError) || null;
  if (problem && !$('alert').dataset.manual) flash(problem);
  else if (!problem && !busyAction && $('alert').textContent === last?.lastError) flash('');
}

function renderPending(st) {
  const own = new Map(st.jobs.map((j) => [j.scan.id, j]));
  const cur = st.current ? own.get(st.current) : null;
  progreso(cur && ['procesando','publicando'].includes(cur.state)?cur:null,st);
  const pend = st.queue.pending.filter((s) => !own.has(s.id));
  $('pendingCount').textContent = pend.length ? `(${pend.length})` : '';
  $('pendingEmpty').hidden = pend.length > 0;
  $('all').hidden = pend.length < 2;
  $('pending').replaceChildren(...pend.map((s) => {
    const queued = st.wanted.includes(s.id);
    const can = s.engine === 'real' ? st.canReal : s.engine === 'ia' ? st.canIa : false;
    return el('li', { class: 'item' }, thumb(s),
      el('div', {},
        el('div', { class: 'name', text: s.dishName }),
        el('div', { class: 'meta' },
          el('span', { class: `tag ${s.engine === 'real' ? '' : 'ia'}`, text: KIND[s.engine] || s.engine }),
          `${s.frames} foto${s.frames === 1 ? '' : 's'} · pedido ${ago(s.createdAt)} · ${estimate(s)}`)),
      queued
        ? el('button', { class: 'btn light small', type: 'button', text: 'En espera ✕', title: 'Quitar de la lista', onclick: () => act(() => post('/api/quitar', { id: s.id })) })
        : el('button', { class: 'btn accent small', type: 'button', text: 'Procesar', disabled: !can, title: can ? '' : 'Este ordenador no tiene ese motor instalado', onclick: () => act(() => post('/api/procesar', { id: s.id })) }));
  }));
}

let reviewKey = '';
function renderReview(st) {
  const list = st.jobs.filter(j=>j.state!=='procesando' && j.state!=='publicando');
  $('reviewCount').textContent = list.length ? `(${list.length})` : '';
  $('reviewEmpty').hidden = list.length > 0;
  const key = list.map((j) => `${j.scan.id}:${j.state}:${j.seconds}:${j.result?.sizeMB}`).join('|');
  if (key === reviewKey) return; // no recargar el visor 3D en cada consulta
  reviewKey = key;
  $('review').replaceChildren(...list.map((j) => {
    const id = j.scan.id;
    const ready = j.state === 'revision';
    const fallback = j.scan.engine === 'real' && j.result?.engineUsed === 'ia';
    const quality=j.result?.quality;
    const ratio=quality?.estimatedCm/j.scan.widthCm || .24;
    const initial=j.scan.bottle ? 72 : Math.round(Math.min(63,41+36*ratio));
    const viewer = ready
      ? el('model-viewer', { src: `/api/trabajos/${id}/modelo.glb?v=${j.seconds}`, 'camera-controls': true, 'auto-rotate': true, 'min-camera-orbit': 'auto 5deg auto', 'camera-orbit': '30deg '+initial+'deg auto', 'max-camera-orbit': j.scan.bottle?'auto 89deg auto':'auto 75deg auto', 'shadow-softness':j.scan.bottle?'.72':'.6', 'disable-pan': true, 'shadow-intensity': '1', 'environment-image': 'neutral', exposure: '1', 'interaction-prompt': 'none', alt: `Modelo 3D de ${j.scan.dishName}` })
      : el('div',{class:'empty',text:'Sin vista previa'});
    return el('article', { class: 'review' }, viewer,
      el('div', { class: 'info' },
        el('h3', { text: j.scan.dishName }),
        el('dl', { class: 'facts' },
          el('dt', { text: 'Tipo' }), el('dd', { text: fallback ? 'IA (la fotogrametría no salió)' : KIND[j.result?.engineUsed || j.scan.engine] }),
          el('dt', { text: 'Fotos' }), el('dd', { text: String(j.scan.frames) }),
          el('dt', { text: 'Tamaño' }), el('dd', { text: j.result?.size ? `${j.result.size.widthCm} x ${j.result.size.depthCm} x ${j.result.size.heightCm} cm, medido con el tapete · ${j.result.sizeMB} MB` : `${j.scan.widthCm} cm de ancho${j.result ? ` · ${j.result.sizeMB} MB` : ''}` }),
          el('dt', { text: 'Tiempo' }), el('dd', { text: mins(j.seconds) || '—' })),
        ready ? scorecard(j) : null,
        ready && j.result?.likeness<60 ? el('p',{class:'note bad',text:'Se parece poco a las fotos. Nueva captura recomendada.'}):null,
        ready && quality ? el('p',{class:quality.review?'note bad':'note', text:
          'Control 3D · '+quality.triangles+' triángulos · '+(quality.review?'Revisión manual. '+quality.warnings.join(' '):'Sin alertas automáticas.')}) : null,
        fallback ? el('p', { class: 'note', text: 'Con estas fotos no salió el 3D real; este modelo es de IA y la carta lo indicará. Si no te convence, descártalo y vuelve a escanear.' }) : null,
        j.error ? el('p', { class: 'note bad', text: j.error }) : null,
        el('div', { class: 'actions' },
          ready ? el('button', { class: 'btn accent', type: 'button', text: j.scan.review ? 'Enviar para que lo acepten' : 'Publicar en la carta', title: j.scan.review ? 'El local lo revisa en su panel y pulsa «Ponerlo en la carta». Hasta entonces no lo ven los clientes.' : '', onclick: () => act(() => post(`/api/trabajos/${id}/publicar`)) }) : null,
          j.state === 'error' ? el('button', { class: 'btn accent', type: 'button', text: 'Reintentar', onclick: () => act(() => post(`/api/trabajos/${id}/reintentar`)) }) : null,
          (ready || j.state === 'error') && !j.scan.bottle && j.scan.engine === 'real' && j.result?.engineUsed !== 'ia' ? el('button', { class: 'btn light', type: 'button', text: 'Repetir con IA', onclick: () => act(() => post(`/api/trabajos/${id}/repetir-ia`)) }) : null,
          el('button', { class: 'btn light', type: 'button', text: 'Devolver a la cola', title: 'Lo deja pendiente para más tarde', onclick: () => act(() => post(`/api/trabajos/${id}/liberar`)) }),
          el('button', { class: 'btn ghost', type: 'button', text: 'Descartar', title: 'El panel pedirá volver a escanear el plato', onclick: () => confirm(`¿Descartar el 3D de «${j.scan.dishName}»? En el panel se pedirá escanearlo de nuevo.`) && act(() => post(`/api/trabajos/${id}/descartar`)) }),
          j.logLines ? el('button', { class: 'btn ghost small', type: 'button', text: 'Registro', onclick: () => openLog(j) }) : null)));
  }));
}

function renderRecent(st) {
  const rows = st.queue.recent;
  $('recent').replaceChildren(...(rows.length ? rows.map((s) => el('tr', {},
    el('td', { text: s.dishName }),
    el('td', { text: KIND[s.engine] || s.engine }),
    el('td',{text:s.quality==null?'—':s.quality+' / 100'}),
    s.status === 'listo'
      ? el('td', { class: 'res-ok', text: 'Publicado' })
      : el('td', { class: 'err' }, el('span', { class: 'res-bad', text: 'Fallido · ' }), s.error || ''),
    el('td', { text: ago(s.updatedAt) }))) : [el('tr', {}, el('td', { colspan: '5', class: 'empty', text: 'Sin actividad en los últimos 7 días.' }))]));
}

async function openLog(job) {
  $('logTitle').textContent = `Registro · ${job.scan.dishName}`;
  const pre = $('logText');
  const load = async () => {
    const { lines } = await (await fetch(`/api/trabajos/${job.scan.id}/registro`)).json();
    const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 20;
    pre.textContent = lines.join('\n') || 'Sin registro todavía.';
    if (atEnd) pre.scrollTop = pre.scrollHeight;
  };
  await load();
  pre.scrollTop = pre.scrollHeight;
  const t = setInterval(load, 2000);
  $('logDialog').addEventListener('close', () => clearInterval(t), { once: true });
  $('logDialog').showModal();
}

async function refresh() {
  try {
    const st = await (await fetch('/api/estado')).json();
    if($('alert').dataset.network){flash('');delete $('alert').dataset.network;}
    if(last && last.version !== st.version){ location.reload(); return; }
    last = st;
    renderStatus(st); renderPending(st); renderReview(st); renderRecent(st);
  } catch {
    $('alert').dataset.network='1';
    flash('El motor 3D no responde. Vuelve a abrir «Gastro IQ Motor» desde el escritorio.');
  }
}

$('configure').onclick=()=>$('settings').showModal();
$('closeSettings').onclick=()=>$('settings').close();
$('updates').addEventListener('change', e => act(()=>post('/api/ajustes',{updates:e.target.checked})));
$('copias').addEventListener('change', (e) => act(() => post('/api/ajustes', { copias: e.target.checked })));
$('copyNow').addEventListener('click', () => act(() => post('/api/copiar')));
$('checkUpdate').addEventListener('click',()=>act(()=>post('/api/actualizar')));
$('auto').addEventListener('change', (e) => act(() => post('/api/ajustes', { auto: e.target.checked })));
$('autoPublish').addEventListener('change', (e) => act(() => post('/api/ajustes', { autoPublish: e.target.checked })));
$('all').addEventListener('click', () => act(() => post('/api/procesar-todo')));
$('logClose').addEventListener('click', () => $('logDialog').close());
$('off').addEventListener('click', () => {
  if (!confirm('¿Apagar el motor 3D? Las peticiones esperarán en la cola hasta que vuelvas a abrir la app.')) return;
  post('/api/apagar').catch(() => {});
  document.body.replaceChildren(el('p', { style: 'padding:40px;font-size:18px', text: 'Motor apagado. Puedes cerrar esta ventana.' }));
  clearInterval(timer);
});

refresh();
const timer = setInterval(refresh, 1500);

async function showUsage(){
  const button=$('loadUsage'),box=$('usageRows');
  if(button.disabled)return;
  button.disabled=true;
  const fmt=(n,unit='')=>n==null?'—':Number(n).toLocaleString('es-ES',{maximumFractionDigits:2})+unit;
  const table=(labels,rows)=>el('table',{},el('thead',{},el('tr',{},labels.map(text=>el('th',{text})))),
    el('tbody',{},rows.map(row=>el('tr',{},row.map(text=>el('td',{text}))))));
  try{
    const res=await fetch('/api/consumo',{cache:'no-store'});
    if(!res.ok)throw Error('Comprueba la conexión con el servidor de Gastro IQ.');
    const data=await res.json();
    const expanded=Array.from(box.querySelectorAll('details[open]'),item=>item.dataset.local);
    box.replaceChildren(...data.map(({name,slug,totals:t,products,limits,alerts})=>el('details',{'data-local':slug,open:expanded.includes(slug)},
      el('summary',{text:name+' · '+(slug||'Principal')+' · '+t.models+' modelos del mes · '+fmt(t.mb,' MB')+' · '+fmt(t.minutes,' min')+(alerts.length?' · Revisar límites':'')}),
      table(['Calidad','Intentos','Fallidos','Repeticiones','CPU','GPU','RAM máx.','Electricidad est.'],[
        [fmt(t.quality,'/100'),t.attempts,t.failures,t.repeats,fmt(t.cpu,'%'),fmt(t.gpu,'%'),fmt(t.ram,' GiB'),fmt(t.cost,' '+limits.currency)]]),
      table(['Producto','Fecha de modelo','Peso','Calidad','Motor','Duración','CPU','GPU','RAM máx.'],products.map(d=>[
        d.name,d.processed?new Date(d.processed).toLocaleString('es-ES'):'—',fmt(d.size_bytes==null?null:d.size_bytes/1e6,' MB'),
        fmt(d.score,'/100'),d.model_id?d.engine:'Sin modelo',fmt(d.seconds,' s'),fmt(d.cpu,'%'),fmt(d.gpu,'%'),fmt(d.ram,' GiB')])))));
  }catch(err){box.textContent=err.message;}
  finally{button.disabled=false;}
}
$('loadUsage').onclick=showUsage;
document.querySelector('a[href="#usage"]').onclick=showUsage;
setTimeout(showUsage,3000);
setInterval(()=>{
  if(!document.hidden && $('usage').getBoundingClientRect().top<innerHeight)showUsage();
},600000); // cada consulta despierta la base de datos gratuita
