// Acceso a PostgreSQL. En producción: Neon (DATABASE_URL=postgres://...).
// En local y en pruebas: PGlite, un Postgres embebido (DATABASE_URL=pglite:./carpeta o pglite:memory).
import { readFile } from 'node:fs/promises';

let impl = null;

export async function initDb(url) {
  if (!url) throw new Error('Falta DATABASE_URL (usa pglite:memory para probar en local)');
  if (url.startsWith('pglite:')) {
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = url.slice('pglite:'.length);
    const db = dir === 'memory' ? new PGlite() : new PGlite(dir);
    await db.waitReady;
    impl = {
      query: (text, params) => db.query(text, params),
      exec: (text) => db.exec(text),
      close: () => db.close(),
    };
  } else {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, max: 4, idleTimeoutMillis: 30_000 });
    pool.on('error', (err) => console.error('[db] error en conexión inactiva:', err.message));
    impl = {
      query: (text, params) => pool.query(text, params),
      exec: (text) => pool.query(text),
      close: () => pool.end(),
    };
  }
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await impl.exec(schema);
}

export async function q(text, params = []) {
  const res = await impl.query(text, params);
  return res.rows;
}

export async function one(text, params = []) {
  const rows = await q(text, params);
  return rows[0] || null;
}

export async function tx(fn) {
  await impl.query('BEGIN');
  try {
    const out = await fn();
    await impl.query('COMMIT');
    return out;
  } catch (err) {
    await impl.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

export async function getSetting(key) {
  const row = await one('SELECT value FROM settings WHERE key = $1', [key]);
  return row ? row.value : null;
}

export async function setSetting(key, value) {
  await q('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
}

export async function deleteSetting(key) {
  await q('DELETE FROM settings WHERE key = $1', [key]);
}

export async function closeDb() {
  if (impl) await impl.close();
  impl = null;
}

// PGlite devuelve Uint8Array y pg devuelve Buffer: se normaliza a Buffer.
export const toBuffer = (bytes) => (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
