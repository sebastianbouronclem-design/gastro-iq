// Copia de seguridad completa: todas las tablas de todos los locales en un archivo de texto comprimido, y las fotos y
// modelos aparte (no cambian nunca, así que cada uno se descarga una sola vez). La guarda el motor en la laptop.
// Las contraseñas y la verificación en dos pasos viajan cifradas con SESSION_SECRET: la clave del motor no basta para leerlas.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { inRestaurant, initDb, namespace, provision, q, one, tx, setSetting, getSetting } from './db.mjs';
import { mediaBytes, mediaHead, UploadError } from './media.mjs';
import { seal, open } from './totp.mjs';

export const FORMAT = 1;
// Fotos de escaneos en curso (temporales), copias móviles (se rehacen solas) y móviles apuntados a los avisos.
const SKIP = new Set(['scan_frames', 'mobile_models', 'push_subs']);
const SECRET_COLUMNS = ['hash', 'totp_secret', 'invite_hash'];
const ident = (s) => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`Nombre no válido: ${s}`); return `"${s}"`; };
const schemaName = (site) => (site ? namespace(site) : 'public');

async function tablesOf(site) {
  const rows = await q(`SELECT c.table_name AS t, c.column_name AS c, c.data_type AS k FROM information_schema.columns c
    JOIN information_schema.tables b USING (table_schema, table_name) WHERE c.table_schema=$1 AND b.table_type='BASE TABLE' ORDER BY c.table_name, c.ordinal_position`, [schemaName(site)]);
  const out = new Map();
  for (const r of rows) if (!SKIP.has(r.t)) { if (!out.has(r.t)) out.set(r.t, []); if (r.k !== 'bytea') out.get(r.t).push(r.c); }
  return out;
}
const keysOf = async (site, table) => (await q(`SELECT a.attname AS c FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey)
  WHERE i.indrelid=$1::regclass AND i.indisprimary`, [`${schemaName(site)}.${ident(table)}`])).map((r) => r.c);

async function* rowsOf(site, secret, count) {
  for (const [table, cols] of await tablesOf(site)) {
    const order = (await keysOf(site, table)).map(ident).join(',') || '1'; const STEP = 1000;
    for (let from = 0; ; from += STEP) {
      const rows = await q(`SELECT to_jsonb(x)::text AS r FROM (SELECT ${cols.map(ident).join(',')} FROM ${schemaName(site)}.${ident(table)} ORDER BY ${order} LIMIT ${STEP} OFFSET ${from}) x`);
      for (const { r } of rows) {
        let text = r;
        if (table === 'users') { const u = JSON.parse(r); for (const c of SECRET_COLUMNS) if (u[c]) u[c] = seal(Buffer.from(u[c]), secret, 'copia'); text = JSON.stringify(u); }
        yield `{"s":${site ? Number(site.id) : 0},"t":"${table}","r":${text}}\n`;
      }
      const key = `${site ? site.id : 0}/${table}`;
      count[key] = (count[key] || 0) + rows.length;
      if (rows.length < STEP) break;
    }
  }
}

