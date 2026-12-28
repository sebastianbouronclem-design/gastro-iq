/** Error previsto: el mensaje se enseña tal cual a quien hizo la petición. Todo lo demás se registra y se contesta «Error interno». */
export class AppError extends Error {
  constructor(message, status = 400, extra = null) { super(message); this.status = status; this.extra = extra; }
}

/** Para el registro del servidor: qué pasó y dónde, sin los datos que PostgreSQL adjunta a sus errores (correos, valores, consultas). */
export function describe(err) {
  if (!(err instanceof Error)) return String(err).slice(0, 200);
  const where = String(err.stack || '').split('\n').filter((l) => /^\s+at /.test(l) && !l.includes('node:')).slice(0, 4).join('\n');
  // Los mensajes de PostgreSQL pueden citar el valor que falló entre comillas.
  const message = err.severity ? String(err.message).replace(/"[^"]*"/g, '"…"') : err.message;
  return `${err.name}${err.code ? ` ${err.code}` : ''}: ${message}${err.table ? ` (tabla ${err.table})` : ''}\n${where}`;
}
