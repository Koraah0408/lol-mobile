'use strict';
// Archivos de la app web (carpeta public/). Empaquetado como .exe vienen dentro del ejecutable.
const fs = require('fs');
const path = require('path');
const { isSea, ROOT } = require('./paths');

const PUBLIC = path.join(ROOT, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};

function getAsset(rel) {
  rel = rel.replace(/^\/+/, '');
  if (isSea) {
    try { return Buffer.from(require('node:sea').getAsset('public/' + rel)); } catch { return null; }
  }
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return null;
  try { return fs.readFileSync(file); } catch { return null; }
}

function staticFiles(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  let p;
  try { p = decodeURIComponent(req.path); } catch { return next(); }
  if (p.endsWith('/')) p += 'index.html';
  const buf = getAsset(p);
  if (!buf) return next();
  res.set('Content-Type', TYPES[path.extname(p).toLowerCase()] || 'application/octet-stream');
  res.set('Cache-Control', 'no-cache');
  res.send(buf);
}

module.exports = { staticFiles, getAsset };
