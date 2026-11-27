'use strict';
// Conexión con la API local del cliente de LoL (LCU).
// El cliente levanta un servidor HTTPS en 127.0.0.1 con un puerto y contraseña
// que cambian cada vez que se abre; los sacamos del lockfile o de la línea de
// comandos del proceso LeagueClientUx.exe.
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');
const EventEmitter = require('events');
const WebSocket = require('ws');

// El certificado del cliente es autofirmado: solo este agente (que únicamente
// habla con 127.0.0.1) desactiva la verificación.
const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true });

// Eventos del cliente que nos interesan (WAMP: "/" se vuelve "_").
const SUBSCRIPTIONS = [
  'OnJsonApiEvent_lol-gameflow_v1_gameflow-phase',
  'OnJsonApiEvent_lol-matchmaking_v1_ready-check',
  'OnJsonApiEvent_lol-matchmaking_v1_search',
  'OnJsonApiEvent_lol-champ-select_v1_session',
  'OnJsonApiEvent_lol-lobby_v2_lobby',
];

function lockfileCandidates() {
  return [
    process.env.LOL_PATH && path.join(process.env.LOL_PATH, 'lockfile'),
    'C:/Riot Games/League of Legends/lockfile',
    'D:/Riot Games/League of Legends/lockfile',
    'E:/Riot Games/League of Legends/lockfile',
    'C:/Program Files/Riot Games/League of Legends/lockfile',
    'C:/Program Files (x86)/Riot Games/League of Legends/lockfile',
  ].filter(Boolean);
}

function credsFromLockfile() {
  for (const file of lockfileCandidates()) {
    try {
      const [, , port, password] = fs.readFileSync(file, 'utf8').trim().split(':');
      if (port && password) return { port: Number(port), password };
    } catch { /* probar la siguiente ruta */ }
  }
  return null;
}

function credsFromProcess() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(null);
    const cmd = "(Get-CimInstance Win32_Process -Filter \"name='LeagueClientUx.exe'\").CommandLine";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd],
      { windowsHide: true, timeout: 10000 }, (err, out) => {
        if (err || !out) return resolve(null);
        const port = /--app-port=(\d+)/.exec(out);
        const token = /--remoting-auth-token=([\w-]+)/.exec(out);
        resolve(port && token ? { port: Number(port[1]), password: token[1] } : null);
      });
  });
}

class LCU extends EventEmitter {
  constructor() {
    super();
    this.creds = null;
    this.connected = false;
    this.ws = null;
    this._timer = null;
  }

  start() { this._loop(); }

  async _loop() {
    clearTimeout(this._timer);
    if (!this.connected) {
      try { await this._tryConnect(); } catch { /* se reintenta */ }
    }
    this._timer = setTimeout(() => this._loop(), this.connected ? 10000 : 3000);
  }

  async _tryConnect() {
    let creds = credsFromLockfile();
    if (!creds || !(await this._ping(creds))) {
      creds = await credsFromProcess();
      if (!creds || !(await this._ping(creds))) return;
    }
    this.creds = creds;
    await this._openSocket();
  }

  async _ping(creds) {
    try {
      const r = await this._raw(creds, 'GET', '/lol-gameflow/v1/gameflow-phase');
      return r.status < 500;
    } catch { return false; }
  }

  _auth(creds) {
    return 'Basic ' + Buffer.from('riot:' + creds.password).toString('base64');
  }

  _raw(creds, method, urlPath, body) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const headers = { Authorization: this._auth(creds), Accept: 'application/json' };
      if (payload !== null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      const req = https.request({
        host: '127.0.0.1', port: creds.port, path: urlPath, method, agent, headers, timeout: 10000,
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { text += c; });
        res.on('end', () => {
          let data = null;
          try { data = text ? JSON.parse(text) : null; } catch { data = text; }
          resolve({ status: res.statusCode, data });
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
  }

  /** Petición cruda: devuelve { status, data }. */
  async request(method, urlPath, body) {
    if (!this.creds) throw Object.assign(new Error('El cliente de LoL no está conectado'), { status: 503 });
    try {
      return await this._raw(this.creds, method, urlPath, body);
    } catch {
      this._markDisconnected();
      throw Object.assign(new Error('El cliente de LoL no está conectado'), { status: 503 });
    }
  }

  /** GET que devuelve los datos o null si el recurso no existe ahora (p. ej. sin lobby). */
  async get(urlPath) {
    const r = await this.request('GET', urlPath);
    return r.status >= 200 && r.status < 300 ? r.data : null;
  }

  _openSocket() {
    return new Promise((resolve) => {
      const creds = this.creds;
      const ws = new WebSocket(`wss://127.0.0.1:${creds.port}/`, 'wamp', {
        headers: { Authorization: this._auth(creds) },
        rejectUnauthorized: false,
      });
      ws.on('open', () => {
        for (const s of SUBSCRIPTIONS) ws.send(JSON.stringify([5, s]));
        this.ws = ws;
        this.connected = true;
        this.emit('connect');
        resolve();
      });
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg[0] === 8 && msg[2] && msg[2].uri) this.emit('event', msg[2]);
        } catch { /* mensaje vacío o no JSON */ }
      });
      ws.on('close', () => {
        if (this.ws === ws || !this.connected) this._markDisconnected();
        resolve();
      });
      ws.on('error', () => { try { ws.terminate(); } catch { /* ya cerrado */ } resolve(); });
    });
  }

  _markDisconnected() {
    const was = this.connected;
    this.connected = false;
    this.creds = null;
    if (this.ws) { try { this.ws.terminate(); } catch { /* ya cerrado */ } }
    this.ws = null;
    if (was) this.emit('disconnect');
  }
}

module.exports = { LCU };
