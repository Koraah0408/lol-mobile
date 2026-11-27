'use strict';
// Pone ícono y descripción al .exe (antes de inyectar el programa).
const mod = require('rcedit');
const rcedit = typeof mod === 'function' ? mod : mod.rcedit;

const [exe, ico] = process.argv.slice(2);
rcedit(exe, {
  icon: ico,
  'version-string': { FileDescription: 'LoL Mobile para PC', ProductName: 'LoL Mobile', CompanyName: 'LoL Mobile' },
  'file-version': '1.0.0',
  'product-version': '1.0.0',
}).catch((e) => { console.error(e.message); process.exit(1); });
