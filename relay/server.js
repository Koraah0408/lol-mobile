'use strict';
// Servidor de enlace (relay) de LoL Mobile.
//
// Une el celular con el programa de PC aunque estén en redes distintas.
// La PC abre una conexión saliente aquí (no hace falta abrir puertos) y el
// celular habla con la PC a través de este puente. No guarda tokens ni datos:
// la PC es la que valida cada petición.
//
//   PC     ──ws──►  /agent?id&secret          (canal de control)
//   Celular ─http─► /pair  {code}             (vincular con el código de 6 letras)
//   Celular ─http─► /a/<id>/api/...           (se reenvía a la PC)
//   Celular ──ws──► /a/<id>/ws?t=<token>      (eventos en vivo, se reenvían)

const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 8787;
const PUBLIC_DIR = path.join(__dirname, 'public');
const CODE_TTL = 10 * 60 * 1000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I
const ID_RE = /^[\w-]{16,64}$/;

/** id → { secretHash, ws, clients: Map<cid, ws>, pending: Map<reqId, …>, seen } */
const agents = new Map();
/** código → { agentId, exp } */
const codes = new Map();
const hits = new Map();

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const rid = () => crypto.randomBytes(9).toString('base64url');
const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };

function newCode() {
  let c;
  do { c = Array.from(crypto.randomBytes(6), (b) => ALPHABET[b % ALPHABET.length]).join(''); } while (codes.has(c));
  return c;
}

function limited(key, max) {
  const now = Date.now();
  const h = hits.get(key) || { n: 0, t: now };
  if (now - h.t > 60000) { h.n = 0; h.t = now; }
  h.n += 1;
  hits.set(key, h);
  return h.n > max;
}

setInterval(() => {
  const now = Date.now();
  for (const [c, v] of codes) if (v.exp < now) codes.delete(c);
  for (const [k, h] of hits) if (now - h.t > 120000) hits.delete(k);
  // PCs que llevan una semana sin conectarse liberan su id.
  for (const [id, a] of agents) if (!a.ws && now - a.seen > 7 * 24 * 3600 * 1000) agents.delete(id);
}, 60000).unref();

// ---------- HTTP ----------

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'X-Token, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
}

function json(res, status, obj) {
  cors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Petición demasiado grande'), { status: 413 })); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Manda un mensaje a la PC y espera su respuesta. */
function ask(agent, msg, timeout = 30000) {
  return new Promise((resolve, reject) => {
    if (!agent.ws) return reject(Object.assign(new Error('Tu PC no está conectada. Abre LoL Mobile en la PC.'), { status: 503, code: 'AGENT_OFFLINE' }));
    const id = rid();
    const timer = setTimeout(() => {
      agent.pending.delete(id);
      reject(Object.assign(new Error('Tu PC no respondió a tiempo'), { status: 504 }));
    }, timeout);
    agent.pending.set(id, { resolve, timer });
    send(agent.ws, { ...msg, id });
  });
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}

function publicOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')).split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return `${proto}://${host}`;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.apk': 'application/vnd.android.package-archive', '.exe': 'application/octet-stream', '.zip': 'application/zip',
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return false;
  let st;
  try { st = fs.statSync(file); } catch { return false; }
  if (!st.isFile()) return false;
  const ext = path.extname(file).toLowerCase();
  const headers = { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Content-Length': st.size };
  if (ext === '.apk' || ext === '.exe' || ext === '.zip') headers['Content-Disposition'] = `attachment; filename="${path.basename(file)}"`;
  else headers['Cache-Control'] = 'no-cache';
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end(), true;
  fs.createReadStream(file).pipe(res);
  return true;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://relay');
  const ip = clientIp(req);
  try {
    if (req.method === 'OPTIONS') { cors(res); res.writeHead(204); return res.end(); }

    if (url.pathname === '/health') {
      return json(res, 200, { ok: true, online: [...agents.values()].filter((a) => a.ws).length });
    }

    if (url.pathname === '/pair' && req.method === 'POST') {
      if (limited('pair:' + ip, 10)) return json(res, 429, { error: 'Demasiados intentos. Espera un minuto.' });
      let body;
      try { body = JSON.parse((await readBody(req, 4096)).toString() || '{}'); } catch { return json(res, 400, { error: 'Petición inválida' }); }
      const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const entry = codes.get(code);
      if (!entry || entry.exp < Date.now()) {
        return json(res, 404, { error: 'Código inválido o vencido. Revisa el código que muestra LoL Mobile en tu PC.' });
      }
      const agent = agents.get(entry.agentId);
      if (!agent || !agent.ws) return json(res, 503, { error: 'Tu PC no está conectada. Abre LoL Mobile en la PC.' });
      const r = await ask(agent, { t: 'pair', name: String(body.name || 'Celular').slice(0, 40) });
      if (!r.token) return json(res, 403, { error: r.error || 'La PC rechazó la vinculación' });
      codes.delete(code);
      return json(res, 200, { server: `${publicOrigin(req)}/a/${entry.agentId}`, token: r.token, pc: r.pc || 'PC' });
    }

    const m = /^\/a\/([\w-]{16,64})(\/api\/.*)$/.exec(url.pathname);
    if (m) {
      if (limited('api:' + ip, 900)) return json(res, 429, { error: 'Demasiadas peticiones, espera un momento.' });
      const agent = agents.get(m[1]);
      if (!agent || !agent.ws) return json(res, 503, { error: 'Tu PC no está conectada. Abre LoL Mobile en la PC.', code: 'AGENT_OFFLINE' });
      const body = ['GET', 'HEAD'].includes(req.method) ? null : (await readBody(req)).toString('utf8');
      const r = await ask(agent, {
        t: 'http',
        method: req.method,
        path: m[2] + url.search,
        headers: { 'x-token': String(req.headers['x-token'] || ''), 'content-type': String(req.headers['content-type'] || '') },
        body,
      });
      cors(res);
      res.writeHead(r.status || 502, { 'Content-Type': r.type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(r.body || '');
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(req, res, url.pathname === '/' ? '/index.html' : url.pathname)) return;
    json(res, 404, { error: 'No encontrado' });
  } catch (e) {
    if (!res.headersSent) json(res, e.status || 500, { error: e.message, code: e.code });
    else res.end();
  }
});

// ---------- WebSocket ----------

const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });

