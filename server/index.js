'use strict';
// Servidor que corre en tu PC: habla con el cliente de LoL y sirve la app para el celular.
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const qrcode = require('qrcode-terminal');

const { LCU } = require('./lcu');
const C = require('./client');
const ugg = require('./ugg');
const dd = require('./ddragon');
const { recommend } = require('./recommend');
const game = require('./game');
const analysis = require('./analysis');
const { scoutAll } = require('./scout');
const { LiveGame } = require('./livegame');
const { DATA_DIR, isSea } = require('./paths');
const { staticFiles } = require('./assets');
const { RelayClient } = require('./relay-client');
const DEFAULTS_FILE = require('./defaults');

const MOCK = process.argv.includes('--mock');
const NO_OPEN = process.argv.includes('--no-open') || !!process.env.LOLM_NO_OPEN;
const PORT = Number(process.env.PORT) || 3737;
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

// ---------- Configuración ----------

const DEFAULTS = {
  token: null,
  autoAccept: false,
  acceptDelay: 2,
  autoRunes: true,
  autoSpells: false,
  rank: ugg.DEFAULT_RANK,
  onlyOwned: false,
  ntfyTopic: '',
  // Selección automática
  autoPick: false,
  pickMode: 'best', // 'best' = el mejor para el draft entre los que tienes; 'pool' = solo tu champion pool
  pool: { top: [], jungle: [], mid: [], adc: [], support: [] },
  lockAt: 8, // segundos restantes del turno en los que se fija
  autoBan: false,
  banList: [],
  customRunes: {}, // { champId: [página, …] } — la marcada "default" se pone al fijar
  customSpells: {}, // { champId: [D, F] }
  flashKey: '', // 'D', 'F' o '' (sin preferencia): dónde va Destello al usar hechizos recomendados
  // Vinculación por internet ("relayUrl" fija un servidor propio; si está vacío se busca solo)
  relayUrl: '',
  relayUrlCached: '',
  agentId: null,
  agentSecret: null,
  devices: [],
};
const SETTING_TYPES = {
  autoAccept: 'boolean', acceptDelay: 'number', autoRunes: 'boolean', autoSpells: 'boolean',
  rank: 'string', onlyOwned: 'boolean', ntfyTopic: 'string', flashKey: 'string',
  autoPick: 'boolean', pickMode: 'string', pool: 'object', lockAt: 'number', autoBan: 'boolean', banList: 'object',
};
const champList = (v, max) => (Array.isArray(v) ? [...new Set(v.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, max) : null);

function loadConfig() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* primera vez */ }
  c = { ...DEFAULTS, ...c };
  if (!c.token) c.token = crypto.randomBytes(12).toString('base64url');
  if (!c.agentId) c.agentId = crypto.randomBytes(16).toString('base64url');
  if (!c.agentSecret) c.agentSecret = crypto.randomBytes(32).toString('base64url');
  if (!Array.isArray(c.devices)) c.devices = [];
  c.pool = { ...DEFAULTS.pool, ...(c.pool && typeof c.pool === 'object' ? c.pool : {}) };
  if (!c.customRunes || typeof c.customRunes !== 'object') c.customRunes = {};
  // Versión 1.1 guardaba una sola página por campeón: se convierte en lista.
  for (const [k, v] of Object.entries(c.customRunes)) {
    if (v && !Array.isArray(v)) c.customRunes[k] = [{ ...v, id: crypto.randomBytes(4).toString('hex'), default: true }];
  }
  if (!c.customSpells || typeof c.customSpells !== 'object') c.customSpells = {};
  saveConfig(c);
  return c;
}
function saveConfig(c) { fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2)); }

const config = loadConfig();
const PRIVATE_KEYS = ['token', 'agentId', 'agentSecret', 'devices', 'relayUrl', 'relayUrlCached', 'customRunes', 'customSpells'];
const publicSettings = () => Object.fromEntries(Object.entries(config).filter(([k]) => !PRIVATE_KEYS.includes(k)));

const validRelay = (u) => typeof u === 'string' && /^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(u.trim());

/** Dirección del servidor de enlace: manual > relay.json del repositorio > última conocida > grabada. */
async function resolveRelayUrl() {
  const manual = (process.env.LOLM_RELAY || config.relayUrl || '').trim();
  if (manual) return manual;
  if (DEFAULTS_FILE.DISCOVERY_URL) {
    try {
      const r = await fetch(DEFAULTS_FILE.DISCOVERY_URL, { signal: AbortSignal.timeout(8000), cache: 'no-store' });
      const j = r.ok ? await r.json() : null;
      if (j && validRelay(j.url)) {
        if (config.relayUrlCached !== j.url) { config.relayUrlCached = j.url.trim(); saveConfig(config); }
        return j.url.trim();
      }
    } catch { /* sin internet o archivo no disponible */ }
  }
  return config.relayUrlCached || DEFAULTS_FILE.RELAY_URL || '';
}

// ---------- Cliente de LoL ----------

const lcu = MOCK ? new (require('./mock').MockLCU)() : new LCU();

const live = {
  connected: false,
  mock: MOCK,
  phase: 'None',
  summoner: null,
  lobby: null,
  search: null,
  readyCheck: null,
  champSelect: null,
  mode: 'sr',
  ingame: null,
  notice: null,
};

const mapSearch = (s) => (s && s.searchState && s.searchState !== 'Invalid')
  ? { state: s.searchState, time: s.timeInQueue, estimated: s.estimatedQueueTime }
  : null;

function notice(text, error = false) {
  live.notice = { text, error, at: Date.now() };
  console.log(`  ${error ? '⚠' : 'ℹ'} ${text}`);
  broadcast();
}

