'use strict';
// Empaqueta el programa de PC como un .exe autónomo (Node SEA): no hace falta tener Node.
//   node scripts/build-exe.js [https://servidor-de-enlace]
// Resultado: dist/LoL-Mobile-PC.exe
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const EXE = path.join(DIST, 'LoL-Mobile-PC.exe');
const relay = process.argv[2] || process.env.LOLM_RELAY || '';

fs.mkdirSync(DIST, { recursive: true });
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });

// 1. Un solo archivo JS con todas las dependencias. El relay por defecto queda dentro del exe.
const defaultsFile = path.join(ROOT, 'server', 'defaults.js');
const original = fs.readFileSync(defaultsFile, 'utf8');
try {
  if (relay) fs.writeFileSync(defaultsFile, original.replace(/RELAY_URL: '[^']*'/, `RELAY_URL: '${relay.replace(/'/g, '')}'`));
  run('npx', ['esbuild', 'server/index.js', '--bundle', '--platform=node', '--format=cjs', '--target=node22',
    '--external:bufferutil', '--external:utf-8-validate', '--log-level=warning', '--outfile=dist/agent.cjs']);
} finally {
  fs.writeFileSync(defaultsFile, original);
}

// 2. Archivos de la app web como recursos del ejecutable.
const assets = {};
// Todos los archivos de public/ (incluidas subcarpetas, p. ej. fonts/).
const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).forEach((e) => {
  const rel = `${dir}/${e.name}`;
  if (e.isDirectory()) walk(rel); else assets[rel] = rel;
});
walk('public');
fs.writeFileSync(path.join(DIST, 'sea-config.json'), JSON.stringify({
  main: 'dist/agent.cjs',
  output: 'dist/sea-prep.blob',
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
  assets,
}, null, 2));
run('node', ['--experimental-sea-config', 'dist/sea-config.json']);

// 3. Copia de node.exe + ícono + el programa inyectado.
fs.copyFileSync(process.execPath, EXE);
try {
  const ico = path.join(DIST, 'icon.ico');
  run('node', ['scripts/make-ico.js', ico]);
  run('node', ['scripts/set-icon.js', JSON.stringify(EXE), JSON.stringify(ico)]);
} catch (e) {
  console.warn('  (no se pudo poner el ícono; el exe funciona igual)');
}
run('npx', ['postject', JSON.stringify(EXE), 'NODE_SEA_BLOB', 'dist/sea-prep.blob',
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', '--overwrite']);

for (const f of ['agent.cjs', 'sea-prep.blob', 'sea-config.json', 'icon.ico']) fs.rmSync(path.join(DIST, f), { force: true });
console.log(`\nListo: ${path.relative(ROOT, EXE)} (${(fs.statSync(EXE).size / 1e6).toFixed(0)} MB)${relay ? `, servidor de enlace ${relay}` : ', sin servidor de enlace'}`);