/** Escribe la copia en un archivo temporal y devuelve { file, sha256 }. Cada local se lee en una foto fija de la base. */
export async function writeBackup(version, secret) {
  const file = join(tmpdir(), `giq-copia-${randomUUID()}.gz`);
  const sites = await q('SELECT id,slug FROM public.giq_restaurants ORDER BY id');
  const hash = createHash('sha256'); const gzip = createGzip({ level: 6 });
  const measure = new Transform({ transform(chunk, _e, next) { hash.update(chunk); next(null, chunk); } });
  const saved = pipeline(gzip, measure, createWriteStream(file, { mode: 0o600 }));
  const put = (text) => (gzip.write(text) ? null : new Promise((ok) => { gzip.once('drain', ok); }));
  try {
    const count = {};
    await put(`${JSON.stringify({ gastroCopia: FORMAT, version, fecha: new Date().toISOString(), locales: sites.map((s) => ({ id: Number(s.id), slug: s.slug })) })}\n`);
    for (const site of [null, ...sites]) {
      await inRestaurant(site, () => tx(async () => {
        await q('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        for await (const line of rowsOf(site, secret, count)) await put(line);
      }));
    }
    gzip.end(`${JSON.stringify({ fin: true, filas: count })}\n`);
    await saved;
    return { file, sha256: hash.digest('hex') };
  } catch (err) {
    gzip.destroy(err); await saved.catch(() => {}); await rm(file, { force: true });
    throw err;
  }
}

/** Rutas para el motor central. Un motor propio de un local no puede pedirlas. */
export function backupRoutes(router, { wrap, json, version, secret }) {
  router.use('/copia', (req, res, next) => (req.rootMotor && !req.giqSite ? next() : res.status(404).json({ error: 'No encontrado' })));
  let busy = false;
  router.get('/copia', wrap(async (req, res) => {
    if (busy) return res.status(409).json({ error: 'Ya hay una copia en marcha.' });
    busy = true;
    let file;
    try {
      const out = await writeBackup(version, secret); file = out.file;
      res.set({ 'Content-Type': 'application/gzip', 'Cache-Control': 'no-store', 'X-Sha256': out.sha256 });
      await pipeline(createReadStream(file), res);
    } finally { busy = false; if (file) await rm(file, { force: true }); }
  }));
  router.get('/copia/archivo/:site/:id', wrap(async (req, res) => {
    const id = req.params.id; const n = Number(req.params.site);
    if (!/^[0-9a-f-]{36}$/.test(id) || !Number.isSafeInteger(n) || n < 0) return res.sendStatus(404);
    const site = n ? await one('SELECT id,slug FROM public.giq_restaurants WHERE id=$1', [n]) : null;
    if (n && !site) return res.sendStatus(404);
    const bytes = await inRestaurant(site, async () => { const m = await mediaHead(id); return m && mediaBytes(id, m.sha256); });
    if (!bytes) return res.sendStatus(404);
    res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }).end(bytes);
  }));
  router.post('/copia/hecha', json, wrap(async (req, res) => {
    const num = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
    await setSetting('copia_ultima', JSON.stringify({ at: new Date().toISOString(), files: num(req.body?.files), bytes: num(req.body?.bytes) }));
    res.json({ ok: true });
  }));
}
export const lastBackup = async () => { try { return JSON.parse(await getSetting('copia_ultima') || 'null'); } catch { return null; } };

/* ---------- Restaurar en una base de datos vacía ---------- */
const FIRST = ['giq_restaurants', 'settings', 'categories', 'media', 'dishes'];
const MEDIA_COLUMNS = ['photo_id', 'model_id', 'draft_model_id', 'previous_model_id'];

/**
 * @param source  copia .ndjson.gz: ruta, Buffer o flujo
 * @param load    (sha256) → Buffer | null, los archivos guardados junto a la copia
 */