async function refreshAll() {
  const safe = (p) => p.catch(() => null);
  const [summary, phase, rc, cs, lobby, search] = await Promise.all([
    safe(C.summary(lcu)), safe(C.phase(lcu)), safe(lcu.get('/lol-matchmaking/v1/ready-check')),
    safe(C.champSelect(lcu)), safe(C.lobby(lcu)), safe(lcu.get('/lol-matchmaking/v1/search')),
  ]);
  live.summoner = summary;
  live.phase = phase || 'None';
  live.champSelect = cs;
  live.lobby = lobby;
  live.search = mapSearch(search);
  onReadyCheck(rc);
  if (live.phase === 'InProgress') liveGame.start();
  if (cs) live.mode = cs.mode;
}

lcu.on('connect', async () => {
  live.connected = true;
  console.log('✔ Conectado al cliente de LoL');
  await refreshAll();
  broadcast();
});

lcu.on('disconnect', () => {
  console.log('✖ Cliente de LoL desconectado (esperando a que lo abras)');
  Object.assign(live, { connected: false, phase: 'None', lobby: null, search: null, readyCheck: null, champSelect: null });
  broadcast();
});

lcu.on('event', (ev) => {
  handleEvent(ev).catch((e) => console.error('Error con evento', ev.uri, e.message)).finally(broadcast);
});

async function handleEvent({ uri, eventType, data }) {
  const gone = eventType === 'Delete';
  switch (uri) {
    case '/lol-gameflow/v1/gameflow-phase': {
      const prevPhase = live.phase;
      live.phase = data || 'None';
      if (live.phase !== prevPhase) resetAuto();
      if (live.phase !== 'ChampSelect') { live.champSelect = null; lastAuto = null; }
      if (live.phase !== 'Matchmaking' && live.phase !== 'ReadyCheck') live.search = null;
      if (['Lobby', 'None', 'EndOfGame'].includes(live.phase)) live.summoner = await C.summary(lcu).catch(() => live.summoner);
      if (live.phase === 'InProgress') {
        liveGame.start();
        // El modo de la partida (por si se abrió la app a media partida).
        lcu.get('/lol-gameflow/v1/session').then((g) => {
          const q = g && g.gameData && g.gameData.queue && g.gameData.queue.id;
          if (q) live.mode = C.modeOfQueue(q);
        }).catch(() => {});
      } else {
        liveGame.stop();
      }
      if (live.phase === 'EndOfGame') analysisCache.list = null;
      break;
    }
    case '/lol-matchmaking/v1/ready-check':
      onReadyCheck(gone ? null : data);
      break;
    case '/lol-matchmaking/v1/search':
      live.search = gone ? null : mapSearch(data);
      break;
    case '/lol-champ-select/v1/session':
      live.champSelect = gone ? null : C.simplifySession(data);
      if (live.champSelect) live.mode = live.champSelect.mode;
      csAt = Date.now();
      if (live.champSelect) rememberDraft(live.champSelect);
      onChampSelect().catch(() => {});
      autoTick().catch(() => {});
      break;
    case '/lol-lobby/v2/lobby':
      live.lobby = gone ? null : C.mapLobby(data);
      if (live.lobby && live.lobby.first && live.lobby.first !== 'fill') lobbyRole = live.lobby.first;
      break;
    default:
  }
}

// ---------- Aceptar partida ----------

let readyKey = null;
function onReadyCheck(rc) {
  const active = !!(rc && rc.state === 'InProgress');
  live.readyCheck = active ? { response: rc.playerResponse, timer: rc.timer, at: Date.now() } : null;
  if (!active) { readyKey = null; return; }
  if (readyKey) return; // esta partida ya se procesó
  const key = readyKey = Date.now();
  console.log('⚔ ¡Partida encontrada!');
  pushPhone('¡Partida encontrada!', config.autoAccept ? 'Se aceptará sola en unos segundos.' : 'Abre la app para aceptarla.');
  if (config.autoAccept && rc.playerResponse === 'None') {
    setTimeout(() => {
      if (readyKey === key && live.readyCheck && live.readyCheck.response === 'None') {
        C.accept(lcu).then(() => notice('Partida aceptada automáticamente')).catch(() => {});
      }
    }, Math.max(0, Number(config.acceptDelay) || 0) * 1000);
  }
}

// ---------- Runas automáticas al fijar campeón ----------

let lastAuto = null;
async function onChampSelect() {
  const cs = live.champSelect;
  if (!cs) return;
  const me = cs.team.find((p) => p.isMe);
  // En ARAM no hay turno de elección: tu campeón cambia con la banca o al volver a tirar.
  const champ = cs.pick && cs.pick.completed ? cs.pick.championId : (cs.mode !== 'sr' && me && me.championId) || 0;
  if (!champ) return;
  const role = cs.mode === 'sr' ? me && me.position : cs.mode;
  const key = `${champ}:${role}`;
  if (lastAuto === key) return;
  lastAuto = key;
  if (config.autoRunes) {
    try {
      const custom = cs.mode === 'sr' && defaultPage(champ);
      const r = custom ? await C.applyRunes(lcu, custom) : await applyBuildRunes(champ, role, undefined, undefined, cs.mode);
      notice(`Runas listas: ${r.name}`);
    } catch (e) {
      notice(e.code === 'NO_SLOT'
        ? 'No hay espacio para otra página de runas: abre tu campeón en la app y elige cuál reemplazar'
        : `No se pudieron poner las runas: ${e.message}`, true);
    }
  }
  // Hechizos: los que guardaste para ese campeón siempre; si no, los recomendados (si está activado).
  const saved = cs.mode === 'sr' && config.customSpells[champ];
  if (saved || config.autoSpells) {
    try {
      let pair = saved;
      if (!pair) {
        const b = await ugg.build(champ, role, config.rank, cs.mode);
        if (b.spells && b.spells.length === 2) pair = orderSpells(b.spells[0], b.spells[1]);
      }
      if (pair) await C.setSpells(lcu, pair[0], pair[1]);
    } catch { /* los hechizos son opcionales */ }
  }
}

