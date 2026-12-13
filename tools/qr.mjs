#!/usr/bin/env node
/**
 * qr.mjs — Genera el código QR de la carta.
 *
 * Uso:
 *   node qr.mjs https://usuario.github.io/gastro-iq/ qr-carta.png
 *   node qr.mjs https://usuario.github.io/gastro-iq/?mesa=4 qr-mesa-4.svg
 *
 * El formato sale de la extensión (.png o .svg). Corrección de errores alta (H)
 * para que siga leyéndose aunque el QR se imprima pequeño o se ensucie.
 */
import QRCode from 'qrcode';

const [url, out = 'qr-carta.png'] = process.argv.slice(2);
if (!url || !/^https:\/\//.test(url)) {
  console.error('Uso: node qr.mjs <url https> [salida.png|salida.svg]');
  console.error('La URL debe ser https: la cámara y la AR solo funcionan en páginas seguras.');
  process.exit(1);
}

const options = { errorCorrectionLevel: 'H', margin: 2, width: 1024, color: { dark: '#1f1a17', light: '#ffffff' } };
if (out.endsWith('.svg')) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(out, await QRCode.toString(url, { ...options, type: 'svg' }));
} else {
  await QRCode.toFile(out, url, options);
}
console.log(`✓ QR guardado en ${out} → ${url}`);
