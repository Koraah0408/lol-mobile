'use strict';
// Conexión saliente de la PC al servidor de enlace. Todo lo que llega del celular
// se reenvía a la API local (http://127.0.0.1:PUERTO/api/...), que valida el token
// igual que si la petición viniera por la red local.
const EventEmitter = require('events');
const WebSocket = require('ws');

class RelayClient extends EventEmitter {
  /**
   * @param {{ url: string, id: string, secret: string, port: number, onPair: (name: string) => object }} opts
   */
  constructor(opts) {
    super();
    this.url = opts.url.replace(/\/+$/, '');
    this.id = opts.id;
    this.secret = opts.secret;
    this.port = opts.port;
    this.onPair = opts.onPair;
    this.ws = null;
    this.connected = false;
    this.code = null;
    this.error = null;
    this.pipes = new Map();
    this.backoff = 1000;
    this.codeTimer = null;
    this.stopped = false;
  }

  start() { this._connect(); }

  stop() {
    this.stopped = true;
    clearTimeout(this.codeTimer);
    if (this.ws) this.ws.terminate();
  }

  status() {
    return {
      url: this.url,
      connected: this.connected,
      error: this.error,
      code: this.code && this.code.expires > Date.now() ? this.code : null,
    };
  }

  requestCode() { this._send({ t: 'code' }); }

  _send(msg) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg)); }

  _connect() {
    if (this.stopped) return;
    const wsUrl = `${this.url.replace(/^http/i, 'ws')}/agent?id=${encodeURIComponent(this.id)}&secret=${encodeURIComponent(this.secret)}`;
    const ws = new WebSocket(wsUrl, { handshakeTimeout: 15000 });
    this.ws = ws;

    ws.on('open', () => {
      this.connected = true;
      this.error = null;
      this.backoff = 1000;
      this.requestCode();
      this.emit('status');
    });

    ws.on('unexpected-response', (_req, res) => {
      this.error = res.statusCode === 403
        ? 'Otra PC está usando este identificador en el servidor de enlace'
        : `El servidor de enlace respondió ${res.statusCode}`;
      this.emit('status');
    });

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      this._handle(msg).catch((e) => {
        if (msg.id) this._send({ t: 'reply', id: msg.id, status: 500, body: JSON.stringify({ error: e.message }) });
      });
    });

    ws.on('close', () => {
      if (this.ws !== ws) return;
      const was = this.connected;
      this.connected = false;
      this.code = null;
      clearTimeout(this.codeTimer);
      for (const p of this.pipes.values()) { try { p.close(); } catch { /* ya cerrado */ } }
      this.pipes.clear();
      if (was || !this.error) this.error = this.error || 'Sin conexión con el servidor de enlace';
      this.emit('status');
      if (!this.stopped) {
        setTimeout(() => this._connect(), this.backoff);
        this.backoff = Math.min(this.backoff * 2, 30000);
      }
    });

    ws.on('error', () => { /* se maneja en close */ });
  }

  async _handle(msg) {
    switch (msg.t) {
      case 'code': {
        this.code = { code: msg.code, expires: msg.expires };
        clearTimeout(this.codeTimer);
        // Renueva el código un poco antes de que venza.
        this.codeTimer = setTimeout(() => this.requestCode(), Math.max(5000, msg.expires - Date.now() - 5000));
        this.emit('status');
        return;
      }
      case 'pair': {
        const dev = this.onPair(String(msg.name || 'Celular'));
        this._send({ t: 'reply', id: msg.id, token: dev.token, pc: dev.pc });
        this.requestCode(); // el código ya se usó
        this.emit('paired', dev);
        return;
      }
      case 'http': {
        const p = String(msg.path || '');
        if (!p.startsWith('/api/')) {
          this._send({ t: 'reply', id: msg.id, status: 404, body: '{"error":"No encontrado"}' });
          return;
        }
        const headers = {};
        if (msg.headers && msg.headers['x-token']) headers['X-Token'] = msg.headers['x-token'];
        if (msg.headers && msg.headers['content-type']) headers['Content-Type'] = msg.headers['content-type'];
        const r = await fetch(`http://127.0.0.1:${this.port}${p}`, {
          method: msg.method || 'GET',
          headers,
          body: ['GET', 'HEAD'].includes(msg.method) ? undefined : msg.body || undefined,
        });
        this._send({ t: 'reply', id: msg.id, status: r.status, type: r.headers.get('content-type'), body: await r.text() });
        return;
      }
      case 'ws-open': {
        const local = new WebSocket(`ws://127.0.0.1:${this.port}/ws?t=${encodeURIComponent(msg.token || '')}`);
        this.pipes.set(msg.cid, local);
        const queue = [];
        local.on('open', () => { for (const d of queue.splice(0)) local.send(d); });
        local.on('message', (d) => this._send({ t: 'ws-msg', cid: msg.cid, data: d.toString() }));
        local.on('close', () => {
          if (this.pipes.get(msg.cid) === local) {
            this.pipes.delete(msg.cid);
            this._send({ t: 'ws-close', cid: msg.cid, reason: 'Sesión cerrada' });
          }
        });
        local.on('error', () => { /* se maneja en close */ });
        local.queue = queue;
        return;
      }
      case 'ws-msg': {
        const local = this.pipes.get(msg.cid);
        if (!local) return;
        if (local.readyState === 1) local.send(String(msg.data));
        else if (local.readyState === 0) local.queue.push(String(msg.data));
        return;
      }
      case 'ws-close': {
        const local = this.pipes.get(msg.cid);
        this.pipes.delete(msg.cid);
        if (local) local.close();
        return;
      }
      default:
    }
  }
}

module.exports = { RelayClient };