/** Página de runas propia que se usa al fijar ese campeón. */
function defaultPage(champ) {
  const list = config.customRunes[champ];
  if (!Array.isArray(list) || !list.length) return null;
  return list.find((p) => p.default) || list[0];
}

/** Pone Destello en la tecla que prefiera el usuario (D o F). */
function orderSpells(a, b) {
  const FLASH = 4;
  if (config.flashKey === 'D' && b === FLASH) return [b, a];
  if (config.flashKey === 'F' && a === FLASH) return [b, a];
  return [a, b];
}

async function applyBuildRunes(championId, role, replacePageId, rank, mode) {
  const [b, champs] = await Promise.all([ugg.build(championId, role, rank || config.rank, mode), dd.champions()]);
  if (!b.runes.valid) throw C.fail('u.gg no tiene una página de runas completa para este campeón');
  const champ = champs.find((c) => c.id === Number(championId));
  return C.applyRunes(lcu, {
    name: `${champ ? champ.name : championId} ${ugg.ROLE_LABEL[b.role]}`,
    primaryStyleId: b.runes.primary,
    subStyleId: b.runes.sub,
    selectedPerkIds: [...b.runes.primaryPerks, ...b.runes.subPerks, ...b.runes.shards],
  }, replacePageId);
}

// ---------- Pick y ban automáticos ----------
// Al empezar tu turno muestra el mejor campeón para el draft (de tu pool o de los que tienes)
// y lo fija cuando quedan "lockAt" segundos. Si mientras tanto eliges otro desde la app o el
// cliente, se respeta tu elección.

let csAt = 0;
let lobbyRole = null;
let lastDraft = null;
const auto = { hovered: 0, key: '', choice: 0, busy: false, lockedAction: 0, banHovered: 0, lastErr: '' };
function resetAuto() { Object.assign(auto, { hovered: 0, key: '', choice: 0, busy: false, lockedAction: 0, banHovered: 0, lastErr: '' }); }

function rememberDraft(cs) {
  const me = cs.team.find((p) => p.isMe) || {};
  const myChamp = (cs.pick && cs.pick.championId) || me.championId || me.intent;
  if (!myChamp) return;
  lastDraft = {
    mode: cs.mode || 'sr',
    me: { championId: myChamp, role: me.position || lobbyRole || null, puuid: me.puuid, name: me.name },
    allies: cs.team.filter((p) => !p.isMe && p.championId).map((p) => ({ championId: p.championId, role: p.position, puuid: p.puuid, name: p.name })),
    enemies: cs.enemies.filter((p) => p.championId).map((p) => ({ championId: p.championId, role: p.position })),
  };
}

const csLeft = () => {
  const t = live.champSelect && live.champSelect.timer;
  return t ? (t.left - (Date.now() - csAt)) / 1000 : 99;
};

async function bestPick(cs) {
  const me = cs.team.find((p) => p.isMe) || {};
  const role = me.position || lobbyRole || 'mid';
  const owned = await ownedChampions().catch(() => []);
  const usePool = config.pickMode === 'pool' && (config.pool[role] || []).length;
  const r = await recommend({
    role, rank: config.rank,
    allies: cs.team.filter((p) => !p.isMe).map((p) => ({ championId: p.championId || p.intent, role: p.position })),
    enemies: cs.enemies.map((p) => ({ championId: p.championId, role: p.position })),
    bans: [...cs.bans.map((b) => b.championId), ...(cs.taken || [])],
    owned, onlyOwned: owned.length > 0,
    pool: usePool ? config.pool[role] : null,
  });
  const choice = r.good.find((x) => !(cs.taken || []).includes(x.id));
  return choice ? choice.id : 0;
}

async function autoTick() {
  const cs = live.champSelect;
  if (!cs || auto.busy || !lcu.connected || cs.mode !== 'sr') return;
  auto.busy = true;
  try {
    // ---- Baneo ----
    if (config.autoBan && cs.ban && cs.ban.inProgress) {
      const blocked = new Set([...cs.bans.map((b) => b.championId), ...(cs.taken || [])]);
      let target = config.banList.find((id) => !blocked.has(id));
      if (!target && !config.banList.length) target = await topThreat(cs, blocked);
      if (target && cs.ban.championId !== target && (!cs.ban.championId || cs.ban.championId === auto.banHovered)) {
        await C.hover(lcu, target, 'ban');
        auto.banHovered = target;
      }
      // El baneo se confirma en cuanto queda elegido (no hace falta esperar).
      const chosen = cs.ban.championId || target;
      if (chosen && auto.lockedAction !== cs.ban.id && csLeft() <= Math.max(config.lockAt, 20)) {
        auto.lockedAction = cs.ban.id;
        await C.lock(lcu, chosen, 'ban');
        notice(`Baneo automático: ${await champLabel(chosen)}`);
      }
    }

    // ---- Elección ----
    if (config.autoPick && cs.pick && !cs.pick.completed) {
      const key = JSON.stringify([cs.team.map((p) => p.championId || p.intent), cs.enemies.map((p) => p.championId), cs.bans.length, cs.taken]);
      if (key !== auto.key) {
        auto.key = key;
        auto.choice = await bestPick(cs).catch(() => 0);
      }
      const current = cs.pick.championId;
      const userChose = current && current !== auto.hovered;
      // Mostrar (antes y durante tu turno) mientras no hayas elegido otro tú.
      if (auto.choice && !userChose && current !== auto.choice) {
        await C.hover(lcu, auto.choice, 'pick').catch(() => {});
        auto.hovered = auto.choice;
      }
      if (cs.pick.inProgress && auto.lockedAction !== cs.pick.id && csLeft() <= config.lockAt) {
        const champ = current || auto.choice;
        if (champ) {
          auto.lockedAction = cs.pick.id;
          await C.lock(lcu, champ, 'pick');
          notice(`Fijado automáticamente: ${await champLabel(champ)}`);
        }
      }
    }
  } catch (e) {
    if (auto.lastErr !== e.message) { auto.lastErr = e.message; notice(`Selección automática: ${e.message}`, true); }
  } finally {
    auto.busy = false;
  }
}

