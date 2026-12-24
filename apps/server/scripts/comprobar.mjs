// Se ejecuta al instalar en Render: si el servidor no puede cargarse, la versión nueva no llega a publicarse.
if (process.env.RENDER || process.argv.includes('--siempre')) {
  const { readdir, readFile } = await import('node:fs/promises');
  const { execFileSync } = await import('node:child_process');
  const root = new URL('../', import.meta.url);
  const files = ['server.mjs'];
  for (const dir of ['lib/', 'public/panel/', '../carta-lab/']) for (const f of await readdir(new URL(dir, root))) if (/\.m?js$/.test(f) && !f.includes('.test.')) files.push(dir + f);
  for (const f of files) execFileSync(process.execPath, ['--input-type=module', '--check'], { input: await readFile(new URL(f, root)), stdio: ['pipe', 'ignore', 'inherit'] });
  await import('../server.mjs');
  console.log(`Comprobados ${files.length} archivos.`);
}
