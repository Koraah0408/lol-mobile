'use strict';
// Arma relay/public/: página de descarga + app web + descargas (exe y apk si existen).
//   node scripts/build-relay-site.js
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'relay', 'public');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'app'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'descargas'), { recursive: true });

// Página de inicio. Con DOWNLOAD_BASE las descargas apuntan a GitHub Releases.
const base = (process.env.DOWNLOAD_BASE || '').replace(/\/+$/, '');
let landing = fs.readFileSync(path.join(ROOT, 'relay', 'site', 'index.html'), 'utf8');
if (base) landing = landing.replace(/href="descargas\//g, `href="${base}/`);
fs.writeFileSync(path.join(OUT, 'index.html'), landing);

// App web (la misma del APK). pc.html es solo para la PC.
for (const f of fs.readdirSync(path.join(ROOT, 'public'))) {
  if (f === 'pc.html' || f === 'config.js') continue;
  fs.cpSync(path.join(ROOT, 'public', f), path.join(OUT, 'app', f), { recursive: true });
}
fs.writeFileSync(path.join(OUT, 'app', 'config.js'), 'window.LOLM_RELAY_URL = location.origin;\n');

for (const f of ['LoL-Mobile.apk', 'LoL-Mobile-PC.exe']) {
  const src = path.join(ROOT, 'dist', f);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(OUT, 'descargas', f));
    console.log(`  + descargas/${f}`);
  } else {
    console.log(`  (falta dist/${f})`);
  }
}
console.log('Sitio del relay listo en relay/public/');