export async function restoreBackup({ source, load, secret, log = () => {} }) {
  const input = typeof source === 'string' ? createReadStream(source) : Buffer.isBuffer(source) ? Readable.from([source]) : source;
  const data = new Map(); let head = null; let foot = null;
  for await (const line of createInterface({ input: input.pipe(createGunzip()), crlfDelay: Infinity })) {
    if (!line) continue;
    const o = JSON.parse(line);
    if (!head) { head = o; if (o.gastroCopia !== FORMAT) throw new Error('Este archivo no es una copia de Gastro IQ, o es de un formato distinto.'); continue; }
    if (o.fin) { foot = o; continue; }
    if (!data.has(o.s)) data.set(o.s, new Map());
    const t = data.get(o.s); if (!t.has(o.t)) t.set(o.t, []);
    t.get(o.t).push(o.r);
  }
  if (!foot) throw new Error('La copia está incompleta: le falta el final. Usa la de otro día.');
  for (const [key, n] of Object.entries(foot.filas)) { const [s, t] = key.split('/'); if ((data.get(Number(s))?.get(t)?.length || 0) !== n) throw new Error(`La copia está incompleta en ${key}.`); }
  const used = await one('SELECT (SELECT count(*) FROM public.giq_restaurants)+(SELECT count(*) FROM public.users)+(SELECT count(*) FROM public.dishes) AS n');
  if (Number(used.n)) throw new Error('La base de datos de destino no está vacía. No se ha tocado nada.');

  const report = { locales: head.locales.length, filas: 0, archivos: 0, faltan: [], accesos: true };
  const missing = new Set();
  async function fill(site) {
    const own = data.get(site ? Number(site.id) : 0) || new Map(); const schema = schemaName(site); const tables = await tablesOf(site);
    for (const table of [...FIRST, ...[...own.keys()].filter((t) => !FIRST.includes(t))]) {
      let rows = own.get(table); if (!rows?.length || (site && table === 'giq_restaurants')) continue;
      if (!tables.has(table)) { log(`Se omite ${schema}.${table}: esta versión ya no la usa.`); continue; }
      if (table === 'users') rows = rows.map((u) => { const out = { ...u }; for (const c of SECRET_COLUMNS) if (out[c]) { try { out[c] = open(out[c], secret, 'copia').toString(); } catch { out[c] = null; report.accesos = false; } } return out; });
      if (table === 'dishes') rows = rows.map((d) => ({ ...d, ...Object.fromEntries(MEDIA_COLUMNS.filter((c) => missing.has(d[c])).map((c) => [c, null])) }));
      if (table === 'scans') rows = rows.map((s) => (['enviando', 'en_cola', 'procesando'].includes(s.status) ? { ...s, status: 'fallido', error: 'Las fotos de este escaneo se perdieron al restaurar una copia. Repite el escaneo.' } : s));
      const cols = Object.keys(rows[0]).filter((c) => tables.get(table).includes(c)).map(ident).join(',');
      const target = `${schema}.${ident(table)}`;
      if (table === 'media') {
        for (const m of rows) {
          const bytes = await load(m.sha256);
          if (!bytes || createHash('sha256').update(bytes).digest('hex') !== m.sha256) { missing.add(m.id); report.faltan.push(m.id); continue; }
          await q(`INSERT INTO ${target}(${cols},bytes) SELECT ${cols},$2::bytea FROM jsonb_populate_record(NULL::${target},$1::jsonb)`, [JSON.stringify(m), bytes]);
          report.archivos++; report.filas++;
        }
        continue;
      }
      for (let i = 0; i < rows.length; i += 500) {
        // Los ajustes que crea el propio arranque no deben ganar a los de la copia.
        const clash = table === 'settings' ? ' ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value' : table === 'model_versions' ? ' ON CONFLICT DO NOTHING' : '';
        await q(`INSERT INTO ${target}(${cols}) SELECT ${cols} FROM jsonb_populate_recordset(NULL::${target},$1::jsonb)${clash}`, [JSON.stringify(rows.slice(i, i + 500))]);
        report.filas += Math.min(500, rows.length - i);
      }
    }
    const serials = await q("SELECT table_name AS t,column_name AS c FROM information_schema.columns WHERE table_schema=$1 AND column_default LIKE 'nextval(%'", [schema]);
    for (const { t, c } of serials) await q(`SELECT setval(pg_get_serial_sequence($1,$2),GREATEST(1,(SELECT COALESCE(max(${ident(c)}),0) FROM ${schema}.${ident(t)})),(SELECT count(*)>0 FROM ${schema}.${ident(t)}))`, [`${schema}.${t}`, c]);
  }
  // Todo o nada: si algo falla, la base de datos queda vacía como estaba.
  await tx(async () => {
    await fill(null);
    for (const site of head.locales) await provision(site, () => fill(site));
  });
  return report;
}

export async function restoreInto(url, options) { await initDb(url); return restoreBackup(options); }
