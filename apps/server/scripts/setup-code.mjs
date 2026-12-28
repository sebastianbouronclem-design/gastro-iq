#!/usr/bin/env node
// Genera un enlace de activación de un solo uso para crear la cuenta del propietario o recuperarla si olvidó la contraseña.
// Quien lo abre elige su correo y una contraseña nueva (y pasa a ser propietario). Uso:  DATABASE_URL=... PUBLIC_URL=https://gastro-iq.onrender.com node scripts/setup-code.mjs
import { initDb, closeDb } from '../lib/base/db.mjs';
import { createSetupCode } from '../lib/acceso/cuentas.mjs';

await initDb(process.env.DATABASE_URL);
const code = await createSetupCode();
await closeDb();
const base = (process.env.PUBLIC_URL || 'https://gastro-iq.onrender.com').replace(/\/$/, '');
console.log(`Enlace de activación (un solo uso):\n${base}/panel/#codigo=${code}`);