/** Sin lista de baneos: el campeón con más winrate de tu línea (que no sea de tu pool). */
async function topThreat(cs, blocked) {
  const me = cs.team.find((p) => p.isMe) || {};
  const role = me.position || lobbyRole || 'mid';
  const rk = await ugg.ranking(config.rank);
  const tier = rk[role] || {};
  const total = Object.values(tier).reduce((s, [, g]) => s + g, 0) || 1;
  const mine = new Set(config.pool[role] || []);
  const list = Object.entries(tier)
    .map(([id, [w, g]]) => ({ id: Number(id), wr: (w + 250) / (g + 500), pr: (2 * g) / total }))
    .filter((x) => x.pr >= 0.02 && !blocked.has(x.id) && !mine.has(x.id))
    .sort((a, b) => b.wr - a.wr);
  return list[0] ? list[0].id : 0;
}

async function champLabel(id) {
  const c = (await dd.champions().catch(() => [])).find((x) => x.id === Number(id));
  return c ? c.name : `#${id}`;
}

setInterval(() => { if (live.champSelect && (config.autoPick || config.autoBan)) autoTick().catch(() => {}); }, 1000).unref();

// ---------- Partida en vivo (Live Client Data API) ----------

const liveGame = new LiveGame({
  source: MOCK ? () => lcu.liveClient() : undefined,
  buildFor: (championId) => {
    const mode = live.mode || 'sr';
    const role = mode === 'sr' ? (lastDraft && lastDraft.me.championId === championId && lastDraft.me.role) || lobbyRole : mode;
    return ugg.build(championId, role, config.rank, mode);
  },
});
liveGame.on('update', (state) => { live.ingame = state; broadcast(); });

// ---------- Notificación push (opcional, con ntfy.sh) ----------

async function pushPhone(title, message) {
  if (!config.ntfyTopic) return false;
  try {
    const r = await fetch('https://ntfy.sh/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: config.ntfyTopic, title, message, priority: 5, tags: ['crossed_swords'],
        click: `${lanUrls()[0] || `http://localhost:${PORT}`}/#home`,
      }),
    });
    return r.ok;
  } catch { return false; }
}

// ---------- Campeones que tienes ----------

let ownedCache = { at: 0, ids: [] };
async function ownedChampions() {
  if (!lcu.connected) return [];
  if (Date.now() - ownedCache.at < 5 * 60 * 1000 && ownedCache.ids.length) return ownedCache.ids;
  const s = live.summoner || await C.summary(lcu).catch(() => null);
  if (!s) return [];
  const list = await lcu.get(`/lol-champions/v1/inventories/${s.summonerId}/champions-minimal`).catch(() => null);
  const ids = (list || []).filter((c) => c.id > 0 && ((c.ownership && c.ownership.owned) || c.freeToPlay)).map((c) => c.id);
  ownedCache = { at: Date.now(), ids };
  return ids;
}

// ---------- HTTP ----------

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));
app.use(staticFiles);

function eqSecret(t, secret) {
  const a = Buffer.from(String(t || ''));
  const b = Buffer.from(String(secret || ''));
  return b.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Token de la red local o de alguno de los celulares vinculados por código. */
function sameToken(t) {
  if (eqSecret(t, config.token)) return true;
  return config.devices.some((d) => eqSecret(t, d.token));
}

// ---------- Página local de la PC (código de vinculación) ----------
// Solo responde a la propia PC: ni la red local ni el túnel del servidor de enlace
// (que solo reenvía /api/...) pueden llegar aquí.
function localOnly(req, res, next) {
  const ip = req.socket.remoteAddress || '';
  const host = String(req.headers.host || '').replace(/:\d+$/, '');
  const loopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  if (loopback && (host === 'localhost' || host === '127.0.0.1')) return next();
  res.status(403).json({ error: 'Solo disponible en la PC' });
}

app.get('/local/status', localOnly, (req, res) => {
  res.json({
    lol: { connected: live.connected, phase: live.phase, summoner: live.summoner && `${live.summoner.name}#${live.summoner.tag}` },
    relay: relay ? relay.status() : { url: '', connected: false, error: 'Vinculación por internet desactivada', code: null },
    lan: lanUrls().map((u) => `${u}/#t=${config.token}`),
    devices: config.devices.map((d, i) => ({ i, name: d.name, created: d.created })),
    pc: os.hostname(),
    mock: MOCK,
  });
});

app.post('/local/code', localOnly, (req, res) => {
  if (relay) relay.requestCode();
  res.json({ ok: true });
});

app.delete('/local/devices/:i', localOnly, (req, res) => {
  const i = Number(req.params.i);
  const dev = config.devices[i];
  if (!dev) return res.status(404).json({ error: 'No existe' });
  config.devices.splice(i, 1);
  saveConfig(config);
  for (const ws of wss.clients) if (ws.token === dev.token) ws.close(4003, 'Desvinculado desde la PC');
  res.json({ ok: true });
});

function pairDevice(name) {
  const dev = {
    name: String(name || 'Celular').replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40) || 'Celular',
    token: crypto.randomBytes(24).toString('base64url'),
    created: Date.now(),
  };
  config.devices.push(dev);
  if (config.devices.length > 10) config.devices.shift();
  saveConfig(config);
  console.log(`📱 Celular vinculado: ${dev.name}`);
  return { token: dev.token, pc: os.hostname() };
}

