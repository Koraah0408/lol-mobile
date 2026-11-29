'use strict';
// Caché en memoria + disco. Si una fuente falla, se usa la última copia guardada aunque esté vieja.
const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./paths');

const DIR = path.join(DATA_DIR, 'cache');
fs.mkdirSync(DIR, { recursive: true });

const mem = new Map();
const inflight = new Map();

const HOUR = 3600 * 1000;

function fileFor(key) {
  return path.join(DIR, key.replace(/[^\w.-]+/g, '_') + '.json');
}

async function cached(key, ttlMs, loader) {
  const hit = mem.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;

  const file = fileFor(key);
  try {
    const st = fs.statSync(file);
    if (Date.now() - st.mtimeMs < ttlMs) {
      const v = JSON.parse(fs.readFileSync(file, 'utf8'));
      mem.set(key, { t: st.mtimeMs, v });
      return v;
    }
  } catch { /* no hay copia en disco */ }

  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try {
      const v = await loader();
      mem.set(key, { t: Date.now(), v });
      fs.writeFile(file, JSON.stringify(v), () => {});
      return v;
    } catch (err) {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* sin respaldo */ }
      throw err;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

/** Descarga JSON; si la conexión se corta a la mitad, reintenta una vez. */
async function fetchJson(url, tries = 2) {
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'lol-mobile/1.0', Accept: 'application/json' },
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} al descargar ${url}`), { status: r.status });
    return await r.json();
  } catch (e) {
    if (e.status || tries <= 1) throw e;
    return fetchJson(url, tries - 1);
  }
}

module.exports = { cached, fetchJson, HOUR };
