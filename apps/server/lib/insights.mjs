// Medición anónima de la carta y cuestionario para restaurantes.
import { q } from './db.mjs';
import { UploadError } from './media.mjs';

const EVENT_TYPES = new Set(['menu_open', 'dish_view', 'ar_click', 'ar_session', 'model_error']);

export async function recordEvent(body) {
  const type = String(body?.type || '');
  if (!EVENT_TYPES.has(type)) throw new UploadError('Evento no válido');
  const dishId = typeof body.dishId === 'string' ? body.dishId.slice(0, 80) : null;
  const table = typeof body.mesa === 'string' && /^[\w-]{1,10}$/.test(body.mesa) ? body.mesa : null;
  await q('INSERT INTO events (type, dish_id, table_label) VALUES ($1, $2, $3)', [type, dishId, table]);
}

export async function stats(days = 30) {
  const since = `${Math.min(Math.max(Number(days) || 30, 1), 365)} days`;
  const totals = await q(
    `SELECT type, COUNT(*)::int AS n FROM events WHERE created_at > now() - $1::interval GROUP BY type`, [since],
  );
  const perDish = await q(
    `SELECT d.id, d.name,
            COUNT(*) FILTER (WHERE e.type = 'dish_view')::int  AS views,
            COUNT(*) FILTER (WHERE e.type = 'ar_click')::int   AS ar_clicks,
            COUNT(*) FILTER (WHERE e.type = 'ar_session')::int AS ar_sessions,
            COUNT(*) FILTER (WHERE e.type = 'model_error')::int AS errors
       FROM dishes d
       LEFT JOIN events e ON e.dish_id = d.id AND e.created_at > now() - $1::interval
      GROUP BY d.id, d.name
      ORDER BY views DESC, d.name`,
    [since],
  );
  return { days: Number(since.split(' ')[0]), totals: Object.fromEntries(totals.map((t) => [t.type, t.n])), perDish };
}

const FEEDBACK_FIELDS = {
  local: 120, tipo: 40, platos: 40, interes: 2, platos_3d: 400, precio: 40, piloto: 10, comentarios: 1000, contacto: 160,
};

export async function saveFeedback(body) {
  const answers = {};
  for (const [key, max] of Object.entries(FEEDBACK_FIELDS)) {
    const v = body?.[key];
    if (typeof v === 'string' && v.trim()) answers[key] = v.trim().slice(0, max);
  }
  if (answers.contacto && body?.consentimiento !== true && body?.consentimiento !== 'true') {
    throw new UploadError('Para dejar un contacto necesitamos tu consentimiento.');
  }
  if (!Object.keys(answers).length) throw new UploadError('El cuestionario está vacío');
  if (answers.contacto) answers.consentimiento = new Date().toISOString();
  await q('INSERT INTO feedback (answers) VALUES ($1)', [JSON.stringify(answers)]);
}

export async function listFeedback() {
  return q('SELECT id, answers, created_at FROM feedback ORDER BY created_at DESC LIMIT 500');
}
