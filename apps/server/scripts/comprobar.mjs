// Se ejecuta al instalar en Render: si el servidor no puede cargarse, la versión nueva no llega a publicarse.
if (process.env.RENDER || process.argv.includes('--siempre')) {
  const { readdir, readFile } = await import('node:fs/promises');
  const { execFileSync } = await import('node:child_process');
  const root = new URL('../', import.meta.url);
  const files = ['server.mjs', 'app.mjs'];
  for (const dir of ['lib/', 'rutas/', 'public/panel/', '../carta-lab/']) {
    for (const f of await readdir(new URL(dir, root), { recursive: true })) if (/\.m?js$/.test(f) && !/\.test\.|vendor/.test(f)) files.push(dir + f.replaceAll('\\', '/'));
  }
  for (const f of files) execFileSync(process.execPath, ['--input-type=module', '--check'], { input: await readFile(new URL(f, root)), stdio: ['pipe', 'ignore', 'inherit'] });
  await import('../server.mjs');
  for (const f of ['preparar', 'movil', 'usdz']) await import(`../lib/modelos3d/${f}.mjs`); // se cargan en otro hilo, solo al guardar un modelo
  console.log(`Comprobados ${files.length} archivos.`);
}
