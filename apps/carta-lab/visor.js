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
  function iniciar() {
    retry.hidden = note.hidden = true;
    estado.hidden = false;
    estado.textContent = t('loading3d');
    let timer, arTimer, done = false;
    const viewer = el('model-viewer', {
      alt: t('model3dOf', { name: dish.name }), ar: true,
      'ar-modes': 'webxr scene-viewer quick-look', 'ar-scale': 'fixed', 'ar-placement': 'floor',
      'camera-controls': true, 'touch-action': 'pan-y', 'interaction-prompt': 'auto',
      'shadow-intensity': '0.65', 'environment-image': 'neutral',
      'camera-orbit': '30deg 62deg auto', 'min-camera-orbit': 'auto 5deg auto',
      'max-camera-orbit': 'auto 82deg auto', 'disable-pan': true, loading: 'eager',
    });
    current = viewer;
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
      current = null;
      clearTimeout(timer);
      clearTimeout(viewer._spinTimer);
      finalizarAR();
      viewer.remove();
      estado.hidden = true;
      if (foto && (!foto.complete || foto.naturalWidth)) foto.hidden = false;
      toggle.hidden = true;
      retry.hidden = false;
      aviso('viewerError');
      track('model_error', dish.id);
    }
    if (!gpu()) { fallo(); return; }
    viewer.addEventListener('camera-change', e => {
      if (e.detail?.source === 'user-interaction') {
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
      if (current !== viewer || done) return;
      done = true;
      clearTimeout(timer);
      estado.hidden = true;
      if (foto) {
        foto.hidden = true;
        toggle.hidden = foto.complete && !foto.naturalWidth;
        toggle.textContent = t('photoToggle');
      }
      ar.disabled = false;
      spinModel(viewer);
      if (!viewer.canActivateAR) aviso('noAR');
    });
    ar.addEventListener('click', () => {
      if (!done || ar.disabled) return;
      track('ar_click', dish.id);
      note.hidden = true;
      ar.textContent = t('openingAR');
      // El botón nativo recibe el gesto antes de bloquear dobles pulsaciones.
      queueMicrotask(() => { if (arTimer) ar.disabled = true; });
      document.addEventListener('visibilitychange', visibilidad);
      window.addEventListener('pagehide', finalizarAR);
      arTimer = setTimeout(() => {
        finalizarAR();
        if (!document.hidden && current === viewer) aviso('arHelp');
      }, 15000);
    });
    viewer.addEventListener('ar-status', e => {
      if (current !== viewer) return;
      finalizarAR();
      if (e.detail.status === 'session-started') track('ar_session', dish.id);
      if (e.detail.status === 'failed') {
        aviso('arFailed');
        track('model_error', dish.id);
      }
    });
    viewer.addEventListener('error', fallo);
    timer = setTimeout(fallo, 30000);
    box.append(viewer);
    viewer.setAttribute('src', dish.model);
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