// La app de Android carga su interfaz desde el propio celular (http://localhost),
// así que necesita CORS. Todo sigue protegido por el código de acceso.
app.use('/api', (req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'X-Token, Content-Type');
  res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use('/api', (req, res, next) => {
  if (sameToken(req.get('x-token'))) return next();
  res.status(401).json({ error: 'Código de acceso inválido. Abre otra vez el enlace que muestra la PC.', code: 'AUTH' });
});

const h = (fn) => (req, res) => {
  Promise.resolve().then(() => fn(req, res))
    .then((d) => res.json(d === undefined ? { ok: true } : d))
    .catch((e) => {
      if (!e.status) console.error(e);
      res.status(e.status || 500).json({ error: e.message, code: e.code, pages: e.pages });
    });
};
const needClient = () => { if (!lcu.connected) throw C.fail('El cliente de LoL no está abierto en la PC', 503); };
const champId = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw C.fail('Campeón inválido');
  return n;
};

app.get('/api/meta', h(async () => {
  const [version, champions, runes, spells, items, patch, roles] = await Promise.all([
    dd.version(), dd.champions(), dd.runes(), dd.spells(), dd.items(),
    ugg.patch().catch(() => null), ugg.championRoles(config.rank).catch(() => ({})),
  ]);
  return {
    version,
    patch: patch && patch.replace('_', '.'),
    champions: champions.map((c) => ({ ...c, roles: roles[c.id] || [] })),
    runes, spells,
    items: Object.fromEntries(Object.entries(items).map(([id, it]) => [id, { name: it.name, img: it.img }])),
    shardRows: ugg.SHARD_ROWS,
    shardNames: ugg.STAT_SHARDS,
    ranks: Object.entries(ugg.RANKS).map(([id, r]) => ({ id, label: r.label })),
    roleLabels: ugg.ROLE_LABEL,
    settings: publicSettings(),
    mock: MOCK,
  };
}));

app.get('/api/live', h(async () => live));

app.get('/api/settings', h(async () => publicSettings()));
app.put('/api/settings', h(async (req) => {
  for (const [k, type] of Object.entries(SETTING_TYPES)) {
    if (!(k in req.body)) continue;
    const v = req.body[k];
    if (typeof v !== type) throw C.fail(`Valor inválido para ${k}`);
    if (k === 'rank' && !ugg.RANKS[v]) throw C.fail('Rango inválido');
    if (k === 'acceptDelay' && (v < 0 || v > 8)) throw C.fail('El retraso debe estar entre 0 y 8 segundos');
    if (k === 'ntfyTopic' && v && !/^[\w-]{6,64}$/.test(v)) throw C.fail('El tema de ntfy solo admite letras, números, - y _ (6 a 64)');
    if (k === 'pickMode' && !['best', 'pool'].includes(v)) throw C.fail('Modo inválido');
    if (k === 'flashKey' && !['', 'D', 'F'].includes(v)) throw C.fail('Elige D, F o sin preferencia');
    if (k === 'lockAt' && (v < 3 || v > 25)) throw C.fail('Debe estar entre 3 y 25 segundos');
    if (k === 'banList') { config.banList = champList(v, 10) || []; continue; }
    if (k === 'pool') {
      if (!v || Array.isArray(v)) throw C.fail('Pool inválida');
      for (const role of ugg.ROLES) config.pool[role] = champList(v[role], 15) || config.pool[role] || [];
      continue;
    }
    config[k] = v;
  }
  saveConfig(config);
  return publicSettings();
}));

app.post('/api/accept', h(async () => { needClient(); await C.accept(lcu); }));
app.post('/api/decline', h(async () => { needClient(); await C.decline(lcu); }));
app.post('/api/queue/start', h(async () => { needClient(); await C.startQueue(lcu); }));
app.post('/api/queue/stop', h(async () => { needClient(); await C.stopQueue(lcu); }));
app.put('/api/lobby/roles', h(async (req) => {
  needClient();
  await C.setRoles(lcu, req.body.first, req.body.second);
  live.lobby = await C.lobby(lcu).catch(() => live.lobby);
  broadcast();
  return live.lobby;
}));

app.post('/api/champselect/hover', h(async (req) => {
  needClient(); await C.hover(lcu, champId(req.body.championId), req.body.type === 'ban' ? 'ban' : 'pick');
}));
app.post('/api/champselect/lock', h(async (req) => {
  needClient();
  await C.lock(lcu, req.body.championId ? champId(req.body.championId) : 0, req.body.type === 'ban' ? 'ban' : 'pick');
}));
app.post('/api/champselect/spells', h(async (req) => {
  needClient();
  if (!live.champSelect) throw C.fail('Los hechizos se cambian durante la selección de campeones', 409);
  let pair = [Number(req.body.spell1Id), Number(req.body.spell2Id)];
  if (req.body.preferFlashKey) pair = orderSpells(pair[0], pair[1]);
  await C.setSpells(lcu, pair[0], pair[1]);
  return { spell1Id: pair[0], spell2Id: pair[1] };
}));
app.post('/api/champselect/swap', h(async (req) => {
  needClient(); await C.swap(lcu, req.body.kind, req.body.id, req.body.op);
}));

app.get('/api/owned', h(async () => ownedChampions()));

