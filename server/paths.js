'use strict';
// Rutas de datos. Empaquetado como .exe (Node SEA) la configuración y la caché van a
// %APPDATA%\LoL Mobile; en desarrollo, a la carpeta del proyecto.
const path = require('path');
const os = require('os');
const fs = require('fs');

let isSea = false;
try { isSea = require('node:sea').isSea(); } catch { isSea = false; }

const ROOT = path.join(__dirname, '..');
const DATA_DIR = isSea
  ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'LoL Mobile')
  : ROOT;
fs.mkdirSync(DATA_DIR, { recursive: true });

module.exports = { isSea, ROOT, DATA_DIR };