function refuse(socket, status) {
  socket.write(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://relay');

  if (url.pathname === '/agent') {
    const id = url.searchParams.get('id') || '';
    const secret = url.searchParams.get('secret') || '';
    if (!ID_RE.test(id) || secret.length < 20) return refuse(socket, 400);
    const known = agents.get(id);
    if (known && known.secretHash !== sha(secret)) return refuse(socket, 403);
    if (limited('agent:' + clientIp(req), 30)) return refuse(socket, 429);
    return wss.handleUpgrade(req, socket, head, (ws) => attachAgent(id, sha(secret), ws));
  }

  const m = /^\/a\/([\w-]{16,64})\/ws$/.exec(url.pathname);
  if (m) {
    const agent = agents.get(m[1]);
    if (!agent || !agent.ws) return refuse(socket, 503);
    if (agent.clients.size >= 20) return refuse(socket, 429);
    return wss.handleUpgrade(req, socket, head, (ws) => attachClient(agent, ws, url.searchParams.get('t') || ''));
  }

  refuse(socket, 404);
});

function attachAgent(id, secretHash, ws) {
  let a = agents.get(id);
  if (!a) {
    a = { id, secretHash, ws: null, clients: new Map(), pending: new Map(), seen: Date.now() };
    agents.set(id, a);
  }
  if (a.ws) { try { a.ws.close(4000, 'Otra sesión de esta PC se conectó'); } catch { /* ya cerrada */ } }
  a.ws = ws;
  a.seen = Date.now();
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    switch (msg.t) {
      case 'reply': {
        const p = a.pending.get(msg.id);
        if (p) { clearTimeout(p.timer); a.pending.delete(msg.id); p.resolve(msg); }
        break;
      }
      case 'code': {
        for (const [c, v] of codes) if (v.agentId === id) codes.delete(c);
        const code = newCode();
        const exp = Date.now() + CODE_TTL;
        codes.set(code, { agentId: id, exp });
        send(ws, { t: 'code', code, expires: exp });
        break;
      }
      case 'ws-msg': {
        const c = a.clients.get(msg.cid);
        if (c && c.readyState === 1) c.send(String(msg.data));
        break;
      }
      case 'ws-close': {
        const c = a.clients.get(msg.cid);
        a.clients.delete(msg.cid);
        if (c) c.close(4001, msg.reason || 'Cerrado por la PC');
        break;
      }
      default:
    }
  });

  ws.on('close', () => {
    if (a.ws !== ws) return;
    a.ws = null;
    a.seen = Date.now();
    for (const c of a.clients.values()) c.close(1012, 'La PC se desconectó');
    a.clients.clear();
    for (const p of a.pending.values()) {
      clearTimeout(p.timer);
      p.resolve({ status: 503, body: JSON.stringify({ error: 'Tu PC se desconectó', code: 'AGENT_OFFLINE' }) });
    }
    a.pending.clear();
    for (const [c, v] of codes) if (v.agentId === id) codes.delete(c);
  });
}

function attachClient(agent, ws, token) {
  const cid = rid();
  agent.clients.set(cid, ws);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  send(agent.ws, { t: 'ws-open', cid, token });
  ws.on('message', (raw) => send(agent.ws, { t: 'ws-msg', cid, data: raw.toString() }));
  ws.on('close', () => {
    if (agent.clients.get(cid) === ws) {
      agent.clients.delete(cid);
      send(agent.ws, { t: 'ws-close', cid });
    }
  });
}

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000).unref();

// El plan gratis de Render se duerme tras 15 min sin tráfico de entrada. Este "ping" a la
// dirección pública (pasa por el proxy de Render, así cuenta como tráfico) lo mantiene despierto.
// Un solo servicio encendido todo el mes cabe en las 750 h gratis.
const PUBLIC_URL = (process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
if (PUBLIC_URL) {
  setInterval(() => {
    fetch(`${PUBLIC_URL}/health?keepalive=1`, { signal: AbortSignal.timeout(20000) }).catch(() => {});
  }, 10 * 60 * 1000).unref();
}

server.listen(PORT, () => console.log(`Relay de LoL Mobile escuchando en el puerto ${PORT}${PUBLIC_URL ? ` (keep-alive: ${PUBLIC_URL})` : ''}`));
