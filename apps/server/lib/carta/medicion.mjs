// Medición anónima de la carta y cuestionario para restaurantes.
import { q, inRestaurant, restaurant } from '../base/db.mjs';
import { AppError, describe } from '../base/errores.mjs';


const EVENT_TYPES = new Set(['menu_open', 'dish_view', 'ar_click', 'ar_session', 'model_error']);

const WAIT_MS = 10 * 60_000; // se apuntan juntos: cada visita suelta despertaba la base de datos otros cinco minutos
const MAX_WAITING = 5000;
let waiting = []; let timer = null;

export function recordEvent(body) {
  const type = String(body?.type || '');
  if (!EVENT_TYPES.has(type)) throw new AppError('Evento no válido');
  if (waiting.length >= MAX_WAITING) return;
  waiting.push({
    site: restaurant() || null, type, at: new Date().toISOString(),
    dish: typeof body.dishId === 'string' ? body.dishId.slice(0, 80) : null,
    mesa: typeof body.mesa === 'string' && /^[\w-]{1,10}$/.test(body.mesa) ? body.mesa : null,
    qr: type === 'menu_open' && body.qr === true,
  });
  if (waiting.length >= 200) saveEvents(); else if (!timer) { timer = setTimeout(saveEvents, WAIT_MS); timer.unref(); }
}

/** Pasa a la base de datos lo que esté esperando. Se llama antes de enseñar los números, de copiar y de apagar, siempre fuera de una transacción. */
let saving = Promise.resolve();
export function saveEvents() {
  clearTimeout(timer); timer = null;
  saving = saving.then(async () => {
    const batch = waiting; waiting = [];
    for (const [id, events] of Map.groupBy(batch, (e) => e.site?.id || 0)) {
      try {
        // Un plato que no existe no se cuenta: el aviso llega de internet y puede traer cualquier cosa.
        await inRestaurant(id ? events[0].site : null, () => q(`INSERT INTO events (type, dish_id, table_label, via_qr, created_at)
          SELECT x.type, x.dish, x.mesa, x.qr, x.at FROM jsonb_to_recordset($1::jsonb) AS x(type text, dish text, mesa text, qr boolean, at timestamptz)
          WHERE x.dish IS NULL OR EXISTS (SELECT 1 FROM dishes d WHERE d.id = x.dish)`, [JSON.stringify(events)]));
      } catch (err) {
        console.error('[medición]', describe(err));
        if (waiting.length + events.length <= MAX_WAITING) waiting.push(...events); // se intenta en la próxima tanda
      }
    }
  });
  return saving;
}

export async function stats(days = 30) {
  const period=Math.min(365,Math.max(1,Math.floor(Number(days)||30)));
  const since=period+' days';
  const rows=await q(
    `SELECT type,created_at > now()-$1::interval AS current_period,
        count(*)::int AS n, count(*) FILTER(WHERE via_qr)::int AS qr
      FROM events WHERE created_at > now()-$2::interval GROUP BY 1,2`,[since,period*2+' days']);
  const totals={qr:0}, previous={qr:0};
  for(const row of rows){
    const bucket=row.current_period?totals:previous;
    bucket[row.type]=row.n;
    bucket.qr+=row.qr;
  }
  const tables=await q(
    `SELECT table_label AS mesa,count(*) FILTER(WHERE type='menu_open')::int AS opens,
        count(*) FILTER(WHERE via_qr)::int AS qr,
        count(*) FILTER(WHERE type='dish_view')::int AS views,
        count(*) FILTER(WHERE type='ar_click')::int AS clicks
      FROM events WHERE created_at>now()-$1::interval AND table_label IS NOT NULL
      GROUP BY table_label ORDER BY opens DESC,views DESC,mesa`,[since]);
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
  return {days:period,totals,previous,tables,perDish};
}

const FEEDBACK_FIELDS = {
  nombre: 80, local: 120, ciudad: 80, tipo: 40, platos: 40, interes: 2, platos_3d: 400, precio: 40, piloto: 10, comentarios: 1000, contacto: 160,
};

export async function saveFeedback(body) {
  const answers = {};
  for (const [key, max] of Object.entries(FEEDBACK_FIELDS)) {
    const v = body?.[key];
    if (typeof v === 'string' && v.trim()) answers[key] = v.trim().slice(0, max);
  }
  if (answers.contacto && body?.consentimiento !== true && body?.consentimiento !== 'true') {
    throw new AppError('Para dejar un contacto necesitamos tu consentimiento.');
  }
  if (!Object.keys(answers).length) throw new AppError('El cuestionario está vacío');
  if (answers.contacto) answers.consentimiento = new Date().toISOString();
  await q('INSERT INTO feedback (answers) VALUES ($1)', [JSON.stringify(answers)]);
}

export async function listFeedback() {
  return q('SELECT id, answers, created_at FROM feedback ORDER BY created_at DESC LIMIT 500');
}
