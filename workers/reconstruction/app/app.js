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
    : el('div', { class: 'thumb' });
}

function renderStatus(st) {
  const s = $('status');
  s.replaceChildren(
    el('span', { class: `pill ${st.online ? 'ok' : 'bad'}`, text: st.online ? `Conectado a ${new URL(st.server).host}` : 'Sin conexión con Gastro IQ' }),
    el('span', { class: `pill ${st.current ? 'busy' : 'ok'}`, text: st.current ? 'Procesando' : 'En espera' }),
    el('span', { text: `Motores: ${st.engines} · ${st.machine} · v${st.version}` }),
  );
  $('updates').checked = st.settings.updates;
  $('checkUpdate').disabled = !st.settings.updates;
  $('updateStatus').textContent = st.updateStatus;
  $('auto').checked = st.settings.auto;
  $('autoPublish').checked = st.settings.autoPublish;
  const problem = st.problem || (!st.online && st.lastError) || null;
  if (problem && !$('alert').dataset.manual) flash(problem);
  else if (!problem && !busyAction && $('alert').textContent === last?.lastError) flash('');
}

function renderPending(st) {
  const own = new Map(st.jobs.map((j) => [j.scan.id, j]));
  const cur = st.current ? own.get(st.current) : null;
  $('current').replaceChildren(...(cur ? [el('div', { class: 'job' },
    el('div', { class: 'row' },
      el('div', {}, el('span', { class: `tag ${cur.scan.engine === 'real' ? '' : 'ia'}`, text: KIND[cur.scan.engine] }), el('strong', { text: cur.scan.dishName })),
      el('button', { class: 'btn ghost small', type: 'button', text: 'Ver registro', onclick: () => openLog(cur) })),
    el('div', { class: `bar ${cur.pct ? '' : 'indet'}` }, Object.assign(el('span'), { style: `width:${Math.round((cur.pct || 0) * 100)}%` })),
    el('div', { class: 'step', text: `${cur.step || 'Procesando'} · empezó ${ago(cur.startedAt)} · ${estimate(cur.scan)}` }),
  )] : []));

  const pend = st.queue.pending.filter((s) => !own.has(s.id));
  $('pendingCount').textContent = pend.length ? `(${pend.length})` : '';
  $('pendingEmpty').hidden = pend.length > 0 || !!cur;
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
  const list = st.jobs.filter((j) => j.state !== 'procesando' || j.scan.id !== st.current).filter((j) => j.state !== 'procesando');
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
      : el('div', { class: 'thumb', style: 'width:100%;height:360px;border-radius:0' });
    return el('article', { class: 'review' }, viewer,
      el('div', { class: 'info' },
        el('h3', { text: j.scan.dishName }),
        el('dl', { class: 'facts' },
          el('dt', { text: 'Tipo' }), el('dd', { text: fallback ? 'IA (la fotogrametría no salió)' : KIND[j.result?.engineUsed || j.scan.engine] }),
          el('dt', { text: 'Fotos' }), el('dd', { text: String(j.scan.frames) }),
          el('dt', { text: 'Tamaño' }), el('dd', { text: `${j.scan.widthCm} cm de ancho${j.result ? ` · ${j.result.sizeMB} MB` : ''}` }),
          el('dt', { text: 'Tiempo' }), el('dd', { text: mins(j.seconds) || '—' })),
        ready && quality ? el('p',{class:quality.review?'note bad':'note', text:
          'Control 3D · '+quality.triangles+' triángulos · '+(quality.review?'Revisión manual. '+quality.warnings.join(' '):'Sin alertas automáticas.')}) : null,
        fallback ? el('p', { class: 'note', text: 'Con estas fotos no salió el 3D real; este modelo es de IA y la carta lo indicará. Si no te convence, descártalo y vuelve a escanear.' }) : null,
        j.error ? el('p', { class: 'note bad', text: j.error }) : null,
        el('div', { class: 'actions' },
          ready ? el('button', { class: 'btn accent', type: 'button', text: 'Publicar en la carta', onclick: () => act(() => post(`/api/trabajos/${id}/publicar`)) }) : null,
          j.state === 'error' ? el('button', { class: 'btn accent', type: 'button', text: 'Reintentar', onclick: () => act(() => post(`/api/trabajos/${id}/reintentar`)) }) : null,
          (ready || j.state === 'error') && j.scan.engine === 'real' && j.result?.engineUsed !== 'ia' ? el('button', { class: 'btn light', type: 'button', text: 'Repetir con IA', onclick: () => act(() => post(`/api/trabajos/${id}/repetir-ia`)) }) : null,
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
    s.status === 'listo'
      ? el('td', { class: 'res-ok', text: 'Publicado' })
      : el('td', { class: 'err' }, el('span', { class: 'res-bad', text: 'Fallido · ' }), s.error || ''),
    el('td', { text: ago(s.updatedAt) }))) : [el('tr', {}, el('td', { colspan: '4', class: 'empty', text: 'Sin actividad en los últimos 7 días.' }))]));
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
    if(last && last.version !== st.version){ location.reload(); return; }
    last = st;
    renderStatus(st); renderPending(st); renderReview(st); renderRecent(st);
  } catch {
    flash('El motor 3D no responde. Vuelve a abrir «Gastro IQ Motor» desde el escritorio.');
  }
}

$('updates').addEventListener('change', e => act(()=>post('/api/ajustes',{updates:e.target.checked})));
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
