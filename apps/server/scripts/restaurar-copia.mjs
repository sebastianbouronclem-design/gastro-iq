#!/usr/bin/env node
// Restaura una copia de seguridad en una base de datos VACÍA. Nunca escribe sobre una que ya tenga datos.
//   DATABASE_URL=postgres://… SESSION_SECRET=… node scripts/restaurar-copia.mjs "C:\Users\…\Gastro IQ copias" [AAAA-MM-DD]
// Con el mismo SESSION_SECRET de Render se conservan las contraseñas. Con otro, cada persona entra con Google o con un enlace nuevo.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { closeDb } from '../lib/base/db.mjs';
import { restoreInto } from '../lib/servicio/copia.mjs';

const [dir, day] = process.argv.slice(2);
if (!dir || !process.env.DATABASE_URL) { console.error('Uso: DATABASE_URL=… SESSION_SECRET=… node scripts/restaurar-copia.mjs <carpeta de copias> [AAAA-MM-DD]'); process.exit(1); }
const days = (await readdir(dir)).filter((f) => /^\d{4}-\d\d-\d\d\.ndjson\.gz$/.test(f)).sort();
const name = day ? `${day}.ndjson.gz` : days.at(-1);
if (!name || !days.includes(name)) { console.error(`No hay copia${day ? ` del ${day}` : ''} en esa carpeta.`); process.exit(1); }
console.log(`Restaurando ${name}…`);
try {
  const r = await restoreInto(process.env.DATABASE_URL, { source: join(dir, name), secret: process.env.SESSION_SECRET || '', log: console.log,
    load: (sha) => readFile(join(dir, 'archivos', sha.slice(0, 2), sha)).catch(() => null) });
  console.log(`Listo: ${r.locales} locales, ${r.filas} filas y ${r.archivos} archivos.`);
  if (r.faltan.length) console.log(`Faltaban ${r.faltan.length} archivos: esos platos quedan sin foto o sin 3D.`);
  if (!r.accesos) console.log('SESSION_SECRET es distinto: las contraseñas no se han podido recuperar. Cada persona entra con Google o con un enlace nuevo.');
} catch (err) { console.error(`✗ ${err.message}`); process.exitCode = 1; } finally { await closeDb(); }
