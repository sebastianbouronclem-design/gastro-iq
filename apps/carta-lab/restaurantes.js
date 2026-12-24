// Cuestionario para restaurantes. Fuera del HTML para que la política de seguridad no permita código incrustado.
{
  const form = document.getElementById('form');
  const msg = document.getElementById('msg');
  const show = (kind, text) => { msg.className = `msg ${kind}`; msg.textContent = text; };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    data.consentimiento = form.consentimiento.checked;
    if (data.contacto && !data.consentimiento) { show('err', 'Para dejar un contacto marca la casilla de consentimiento.'); return; }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const res = await fetch('api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      if (res.status === 404 || res.status === 405) throw new Error('Esta copia de la página no guarda respuestas. Ábrela desde el enlace de Gastro IQ que te hemos pasado.');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'No se pudo enviar. Inténtalo de nuevo.');
      form.reset();
      show('ok', '¡Gracias! Hemos recibido tus respuestas.');
    } catch (err) {
      show('err', err.message);
    } finally {
      btn.disabled = false;
    }
  });
}