app.get('/api/build/:id', h(async (req) => ugg.build(champId(req.params.id), req.query.role, req.query.rank || config.rank, ugg.modeOf(req.query.mode))));
app.get('/api/counters/:id', h(async (req) => ugg.counters(champId(req.params.id), req.query.role, req.query.rank || config.rank)));
app.get('/api/matchup/:id/:vs', h(async (req) => {
  const id = champId(req.params.id);
  const vs = champId(req.params.vs);
  const rank = req.query.rank || config.rank;
  const mu = await ugg.matchups(id, rank);
  const roles = req.query.role && mu[req.query.role] ? [req.query.role] : Object.keys(mu);
  let best = null;
  for (const role of roles) {
    const e = (mu[role] || []).find((x) => x[0] === vs);
    if (e && (!best || e[2] > best.games)) best = { role, winrate: e[1] / e[2], games: e[2] };
  }
  return best || { role: req.query.role || null, winrate: null, games: 0 };
}));

app.get('/api/runes/pages', h(async () => { needClient(); return C.runePages(lcu); }));
app.post('/api/runes/apply', h(async (req) => {
  needClient();
  const r = req.body.page
    ? await C.applyRunes(lcu, C.validatePage(req.body.page, await dd.runes(), ugg.SHARD_ROWS), req.body.replacePageId)
    : await applyBuildRunes(champId(req.body.championId), req.body.role, req.body.replacePageId, req.body.rank, ugg.modeOf(req.body.mode));
  if (live.champSelect && live.champSelect.pick) lastAuto = `${live.champSelect.pick.championId}:${(live.champSelect.team.find((p) => p.isMe) || {}).position}`;
  return r;
}));

// Páginas de runas propias por campeón (se usan en vez de las de u.gg al fijar).
// Cada campeón puede tener hasta 6 páginas (p. ej. "contra AD", "contra AP"); una es la predeterminada.
app.get('/api/runes/custom', h(async () => config.customRunes));
app.put('/api/runes/custom/:id', h(async (req) => {
  const id = champId(req.params.id);
  const page = C.validatePage(req.body, await dd.runes(), ugg.SHARD_ROWS);
  const list = config.customRunes[id] || [];
  const pageId = /^[a-f0-9]{8}$/.test(String(req.body.pageId || '')) ? req.body.pageId : null;
  const old = pageId && list.find((p) => p.id === pageId);
  if (old) Object.assign(old, page);
  else {
    if (list.length >= 6) throw C.fail('Máximo 6 páginas por campeón: borra una para crear otra');
    list.push({ ...page, id: crypto.randomBytes(4).toString('hex'), default: !list.length });
  }
  if (req.body.makeDefault) list.forEach((p) => { p.default = p === (old || list[list.length - 1]); });
  config.customRunes[id] = list;
  saveConfig(config);
  return list;
}));
app.post('/api/runes/custom/:id/:pageId/default', h(async (req) => {
  const list = config.customRunes[champId(req.params.id)] || [];
  if (!list.some((p) => p.id === req.params.pageId)) throw C.fail('Esa página ya no existe', 404);
  list.forEach((p) => { p.default = p.id === req.params.pageId; });
  saveConfig(config);
  return list;
}));
app.delete('/api/runes/custom/:id/:pageId', h(async (req) => {
  const id = champId(req.params.id);
  const list = (config.customRunes[id] || []).filter((p) => p.id !== req.params.pageId);
  if (list.length && !list.some((p) => p.default)) list[0].default = true;
  if (list.length) config.customRunes[id] = list; else delete config.customRunes[id];
  saveConfig(config);
  return list;
}));

// Páginas que ya tienes en el cliente, para copiarlas a un campeón.
app.get('/api/runes/client', h(async () => {
  needClient();
  const pages = await lcu.get('/lol-perks/v1/pages');
  return (pages || []).filter((p) => p.isValid !== false && Array.isArray(p.selectedPerkIds) && p.selectedPerkIds.length === 9)
    .map((p) => ({ id: p.id, name: p.name, primaryStyleId: p.primaryStyleId, subStyleId: p.subStyleId, selectedPerkIds: p.selectedPerkIds, current: !!p.current }));
}));

// Hechizos guardados por campeón.
app.get('/api/spells/custom', h(async () => config.customSpells));
app.put('/api/spells/custom/:id', h(async (req) => {
  const id = champId(req.params.id);
  const spells = await dd.spells();
  const a = Number(req.body.spell1Id);
  const b = Number(req.body.spell2Id);
  if (!spells[a] || !spells[b] || a === b) throw C.fail('Elige dos hechizos distintos');
  config.customSpells[id] = [a, b];
  saveConfig(config);
  return config.customSpells[id];
}));
app.delete('/api/spells/custom/:id', h(async (req) => {
  delete config.customSpells[champId(req.params.id)];
  saveConfig(config);
}));

// Rango y winrate de los jugadores de la selección de campeones.
app.get('/api/players', h(async () => {
  needClient();
  const cs = live.champSelect;
  if (!cs) return { team: [], enemies: [] };
  const rk = await ugg.ranking(config.rank);
  const aram = cs.mode === 'aram' ? await ugg.aramRanking().catch(() => ({})) : null;
  const wr = (id, pos) => {
    if (cs.mode === 'sr') return game.champWinrate(rk, id, pos);
    const e = aram && aram[id];
    return e ? { role: cs.mode, winrate: e[0] / e[1], games: e[1] } : null;
  };
  // Racha, maestría y premades de tu equipo (los rivales están ocultos hasta la partida).
  const sc = await scoutAll(lcu, cs.team.map((p) => ({ key: String(p.cellId), puuid: p.puuid, championId: p.championId || p.intent, team: 1 })))
    .catch(() => ({ players: {}, premades: [] }));
  const team = await Promise.all(cs.team.map(async (p) => ({
    cellId: p.cellId,
    rank: p.puuid ? await game.playerRank(lcu, p.puuid) : null,
    champ: wr(p.championId || p.intent, p.position),
    scout: sc.players[String(p.cellId)] || null,
  })));
  const enemies = cs.enemies.map((p) => ({ cellId: p.cellId, champ: wr(p.championId, p.position) }));
  return { team, enemies, premades: sc.premades.map((g) => ({ ...g, keys: g.keys.map(Number) })) };
}));

// Plan para la partida: rangos, winrates, consejos y build contra el equipo rival.
app.get('/api/game', h(async (req) => {
  needClient();
  const rank = ugg.RANKS[req.query.rank] ? req.query.rank : 'master_plus';
  let teams = null;
  if (['GameStart', 'InProgress', 'Reconnect'].includes(live.phase)) {
    const [session, me] = await Promise.all([
      lcu.get('/lol-gameflow/v1/session'), lcu.get('/lol-summoner/v1/current-summoner'),
    ]);
    teams = game.teamsFromGameflow(session, me && me.puuid);
    const q = session && session.gameData && session.gameData.queue && session.gameData.queue.id;
    if (teams && q) { teams.mode = C.modeOfQueue(q); live.mode = teams.mode; }
    if (teams && lastDraft && !teams.me.role) teams.me.role = lastDraft.me.role;
  }
  if (!teams && live.champSelect) rememberDraft(live.champSelect);
  if (!teams) teams = lastDraft;
  if (!teams) throw C.fail('Todavía no hay partida: aparece cuando eliges campeón', 409);
  const mode = (teams.mode || live.mode || 'sr');
  if (!teams.me.role) teams.me.role = mode === 'sr' ? lobbyRole || 'mid' : mode;
  if (mode !== 'sr') teams.me.role = mode;
  return game.gamePlan(lcu, teams, rank, mode);
}));

// ---- ARAM: banca y volver a tirar ----
app.post('/api/champselect/bench', h(async (req) => { needClient(); await C.benchSwap(lcu, champId(req.body.championId)); }));
app.post('/api/champselect/reroll', h(async () => { needClient(); await C.reroll(lcu); }));

/** ARAM: cuál conviene más entre tu campeón actual y los de la banca. */
app.get('/api/aram', h(async () => {
  needClient();
  const cs = live.champSelect;
  if (!cs) throw C.fail('No estás en selección de campeones', 409);
  const [rk, champs, rerolls] = await Promise.all([ugg.aramRanking(), dd.champions(), C.rerollsLeft(lcu)]);
  const byId = Object.fromEntries(champs.map((c) => [c.id, c]));
  const me = cs.team.find((p) => p.isMe) || {};
  const allies = cs.team.filter((p) => !p.isMe && p.championId).map((p) => byId[p.championId]).filter(Boolean);
  const { damageType, isFrontline } = require('./recommend');
  const ad = allies.filter((c) => damageType(c) === 'AD').length;
  const ap = allies.filter((c) => damageType(c) === 'AP').length;
  const front = allies.filter(isFrontline).length;
  const all = Object.values(rk);
  const avg = all.reduce((s, [w]) => s + w, 0) / Math.max(1, all.reduce((s, [, g]) => s + g, 0));
  const score = (id) => {
    const [w, g] = rk[id] || [0, 0];
    const wr = (w + 400 * avg) / (g + 400);
    const c = byId[id];
    const reasons = [{ good: wr >= avg, text: g ? `${(100 * w / g).toFixed(1)}% de victorias en ARAM (${g.toLocaleString('es')} partidas)` : 'Sin datos en ARAM' }];
    let bonus = 0;
    if (c && allies.length >= 2) {
      if (ap === 0 && damageType(c) === 'AP') { bonus += 1; reasons.push({ good: true, text: 'Tu equipo no tiene daño mágico' }); }
      if (ad === 0 && damageType(c) === 'AD') { bonus += 1; reasons.push({ good: true, text: 'Tu equipo no tiene daño físico' }); }
      if (front === 0 && isFrontline(c)) { bonus += 1; reasons.push({ good: true, text: 'Aporta línea frontal' }); }
    }
    return { id, score: (wr - avg) * 100 + bonus, winrate: g ? w / g : null, games: g, reasons };
  };
  const list = [];
  if (me.championId) list.push({ ...score(me.championId), current: true });
  for (const id of cs.bench || []) list.push({ ...score(id), bench: true });
  list.sort((a, b) => b.score - a.score);
  return { list, rerolls, best: list[0] ? list[0].id : null };
}));

app.post('/api/recommend', h(async (req) => {
  const body = req.body || {};
  let draft;
  if (body.fromChampSelect) {
    const cs = live.champSelect;
    if (!cs) throw C.fail('No estás en selección de campeones', 409);
    const me = cs.team.find((p) => p.isMe) || {};
    draft = {
      role: body.role || me.position,
      allies: cs.team.filter((p) => !p.isMe).map((p) => ({ championId: p.championId || p.intent, role: p.position })),
      enemies: cs.enemies.map((p) => ({ championId: p.championId, role: p.position })),
      bans: cs.bans.map((b) => b.championId),
    };
  } else {
    const list = (arr) => (Array.isArray(arr) ? arr : []).slice(0, 5)
      .map((x) => ({ championId: Number(x.championId) || 0, role: ugg.ROLES.includes(x.role) ? x.role : undefined }));
    draft = { role: body.role, allies: list(body.allies), enemies: list(body.enemies), bans: [] };
  }
  draft.rank = ugg.RANKS[body.rank] ? body.rank : config.rank;
  const onlyOwned = body.onlyOwned !== undefined ? !!body.onlyOwned : config.onlyOwned;
  if (onlyOwned) { draft.owned = await ownedChampions().catch(() => []); draft.onlyOwned = true; }
  return recommend(draft);
}));

app.get('/api/matches', h(async (req) => { needClient(); return C.matches(lcu, req.query.count); }));
app.get('/api/matches/:id', h(async (req) => { needClient(); return C.matchDetail(lcu, req.params.id); }));

const analysisCache = { games: new Map(), list: null, at: 0 };
async function analyzed(gameId) {
  const hit = analysisCache.games.get(String(gameId));
  if (hit) return hit;
  const a = analysis.analyzeGame(await C.matchDetail(lcu, gameId));
  analysisCache.games.set(String(gameId), a);
  return a;
}
app.get('/api/analysis/game/:id', h(async (req) => { needClient(); return analyzed(Number(req.params.id)); }));
app.get('/api/analysis', h(async () => {
  needClient();
  if (analysisCache.list && Date.now() - analysisCache.at < 5 * 60 * 1000) return analysisCache.list;
  const list = await C.matches(lcu, 20);
  const games = [];
  for (const g of list) {
    // De a una para no saturar el cliente.
    const a = await analyzed(g.gameId).catch(() => null);
    if (a) games.push(a);
  }
  const out = { summary: analysis.summarize(games), games: games.map((a) => ({ gameId: a.gameId, championId: a.championId, win: a.win, remake: a.remake, score: a.score, role: a.role, created: a.created })) };
  analysisCache.list = out;
  analysisCache.at = Date.now();
  return out;
}));

app.post('/api/notify/test', h(async () => {
  if (!config.ntfyTopic) throw C.fail('Primero escribe un tema de ntfy en Ajustes');
  if (!(await pushPhone('Prueba de LoL Mobile', 'Si ves esto, las notificaciones funcionan.'))) throw C.fail('ntfy no respondió', 502);
}));

// ---------- WebSocket para el celular ----------

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/ws' || !sameToken(url.searchParams.get('t'))) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.token = url.searchParams.get('t');
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.send(JSON.stringify({ type: 'live', live }));
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

let pending = null;
function broadcast() {
  if (pending) return;
  pending = setTimeout(() => {
    pending = null;
    live.autoAccept = !!config.autoAccept;
    const msg = JSON.stringify({ type: 'live', live });
    for (const ws of wss.clients) if (ws.readyState === 1) ws.send(msg);
  }, 80);
}

// ---------- Arranque ----------

function lanUrls() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/virtual|vmware|vbox|vethernet|wsl|hyper-v|docker|zerotier|tailscale/i.test(name)) continue;
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${PORT}`);
    }
  }
  return out.sort((a, b) => Number(/\/\/192\.168\./.test(b)) - Number(/\/\/192\.168\./.test(a)));
}

// ---------- Servidor de enlace (vincular por código desde cualquier red) ----------

let relay = null;
async function startRelay() {
  const url = await resolveRelayUrl();
  if (!url) {
    console.log('  Vinculación por internet no disponible todavía (solo red local). Se reintenta cada 5 min.');
    setTimeout(() => startRelay().catch(() => {}), 5 * 60 * 1000).unref();
    return;
  }
  console.log(`  Vinculación por internet: ${url}`);
  relay = new RelayClient({ url, id: config.agentId, secret: config.agentSecret, port: PORT, onPair: pairDevice });
  let lastCode = null;
  relay.on('status', () => {
    const st = relay.status();
    if (st.code && st.code.code !== lastCode) {
      lastCode = st.code.code;
      console.log(`  🔗 Código para vincular el celular: ${st.code.code.slice(0, 3)} ${st.code.code.slice(3)}  (vence en 10 min)`);
    }
  });
  relay.start();
  // Mientras el programa esté abierto, mantiene despierto el servidor de enlace gratuito.
  const ping = () => fetch(`${url.replace(/\/+$/, '')}/health`, { signal: AbortSignal.timeout(60000) }).catch(() => {});
  ping();
  setInterval(ping, 9 * 60 * 1000).unref();
}

function openBrowser(url) {
  if (process.platform !== 'win32') return;
  require('child_process').exec(`start "" "${url}"`, { windowsHide: true }, () => {});
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n  LoL Mobile ya está abierto en esta PC (puerto ${PORT} ocupado).`);
    if (!NO_OPEN) openBrowser(`http://localhost:${PORT}/pc.html`);
    setTimeout(() => process.exit(1), 1500);
  } else {
    throw e;
  }
});

server.listen(PORT, '0.0.0.0', () => {
  const urls = lanUrls();
  const link = (base) => `${base}/#t=${config.token}`;
  console.log('\n  LoL Mobile para PC' + (MOCK ? '  (MODO SIMULADO: no usa tu cliente real)' : ''));
  console.log('  ─────────────────────────────────────────────');
  console.log(`  Panel en esta PC: http://localhost:${PORT}/pc.html`);
  if (urls[0]) {
    console.log(`  En el celular, misma red WiFi: ${link(urls[0])}`);
    if (!isSea) {
      const appLink = `lolmobile://pair?s=${encodeURIComponent(urls[0])}&t=${config.token}`;
      console.log('\n  QR para la app (misma red WiFi):\n');
      qrcode.generate(appLink, { small: true });
    }
  }
  console.log('  No compartas el código ni el enlace: quien los tenga puede controlar tu cliente.\n');
  lcu.start();
  startRelay().catch((e) => console.error('  Error con el servidor de enlace:', e.message));
  if (!NO_OPEN) openBrowser(`http://localhost:${PORT}/pc.html`);
});
