'use strict';
/* LoL Mobile — app del celular. Sin dependencias: todo se pide al servidor de tu PC. */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x) => (x == null || Number.isNaN(x) ? '—' : (x * 100).toFixed(1) + '%');
const num = (n) => Number(n || 0).toLocaleString('es');
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

const ROLES = ['top', 'jungle', 'mid', 'adc', 'support'];
const ROLE_SHORT = { top: 'TOP', jungle: 'JG', mid: 'MID', adc: 'ADC', support: 'SUP', fill: 'FILL' };
const ROLE_LABEL = { top: 'Top', jungle: 'Jungla', mid: 'Medio', adc: 'ADC', support: 'Soporte', fill: 'Cualquiera', aram: 'ARAM', arena: 'Arena' };
const TIERS = {
  IRON: 'Hierro', BRONZE: 'Bronce', SILVER: 'Plata', GOLD: 'Oro', PLATINUM: 'Platino', EMERALD: 'Esmeralda',
  DIAMOND: 'Diamante', MASTER: 'Maestro', GRANDMASTER: 'Gran Maestro', CHALLENGER: 'Retador',
};
const PHASES = {
  None: 'Sin lobby', Lobby: 'En el lobby', Matchmaking: 'Buscando partida', ReadyCheck: 'Partida encontrada',
  ChampSelect: 'Selección de campeones', GameStart: 'Cargando partida', InProgress: 'En partida',
  WaitingForStats: 'Esperando estadísticas', PreEndOfGame: 'Fin de la partida', EndOfGame: 'Fin de la partida',
  Reconnect: 'Reconectar a la partida', CheckedIntoTournament: 'Clash',
};
const RC_SECONDS = 12;

// Dentro del APK (Capacitor) la interfaz vive en el celular y habla con la PC por la red.
const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
const plugin = (name) => (NATIVE && window.Capacitor.Plugins ? window.Capacitor.Plugins[name] || null : null);
let RELAY_URL = String(window.LOLM_RELAY_URL || '').replace(/\/+$/, '');

/** Busca la dirección del servidor de enlace en relay.json (con la última conocida como respaldo). */
async function discoverRelay() {
  if (RELAY_URL) return RELAY_URL;
  try { RELAY_URL = localStorage.getItem('lolm_relay') || ''; } catch { /* nada */ }
  if (!window.LOLM_DISCOVERY_URL) return RELAY_URL;
  try {
    const r = await fetch(window.LOLM_DISCOVERY_URL, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    const j = r.ok ? await r.json() : null;
    if (j && /^https?:\/\/[^\s]+$/i.test(j.url || '')) {
      RELAY_URL = j.url.replace(/\/+$/, '');
      try { localStorage.setItem('lolm_relay', RELAY_URL); } catch { /* nada */ }
    }
  } catch { /* sin internet: se usa la última conocida */ }
  return RELAY_URL;
}

const S = {
  server: '',
  token: null,
  meta: null,
  champ: {},
  perk: {},
  live: { connected: false },
  liveAt: 0,
  tab: 'home',
  ws: null,
  wsUp: false,
  draft: loadDraft(),
  rec: null, recKey: '', recBusy: false, recErr: null,
  champFilter: { q: '', role: '' },
  champView: null,
  mine: null,
  matches: null, matchesErr: null,
  picker: null,
  pendingRunes: null,
  lastNotice: 0,
  lastPhase: null,
  rcShown: false,
  audio: null,
  custom: {},
  runeEd: null,
  spellPick: null,
  game: null,
  gameRank: 'master_plus',
  players: null, playersKey: '',
  poolRole: 'mid',
  bg: null,
  ingameAt: 0,
  cds: {},
  analysis: null, analysisErr: null,
  aram: null, aramKey: '',
};

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function loadDraft() {
  try {
    const d = JSON.parse(localStorage.getItem('lolm_draft'));
    if (d && ROLES.includes(d.role)) return { role: d.role, allies: d.allies || {}, enemies: d.enemies || {} };
  } catch { /* sin borrador */ }
  return { role: 'mid', allies: {}, enemies: {} };
}
function saveDraft() {
  try { localStorage.setItem('lolm_draft', JSON.stringify(S.draft)); } catch { /* sin almacenamiento */ }
}

async function api(path, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout || 20000);
  let r;
  try {
    r = await fetch(S.server + '/api' + path, {
      method: opts.method || 'GET',
      headers: { 'X-Token': S.token || '', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: ctrl.signal,
    });
  } catch {
    throw Object.assign(new Error('No se pudo conectar con tu PC. ¿Está abierto LoL Mobile en la PC y tienes internet?'), { status: 0, code: 'NET' });
  } finally {
    clearTimeout(timer);
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401) showAuth();
    throw Object.assign(new Error(data.error || `Error ${r.status}`), { code: data.code, pages: data.pages, status: r.status });
  }
  return data;
}

async function run(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
    return r;
  } catch (e) {
    toast(e.message, true);
    return null;
  }
}

function toast(text, error = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' err' : '');
  el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), error ? 5000 : 3200);
}

const champName = (id) => (S.champ[id] ? S.champ[id].name : id ? `#${id}` : '');
const champImg = (id) => (S.champ[id] ? S.champ[id].img : '');
const itemImg = (id) => (S.meta.items[id] ? S.meta.items[id].img : `https://ddragon.leagueoflegends.com/cdn/${S.meta.version}/img/item/${id}.png`);
const profileIcon = (id) => `https://ddragon.leagueoflegends.com/cdn/${S.meta.version}/img/profileicon/${id}.png`;

function champIco(id, cls = '') {
  if (!id || !S.champ[id]) return `<div class="ph">?</div>`;
  return `<img class="ico ${cls}" src="${esc(champImg(id))}" alt="${esc(champName(id))}" loading="lazy">`;
}

function mmss(sec) {
  sec = Math.max(0, Math.round(sec));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 60) return `hace ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `hace ${h} h`;
  return `hace ${Math.round(h / 24)} d`;
}

function rankText(q) {
  if (!q) return 'Sin clasificar';
  const apex = ['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(q.tier);
  const wr = q.wins + q.losses ? Math.round((100 * q.wins) / (q.wins + q.losses)) : 0;
  return `${TIERS[q.tier] || q.tier}${apex ? '' : ' ' + q.division} · ${q.lp} LP · ${q.wins}V ${q.losses}D (${wr}%)`;
}

// Dibuja una sección solo si su HTML cambió (así no se cierran menús ni se pierde el scroll).
const patched = new Map();
function mount(key, shell) {
  const v = $('#view');
  if (v.dataset.key !== key) {
    v.dataset.key = key;
    v.innerHTML = shell;
    patched.clear();
    window.scrollTo(0, 0);
  }
}
function patch(id, html) {
  if (patched.get(id) === html) return;
  patched.set(id, html);
  const el = document.getElementById(id);
  if (el) el.innerHTML = html;
}

function openModal(html) {
  $('#sheet').innerHTML = `<div class="grab"></div>${html}`;
  $('#modal').hidden = false;
}
function closeModal() {
  $('#modal').hidden = true;
  $('#sheet').innerHTML = '';
  S.picker = null;
}

// ---------------------------------------------------------------------------
// Conexión
// ---------------------------------------------------------------------------

function store(key, value) {
  try {
    if (value) localStorage.setItem(key, value); else localStorage.removeItem(key);
  } catch { /* modo privado */ }
}

function initToken() {
  const m = /[#&]t=([\w-]+)/.exec(location.hash);
  if (m) {
    S.token = m[1];
    store('lolm_token', S.token);
    history.replaceState(null, '', location.pathname + '#home');
  } else {
    try { S.token = localStorage.getItem('lolm_token'); } catch { S.token = null; }
  }
  // Vinculado por código: las peticiones van al servidor de enlace (https://…/a/<id>).
  try { S.server = localStorage.getItem('lolm_server') || ''; } catch { S.server = ''; }
  if (NATIVE && !S.server) S.token = null;
}

function deviceName() {
  const ua = navigator.userAgent || '';
  const m = /Android [\d.]+; ([^;)]+?)(?: Build|\))/.exec(ua);
  if (m && m[1] && !/^K$/.test(m[1].trim())) return m[1].trim().slice(0, 40);
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return 'Celular Android';
  return 'Navegador';
}

async function pairWithCode(raw) {
  const code = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 6) return toast('El código tiene 6 letras y números', true);
  const btn = $('[data-act="pair-code"]');
  if (btn) { btn.disabled = true; btn.textContent = 'Vinculando…'; }
  try {
    const r = await fetch(`${RELAY_URL}/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, name: deviceName() }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.token || !d.server) throw new Error(d.error || 'No se pudo vincular');
    store('lolm_token', d.token);
    store('lolm_server', d.server);
    location.hash = '#home';
    location.reload();
  } catch (e) {
    toast(e.message === 'Failed to fetch' ? 'Sin conexión a internet' : e.message, true);
    if (btn) { btn.disabled = false; btn.textContent = 'Vincular'; }
  }
}

/**
 * Acepta el QR de la app (lolmobile://pair?s=…&t=…) o el enlace del navegador (http://IP:3737/#t=…).
 * Devuelve true si se pudo vincular.
 */
function pairFrom(text) {
  const v = String(text || '').trim();
  let server = '';
  let token = '';
  try {
    if (/^lolmobile:/i.test(v)) {
      const q = new URLSearchParams(v.slice(v.indexOf('?') + 1));
      server = q.get('s') || '';
      token = q.get('t') || '';
    } else if (/^https?:\/\//i.test(v)) {
      const u = new URL(v);
      server = u.origin;
      token = (/[#&?]t=([\w-]+)/.exec(u.hash + u.search) || [])[1] || '';
    }
  } catch { return false; }
  if (!/^[\w-]{10,}$/.test(token) || (NATIVE && !/^https?:\/\/[^/]+$/i.test(server))) return false;
  store('lolm_token', token);
  store('lolm_server', NATIVE ? server : null);
  location.hash = '#home';
  location.reload();
  return true;
}

function showAuth() {
  $('#view').dataset.key = 'auth';
  const lan = `
      <input id="auth-in" class="input" placeholder="http://192.168…:3737/#t=…" autocomplete="off" autocapitalize="off">
      <button class="btn block mt" data-act="auth-save">Vincular por red local</button>`;
  $('#view').innerHTML = RELAY_URL ? `
    <div class="card center">
      <h3>Vincula tu PC</h3>
      <ol class="small muted" style="text-align:left;padding-left:18px">
        <li>En tu laptop descarga y abre <b>LoL Mobile para PC</b>.</li>
        <li>Escribe aquí el código de 6 caracteres que aparece.</li>
      </ol>
      <input id="pair-in" class="input" placeholder="ABC 123" maxlength="7" autocomplete="off" autocapitalize="characters" spellcheck="false"
        style="text-align:center;font-size:28px;letter-spacing:6px;font-weight:800;text-transform:uppercase">
      <button class="btn primary big mt" data-act="pair-code">Vincular</button>
      <div class="small muted mt">¿No tienes el programa? Descárgalo en <b>${esc(RELAY_URL.replace(/^https?:\/\//, ''))}</b></div>
    </div>
    <div class="card"><details><summary class="small muted">Usar solo en la red local</summary>
      <p class="small muted">Pega el enlace que muestra el panel de la PC en «Usar solo en la red local».</p>${lan}</details></div>` : `
    <div class="card center">
      <h3>Vincula tu PC</h3>
      <p class="muted">Abre el enlace (o escanea el QR) que aparece en la ventana del servidor en tu PC.
      También puedes pegar aquí el enlace.</p>${lan}
    </div>`;
}

function connectWs() {
  if (!S.token) return;
  const base = S.server || location.origin;
  const ws = new WebSocket(`${base.replace(/^http/i, 'ws')}/ws?t=${encodeURIComponent(S.token)}`);
  S.ws = ws;
  ws.onopen = () => { S.wsUp = true; updateConn(); };
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'live') onLive(msg.live);
    } catch { /* mensaje inválido */ }
  };
  ws.onclose = () => {
    S.wsUp = false;
    updateConn();
    setTimeout(connectWs, 2000);
  };
}

// Al volver a la app (pantalla encendida) se reconecta de inmediato.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.ws && S.ws.readyState > 1) connectWs();
});

function onLive(live) {
  const prev = S.live;
  S.live = live;
  S.liveAt = Date.now();

  if (live.notice && live.notice.at > S.lastNotice) {
    if (S.lastNotice) toast(live.notice.text, live.notice.error);
    S.lastNotice = live.notice.at;
  }

  if (live.phase === 'ChampSelect' && S.lastPhase && S.lastPhase !== 'ChampSelect') {
    S.champView = null;
    setTab('draft');
  }
  if (IN_GAME.includes(live.phase) && S.lastPhase && !IN_GAME.includes(S.lastPhase)) { S.game = null; S.forceSim = false; setTab('draft'); }
  if (live.phase !== 'ChampSelect') S.mine = null;
  S.lastPhase = live.phase;
  if (live.ingame && (!prev.ingame || prev.ingame.time !== live.ingame.time)) S.ingameAt = Date.now();
  if (!live.ingame) S.cds = {};
  keepAwake(['Matchmaking', 'ReadyCheck', 'ChampSelect'].includes(live.phase));

  if (!prev.connected && live.connected && S.tab === 'matches') { S.matches = null; }
  updateConn();
  updateReadyCheck();
  render();
}

// En la app nativa la pantalla no se apaga mientras buscas partida o estás en el draft,
// así el aviso de "partida encontrada" siempre llega.
let awake = false;
function keepAwake(on) {
  const ka = plugin('KeepAwake');
  if (!ka || on === awake) return;
  awake = on;
  (on ? ka.keepAwake() : ka.allowSleep()).catch(() => {});
}

function updateConn() {
  const el = $('#conn');
  const L = S.live;
  let text, cls;
  if (!S.wsUp) { text = 'Sin conexión con la PC'; cls = 'bad'; }
  else if (!L.connected) { text = 'LoL cerrado'; cls = 'warn'; }
  else { text = PHASES[L.phase] || L.phase; cls = 'ok'; }
  if (L.mock) text += ' · simulado';
  el.textContent = text;
  el.className = 'pill ' + cls;

  const myTurn = !!(L.champSelect && L.champSelect.current);
  const draftBtn = $('.tabs [data-tab="draft"]');
  const dot = draftBtn.querySelector('.dot');
  if (myTurn && !dot) draftBtn.insertAdjacentHTML('beforeend', '<i class="dot"></i>');
  if (!myTurn && dot) dot.remove();
}

// ---------------------------------------------------------------------------
// Partida encontrada
// ---------------------------------------------------------------------------

function updateReadyCheck() {
  const rc = S.live.readyCheck;
  const el = $('#rc');
  if (!rc) { el.hidden = true; S.rcShown = false; return; }
  el.hidden = false;
  el.classList.toggle('accepted', rc.response === 'Accepted');
  $('#rc-msg').textContent = rc.response === 'Accepted' ? 'Aceptada. Esperando a los demás…'
    : rc.response === 'Declined' ? 'Rechazaste la partida.'
      : S.meta && S.meta.settings.autoAccept ? 'Se aceptará sola en unos segundos…' : 'Tienes unos segundos para aceptar.';
  $$('.rc-actions .btn').forEach((b) => { b.disabled = rc.response !== 'None'; });
  if (!S.rcShown) {
    S.rcShown = true;
    alertUser();
  }
}

function alertUser() {
  const haptics = plugin('Haptics');
  if (haptics) {
    [0, 500, 1000].forEach((ms) => setTimeout(() => haptics.vibrate({ duration: 400 }).catch(() => {}), ms));
  } else {
    try { navigator.vibrate && navigator.vibrate([350, 120, 350, 120, 700]); } catch { /* sin vibración */ }
  }
  const notif = plugin('LocalNotifications');
  if (notif && document.visibilityState !== 'visible') {
    notif.schedule({
      notifications: [{
        id: Math.floor(Date.now() % 2147483647),
        title: 'Partida encontrada',
        body: S.meta && S.meta.settings.autoAccept ? 'Se aceptará sola en unos segundos.' : 'Toca para aceptarla.',
      }],
    }).catch(() => {});
  }
  try {
    S.audio = S.audio || new (window.AudioContext || window.webkitAudioContext)();
    const ctx = S.audio;
    [0, 0.22, 0.44, 0.9, 1.12, 1.34].forEach((t, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = i % 3 === 2 ? 988 : 740;
      const at = ctx.currentTime + t;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.19);
      o.connect(g).connect(ctx.destination);
      o.start(at);
      o.stop(at + 0.2);
    });
  } catch { /* sin audio */ }
}

// Los navegadores solo dejan sonar audio después de un toque del usuario.
document.addEventListener('pointerdown', () => {
  try {
    S.audio = S.audio || new (window.AudioContext || window.webkitAudioContext)();
    if (S.audio.state === 'suspended') S.audio.resume();
  } catch { /* sin audio */ }
}, { once: true });

// Relojes (cola, turno, partida encontrada) se actualizan sin redibujar.
const gameNow = () => (S.live.ingame ? S.live.ingame.time + (Date.now() - S.ingameAt) / 1000 : 0);
function objText(at, until) {
  const now = gameNow();
  if (until && now > until) return 'Se fue';
  return at - now <= 0 ? 'Disponible' : mmss(at - now);
}

setInterval(() => {
  const L = S.live;
  if (L.ingame) {
    const now = gameNow();
    $$('[data-gclock]').forEach((el) => { el.textContent = mmss(now); });
    $$('[data-obj-at]').forEach((el) => {
      const t = objText(Number(el.dataset.objAt), Number(el.dataset.until) || 0);
      if (el.textContent !== t) { el.textContent = t; el.classList.toggle('up', t === 'Disponible'); }
    });
    $$('[data-cd-end]').forEach((el) => {
      const left = Number(el.dataset.cdEnd) - now;
      el.textContent = left > 0 ? Math.ceil(left) : '';
      el.parentElement.classList.toggle('oncd', left > 0);
    });
  }
  const dt = (Date.now() - S.liveAt) / 1000;
  const q = $('[data-clock="queue"]');
  if (q && L.search) q.textContent = mmss(L.search.time + dt);
  const cs = $('[data-clock="cs"]');
  if (cs && L.champSelect && L.champSelect.timer) cs.textContent = Math.max(0, Math.ceil(L.champSelect.timer.left / 1000 - dt));
  if (L.readyCheck) {
    const left = Math.max(0, RC_SECONDS - L.readyCheck.timer - dt);
    $('#rc-left').textContent = Math.ceil(left);
    $('#rc-arc').style.strokeDashoffset = String(276.5 * (1 - left / RC_SECONDS));
  }
}, 250);

// ---------------------------------------------------------------------------
// Navegación
// ---------------------------------------------------------------------------

function setTab(tab) {
  if (!['home', 'draft', 'champs', 'matches', 'settings'].includes(tab)) tab = 'home';
  S.tab = tab;
  $$('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  if (location.hash !== '#' + tab) history.replaceState(null, '', '#' + tab);
  render();
}

function render() {
  if (!S.meta) return;
  switch (S.tab) {
    case 'draft': return renderDraft();
    case 'champs': return renderChamps();
    case 'matches': return renderMatches();
    case 'settings': return renderSettings();
    default: return renderHome();
  }
}

// ---------------------------------------------------------------------------
// Inicio
// ---------------------------------------------------------------------------

function rankShort(q) {
  if (!q) return 'Sin clasificar';
  const apex = ['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(q.tier);
  return `${TIERS[q.tier] || q.tier}${apex ? '' : ' ' + q.division} ${q.lp} LP`;
}
function rankRecord(q) {
  if (!q) return '';
  const g = q.wins + q.losses;
  return g ? `${Math.round((100 * q.wins) / g)}% de victorias en ${g} partidas` : '';
}

function renderHome() {
  mount('home', `<div id="h-profile"></div><div id="h-state"></div><div id="h-roles"></div><div id="h-auto"></div>`);
  const L = S.live;
  const s = L.summoner;

  patch('h-profile', s ? `
    <div class="profile" style="padding:10px 2px 18px">
      <img src="${esc(profileIcon(s.icon))}" alt="">
      <div class="grow">
        <div class="name ellipsis">${esc(s.name)} <span class="muted" style="font:500 16px var(--display)">#${esc(s.tag)}</span></div>
        <div class="rank-t" style="font-weight:600;margin-top:3px">${esc(rankShort(s.solo))} <span class="muted" style="font-weight:400">en Solo/Dúo</span></div>
        <div class="small muted">${esc(rankRecord(s.solo))}${s.flex ? `${s.solo ? '. ' : ''}Flex: ${esc(rankShort(s.flex))}` : ''}</div>
      </div>
    </div>` : '');

  let state;
  if (!S.wsUp) {
    state = `<div class="muted">Sin conexión con tu PC</div>
      <div class="big">Reconectando…</div>
      <div class="small muted">Revisa que LoL Mobile siga abierto en la PC y que tengas internet.</div>`;
  } else if (!L.connected) {
    state = `<div class="muted">Tu PC está conectada</div>
      <div class="big">Abre League of Legends</div>
      <div class="small muted">En cuanto abras el cliente, esto se actualiza solo.</div>`;
  } else if (L.phase === 'Matchmaking' || (L.search && L.phase !== 'ReadyCheck')) {
    state = `<div class="muted">Buscando partida</div>
      <div class="clock" data-clock="queue">${mmss(L.search ? L.search.time : 0)}</div>
      <div class="small muted">Tiempo estimado ${mmss(L.search ? L.search.estimated : 0)}</div>
      <button class="btn bad block mt" data-act="queue-stop">Cancelar búsqueda</button>`;
  } else if (L.phase === 'ReadyCheck') {
    state = `<div class="muted">Cola</div><div class="big">Partida encontrada</div>
      <div class="btns mt"><button class="btn good" data-act="accept">Aceptar</button><button class="btn ghost" data-act="decline">Rechazar</button></div>`;
  } else if (L.phase === 'ChampSelect') {
    state = `<div class="muted">En curso</div><div class="big">Selección de campeones</div>
      <button class="btn primary block mt" data-act="tab" data-tab="draft">Abrir el draft</button>`;
  } else if (IN_GAME.includes(L.phase)) {
    state = `<div class="muted">En curso</div><div class="big">${esc(PHASES[L.phase] || L.phase)}</div>
      <button class="btn primary block mt" data-act="tab" data-tab="draft">Ver la partida</button>`;
  } else if (L.phase === 'Lobby') {
    const leader = !(L.lobby && !L.lobby.canStart);
    state = `<div class="muted">En el lobby</div>
      <div class="big">Listo para jugar</div>
      <button class="btn gold big mt" data-act="queue-start" ${leader ? '' : 'disabled'}>Buscar partida</button>
      ${leader ? '' : '<div class="small muted mt">Solo el líder del grupo puede buscar partida.</div>'}`;
  } else {
    state = `<div class="muted">Cliente abierto</div><div class="big">${esc(PHASES[L.phase] || L.phase)}</div>
      ${L.phase === 'None' ? '<div class="small muted">Crea un lobby en el cliente y desde aquí podrás buscar partida.</div>' : ''}`;
  }
  patch('h-state', `<div class="card state">${state}</div>`);

  const lb = L.lobby;
  if (L.connected && lb && lb.showRoles && ['Lobby', 'Matchmaking'].includes(L.phase)) {
    const row = (slot, value) => `<div class="roles">${[...ROLES, 'fill'].map((r) => `
      <button class="chip ${value === r ? 'on' : ''}" data-act="role" data-slot="${slot}" data-role="${r}" ${L.phase !== 'Lobby' ? 'disabled' : ''} aria-label="${ROLE_LABEL[r]}">${ROLE_SHORT[r]}</button>`).join('')}</div>`;
    patch('h-roles', `
      <div class="card">
        <h3>Roles${L.phase !== 'Lobby' ? ' <small>cancela la búsqueda para cambiarlos</small>' : ''}</h3>
        <div class="small muted">Principal</div>${row('first', lb.first)}
        ${lb.first !== 'fill' ? `<div class="small muted mt">Secundario</div>${row('second', lb.second)}` : ''}
      </div>`);
  } else {
    patch('h-roles', '');
  }

  const st = S.meta.settings;
  const bans = (st.banList || []).slice(0, 3).map(champName).map(esc).join(', ');
  patch('h-auto', `
    <div class="card">
      <h3>Automático</h3>
      <label class="switch"><span>Aceptar partida<br><span class="small muted">${st.acceptDelay ? `A los ${st.acceptDelay} s` : 'Al instante'}</span></span>
        <input type="checkbox" data-setting="autoAccept" ${st.autoAccept ? 'checked' : ''}></label>
      <label class="switch"><span>Poner runas al fijar<br><span class="small muted">Tu página o las de ${esc(rankLabel(st.rank).replace(' (top jugadores)', ''))}</span></span>
        <input type="checkbox" data-setting="autoRunes" ${st.autoRunes ? 'checked' : ''}></label>
      <label class="switch"><span>Elegir campeón<br><span class="small muted">${st.pickMode === 'pool' ? 'De tu champion pool' : 'El mejor para el draft'}, se fija a ${st.lockAt} s del final</span></span>
        <input type="checkbox" data-setting="autoPick" ${st.autoPick ? 'checked' : ''}></label>
      <label class="switch"><span>Banear<br><span class="small muted">${bans || 'El más fuerte de tu línea'}</span></span>
        <input type="checkbox" data-setting="autoBan" ${st.autoBan ? 'checked' : ''}></label>
      <button class="btn ghost block mt" data-act="tab" data-tab="settings">Ajustar pool, baneos y hechizos</button>
    </div>`);
}

const rankLabel = (id) => ((S.meta.ranks.find((r) => r.id === id) || {}).label || id);

// ---------------------------------------------------------------------------
// Draft
// ---------------------------------------------------------------------------

function renderDraft() {
  const cs = S.live.champSelect;
  if (!cs && IN_GAME.includes(S.live.phase) && !S.forceSim) return renderGame();
  if (cs) {
    mount('draft-live', `<div id="d-turn"></div><div id="d-teams"></div><div id="d-swaps"></div><div id="d-mine"></div><div id="d-rec"></div>`);
    patch('d-turn', cs.mode === 'aram' ? aramHtml(cs) : turnHtml(cs));
    patch('d-teams', teamsHtml(cs));
    patch('d-swaps', swapsHtml(cs));
    patch('d-mine', mineHtml(cs));
  } else {
    mount('draft-manual', `<div id="m-head"></div><div id="m-teams"></div><div id="d-rec"></div>`);
    patch('m-head', `
      <div class="card">
        <div class="row between"><h3 style="margin:0">Simulador de draft</h3><span class="btns">${IN_GAME.includes(S.live.phase) ? '<button class="btn sm" data-act="game-back">Volver a la partida</button>' : ''}<button class="btn sm ghost" data-act="m-clear">Limpiar</button></span></div>
        <p class="small muted">No estás en selección de campeones. Arma un draft para ver qué te conviene; durante una partida real esto se llena solo.</p>
        <div class="small muted">Tu rol</div>
        <div class="roles" style="grid-template-columns:repeat(5,1fr)">${ROLES.map((r) => `<button class="chip ${S.draft.role === r ? 'on' : ''}" data-act="m-role" data-role="${r}">${ROLE_SHORT[r]}</button>`).join('')}</div>
      </div>`);
    patch('m-teams', manualTeamsHtml());
  }
  if (cs && cs.mode !== 'sr') {
    patch('d-rec', cs.mode === 'arena' ? '<div class="card"><h3>Arena</h3><div class="small muted">Las recomendaciones de picks son para la Grieta. Arriba tienes la build de Arena de tu campeón cuando u.gg tenga datos del modo.</div></div>' : '');
    return;
  }
  ensureRec();
}

function aramHtml(cs) {
  const me = cs.team.find((p) => p.isMe) || {};
  const key = JSON.stringify([me.championId, cs.bench, cs.team.map((p) => p.championId)]);
  if (S.aramKey !== key) {
    S.aramKey = key;
    api('/aram').then((r) => { if (S.aramKey === key) { S.aram = r; if (S.tab === 'draft') renderDraft(); } }).catch(() => {});
  }
  const r = S.aram;
  const rows = r ? r.list.map((x, i) => `
    <div class="rec">${champIco(x.id)}<div class="grow">
      <div class="row between"><b>${esc(champName(x.id))}${x.current ? ' <span class="small gold-t">(el tuyo)</span>' : ''}${i === 0 ? '<span class="badge">La mejor</span>' : ''}</b>
        ${x.bench ? `<button class="btn sm good" data-act="bench" data-id="${x.id}">Tomar</button>` : ''}</div>
      <ul class="reasons">${x.reasons.map((y) => `<li class="${y.good ? 'g' : 'b'}">${esc(y.text)}</li>`).join('')}</ul></div></div>`).join('') : '<div class="skel"></div>';
  return `<div class="card turn mine" style="display:block">
    <div class="row between"><div><b style="font-size:18px">ARAM</b><div class="small muted">Te tocó ${esc(champName(me.championId))}</div></div><div class="t" data-clock="cs"></div></div>
    <button class="btn block mt" data-act="reroll" ${r && r.rerolls === 0 ? 'disabled' : ''}>Volver a tirar${r && r.rerolls != null ? ` (${r.rerolls})` : ''}</button>
    <div class="small muted mt">Tu campeón y la banca, de mejor a peor para esta partida:</div>${rows}
  </div>`;
}

function turnHtml(cs) {
  const c = cs.current;
  const t = cs.timer;
  if (t && t.phase === 'FINALIZATION') {
    return `<div class="card turn"><div><b>Preparando la partida</b><div class="small muted">Últimos segundos para cambiar runas o hechizos</div></div><div class="t" data-clock="cs"></div></div>`;
  }
  if (c) {
    const isBan = c.type === 'ban';
    const chosen = c.championId ? `<b class="gold-t">${esc(champName(c.championId))}</b>` : 'nadie todavía';
    return `
      <div class="card turn mine" style="display:block">
        <div class="row between"><div><b>${isBan ? 'Te toca banear' : 'Te toca elegir'}</b>
          <div class="small muted">Seleccionado: ${chosen}</div></div><div class="t" data-clock="cs"></div></div>
        <div class="btns mt">
          <button class="btn" data-act="cs-choose" data-type="${c.type}">${isBan ? 'Elegir baneo' : 'Elegir campeón'}</button>
          <button class="btn ${isBan ? 'bad' : 'good'}" data-act="cs-lock" data-type="${c.type}" ${c.championId ? '' : 'disabled'}>${isBan ? 'Confirmar baneo' : 'Fijar'}</button>
        </div>
      </div>`;
  }
  if (cs.pick && cs.pick.completed) {
    return `<div class="card turn"><div><b>Fijaste a ${esc(champName(cs.pick.championId))}</b><div class="small muted">Esperando al resto</div></div><div class="t" data-clock="cs"></div></div>`;
  }
  return `
    <div class="card turn"><div class="grow"><b>Esperando tu turno</b><div class="small muted">Puedes mostrar tu campeón antes de que te toque</div></div><div class="t" data-clock="cs"></div></div>
    ${cs.pick ? `<button class="btn block" style="margin:-4px 0 12px" data-act="cs-choose" data-type="pick">Mostrar campeón</button>` : ''}`;
}

/** Rango del jugador y winrate de su campeón (se pide aparte para no frenar el draft). */
function pinfo(cellId, side) {
  const P = S.players && S.players[side] && S.players[side].find((x) => x.cellId === cellId);
  if (!P) return '';
  const html = playerLine(P);
  const grp = side === 'team' ? premadeIndex(S.players.premades || [], (k) => k)[cellId] : null;
  return (html ? `<div class="small muted ellipsis">${html}${premadeBadge(grp)}</div>` : '') + scoutHtml(P.scout);
}

function ensurePlayers(cs) {
  const key = JSON.stringify([cs.team.map((p) => [p.cellId, p.championId || p.intent, p.position]), cs.enemies.map((p) => p.championId)]);
  if (key === S.playersKey) return;
  S.playersKey = key;
  clearTimeout(ensurePlayers.t);
  ensurePlayers.t = setTimeout(() => api('/players').then((d) => {
    if (S.playersKey === key) { S.players = d; if (S.tab === 'draft') renderDraft(); }
  }).catch(() => {}), 600);
}

function teamsHtml(cs) {
  ensurePlayers(cs);
  const er = (S.rec && S.rec.enemyRoles) || {};
  const ally = cs.team.map((p) => {
    const id = p.championId || p.intent;
    const who = p.isMe ? 'Tú' : esc(p.name || 'Aliado');
    const champ = id ? esc(champName(id)) : p.picking ? 'Eligiendo…' : 'Sin elegir';
    return `<div class="slot ${p.isMe ? 'me' : ''} ${p.picking ? 'picking' : ''}">
      ${id ? champIco(id, p.championId ? '' : 'ghost') : '<div class="ph">?</div>'}
      <div class="grow">
        <div class="row" style="gap:6px">${p.position ? `<span class="role">${ROLE_SHORT[p.position]}</span>` : ''}<span class="nm ellipsis">${champ}</span></div>
        <div class="small muted ellipsis">${who}</div>
        ${pinfo(p.cellId, 'team')}</div>
    </div>`;
  }).join('');
  const enemy = cs.enemies.map((p) => {
    const pos = p.position || er[p.championId];
    return `<div class="foe ${p.picking ? 'picking' : ''}">
      ${p.championId ? champIco(p.championId) : '<div class="ph">?</div>'}
      <span class="small ellipsis">${p.championId ? esc(champName(p.championId)) : p.picking ? 'Eligiendo' : '—'}</span>
      ${pos && p.championId ? `<span class="role">${ROLE_SHORT[pos]}</span>` : ''}
    </div>`;
  }).join('');
  const bans = cs.bans.length ? `<div class="row between mt"><span class="small muted">Baneos</span><div class="bans" style="margin:0">${cs.bans.map((b) => `<img src="${esc(champImg(b.championId))}" alt="${esc(champName(b.championId))}">`).join('')}</div></div>` : '';
  return `<div class="card"><h3>Rivales</h3><div class="foes">${enemy}</div>${bans}</div>
    <div class="card"><h3>Tu equipo</h3>${ally}</div>`;
}

function swapsHtml(cs) {
  const mate = (cellId) => cs.team.find((p) => p.cellId === cellId) || {};
  const rows = [];
  const add = (kind, list, label) => {
    for (const s of list) {
      const m = mate(s.cellId);
      const who = esc(m.name || 'aliado');
      const what = label(m);
      if (s.state === 'AVAILABLE') {
        rows.push(`<div class="row between"><span class="small">${what} con ${who}</span><button class="btn sm" data-act="swap" data-kind="${kind}" data-id="${s.id}" data-op="request">Pedir</button></div>`);
      } else if (s.state === 'RECEIVED') {
        rows.push(`<div class="row between"><span class="small"><b>${who}</b> quiere: ${what}</span><span class="btns"><button class="btn sm good" data-act="swap" data-kind="${kind}" data-id="${s.id}" data-op="accept">Aceptar</button><button class="btn sm ghost" data-act="swap" data-kind="${kind}" data-id="${s.id}" data-op="decline">No</button></span></div>`);
      } else if (s.state === 'SENT') {
        rows.push(`<div class="row between"><span class="small muted">Solicitud enviada a ${who}…</span><button class="btn sm ghost" data-act="swap" data-kind="${kind}" data-id="${s.id}" data-op="cancel">Cancelar</button></div>`);
      }
    }
  };
  add('position', cs.swaps.position, (m) => `Cambiar a ${m.position ? ROLE_LABEL[m.position] : 'su rol'}`);
  add('pickOrder', cs.swaps.pickOrder, () => 'Cambiar turno de elección');
  add('trades', cs.swaps.trades, (m) => `Cambiar campeón${m.championId ? ' por ' + esc(champName(m.championId)) : ''}`);
  return rows.length ? `<div class="card"><h3>Intercambios</h3><div style="display:grid;gap:8px">${rows.join('')}</div></div>` : '';
}

function mineHtml(cs) {
  const me = cs.team.find((p) => p.isMe) || {};
  const id = (cs.pick && cs.pick.championId) || me.intent || (cs.mode !== 'sr' && me.championId);
  if (!id) return '';
  const role = me.position || S.draft.role;
  const mrank = S.mineRank || 'master_plus';
  const key = `${id}:${role}:${mrank}:${cs.mode}`;
  if (!S.mine || S.mine.key !== key) {
    S.mine = { key, build: null, err: null };
    api(`/build/${id}?role=${cs.mode === 'sr' ? role : cs.mode}&rank=${mrank}&mode=${cs.mode || 'sr'}`)
      .then((b) => { if (S.mine && S.mine.key === key) S.mine.build = b; })
      .catch((e) => { if (S.mine && S.mine.key === key) S.mine.err = e.message; })
      .finally(() => { if (S.tab === 'draft') renderDraft(); });
  }
  const b = S.mine.build;
  const sr = cs.mode === 'sr';
  const pages = sr ? pagesOf(id) : [];
  const modeName = b && b.mode && b.mode !== 'sr' ? (b.mode === 'aram' ? 'ARAM' : 'Arena') : '';
  const body = S.mine.err ? `<div class="small bad-t">${esc(S.mine.err)}</div>`
    : !b ? '<div class="skel"></div>'
      : `<div class="row">
          ${runeMini(b)}
          <div class="grow"><b>${b.runes.primaryPerks.map((x) => (S.perk[x] || {}).name).filter(Boolean).slice(0, 1).map(esc).join('')}</b>
            <div class="small muted">${pct(b.winrate)} de victorias en ${num(b.games)} partidas${modeName ? ` de ${modeName}` : ''}</div></div>
        </div>
        <div class="btns mt">
          <button class="btn ${pages.length ? '' : 'gold'}" data-act="apply-runes" data-id="${id}" data-role="${b.role}" data-rank="${b.rank}" data-mode="${b.mode || 'sr'}">Poner estas runas</button>
          ${sr ? `<button class="btn ghost" data-act="rune-edit" data-id="${id}" data-src="mine">${pages.length ? 'Editar' : 'Personalizar'}</button>` : ''}
        </div>
        ${pages.length ? `<div class="small muted mt">Tus páginas para ${esc(champName(id))}</div>
          <div class="chips mt">${pages.map((p) => `<button class="chip ${p.default ? 'on' : ''}" data-act="page-use" data-champ="${id}" data-page="${esc(p.id)}">${esc(pageName(p))}</button>`).join('')}</div>` : ''}
        <div class="sep"></div>
        <div class="row between"><b>Hechizos</b>
          <button class="btn sm ghost" data-act="apply-spells" data-a="${b.spells[0] || ''}" data-b="${b.spells[1] || ''}" ${b.spells.length === 2 ? '' : 'disabled'}>Usar recomendados ${b.spells.map(spellIco).join('')}</button></div>
        <div class="mt">${spellsHtml(me)}</div>`;
  const rk = sr ? ['master_plus', S.meta.settings.rank].filter((v, i, a) => a.indexOf(v) === i) : [];
  return `<div class="card"><div class="row between wrap"><h3 style="margin:0">${esc(champName(id))} <small>${cs.pick && cs.pick.completed ? 'fijado' : 'mostrado'}</small></h3>
    <div class="chips">${rk.length > 1 ? rk.map((r) => `<button class="chip ${mrank === r ? 'on' : ''}" data-act="mine-rank" data-rank="${r}">${esc(rankLabel(r).replace(' (top jugadores)', ''))}</button>`).join('') : ''}</div></div><div class="mt">${body}</div></div>`;
}

function runeMini(b) {
  const key = S.perk[b.runes.primaryPerks[0]];
  const sub = S.meta.runes.find((t) => t.id === b.runes.sub);
  return `<div class="row" style="gap:4px">
    ${key ? `<img src="${esc(key.icon)}" alt="${esc(key.name)}" style="width:40px;height:40px">` : ''}
    ${sub ? `<img src="${esc(sub.icon)}" alt="${esc(sub.name)}" style="width:22px;height:22px;opacity:.8">` : ''}
  </div>`;
}

function spellIco(id) {
  const s = S.meta.spells[id];
  return s ? `<img src="${esc(s.img)}" alt="${esc(s.name)}" style="width:20px;height:20px;border-radius:4px">` : '';
}

function manualTeamsHtml() {
  const d = S.draft;
  const slot = (side, r) => {
    if (side === 'allies' && r === d.role) {
      return `<div class="slot me"><div class="ph" style="font:600 14px var(--display)">TÚ</div><div class="grow"><div class="nm">Tú</div><div class="small muted"><span class="role">${ROLE_SHORT[r]}</span></div></div></div>`;
    }
    const id = d[side][r];
    return `<button class="slot" data-act="m-slot" data-side="${side}" data-role="${r}">
      ${id ? champIco(id) : '<div class="ph">+</div>'}
      <div class="grow"><div class="nm ellipsis">${id ? esc(champName(id)) : 'Agregar'}</div><div class="small muted"><span class="role">${ROLE_SHORT[r]}</span></div></div>
    </button>`;
  };
  return `<div class="card"><div class="teams">
    <div><h3>Tu equipo</h3>${ROLES.map((r) => slot('allies', r)).join('')}</div>
    <div class="enemy"><h3 style="text-align:right">Rivales</h3>${ROLES.map((r) => slot('enemies', r)).join('')}</div>
  </div></div>`;
}

// ---- Recomendaciones ----

function recRequest() {
  const st = S.meta.settings;
  const cs = S.live.champSelect;
  if (cs) {
    const me = cs.team.find((p) => p.isMe) || {};
    const role = me.position || S.draft.role;
    return {
      body: { fromChampSelect: true, role: me.position ? undefined : role },
      key: JSON.stringify(['cs', role, cs.team.map((p) => p.championId || p.intent), cs.enemies.map((p) => p.championId),
        cs.bans.map((b) => b.championId), st.onlyOwned, st.rank]),
      role, fixedRole: !!me.position,
    };
  }
  const d = S.draft;
  const allies = ROLES.filter((r) => r !== d.role && d.allies[r]).map((r) => ({ championId: d.allies[r], role: r }));
  const enemies = ROLES.filter((r) => d.enemies[r]).map((r) => ({ championId: d.enemies[r], role: r }));
  return {
    body: { role: d.role, allies, enemies },
    key: JSON.stringify(['m', d.role, allies, enemies, st.onlyOwned, st.rank]),
    role: d.role, fixedRole: true,
  };
}

let recTimer = null;
function ensureRec() {
  const req = recRequest();
  if (req.key !== S.recKey) {
    S.recKey = req.key;
    S.recBusy = true;
    S.recErr = null;
    clearTimeout(recTimer);
    recTimer = setTimeout(async () => {
      const key = req.key;
      try {
        const r = await api('/recommend', { method: 'POST', body: req.body });
        if (S.recKey === key) S.rec = r;
      } catch (e) {
        if (S.recKey === key) S.recErr = e.message;
      } finally {
        if (S.recKey === key) {
          S.recBusy = false;
          if (S.tab === 'draft') renderDraft();
        }
      }
    }, 350);
  }
  patch('d-rec', recHtml(req));
}

function recHtml(req) {
  const st = S.meta.settings;
  const cs = S.live.champSelect;
  const head = `
    <div class="row between wrap"><h3 style="margin:0">Qué elegir <small>${ROLE_LABEL[req.role]}, datos de ${esc(rankLabel(st.rank).replace(' (top jugadores)', ''))}</small></h3></div>
    ${!req.fixedRole ? `<div class="roles mt" style="grid-template-columns:repeat(5,1fr)">${ROLES.map((r) => `<button class="chip ${req.role === r ? 'on' : ''}" data-act="m-role" data-role="${r}">${ROLE_SHORT[r]}</button>`).join('')}</div>` : ''}
    <label class="switch mt"><span class="small">Solo campeones que tengo</span><input type="checkbox" data-setting="onlyOwned" ${st.onlyOwned ? 'checked' : ''}></label>`;

  if (S.recErr) return `<div class="card">${head}<div class="small bad-t mt">${esc(S.recErr)}</div></div>`;
  const r = S.rec;
  if (!r || (S.recBusy && !r)) return `<div class="card">${head}<div class="skel"></div><div class="skel"></div><div class="skel"></div></div>`;

  const canLock = cs && cs.current && cs.current.type === 'pick';
  const canHover = cs && cs.pick && !cs.pick.completed;
  const opp = r.laneOpponent ? `<div class="small muted mt">Rival de línea: <b class="gold-t">${esc(champName(r.laneOpponent))}</b>${cs ? ' (estimado)' : ''}</div>` : '';
  const team = r.team && (r.team.ad + r.team.ap) ? `<div class="small muted">Tu equipo: ${r.team.ad} AD · ${r.team.ap} AP · ${r.team.frontline} de línea frontal</div>` : '';

  const card = (x, bad = false) => `
    <div class="rec">
      ${champIco(x.id)}
      <div class="grow">
        <div class="row between"><b>${esc(champName(x.id))}</b><span class="score ${x.score < 0 ? 'neg' : ''}">${x.score >= 0 ? '+' : ''}${x.score.toFixed(1)}</span></div>
        <ul class="reasons">${x.reasons.slice(0, bad ? 2 : 4).map((y) => `<li class="${y.good ? 'g' : 'b'}">${esc(y.text)}</li>`).join('')}</ul>
        ${bad ? '' : `<div class="btns">
          ${canHover ? `<button class="btn sm" data-act="cs-hover" data-id="${x.id}">Mostrar</button>` : ''}
          ${canLock ? `<button class="btn sm good" data-act="cs-lock" data-type="pick" data-id="${x.id}">Fijar</button>` : ''}
          <button class="btn sm ghost" data-act="champ-open" data-id="${x.id}" data-role="${r.role}">Runas y build</button>
        </div>`}
      </div>
    </div>`;

  const good = r.good.length ? r.good.map((x) => card(x)).join('') : '<div class="empty">No hay campeones que cumplan el filtro.</div>';
  const bad = r.bad.length ? `<div class="card"><h3>Mejor evitar en este draft</h3>${r.bad.map((x) => card(x, true)).join('')}</div>` : '';
  return `<div class="card">${head}${opp}${team}${S.recBusy ? '<div class="small muted mt">Actualizando…</div>' : ''}<div class="mt">${good}</div></div>${bad}`;
}

// ---------------------------------------------------------------------------
// Campeones
// ---------------------------------------------------------------------------

function renderChamps() {
  if (S.champView) return renderChampDetail();
  mount('champs', `
    <div class="search">
      <input id="q" class="input" placeholder="Buscar entre ${S.meta.champions.length} campeones…" autocomplete="off" enterkeyhint="search">
      <div class="chips scroll mt" id="c-roles"></div>
    </div>
    <div id="c-grid"></div>`);
  const q = $('#q');
  if (q.value !== S.champFilter.q && document.activeElement !== q) q.value = S.champFilter.q;
  patch('c-roles', ['', ...ROLES].map((r) => `<button class="chip ${S.champFilter.role === r ? 'on' : ''}" data-act="c-role" data-role="${r}">${r ? ROLE_LABEL[r] : 'Todos'}</button>`).join(''));
  patch('c-grid', champGrid(S.champFilter, 'champ-open'));
}

function champGrid(f, act, exclude) {
  const q = norm(f.q);
  const list = S.meta.champions.filter((c) => (!q || norm(c.name).includes(q) || norm(c.alias).includes(q))
    && (!f.role || c.roles.includes(f.role)));
  if (!list.length) return '<div class="empty">Ningún campeón coincide.</div>';
  return `<div class="grid">${list.map((c) => `
    <button class="tile ${exclude && exclude.has(c.id) ? 'off' : ''}" data-act="${act}" data-id="${c.id}">
      <img src="${esc(c.img)}" alt="" loading="lazy"><span>${esc(c.name)}</span>
    </button>`).join('')}</div>`;
}

function openChamp(id, role) {
  S.champView = { id: Number(id), role: role || null, rank: S.meta.settings.rank, build: null, counters: null, err: null, vs: null, vsRes: null };
  if (S.tab !== 'champs') setTab('champs'); else render();
  loadChampView();
}

async function loadChampView() {
  const v = S.champView;
  if (!v) return;
  const key = `${v.id}:${v.role}:${v.rank}`;
  v.loading = key;
  v.build = null;
  v.counters = null;
  v.err = null;
  render();
  try {
    const build = await api(`/build/${v.id}?role=${v.role || ''}&rank=${v.rank}`);
    if (S.champView !== v || v.loading !== key) return;
    v.build = build;
    v.role = build.role;
    render();
    const counters = await api(`/counters/${v.id}?role=${build.role}&rank=${v.rank}`).catch(() => null);
    if (S.champView !== v || v.loading !== key) return;
    v.counters = counters;
    if (v.vs) await loadMatchup();
  } catch (e) {
    if (S.champView === v) v.err = e.message;
  }
  if (S.champView === v) render();
}

async function loadMatchup() {
  const v = S.champView;
  if (!v || !v.vs) return;
  v.vsRes = 'loading';
  render();
  try {
    v.vsRes = await api(`/matchup/${v.id}/${v.vs}?role=${v.role || ''}&rank=${v.rank}`);
  } catch (e) {
    v.vsRes = { error: e.message };
  }
  render();
}

function renderChampDetail() {
  const v = S.champView;
  const c = S.champ[v.id];
  mount(`champ:${v.id}`, `<button class="back" data-act="champ-back">‹ Campeones</button><div id="cd-hero"></div><div id="cd-body"></div>`);
  const b = v.build;
  patch('cd-hero', `
    <div class="hero">
      ${champIco(v.id, 'lg')}
      <div class="grow"><h2>${esc(c ? c.name : v.id)}</h2><div class="muted" style="margin-top:4px">${esc(c ? c.title.charAt(0).toUpperCase() + c.title.slice(1) : '')}</div></div>
    </div>
    <div class="chips scroll">${(b ? b.roles : (c ? c.roles.map((r) => ({ role: r })) : [])).map((r) => `
      <button class="chip ${v.role === r.role ? 'on' : ''}" data-act="champ-role" data-role="${r.role}">${ROLE_LABEL[r.role]}${r.games ? ` <span style="opacity:.65;font-weight:500">${num(r.games)}</span>` : ''}</button>`).join('')}</div>
    <div class="chips scroll mt">${S.meta.ranks.map((r) => `<button class="chip ${v.rank === r.id ? 'on' : ''}" data-act="champ-rank" data-rank="${r.id}">${esc(r.label.replace(' (top jugadores)', ''))}</button>`).join('')}</div>
    <div style="height:14px"></div>`);

  if (v.err) { patch('cd-body', `<div class="card"><div class="bad-t">${esc(v.err)}</div><button class="btn mt" data-act="champ-retry">Reintentar</button></div>`); return; }
  if (!b) { patch('cd-body', `<div class="card"><div class="skel"></div><div class="skel"></div><div class="skel" style="height:120px"></div></div>`); return; }

  const connected = S.live.connected;
  const head = `
    <div class="card">
      <div class="stats3">
        <div class="stat"><b class="${b.winrate >= 0.5 ? 'good-t' : 'bad-t'}">${pct(b.winrate)}</b><span>victorias</span></div>
        <div class="stat"><b>${num(b.games)}</b><span>partidas</span></div>
        <div class="stat"><b>${esc(b.patch)}</b><span>parche</span></div>
      </div>
    </div>`;
  const runes = `
    <div class="card">
      <h3>Runas más usadas <small>${b.runes.winrate != null ? `${pct(b.runes.winrate)} en ${num(b.runes.games)} partidas` : ''}</small></h3>
      <div class="runes">
        ${treeHtml(b.runes.primary, b.runes.primaryPerks, true)}
        <div>${treeHtml(b.runes.sub, b.runes.subPerks, false)}
          <div class="shards">${b.runes.shardNames.map((s) => `<div class="shard">${esc(s)}</div>`).join('')}</div>
        </div>
      </div>
      <button class="btn gold block mt" data-act="apply-runes" data-id="${v.id}" data-role="${b.role}" data-rank="${v.rank}" ${connected && b.runes.valid ? '' : 'disabled'}>
        ${connected ? 'Poner estas runas en el cliente' : 'Abre LoL en la PC para poner runas'}</button>
    </div>`;

  const items = (ids) => ids.filter(Boolean).map((id) => `<img src="${esc(itemImg(id))}" alt="${esc((S.meta.items[id] || {}).name || id)}" title="${esc((S.meta.items[id] || {}).name || '')}" loading="lazy" data-act="item" data-id="${id}">`).join('');
  const order = (b.skills.order || []).slice(0, 18);
  const build = `
    <div class="card">
      <h3>Objetos</h3>
      <div class="small muted">Para empezar</div><div class="items mt" style="margin-top:6px">${items(b.start)}</div>
      <div class="small muted mt">Principales</div><div class="items" style="margin-top:6px">${items(b.core)}</div>
      ${b.options.length ? `<div class="small muted mt">Después, según la partida</div>${b.options.map((o, i) => `<div class="items" style="margin-top:6px"><span class="arrow">${i + 4}.º</span>${items(o)}</div>`).join('')}` : ''}
      ${b.skills.priority ? `<div class="sep"></div><div class="row between"><b>Habilidades</b><span class="num" style="font-size:20px;font-weight:600">${esc(b.skills.priority.split('').join(' › '))}</span></div>
        <div class="skills mt">${order.map((k) => `<span class="${esc(k)}">${esc(k)}</span>`).join('')}</div>` : ''}
    </div>`;

  let counters = '';
  if (v.counters) {
    const list = (arr) => arr.map((x) => `
      <button class="mu" data-act="champ-open" data-id="${x.id}">${champIco(x.id, 'sm')}<span class="ellipsis">${esc(champName(x.id))}</span>
      <span class="wr ${x.winrate >= 0.5 ? 'good-t' : 'bad-t'}">${pct(x.winrate)}</span></button>`).join('') || '<div class="small muted">Sin datos</div>';
    counters = `
      <div class="card">
        <h3>Enfrentamientos <small>${ROLE_LABEL[v.counters.role] || ''}, winrate de ${esc(c ? c.name : '')}</small></h3>
        <div class="teams"><div><div class="small good-t">Le gana a</div>${list(v.counters.strong)}</div>
        <div><div class="small bad-t">Pierde contra</div>${list(v.counters.weak)}</div></div>
      </div>`;
  }

  const vr = v.vsRes;
  const vsBody = !v.vs ? '<div class="small muted">Elige un rival para ver cómo le va en ese enfrentamiento.</div>'
    : vr === 'loading' ? '<div class="skel"></div>'
      : vr && vr.error ? `<div class="small bad-t">${esc(vr.error)}</div>`
        : vr && vr.games ? `<div class="row">${champIco(v.id, 'sm')}<span class="muted">contra</span>${champIco(v.vs, 'sm')}<div class="grow">
            <div><b class="num ${vr.winrate >= 0.5 ? 'good-t' : 'bad-t'}" style="font-size:22px">${pct(vr.winrate)}</b> <span class="muted">de victorias</span></div>
            <div class="small muted">${num(vr.games)} partidas en ${ROLE_LABEL[vr.role] || ''}</div></div></div>
            <div class="bar mt"><i style="width:${(vr.winrate * 100).toFixed(1)}%"></i></div>`
          : `<div class="small muted">No hay suficientes partidas de ${esc(champName(v.id))} contra ${esc(champName(v.vs))} en ese rol.</div>`;
  const vs = `<div class="card"><div class="row between"><h3 style="margin:0">Comparar con un rival</h3><button class="btn sm" data-act="vs-pick">${v.vs ? 'Cambiar' : 'Elegir'}</button></div><div class="mt">${vsBody}</div></div>`;

  patch('cd-body', head + runes + myPagesHtml(v.id, b.runes.valid) + mySpellsHtml(v.id, b.spells.length === 2 ? orderSpellsUI(b.spells) : null) + build + counters + vs);
}

/** Recomendados con Destello en la tecla que prefiere el usuario. */
function orderSpellsUI(pair) {
  const k = S.meta.settings.flashKey;
  if (k === 'D' && pair[1] === 4) return [pair[1], pair[0]];
  if (k === 'F' && pair[0] === 4) return [pair[1], pair[0]];
  return pair;
}

function treeHtml(treeId, selected, isPrimary) {
  const t = S.meta.runes.find((x) => x.id === treeId);
  if (!t) return '<div class="small muted">Árbol desconocido</div>';
  const slots = isPrimary ? t.slots : t.slots.slice(1);
  return `<div class="tree"><h4><img src="${esc(t.icon)}" alt="">${esc(t.name)}</h4>
    ${slots.map((s, i) => `<div class="rrow ${isPrimary && i === 0 ? 'key' : ''}">${s.map((r) => `
      <button data-act="rune" data-id="${r.id}"><img src="${esc(r.icon)}" class="${selected.includes(r.id) ? 'on' : ''}" alt="${esc(r.name)}" loading="lazy"></button>`).join('')}</div>`).join('')}
  </div>`;
}

async function applyRunesUI(championId, role, rank, replacePageId, page, mode) {
  try {
    const r = await api('/runes/apply', { method: 'POST', body: { championId: Number(championId), role, rank, replacePageId, page, mode } });
    closeModal();
    toast(`Runas listas en el cliente: ${r.name}${r.replaced && !/^LoL Mobile/.test(r.replaced) ? ` (reemplazó «${r.replaced}»)` : ''}`);
  } catch (e) {
    if (e.code === 'NO_SLOT') {
      S.pendingRunes = { championId, role, rank, page, mode };
      openModal(`
        <h3 class="gold-t" style="margin:0 0 6px">No hay espacio para otra página</h3>
        <p class="small muted">Elige qué página reemplazar. A partir de ahora la app reutilizará esa misma página y no tocará las demás.</p>
        <div style="display:grid;gap:8px">${e.pages.map((p) => `<button class="btn" data-act="replace-page" data-page="${p.id}">${esc(p.name)}${p.current ? ' <span class="small muted">(activa)</span>' : ''}</button>`).join('')}</div>
        <button class="btn ghost block mt" data-act="close-modal">Cancelar</button>`);
    } else {
      toast(e.message, true);
    }
  }
}

// ---------------------------------------------------------------------------
// Partidas
// ---------------------------------------------------------------------------

function renderMatches() {
  mount('matches', `<div class="row between" style="margin-bottom:10px"><h2 style="margin:0;font:700 34px/1 var(--display)">Partidas</h2><button class="btn sm" data-act="matches-refresh">Actualizar</button></div><div id="m-ana"></div><div id="m-list"></div>`);
  if (S.matches === null && !S.matchesLoading && S.live.connected) loadMatches();
  if (S.live.connected) patch('m-ana', analysisHtml());
  if (!S.live.connected) { patch('m-list', '<div class="empty">Abre League of Legends en tu PC para ver tus partidas.</div>'); return; }
  if (S.matchesErr) { patch('m-list', `<div class="empty bad-t">${esc(S.matchesErr)}</div>`); return; }
  if (!S.matches) { patch('m-list', '<div class="skel" style="height:60px"></div>'.repeat(5)); return; }
  if (!S.matches.length) { patch('m-list', '<div class="empty">No hay partidas recientes.</div>'); return; }

  const games = S.matches;
  const real = games.filter((g) => !g.remake);
  const wins = real.filter((g) => g.me.win).length;
  const k = real.reduce((s, g) => s + g.me.k, 0);
  const d = real.reduce((s, g) => s + g.me.d, 0);
  const a = real.reduce((s, g) => s + g.me.a, 0);
  const summary = real.length ? `
    <div class="card"><div class="stats3">
      <div class="stat"><b class="${wins / real.length >= 0.5 ? 'good-t' : 'bad-t'}">${Math.round((100 * wins) / real.length)}%</b><span>${wins}V ${real.length - wins}D</span></div>
      <div class="stat"><b>${((k + a) / Math.max(1, d)).toFixed(2)}</b><span>KDA</span></div>
      <div class="stat"><b>${(k / real.length).toFixed(1)}/${(d / real.length).toFixed(1)}/${(a / real.length).toFixed(1)}</b><span>Promedio</span></div>
    </div></div>` : '';

  patch('m-list', summary + games.map((g) => {
    const m = g.me;
    const cls = g.remake ? '' : m.win ? 'w' : 'l';
    const res = g.remake ? 'Remake' : m.win ? 'Victoria' : 'Derrota';
    const kda = ((m.k + m.a) / Math.max(1, m.d)).toFixed(2);
    const min = Math.max(1, g.duration / 60);
    return `<button class="match ${cls}" data-act="match-open" data-id="${g.gameId}">
      ${champIco(m.championId)}
      <div class="grow">
        <div class="row between"><span class="res">${res}</span><span class="small muted">${ago(g.created)}</span></div>
        <div class="row between"><span class="kda">${m.k}/${m.d}/${m.a} <span class="small muted">${kda} KDA</span></span><span class="small muted">${mmss(g.duration)}</span></div>
        <div class="small muted ellipsis">${esc(champName(m.championId))} · ${esc(g.queue)} · ${m.cs} CS (${(m.cs / min).toFixed(1)}/min)</div>
      </div>
    </button>`;
  }).join(''));
}

// ---- Análisis de tus últimas partidas ----
const GRADE_CLS = { A: 'good-t', B: 'blue-t', C: 'warn-t', D: 'bad-t' };
const fmtMetric = (k, v) => (k === 'kp' || k === 'dmg' ? `${Math.round(v * 100)}%` : k === 'dpm' ? `${(v * 10).toFixed(1)}/10min` : v.toFixed(k === 'vpm' ? 2 : 1));

function loadAnalysis() {
  S.analysis = 'loading';
  S.analysisErr = null;
  api('/analysis', { timeout: 90000 })
    .then((a) => { S.analysis = a; })
    .catch((e) => { S.analysis = null; S.analysisErr = e.message; })
    .finally(() => { if (S.tab === 'matches') render(); });
}

function analysisHtml() {
  if (S.analysis === null && !S.analysisErr) loadAnalysis();
  if (S.analysisErr) return `<div class="card"><div class="small bad-t">${esc(S.analysisErr)}</div><button class="btn sm mt" data-act="analysis-reload">Reintentar</button></div>`;
  if (!S.analysis || S.analysis === 'loading') return '<div class="card"><h3>Análisis</h3><div class="small muted">Revisando tus últimas 20 partidas…</div><div class="skel"></div></div>';
  const a = S.analysis.summary;
  if (!a.games) return '';
  const areas = a.areas.map((x) => `
    <div class="area"><span>${esc(x.label)}</span><span class="small muted">${fmtMetric(x.key, x.value)} / ${fmtMetric(x.key, x.bench)}</span><b class="${GRADE_CLS[x.grade]}">${x.grade}</b></div>`).join('');
  const tr = a.trend;
  const trend = tr ? `<div class="small mt">${tr.recentScore >= tr.olderScore + 3 ? 'Vas mejorando' : tr.recentScore <= tr.olderScore - 3 ? 'Tus últimas partidas fueron peores' : 'Vas estable'}: nota ${Math.round(tr.recentScore)} en las últimas 5 contra ${Math.round(tr.olderScore)} antes.</div>` : '';
  const champRow = (c) => `<div class="row" style="gap:8px;padding:4px 0">${champIco(c.championId, 'sm')}<div class="grow"><b>${esc(champName(c.championId))}</b>
    <div class="small muted">${c.games} partidas · <span class="${c.winrate >= 0.5 ? 'good-t' : 'bad-t'}">${Math.round(c.winrate * 100)}%</span> · KDA ${c.kda.toFixed(2)}</div></div></div>`;
  return `
    <div class="card">
      <div class="row between"><h3 style="margin:0">Tu nivel <small>últimas ${a.games} partidas</small></h3><span class="grade-big">${Math.round(a.avg.score)}</span></div>
      <div class="stats3 mt">
        <div class="stat"><b class="${a.winrate >= 0.5 ? 'good-t' : 'bad-t'}">${Math.round(a.winrate * 100)}%</b><span>${a.wins}V ${a.games - a.wins}D</span></div>
        <div class="stat"><b>${a.kda.toFixed(2)}</b><span>KDA</span></div>
        <div class="stat"><b>${a.avg.csm.toFixed(1)}</b><span>CS/min</span></div>
      </div>
      ${trend}
      <div class="small muted mt">Tu nivel por área (tú / referencia de tu rol)</div>${areas}
      <div class="small muted mt">Qué mejorar</div><ul class="reasons tips">${a.tips.map((t) => `<li class="b">${esc(t)}</li>`).join('')}</ul>
      ${a.strong.length ? `<div class="small good-t mt">Lo haces bien: ${a.strong.map(esc).join(', ')}</div>` : ''}
      ${a.champs.length ? `<details class="tipd"><summary>Tus campeones</summary>${a.champs.map(champRow).join('')}</details>` : ''}
      ${a.roles.length ? `<div class="small muted mt">Roles: ${a.roles.map((r) => `${ROLE_LABEL[r.role] || r.role} ${r.games} (${Math.round(r.winrate * 100)}%)`).join(' · ')}</div>` : ''}
    </div>`;
}

function gameAnalysisHtml(a) {
  if (!a || a.error) return '';
  const rows = Object.entries(a.grades).map(([k, x]) => `
    <div class="area"><span>${esc(x.label)}</span><span class="small muted">${fmtMetric(k, x.value)} / ${fmtMetric(k, x.bench)}</span><b class="${GRADE_CLS[x.grade]}">${x.grade}</b></div>`).join('');
  const o = a.opponent;
  const vs = o ? `
    <div class="small muted mt">Contra tu rival de línea (${esc(champName(o.championId))})</div>
    <div class="vs">
      ${[['CS', a.stats.cs, o.stats.cs], ['Oro', a.stats.gold, o.stats.gold], ['Daño', a.stats.dmg, o.stats.dmg], ['Visión', a.stats.vision, o.stats.vision], ['KDA', +a.stats.kda.toFixed(2), +o.stats.kda.toFixed(2)]]
    .map(([l, m, t]) => `<div><span class="small muted">${l}</span><b class="${m >= t ? 'good-t' : 'bad-t'}">${num(m)}</b><span class="small muted">vs ${num(t)}</span></div>`).join('')}
    </div>` : '';
  return `<div class="card mt"><div class="row between"><h3 style="margin:0">Tu partida</h3>${a.score != null ? `<span class="grade-big">${a.score}</span>` : ''}</div>
    ${rows}${vs}
    ${a.good.length ? `<div class="small good-t mt">Bien: ${a.good.map(esc).join(', ')}</div>` : ''}
    ${a.tips.length ? `<ul class="reasons tips">${a.tips.map((t) => `<li class="b">${esc(t)}</li>`).join('')}</ul>` : ''}
    <div class="small muted">Puesto en tu equipo: daño #${a.teamRank.dmg}, oro #${a.teamRank.gold}, visión #${a.teamRank.vision}</div></div>`;
}

async function loadMatches() {
  S.matchesLoading = true;
  S.matchesErr = null;
  try {
    S.matches = await api('/matches?count=20');
  } catch (e) {
    S.matchesErr = e.message;
    S.matches = [];
  }
  S.matchesLoading = false;
  if (S.tab === 'matches') render();
}

async function openMatch(id) {
  openModal('<div class="skel"></div><div class="skel"></div><div class="skel"></div>');
  try {
    const [g, ana] = await Promise.all([api(`/matches/${id}`), api(`/analysis/game/${id}`).catch(() => null)]);
    const team = (teamId) => g.players.filter((p) => p.teamId === teamId);
    const maxDmg = Math.max(1, ...g.players.map((p) => p.dmg));
    const row = (p) => `
      <div class="pl ${p.puuid && p.puuid === g.me.puuid ? 'me' : ''}">
        ${champIco(p.championId, 'sm')}
        <div style="min-width:0"><div class="ellipsis"><b>${esc(p.name || champName(p.championId))}</b></div>
          <div class="items" style="gap:2px">${p.items.filter(Boolean).map((it) => `<img src="${esc(itemImg(it))}" style="width:18px;height:18px;border-radius:4px" alt="">`).join('')}</div>
          <div class="bar" style="margin-top:3px;height:4px"><i style="width:${((100 * p.dmg) / maxDmg).toFixed(0)}%;background:var(--bad)"></i></div></div>
        <div style="text-align:right"><b>${p.k}/${p.d}/${p.a}</b><div class="small muted">${p.cs} CS · ${(p.dmg / 1000).toFixed(1)}k</div></div>
      </div>`;
    const block = (teamId) => {
      const ps = team(teamId);
      if (!ps.length) return '';
      const win = ps[0].win;
      return `<div class="team-h ${win ? 'good-t' : 'bad-t'}">${win ? 'Victoria' : 'Derrota'} · ${teamId === 100 ? 'Equipo azul' : 'Equipo rojo'}</div>${ps.map(row).join('')}`;
    };
    $('#sheet').innerHTML = `<div class="grab"></div>
      <div class="row between"><b>${esc(g.queue)}</b><span class="small muted">${mmss(g.duration)} · ${new Date(g.created).toLocaleString('es')}</span></div>
      ${gameAnalysisHtml(ana)}
      ${block(100)}${block(200)}
      <button class="btn ghost block mt" data-act="close-modal">Cerrar</button>`;
  } catch (e) {
    $('#sheet').innerHTML = `<div class="grab"></div><div class="bad-t">${esc(e.message)}</div><button class="btn ghost block mt" data-act="close-modal">Cerrar</button>`;
  }
}

// ---------------------------------------------------------------------------
// Ajustes
// ---------------------------------------------------------------------------

function renderSettings() {
  const st = S.meta.settings;
  mount('settings', `<div id="s-body"></div>`);
  const seg = (act, attr, cur, opts) => `<div class="roles" style="grid-template-columns:repeat(${opts.length},1fr)">${opts.map(([v, label]) => `
    <button class="chip ${cur === v ? 'on' : ''}" data-act="${act}" data-${attr}="${v}" style="font-family:var(--body);font-size:13.5px;letter-spacing:0">${label}</button>`).join('')}</div>`;
  patch('s-body', `
    <h2 style="font:700 34px/1 var(--display);margin:10px 2px 16px">Ajustes</h2>

    <div class="card">
      <h3>Datos de las recomendaciones</h3>
      <div class="field"><label for="s-rank">Runas, builds y picks se sacan de partidas de</label>
        <select id="s-rank" class="input" data-setting-select="rank">${S.meta.ranks.map((r) => `<option value="${r.id}" ${st.rank === r.id ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select></div>
      <div class="small muted">Maestro+ refleja lo que hacen los mejores jugadores. Esmeralda+ reúne más partidas y cambia menos de un día a otro. Datos de u.gg, parche ${esc(S.meta.patch || '?')}.</div>
      <label class="switch mt"><span>Recomendar solo campeones que tengo</span><input type="checkbox" data-setting="onlyOwned" ${st.onlyOwned ? 'checked' : ''}></label>
    </div>

    <div class="card">
      <h3>Al encontrar partida</h3>
      <label class="switch"><span>Aceptar automáticamente</span><input type="checkbox" data-setting="autoAccept" ${st.autoAccept ? 'checked' : ''}></label>
      <div class="field" style="margin:6px 0 4px"><label>Esperar <b id="s-delay-v" class="num" style="font-size:17px;color:var(--frost)">${st.acceptDelay}</b> s antes de aceptar</label>
        <input type="range" min="0" max="8" step="1" value="${st.acceptDelay}" data-setting-range="acceptDelay"></div>
    </div>

    <div class="card">
      <h3>Al fijar campeón</h3>
      <label class="switch"><span>Poner runas<br><span class="small muted">Tu página del campeón; si no tienes, la más usada</span></span><input type="checkbox" data-setting="autoRunes" ${st.autoRunes ? 'checked' : ''}></label>
      <label class="switch"><span>Poner hechizos recomendados<br><span class="small muted">Los que guardaste para un campeón se ponen siempre</span></span><input type="checkbox" data-setting="autoSpells" ${st.autoSpells ? 'checked' : ''}></label>
      <div class="small muted mt">Destello en</div>
      ${seg('flash-key', 'key', st.flashKey || '', [['D', 'D'], ['F', 'F'], ['', 'Como venga']])}
      <div class="small muted">Se aplica a los hechizos recomendados. Tus hechizos guardados respetan el orden que elegiste.</div>
    </div>

    ${autoPickHtml()}

    ${NATIVE ? `<div class="card">
      <h3>Avisos con la pantalla apagada</h3>
      <label class="switch"><span>Avisarme con el celular bloqueado<br><span class="small muted">Sonido y botón Aceptar al encontrar partida, y aviso cuando te toca elegir</span></span>
        <input type="checkbox" data-act="bg-toggle" ${bgWanted() ? 'checked' : ''}></label>
      ${S.bg && S.bg.enabled && S.bg.batteryOptimized ? `<div class="small warn-t mt">Android puede cortar la conexión para ahorrar batería. Quita la optimización para que el aviso llegue siempre.</div>
        <button class="btn block mt" data-act="bg-battery">Quitar optimización de batería</button>` : ''}
      ${S.bg && S.bg.enabled && !S.bg.batteryOptimized ? '<div class="small good-t mt">Activo. El aviso llegará aunque la pantalla esté apagada.</div>' : ''}
    </div>` : ''}

    <div class="card">
      <h3>${NATIVE ? 'Aviso en otro dispositivo' : 'Aviso con la pantalla apagada'}</h3>
      <p class="small muted" style="margin-top:0">${NATIVE ? 'Opcional, para que también suene en otro celular o tablet.' : 'Con el navegador cerrado esta página no puede sonar.'} Instala la app gratuita ntfy, suscríbete a un tema que solo tú conozcas y escríbelo aquí.</p>
      <div class="field"><label for="s-ntfy">Tema de ntfy</label>
        <input id="s-ntfy" class="input" value="${esc(st.ntfyTopic)}" placeholder="por ejemplo lol-akine-7f3k9q" autocomplete="off"></div>
      <div class="btns"><button class="btn" data-act="ntfy-save">Guardar tema</button><button class="btn ghost" data-act="ntfy-test" ${st.ntfyTopic ? '' : 'disabled'}>Enviar prueba</button></div>
    </div>

    <div class="card">
      <h3>Este celular</h3>
      <div class="small muted">Datos del juego ${esc(S.meta.version)}, ${S.meta.champions.length} campeones.${S.meta.mock ? ' <b class="warn-t">Modo simulado.</b>' : ''}</div>
      ${NATIVE ? '' : '<div class="small muted mt">Para tenerla como app: en Chrome abre el menú y elige «Agregar a la pantalla principal».</div>'}
      <button class="btn bad block mt" data-act="forget">Desvincular este celular</button>
    </div>`);
}

async function saveSetting(key, value) {
  try {
    S.meta.settings = await api('/settings', { method: 'PUT', body: { [key]: value } });
    if (key === 'rank') { S.champView = S.champView && { ...S.champView }; S.recKey = ''; }
    if (key === 'onlyOwned') S.recKey = '';
    render();
  } catch (e) {
    toast(e.message, true);
    render();
  }
}

// ---------------------------------------------------------------------------
// Runas propias: varias páginas por campeón, editor y biblioteca
// ---------------------------------------------------------------------------

const tree = (id) => S.meta.runes.find((t) => t.id === id);
const pagesOf = (champId) => (S.custom && Array.isArray(S.custom[champId]) ? S.custom[champId] : []);
const defaultPageOf = (champId) => { const l = pagesOf(champId); return l.find((p) => p.default) || l[0] || null; };
const pageName = (p) => String(p.name || '').replace(/^LoL Mobile: /, '');

/** Íconos de la piedra angular y del árbol secundario de una página. */
function pageKeys(p) {
  const key = S.perk[p.selectedPerkIds[0]];
  const sub = tree(p.subStyleId);
  return `<span class="keys">${key ? `<img src="${esc(key.icon)}" alt="">` : ''}${sub ? `<img src="${esc(sub.icon)}" alt="" style="width:18px;height:18px;margin-top:4px">` : ''}</span>`;
}

/**
 * Abre el editor.
 * from: { page } para editar una guardada, { base } para partir de una build de u.gg,
 *       { client } para copiar una página del cliente, o nada para empezar en blanco.
 */
function openRuneEditor(champId, from = {}) {
  const p = from.page || from.client;
  const src = p ? {
    name: pageName(p), primary: p.primaryStyleId, sub: p.subStyleId,
    perks: p.selectedPerkIds.slice(0, 4), sec: p.selectedPerkIds.slice(4, 6), shards: p.selectedPerkIds.slice(6, 9),
  } : from.base ? {
    name: `${champName(champId)}`, primary: from.base.primary, sub: from.base.sub,
    perks: from.base.primaryPerks.slice(0, 4), sec: from.base.subPerks.slice(0, 2), shards: from.base.shards.slice(0, 3),
  } : { name: `${champName(champId)}`, primary: 8000, sub: 8100, perks: [], sec: [], shards: [] };
  S.runeEd = {
    champId: Number(champId),
    pageId: from.page ? from.page.id : null,
    makeDefault: from.page ? !!from.page.default : !pagesOf(champId).length,
    info: src.perks[0] || null,
    ...src,
  };
  renderRuneEditor();
}

function renderRuneEditor() {
  const e = S.runeEd;
  if (!e) return;
  const P = tree(e.primary);
  const Sb = tree(e.sub);
  const treeBtns = (which, cur, disabled) => `<div class="row" style="gap:8px;flex-wrap:wrap">${S.meta.runes.map((t) => `
    <button class="treebtn ${cur === t.id ? 'on' : ''}" data-act="re-tree" data-which="${which}" data-id="${t.id}" ${t.id === disabled ? 'disabled' : ''} title="${esc(t.name)}" aria-label="${esc(t.name)}">
      <img src="${esc(t.icon)}" alt=""></button>`).join('')}</div>`;
  const rows = (t, from, sel, act) => (t ? t.slots.slice(from).map((s, i) => `<div class="rrow ${from === 0 && i === 0 ? 'key' : ''}">${s.map((r) => `
    <button data-act="${act}" data-row="${i + from}" data-id="${r.id}" aria-label="${esc(r.name)}"><img src="${esc(r.icon)}" class="${sel.includes(r.id) ? 'on' : ''}" alt=""></button>`).join('')}</div>`).join('') : '');
  const shardRows = S.meta.shardRows.map((row, i) => `<div class="rrow">${row.map((id) => `
    <button class="shardbtn ${e.shards[i] === id ? 'on' : ''}" data-act="re-shard" data-row="${i}" data-id="${id}">${esc(S.meta.shardNames[id] || id)}</button>`).join('')}</div>`).join('');

  const missing = [];
  const np = e.perks.filter(Boolean).length;
  if (np < 4) missing.push(`${4 - np} ${4 - np === 1 ? 'runa principal' : 'runas principales'}`);
  if (e.sec.length < 2) missing.push(`${2 - e.sec.length} ${2 - e.sec.length === 1 ? 'runa secundaria' : 'runas secundarias'}`);
  const ns = e.shards.filter(Boolean).length;
  if (ns < 3) missing.push(`${3 - ns} ${3 - ns === 1 ? 'fragmento' : 'fragmentos'}`);
  const complete = !missing.length;
  const info = e.info && S.perk[e.info];

  openModal(`
    <div class="row between"><h3 style="margin:0;font:600 24px/1 var(--display)">${e.pageId ? 'Editar página' : 'Nueva página'}</h3>
      <button class="btn sm ghost" data-act="close-modal" aria-label="Cerrar">Cerrar</button></div>
    <div class="small muted" style="margin-top:4px">${esc(champName(e.champId))}</div>
    <input id="re-name" class="input mt" maxlength="30" value="${esc(e.name)}" placeholder="Nombre, p. ej. Contra AD" aria-label="Nombre de la página">

    <div class="edsec"><div class="lbl">Árbol principal</div>${treeBtns('primary', e.primary, -1)}
      <div class="tree ed mt">${rows(P, 0, e.perks, 're-perk')}</div></div>
    <div class="runeinfo">${info ? `<b>${esc(info.name)}</b>${esc(info.desc)}` : 'Toca una runa para ver qué hace.'}</div>

    <div class="edsec"><div class="lbl">Árbol secundario · dos runas de filas distintas</div>${treeBtns('sub', e.sub, e.primary)}
      <div class="tree ed mt">${rows(Sb, 1, e.sec, 're-sec')}</div></div>

    <div class="edsec"><div class="lbl">Fragmentos</div><div class="tree">${shardRows}</div></div>

    <label class="switch mt"><span>Usarla al fijar a ${esc(champName(e.champId))}<br><span class="small muted">Se pone sola si tienes activado «Poner runas al fijar»</span></span>
      <input type="checkbox" id="re-default" ${e.makeDefault ? 'checked' : ''}></label>
    ${complete ? '' : `<div class="small warn-t">Falta: ${missing.join(', ')}.</div>`}
    <div class="btns mt">
      <button class="btn gold" data-act="re-save" ${complete ? '' : 'disabled'}>${e.pageId ? 'Guardar cambios' : 'Guardar página'}</button>
      <button class="btn" data-act="re-apply" ${complete && S.live.connected ? '' : 'disabled'}>Ponerla en el cliente</button>
    </div>
    ${e.pageId ? '<button class="btn bad block mt" data-act="re-delete">Borrar página</button>' : ''}`);
}

function runeEdPage() {
  const e = S.runeEd;
  const name = ($('#re-name') && $('#re-name').value.trim()) || e.name;
  const def = $('#re-default');
  return {
    name, primaryStyleId: e.primary, subStyleId: e.sub, selectedPerkIds: [...e.perks, ...e.sec, ...e.shards],
    pageId: e.pageId || undefined, makeDefault: def ? def.checked : e.makeDefault,
  };
}

/** Guarda lo escrito en el nombre y el interruptor antes de volver a dibujar el editor. */
function keepEdInputs() {
  const e = S.runeEd;
  if (!e) return e;
  const n = $('#re-name');
  if (n) e.name = n.value;
  const d = $('#re-default');
  if (d) e.makeDefault = d.checked;
  return e;
}

/** Tarjeta "Tus páginas" de un campeón. */
function myPagesHtml(champId, base) {
  const list = pagesOf(champId);
  const connected = S.live.connected;
  const rows = list.map((p) => `
    <div class="pagerow">${pageKeys(p)}
      <div class="grow"><b class="ellipsis">${esc(pageName(p))}</b>${p.default ? '<span class="badge">Al fijar</span>' : ''}
        <div class="small muted ellipsis">${p.selectedPerkIds.slice(0, 4).map((id) => (S.perk[id] || {}).name).filter(Boolean).map(esc).join(', ')}</div></div>
      <button class="btn sm" data-act="page-use" data-champ="${champId}" data-page="${esc(p.id)}" ${connected ? '' : 'disabled'}>Usar</button>
      <button class="btn sm ghost" data-act="page-edit" data-champ="${champId}" data-page="${esc(p.id)}">Editar</button>
    </div>`).join('');
  return `
    <div class="card">
      <h3>Tus páginas <small>${list.length ? `${list.length} de 6` : 'ninguna todavía'}</small></h3>
      ${rows || '<div class="small muted">Crea tus propias páginas para este campeón, por ejemplo una contra daño físico y otra contra daño mágico. La que marques se pone sola al fijarlo.</div>'}
      <div class="btns mt">
        <button class="btn" data-act="page-new" data-champ="${champId}" data-base="${base ? 1 : ''}" ${list.length >= 6 ? 'disabled' : ''}>${base ? 'Nueva a partir de esta' : 'Nueva página'}</button>
        <button class="btn ghost" data-act="page-import" data-champ="${champId}" ${connected && list.length < 6 ? '' : 'disabled'}>Copiar del cliente</button>
      </div>
    </div>`;
}

async function openClientPages(champId) {
  openModal('<div class="skel"></div><div class="skel"></div>');
  try {
    const pages = await api('/runes/client');
    S.clientPages = pages;
    $('#sheet').innerHTML = `<div class="grab"></div>
      <h3 style="margin:0 0 4px;font:600 24px/1 var(--display)">Copiar una página del cliente</h3>
      <div class="small muted">Se abre en el editor para que la ajustes y la guardes para ${esc(champName(champId))}.</div>
      <div class="mt">${pages.length ? pages.map((p) => `
        <button class="pagerow" style="width:100%;background:none;border:0;border-top:1px solid var(--seam);text-align:left;cursor:pointer" data-act="page-from-client" data-champ="${champId}" data-page="${p.id}">
          ${pageKeys(p)}<div class="grow"><b>${esc(p.name)}</b>${p.current ? '<span class="badge">Activa</span>' : ''}</div></button>`).join('') : '<div class="empty">No hay páginas completas en el cliente.</div>'}</div>
      <button class="btn ghost block mt" data-act="close-modal">Cancelar</button>`;
  } catch (e) {
    $('#sheet').innerHTML = `<div class="grab"></div><div class="bad-t">${esc(e.message)}</div><button class="btn ghost block mt" data-act="close-modal">Cerrar</button>`;
  }
}

// ---------------------------------------------------------------------------
// Hechizos de invocador
// ---------------------------------------------------------------------------

const SWAP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4 3 8l4 4V9h10V7H7zm10 8v3H7v2h10v3l4-4z"/></svg>';

/**
 * Selector de hechizo. target: 'live' (selección de campeones) o 'champ' (guardar para un campeón).
 */
function openSpellPicker(slot, cur, target = 'live', champId = 0) {
  const want = target === 'live' && S.live.champSelect && S.live.champSelect.mode === 'aram' ? 'ARAM' : 'CLASSIC';
  const spells = Object.values(S.meta.spells).filter((x) => !x.modes || x.modes.includes(want)).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  S.spellPick = { slot, cur, target, champId };
  openModal(`
    <div class="row between"><h3 style="margin:0;font:600 24px/1 var(--display)">Hechizo en ${slot === 1 ? 'D' : 'F'}</h3><button class="btn sm ghost" data-act="close-modal">Cerrar</button></div>
    <div class="small muted" style="margin-top:4px">Si eliges el que ya está en la otra tecla, se intercambian.</div>
    <div class="grid mt">${spells.map((s) => `
      <button class="tile ${[cur.spell1Id, cur.spell2Id].includes(s.id) ? 'on' : ''}" data-act="spell-set" data-id="${s.id}">
        <img src="${esc(s.img)}" alt=""><span>${esc(s.name)}</span></button>`).join('')}</div>`);
}

/** Dos botones (D y F) con el botón para intercambiarlos en medio. */
function spellPair(a, b, actPick, actSwap, extra = '') {
  const one = (slot, id) => {
    const s = S.meta.spells[id];
    return `<button class="spellbtn" data-act="${actPick}" data-slot="${slot}" ${extra}><span class="key">${slot === 1 ? 'D' : 'F'}</span>${s ? `<img src="${esc(s.img)}" alt="">` : '<span class="ph">?</span>'}<span class="small ellipsis">${s ? esc(s.name) : 'Elegir'}</span></button>`;
  };
  return `<div class="row" style="gap:6px">${one(1, a)}<button class="swapbtn" data-act="${actSwap}" ${extra} title="Intercambiar D y F" aria-label="Intercambiar D y F">${SWAP_ICON}</button>${one(2, b)}</div>`;
}

function spellsHtml(me) {
  return spellPair(me.spell1Id, me.spell2Id, 'spell-pick', 'spell-swap');
}

/** Tarjeta "Tus hechizos" de un campeón (se ponen solos al fijarlo). */
function mySpellsHtml(champId, recommended) {
  const saved = S.spellsSaved && S.spellsSaved[champId];
  const pair = saved || recommended || [4, 14];
  return `
    <div class="card">
      <h3>Tus hechizos <small>${saved ? 'se ponen solos al fijarlo' : 'sin guardar'}</small></h3>
      ${spellPair(pair[0], pair[1], 'cspell-pick', 'cspell-swap', `data-champ="${champId}"`)}
      <div class="small muted mt">${saved ? 'Cambia uno o intercambia D y F y se guarda al momento.' : 'Toca uno para elegir y guardar tus hechizos para este campeón.'}</div>
      ${saved ? `<button class="btn ghost block mt" data-act="cspell-clear" data-champ="${champId}">Usar los recomendados</button>` : ''}
    </div>`;
}

async function saveChampSpells(champ, a, b) {
  const r = await run(() => api(`/spells/custom/${champ}`, { method: 'PUT', body: { spell1Id: a, spell2Id: b } }), 'Hechizos guardados');
  if (r) { S.spellsSaved = S.spellsSaved || {}; S.spellsSaved[champ] = r; render(); }
}

// ---------------------------------------------------------------------------
// Partida (plan: rangos, winrates, consejos y build contra este equipo)
// ---------------------------------------------------------------------------

const IN_GAME = ['GameStart', 'InProgress', 'Reconnect'];

function loadGame(force) {
  const key = `${S.live.phase}:${S.gameRank}`;
  if (!force && S.game && S.game.key === key) return;
  S.game = { key, data: null, err: null };
  api(`/game?rank=${S.gameRank}`, { timeout: 45000 })
    .then((d) => { if (S.game && S.game.key === key) S.game.data = d; })
    .catch((e) => { if (S.game && S.game.key === key) S.game.err = e.message; })
    .finally(() => { if (S.tab === 'draft') render(); });
}

// ---- Premades, rachas y maestría ----
const PREMADE_COLORS = ['#e7a83b', '#4fb7ff', '#c77dff', '#3ecf8e'];
/** { clave: número de grupo } */
function premadeIndex(groups, toKey) {
  const out = {};
  groups.forEach((g, i) => g.keys.forEach((k) => { out[toKey(k)] = i; }));
  return out;
}
function premadeBadge(i) {
  if (i == null) return '';
  return ` <span class="premade" style="--pc:${PREMADE_COLORS[i % PREMADE_COLORS.length]}" title="Juegan juntos">dúo</span>`;
}
function scoutHtml(sc) {
  if (!sc) return '';
  const bits = [];
  if (sc.recent && sc.recent.games) bits.push(`<span class="muted">Últimas ${sc.recent.games}: ${Math.round((100 * sc.recent.wins) / sc.recent.games)}%</span>`);
  if (sc.champ && sc.champ.games) bits.push(`<span class="muted">${sc.champ.games} con él</span>`);
  if (sc.champ && sc.champ.mastery && sc.champ.mastery.points) bits.push(`<span class="muted">M${sc.champ.mastery.level} · ${num(Math.round(sc.champ.mastery.points / 1000))}k</span>`);
  const tags = (sc.tags || []).map((t) => `<span class="tag ${t.good ? 'g' : t.bad ? 'b' : ''}">${esc(t.text)}</span>`).join('');
  return `<div class="scout">${bits.join(' · ')}${tags ? `<div class="tags">${tags}</div>` : ''}</div>`;
}

// ---- Partida en vivo (marcador, timers, siguiente objeto y hechizos rivales) ----
function liveHtml(ig) {
  const now = gameNow() || ig.time;
  const A = ig.teams.ally;
  const E = ig.teams.enemy;
  const diff = A.gold - E.gold;
  const dragons = (list) => list.map((t) => `<i class="drag d-${esc(t)}" title="${esc(t)}"></i>`).join('');
  const timers = ig.timers.map((t) => `
    <div class="timer"><div><b>${esc(t.label)}</b>${t.info ? `<div class="small muted">${esc(t.info)}</div>` : ''}</div>
      <span class="tt ${t.at - now <= 0 ? 'up' : ''}" data-obj-at="${t.at}" data-until="${t.until || ''}">${objText(t.at, t.until)}</span></div>`).join('');
  const next = ig.next ? `
    <div class="row mt nextitem"><img src="${esc(itemImg(ig.next.id))}" alt=""><div class="grow"><b>Siguiente: ${esc(ig.next.name)}</b>
      <div class="small ${ig.next.missing ? 'muted' : 'good-t'}">${ig.next.missing ? `Te faltan ${num(ig.next.missing)} de oro (tienes ${num(ig.me.gold)})` : 'Ya te alcanza'}</div></div></div>` : '';

  const row = (p) => {
    const sp = p.side === 'enemy' ? p.spells.map((x, i) => {
      if (!x) return '';
      const key = `${p.name}:${i}`;
      const end = S.cds[key] || 0;
      const sx = S.meta.spells[x.id];
      const left = end - now;
      return `<button class="spcd ${left > 0 ? 'oncd' : ''}" data-act="cd" data-key="${esc(key)}" data-cd="${x.cd}">${sx ? `<img src="${esc(sx.img)}" alt="">` : ''}<span data-cd-end="${end}">${left > 0 ? Math.ceil(left) : ''}</span></button>`;
    }).join('') : '';
    return `<div class="sb ${p.me ? 'me' : ''} ${p.dead ? 'dead' : ''}">
      <div class="sbc">${champIco(p.championId, 'sm')}<span class="lvl">${p.level}</span></div>
      <div class="grow" style="min-width:0"><div class="row between"><b class="ellipsis">${esc(p.me ? 'Tú' : p.name)}</b><span class="kda">${p.k}/${p.d}/${p.a}</span></div>
        <div class="row between"><div class="items mini">${p.items.slice(0, 7).map((id) => `<img src="${esc(itemImg(id))}" alt="">`).join('')}</div>
        <span class="small muted">${p.cs} CS${p.dead ? ` · <b class="bad-t">muerto ${p.respawn}s</b>` : ''}</span></div></div>
      ${sp ? `<div class="spells">${sp}</div>` : ''}</div>`;
  };
  const ally = ig.players.filter((p) => p.side === 'ally');
  const enemy = ig.players.filter((p) => p.side === 'enemy');
  return `
    <div class="card live">
      <div class="row between"><h3 style="margin:0">Partida en curso</h3><span class="clock sm" data-gclock>${mmss(now)}</span></div>
      <div class="score mt">
        <div><b>${A.kills}</b><span>tu equipo</span></div>
        <div><b class="${diff >= 0 ? 'good-t' : 'bad-t'}">${diff >= 0 ? '+' : '−'}${Math.abs(diff / 1000).toFixed(1)}k</b><span>de oro en objetos</span></div>
        <div><b>${E.kills}</b><span>rivales</span></div>
      </div>
      <div class="objgrid mt">
        <span></span><span class="lbl r">Tuyo</span><span class="lbl r">Rival</span>
        <span class="lbl">Torres</span><b>${A.towers}</b><b>${E.towers}</b>
        <span class="lbl">Dragones</span><b>${A.dragons.length} ${dragons(A.dragons)}</b><b>${dragons(E.dragons)} ${E.dragons.length}</b>
        <span class="lbl">Larvas</span><b>${A.grubs}</b><b>${E.grubs}</b>
        <span class="lbl">Barones</span><b>${A.barons}</b><b>${E.barons}</b>
      </div>
      ${ig.soul ? `<div class="small mt ${ig.soul === 'ally' ? 'good-t' : 'bad-t'}">${ig.soul === 'ally' ? 'Tu equipo tiene el alma del dragón' : 'El rival tiene el alma del dragón'}</div>` : ''}
      ${next}
    </div>
    <div class="card"><h3>Objetivos <small>tiempos aproximados</small></h3>${timers}</div>
    <div class="card"><h3>Marcador</h3><div class="small muted" style="margin:-6px 0 8px">Toca el hechizo de un rival cuando lo use para ver cuándo lo recupera.</div>
      <div class="small muted">Tu equipo</div>${ally.map(row).join('')}
      <div class="small muted mt">Rivales</div>${enemy.map(row).join('')}
    </div>`;
}

function playerLine(p) {
  const r = p.rank;
  const rk = r && r.tier ? `${TIERS[r.tier] || r.tier}${['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(r.tier) ? '' : ' ' + r.division}` : r ? 'Sin rango' : '';
  const games = r ? r.wins + r.losses : 0;
  const wr = games ? Math.round((100 * r.wins) / games) : null;
  const cw = p.champ ? `<span class="${p.champ.winrate >= 0.5 ? 'good-t' : 'bad-t'}">${pct(p.champ.winrate)}</span> con su campeón` : '';
  return [rk && `<b>${esc(rk)}</b>${wr != null ? ` <span class="${wr >= 50 ? 'good-t' : 'bad-t'}">${wr}%</span> <span class="muted">(${games})</span>` : ''}`, cw].filter(Boolean).join(' · ');
}

function renderGame() {
  mount('game', `<div id="g-live"></div><div id="g-body"></div>`);
  patch('g-live', S.live.ingame ? liveHtml(S.live.ingame) : '');
  loadGame();
  const g = S.game;
  if (g.err) { patch('g-body', `<div class="card"><div class="bad-t">${esc(g.err)}</div><button class="btn mt" data-act="game-reload">Reintentar</button></div>`); return; }
  const d = g.data;
  if (!d) { patch('g-body', '<div class="card"><div class="skel"></div><div class="skel"></div><div class="skel" style="height:140px"></div></div>'); return; }

  const head = `
    <div class="card">
      <div class="row between"><h3 style="margin:0">Tu partida</h3>
        <div class="chips">${d.mode && d.mode !== 'sr' ? '' : ['master_plus', S.meta.settings.rank].filter((v, i, a) => a.indexOf(v) === i).map((r) => `<button class="chip ${S.gameRank === r ? 'on' : ''}" data-act="game-rank" data-rank="${r}">${esc(rankLabel(r).replace(' (top jugadores)', ''))}</button>`).join('')}</div></div>
      <div class="row mt">${champIco(d.me.championId)}${d.mode === 'sr' || !d.mode ? `<b>vs</b>${d.laneOpponent ? champIco(d.laneOpponent) : '<div class="ph">?</div>'}` : ''}
        <div class="grow"><b>${esc(champName(d.me.championId))}</b> ${d.roleLabel ? `<span class="role">${esc(d.roleLabel)}</span>` : ''}
          ${d.matchup ? `<div class="small">Ganas el <b class="${d.matchup.winrate >= 0.5 ? 'good-t' : 'bad-t'}">${pct(d.matchup.winrate)}</b> contra ${esc(champName(d.laneOpponent))} <span class="muted">(${num(d.matchup.games)} partidas)</span></div>` : d.laneOpponent ? `<div class="small muted">Pocos datos contra ${esc(champName(d.laneOpponent))}</div>` : ''}
          ${d.me.champ ? `<div class="small muted">${pct(d.me.champ.winrate)} de victorias de ${esc(champName(d.me.championId))} en general</div>` : ''}</div></div>
    </div>`;

  const groupOf = premadeIndex(d.premades || [], (k) => k);
  const team = (list, title, keys) => `<div><h3>${title}</h3>${list.map((p, i) => `
    <div class="slot ${p.me ? 'me' : ''}">${champIco(p.championId)}<div class="grow" style="min-width:0">
      <div class="nm ellipsis">${esc(p.name || champName(p.championId))}${premadeBadge(groupOf[keys[i]])}</div>
      <div class="small muted ellipsis">${p.role && ROLE_SHORT[p.role] ? `<span class="role">${ROLE_SHORT[p.role]}</span> ` : ''}${playerLine(p)}</div>
      ${scoutHtml(p.scout)}</div></div>`).join('')}</div>`;
  const allyList = [{ ...d.me, me: true, name: 'Tú' }, ...d.allies];
  const teams = `<div class="card"><div class="teams stack">${team(allyList, 'Tu equipo', ['me', ...d.allies.map((_, i) => `a${i}`)])}${team(d.enemies, 'Rivales', d.enemies.map((_, i) => `e${i}`))}</div>
    <div class="small muted mt">Rango Solo/Dúo, winrate de la temporada (partidas), winrate de su campeón y lo que muestran sus últimas 20 partidas. Los del mismo color jugaron juntos varias veces (dúo o premade).</div></div>`;

  const tips = d.tips;
  const tipList = (arr) => arr.map((t) => `<li class="${t.good ? 'g' : t.bad ? 'b' : ''}">${esc(t.text || t)}</li>`).join('');
  const tipsHtml = `
    <div class="card"><h3>Consejos</h3>
      ${tips.general.length ? `<ul class="reasons tips">${tipList(tips.general)}</ul>` : ''}
      ${tips.enemies.filter((e) => e.tips.length).map((e) => `
        <details class="tipd" ${e.championId === d.laneOpponent ? 'open' : ''}><summary>${champIco(e.championId, 'sm')} Contra ${esc(champName(e.championId))}${e.championId === d.laneOpponent ? ' <span class="small gold-t">(tu línea)</span>' : ''}</summary>
          <ul class="reasons tips">${tipList(e.tips)}</ul></details>`).join('')}
      ${tips.mine.length ? `<details class="tipd"><summary>${champIco(d.me.championId, 'sm')} Jugando ${esc(champName(d.me.championId))}</summary><ul class="reasons tips">${tipList(tips.mine)}</ul></details>` : ''}
    </div>`;

  const b = d.build;
  const items = (ids) => (ids || []).filter(Boolean).map((id) => `<img src="${esc(itemImg(id))}" alt="${esc((S.meta.items[id] || {}).name || id)}" title="${esc((S.meta.items[id] || {}).name || '')}" data-act="item" data-id="${id}">`).join('');
  const buildHtml = b ? `
    <div class="card"><h3>Build ${b.mode && b.mode !== 'sr' ? 'de ' + (b.mode === 'aram' ? 'ARAM' : 'Arena') : 'de ' + esc(rankLabel(b.rank).replace(' (top jugadores)', ''))} <small>${pct(b.winrate)} · ${num(b.games)} partidas</small></h3>
      <div class="row">${runeMini(b)}<div class="grow small muted">${b.runes.primaryPerks.map((id) => (S.perk[id] || {}).name).filter(Boolean).join(' · ')}</div></div>
      <div class="small muted mt">Inicio</div><div class="items">${items(b.start)}</div>
      <div class="small muted mt">Objetos clave</div><div class="items">${items(b.core)}</div>
      ${b.options.length ? `<div class="small muted mt">Después</div>${b.options.map((o, i) => `<div class="items" style="margin-top:4px"><span class="arrow">${i + 4}.º</span>${items(o)}</div>`).join('')}` : ''}
      ${b.skills.priority ? `<div class="small muted mt">Habilidades · <b class="gold-t">${esc(b.skills.priority.split('').join(' › '))}</b></div>` : ''}
    </div>` : '';
  const adjust = d.adjust.length ? `
    <div class="card"><h3>Contra este equipo</h3>${d.adjust.map((a) => `
      <div class="adj"><div class="row between"><b>${esc(a.title)}</b><div class="items">${items(a.items)}</div></div><div class="small muted">${esc(a.reason)}</div></div>`).join('')}
    </div>` : `<div class="card"><h3>Contra este equipo</h3><div class="small muted">Su composición es equilibrada: la build normal funciona bien.</div></div>`;

  patch('g-body', head + adjust + buildHtml + tipsHtml + teams + `<button class="btn ghost block" data-act="game-reload">Actualizar</button>`);
}

// ---------------------------------------------------------------------------
// Selección automática (ajustes)
// ---------------------------------------------------------------------------

function autoPickHtml() {
  const st = S.meta.settings;
  const role = S.poolRole;
  const pool = (st.pool && st.pool[role]) || [];
  const champs = (ids, act) => ids.map((id) => `<button class="poolc" data-act="${act}" data-id="${id}" aria-label="Quitar ${esc(champName(id))}">${champIco(id)}<span>${esc(champName(id))}</span><i>×</i></button>`).join('');
  return `
    <div class="card" id="auto-pick">
      <h3>Elegir campeón automáticamente</h3>
      <label class="switch"><span>Activado<br><span class="small muted">Muestra el campeón al empezar tu turno y lo fija al final. Si eliges otro, se respeta el tuyo.</span></span>
        <input type="checkbox" data-setting="autoPick" ${st.autoPick ? 'checked' : ''}></label>
      <div class="roles mt" style="grid-template-columns:1fr 1fr">
        <button class="chip ${st.pickMode !== 'pool' ? 'on' : ''}" data-act="pick-mode" data-mode="best" style="font-family:var(--body);font-size:13.5px;letter-spacing:0">Cualquiera que tenga</button>
        <button class="chip ${st.pickMode === 'pool' ? 'on' : ''}" data-act="pick-mode" data-mode="pool" style="font-family:var(--body);font-size:13.5px;letter-spacing:0">Solo mi champion pool</button>
      </div>
      <div class="small muted">${st.pickMode === 'pool'
    ? 'Elige el mejor de tu pool para ese draft según el rival, tus aliados y la composición. Si el rol no tiene pool, usa todos tus campeones.'
    : 'Elige el mejor para ese draft entre todos los campeones que tienes.'}</div>

      <div class="small muted" style="margin-top:16px">Champion pool</div>
      <div class="roles" style="grid-template-columns:repeat(5,1fr)">${ROLES.map((r) => `<button class="chip ${role === r ? 'on' : ''}" data-act="pool-role" data-role="${r}">${ROLE_SHORT[r]}${(st.pool[r] || []).length ? ` ${st.pool[r].length}` : ''}</button>`).join('')}</div>
      <div class="pool">${champs(pool, 'pool-del')}<button class="poolc add" data-act="pool-add"><span class="ph">+</span><span>Agregar</span></button></div>

      <div class="field" style="margin-top:16px"><label>Fijar cuando queden <b id="s-lock-v" class="num" style="font-size:17px;color:var(--frost)">${st.lockAt}</b> s del turno</label>
        <input type="range" min="3" max="25" step="1" value="${st.lockAt}" data-setting-range="lockAt" data-out="s-lock-v"></div>
    </div>

    <div class="card">
      <h3>Banear automáticamente</h3>
      <label class="switch"><span>Activado<br><span class="small muted">Banea al primero de tu lista que siga libre. Sin lista, al más fuerte de tu línea.</span></span>
        <input type="checkbox" data-setting="autoBan" ${st.autoBan ? 'checked' : ''}></label>
      <div class="pool">${champs(st.banList || [], 'ban-del')}<button class="poolc add" data-act="ban-add"><span class="ph">+</span><span>Agregar</span></button></div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Avisos en segundo plano (APK)
// ---------------------------------------------------------------------------

const bgWanted = () => { try { return localStorage.getItem('lolm_bg') !== 'off'; } catch { return true; } };

async function syncBackgroundAlerts() {
  const p = plugin('LolAlerts');
  if (!p || !S.server || !S.token) return;
  try {
    if (bgWanted()) await p.start({ server: S.server, token: S.token });
    else await p.stop();
    S.bg = await p.status();
  } catch { S.bg = null; }
  if (S.tab === 'settings') render();
}

// ---------------------------------------------------------------------------
// Selector de campeones
// ---------------------------------------------------------------------------

function openPicker({ title, exclude = [], onPick, allowClear = false, role = '' }) {
  S.picker = { onPick, exclude: new Set(exclude), q: '', role };
  openModal(`
    <div class="row between"><b>${esc(title)}</b>${allowClear ? '<button class="btn sm bad" data-act="pick-clear">Quitar</button>' : ''}</div>
    <input id="pq" class="input mt" placeholder="Buscar campeón…" autocomplete="off" enterkeyhint="search">
    <div class="chips scroll mt" id="p-roles"></div>
    <div id="p-grid" class="mt"></div>`);
  updatePicker();
}

function updatePicker() {
  const p = S.picker;
  if (!p) return;
  $('#p-roles').innerHTML = ['', ...ROLES].map((r) => `<button class="chip ${p.role === r ? 'on' : ''}" data-act="p-role" data-role="${r}">${r ? ROLE_LABEL[r] : 'Todos'}</button>`).join('');
  $('#p-grid').innerHTML = champGrid(p, 'pick', p.exclude);
}

function usedInChampSelect() {
  const cs = S.live.champSelect;
  if (!cs) return [];
  return [...cs.team.filter((p) => !p.isMe).map((p) => p.championId), ...cs.enemies.map((p) => p.championId), ...cs.bans.map((b) => b.championId)].filter(Boolean);
}

// ---------------------------------------------------------------------------
// Acciones (delegación de eventos)
// ---------------------------------------------------------------------------

const ACTIONS = {
  tab: (d) => setTab(d.tab),
  accept: () => run(() => api('/accept', { method: 'POST' })),
  decline: () => run(() => api('/decline', { method: 'POST' })),
  'queue-start': () => run(() => api('/queue/start', { method: 'POST' })),
  'queue-stop': () => run(() => api('/queue/stop', { method: 'POST' })),

  role: (d) => {
    const lb = S.live.lobby;
    if (!lb) return;
    let first = lb.first || 'fill';
    let second = lb.second || 'fill';
    if (d.slot === 'first') {
      if (d.role === second) second = first;
      first = d.role;
    } else {
      if (d.role === first) first = second;
      second = d.role;
    }
    if (first !== 'fill' && (!second || second === first)) second = ROLES.find((r) => r !== first);
    run(() => api('/lobby/roles', { method: 'PUT', body: { first, second } }));
  },

  'cs-choose': (d) => {
    const type = d.type || 'pick';
    openPicker({
      title: type === 'ban' ? 'Elige a quién banear' : 'Elige tu campeón',
      exclude: usedInChampSelect(),
      onPick: (id) => run(() => api('/champselect/hover', { method: 'POST', body: { championId: id, type } })),
    });
  },
  'cs-hover': (d) => run(() => api('/champselect/hover', { method: 'POST', body: { championId: Number(d.id), type: 'pick' } }), `Mostrando a ${champName(Number(d.id))}`),
  'cs-lock': (d) => run(() => api('/champselect/lock', { method: 'POST', body: { championId: d.id ? Number(d.id) : 0, type: d.type || 'pick' } })),
  swap: (d) => run(() => api('/champselect/swap', { method: 'POST', body: { kind: d.kind, id: Number(d.id), op: d.op } })),
  'apply-runes': (d) => applyRunesUI(d.id, d.role, d.rank, undefined, undefined, d.mode),
  bench: (d) => run(() => api('/champselect/bench', { method: 'POST', body: { championId: Number(d.id) } }), `Tomaste a ${champName(Number(d.id))}`),
  reroll: () => run(() => api('/champselect/reroll', { method: 'POST' })).then(() => { S.aramKey = ''; }),
  cd: (d) => {
    const now = gameNow();
    if ((S.cds[d.key] || 0) > now) delete S.cds[d.key]; else S.cds[d.key] = now + Number(d.cd || 300);
    patched.delete('g-live');
    render();
  },
  'analysis-reload': () => { S.analysis = null; render(); },
  'replace-page': (d) => { const p = S.pendingRunes; if (p) applyRunesUI(p.championId, p.role, p.rank, d.page, p.page, p.mode); },
  'apply-custom': (d) => {
    const pg = defaultPageOf(d.id);
    if (pg) applyRunesUI(d.id, null, null, undefined, { ...pg, name: pageName(pg) });
  },
  'page-use': (d) => {
    const pg = pagesOf(d.champ).find((p) => p.id === d.page);
    if (pg) applyRunesUI(d.champ, null, null, undefined, { ...pg, name: pageName(pg) });
  },
  'page-edit': (d) => {
    const pg = pagesOf(d.champ).find((p) => p.id === d.page);
    if (pg) openRuneEditor(d.champ, { page: pg });
  },
  'page-new': (d) => {
    const b = d.base ? (S.champView && S.champView.build) || (S.mine && S.mine.build) : null;
    openRuneEditor(d.champ, b && b.runes.valid ? { base: b.runes } : {});
  },
  'page-import': (d) => openClientPages(Number(d.champ)),
  'page-from-client': (d) => {
    const p = (S.clientPages || []).find((x) => String(x.id) === String(d.page));
    if (p) openRuneEditor(d.champ, { client: p });
  },
  'mine-rank': (d) => { S.mineRank = d.rank; renderDraft(); },
  'rune-edit': (d) => {
    const id = Number(d.id);
    const saved = defaultPageOf(id);
    if (saved && d.src !== 'new') return openRuneEditor(id, { page: saved });
    const b = d.src === 'champ' ? S.champView && S.champView.build : S.mine && S.mine.build;
    openRuneEditor(id, b && b.runes.valid ? { base: b.runes } : {});
  },
  're-tree': (d) => {
    const e = keepEdInputs();
    const id = Number(d.id);
    if (d.which === 'primary') {
      if (e.primary !== id) {
        e.primary = id;
        e.perks = [];
        e.info = null;
        if (e.sub === id) { e.sub = S.meta.runes.find((t) => t.id !== id).id; e.sec = []; }
      }
    } else if (e.sub !== id) { e.sub = id; e.sec = []; }
    renderRuneEditor();
  },
  're-perk': (d) => { const e = keepEdInputs(); e.perks[Number(d.row)] = Number(d.id); e.info = Number(d.id); renderRuneEditor(); },
  're-sec': (d) => {
    const e = keepEdInputs();
    const id = Number(d.id);
    const row = Number(d.row);
    const rowOf = (x) => tree(e.sub).slots.findIndex((sl) => sl.some((r) => r.id === x));
    e.sec = e.sec.filter((x) => rowOf(x) !== row);
    e.sec.push(id);
    if (e.sec.length > 2) e.sec.shift();
    e.info = id;
    renderRuneEditor();
  },
  're-shard': (d) => { const e = keepEdInputs(); e.shards[Number(d.row)] = Number(d.id); renderRuneEditor(); },
  're-save': async () => {
    const e = keepEdInputs();
    const r = await run(() => api(`/runes/custom/${e.champId}`, { method: 'PUT', body: runeEdPage() }), e.pageId ? 'Cambios guardados' : 'Página guardada');
    if (r) { S.custom[e.champId] = r; closeModal(); render(); }
  },
  're-apply': () => { const e = keepEdInputs(); applyRunesUI(e.champId, null, null, undefined, runeEdPage()); },
  're-delete': async () => {
    const e = S.runeEd;
    if (!confirm('¿Borrar esta página? No se puede deshacer.')) return;
    const r = await run(() => api(`/runes/custom/${e.champId}/${e.pageId}`, { method: 'DELETE' }), 'Página borrada');
    if (r) { if (r.length) S.custom[e.champId] = r; else delete S.custom[e.champId]; closeModal(); render(); }
  },

  // ---- Hechizos ----
  'spell-pick': (d) => {
    const me = S.live.champSelect && S.live.champSelect.team.find((p) => p.isMe);
    if (me) openSpellPicker(Number(d.slot), { spell1Id: me.spell1Id, spell2Id: me.spell2Id }, 'live');
  },
  'spell-set': (d) => {
    const p = S.spellPick;
    if (!p) return;
    const id = Number(d.id);
    let a = p.cur.spell1Id;
    let b = p.cur.spell2Id;
    if (p.slot === 1) { if (id === b) b = a; a = id; } else { if (id === a) a = b; b = id; }
    closeModal();
    if (p.target === 'champ') saveChampSpells(p.champId, a, b);
    else run(() => api('/champselect/spells', { method: 'POST', body: { spell1Id: a, spell2Id: b } }), 'Hechizos cambiados');
  },
  'spell-swap': () => {
    const me = S.live.champSelect && S.live.champSelect.team.find((p) => p.isMe);
    if (me) run(() => api('/champselect/spells', { method: 'POST', body: { spell1Id: me.spell2Id, spell2Id: me.spell1Id } }), 'D y F intercambiados');
  },
  'apply-spells': (d) => run(() => api('/champselect/spells', { method: 'POST', body: { spell1Id: Number(d.a), spell2Id: Number(d.b), preferFlashKey: true } }), 'Hechizos recomendados puestos'),
  'cspell-pick': (d) => {
    const champ = Number(d.champ);
    const b = S.champView && S.champView.build;
    const pair = (S.spellsSaved && S.spellsSaved[champ]) || (b && b.spells.length === 2 ? b.spells : [4, 14]);
    openSpellPicker(Number(d.slot), { spell1Id: pair[0], spell2Id: pair[1] }, 'champ', champ);
  },
  'cspell-swap': (d) => {
    const champ = Number(d.champ);
    const b = S.champView && S.champView.build;
    const pair = (S.spellsSaved && S.spellsSaved[champ]) || (b && b.spells.length === 2 ? b.spells : [4, 14]);
    saveChampSpells(champ, pair[1], pair[0]);
  },
  'cspell-clear': async (d) => {
    const champ = Number(d.champ);
    if (await run(() => api(`/spells/custom/${champ}`, { method: 'DELETE' }), 'Se usarán los recomendados')) { delete S.spellsSaved[champ]; render(); }
  },
  'flash-key': (d) => saveSetting('flashKey', d.key),
  item: (d) => { const it = S.meta.items[d.id]; if (it) toast(it.name); },
  'game-reload': () => { S.game = null; render(); },
  'game-rank': (d) => { S.gameRank = d.rank; S.game = null; render(); },
  'game-back': () => { S.forceSim = false; render(); },
  'game-sim': () => { S.forceSim = true; render(); },
  'pick-mode': (d) => saveSetting('pickMode', d.mode),
  'pool-role': (d) => { S.poolRole = d.role; render(); },
  'pool-add': () => {
    const role = S.poolRole;
    const cur = S.meta.settings.pool[role] || [];
    openPicker({ title: `Pool de ${ROLE_LABEL[role]}`, role, exclude: cur, onPick: (id) => { if (id) saveSetting('pool', { [role]: [...cur, id] }); } });
  },
  'pool-del': (d) => { const role = S.poolRole; saveSetting('pool', { [role]: (S.meta.settings.pool[role] || []).filter((x) => x !== Number(d.id)) }); },
  'ban-add': () => {
    const cur = S.meta.settings.banList || [];
    openPicker({ title: 'Agregar a mis baneos', exclude: cur, onPick: (id) => { if (id) saveSetting('banList', [...cur, id]); } });
  },
  'ban-del': (d) => saveSetting('banList', (S.meta.settings.banList || []).filter((x) => x !== Number(d.id))),
  'bg-toggle': () => { store('lolm_bg', bgWanted() ? 'off' : 'on'); syncBackgroundAlerts(); },
  'bg-battery': () => {
    const p = plugin('LolAlerts');
    if (p) p.openBatterySettings().then(() => setTimeout(syncBackgroundAlerts, 4000)).catch(() => {});
  },

  'm-role': (d) => {
    S.draft.role = d.role;
    delete S.draft.allies[d.role];
    saveDraft();
    renderDraft();
  },
  'm-clear': () => { S.draft.allies = {}; S.draft.enemies = {}; saveDraft(); renderDraft(); },
  'm-slot': (d) => {
    const used = [...Object.values(S.draft.allies), ...Object.values(S.draft.enemies)];
    openPicker({
      title: `${d.side === 'allies' ? 'Aliado' : 'Rival'} · ${ROLE_LABEL[d.role]}`,
      exclude: used.filter((id) => id !== S.draft[d.side][d.role]),
      role: d.role,
      allowClear: !!S.draft[d.side][d.role],
      onPick: (id) => {
        if (id) S.draft[d.side][d.role] = id; else delete S.draft[d.side][d.role];
        saveDraft();
        renderDraft();
      },
    });
  },

  'c-role': (d) => { S.champFilter.role = d.role; render(); },
  'champ-open': (d) => openChamp(d.id, d.role),
  'champ-back': () => { S.champView = null; render(); },
  'champ-role': (d) => { S.champView.role = d.role; loadChampView(); },
  'champ-rank': (d) => { S.champView.rank = d.rank; loadChampView(); },
  'champ-retry': () => loadChampView(),
  'vs-pick': () => openPicker({
    title: `Rival de ${champName(S.champView.id)}`,
    exclude: [S.champView.id],
    role: S.champView.role || '',
    onPick: (id) => { if (S.champView) { S.champView.vs = id; loadMatchup(); } },
  }),
  rune: (d) => { const r = S.perk[d.id]; if (r) toast(`${r.name}: ${r.desc}`); },

  'matches-refresh': () => { S.matches = null; S.analysis = null; render(); },
  'match-open': (d) => openMatch(d.id),

  pick: (d) => { const p = S.picker; closeModal(); if (p) p.onPick(Number(d.id)); },
  'pick-clear': () => { const p = S.picker; closeModal(); if (p) p.onPick(0); },
  'p-role': (d) => { S.picker.role = d.role; updatePicker(); },
  'close-modal': () => closeModal(),

  'ntfy-save': () => saveSetting('ntfyTopic', $('#s-ntfy').value.trim()).then(() => toast('Guardado')),
  'ntfy-test': () => run(() => api('/notify/test', { method: 'POST' }), 'Notificación enviada'),
  forget: () => {
    if (!confirm('¿Desvincular este celular? Tendrás que escribir otra vez el código de la PC.')) return;
    const bgp = plugin('LolAlerts'); if (bgp) bgp.stop().catch(() => {});
    store('lolm_token', null);
    store('lolm_server', null);
    S.token = null;
    if (S.ws) { S.ws.onclose = null; S.ws.close(); }
    discoverRelay().then(showAuth);
  },
  'forget-now': () => {
    store('lolm_token', null);
    store('lolm_server', null);
    S.token = null;
    discoverRelay().then(showAuth);
  },
  'pair-code': () => pairWithCode($('#pair-in').value),
  'auth-save': () => {
    if (!pairFrom($('#auth-in').value)) toast('Pega el enlace completo que muestra la PC (http://…:3737/#t=…)', true);
  },
};

document.addEventListener('click', (e) => {
  const tabBtn = e.target.closest('.tabs button');
  if (tabBtn) {
    if (tabBtn.dataset.tab === 'champs' && S.tab === 'champs') S.champView = null;
    return setTab(tabBtn.dataset.tab);
  }
  if (e.target.id === 'modal') return closeModal();
  const el = e.target.closest('[data-act]');
  if (el && el.type === 'checkbox' && e.target !== el) return; // el clic en la etiqueta llega dos veces
  if (!el || el.disabled) return;
  const fn = ACTIONS[el.dataset.act];
  if (fn) fn(el.dataset, el);
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.setting) saveSetting(t.dataset.setting, t.checked);
  else if (t.dataset.settingSelect) saveSetting(t.dataset.settingSelect, t.value);
  else if (t.dataset.settingRange) saveSetting(t.dataset.settingRange, Number(t.value));
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'q') { S.champFilter.q = t.value; patch('c-grid', champGrid(S.champFilter, 'champ-open')); }
  else if (t.id === 'pq' && S.picker) { S.picker.q = t.value; $('#p-grid').innerHTML = champGrid(S.picker, 'pick', S.picker.exclude); }
  else if (t.dataset.settingRange) { const v = $('#' + (t.dataset.out || 's-delay-v')); if (v) v.textContent = t.value; }
});

window.addEventListener('hashchange', () => {
  const tab = location.hash.slice(1);
  if (tab && tab !== S.tab) setTab(tab);
});

// ---------------------------------------------------------------------------
// Inicio
// ---------------------------------------------------------------------------

async function initNative() {
  if (!NATIVE) return;
  const app = plugin('App');
  if (app) {
    // El QR "lolmobile://pair?..." abre la app y la vincula.
    app.addListener('appUrlOpen', (ev) => { if (ev && ev.url) pairFrom(ev.url); });
    try {
      const launch = await app.getLaunchUrl();
      if (launch && launch.url && /^lolmobile:/i.test(launch.url)) {
        const already = (() => { try { return localStorage.getItem('lolm_paired_url'); } catch { return null; } })();
        if (already !== launch.url) {
          store('lolm_paired_url', launch.url);
          if (pairFrom(launch.url)) return 'reloading';
        }
      }
    } catch { /* sin enlace de inicio */ }
    // Botón "Atrás" de Android.
    app.addListener('backButton', () => {
      if (!$('#modal').hidden) return closeModal();
      if (S.tab === 'champs' && S.champView) { S.champView = null; return render(); }
      if (S.tab !== 'home') return setTab('home');
      app.exitApp();
    });
    app.addListener('resume', () => { if (S.ws && S.ws.readyState > 1) connectWs(); });
  }
  const notif = plugin('LocalNotifications');
  if (notif) notif.requestPermissions().catch(() => {});
  return null;
}

(async function start() {
  if ((await initNative()) === 'reloading') return;
  initToken();
  if (!S.token) { await discoverRelay(); return showAuth(); }
  $('#view').innerHTML = '<div class="card"><div class="skel"></div><div class="skel"></div><div class="skel"></div></div>';
  try {
    S.meta = await api('/meta', { timeout: 60000 });
  } catch (e) {
    if (e.status !== 401) {
      $('#view').innerHTML = `<div class="card"><div class="bad-t">${esc(e.message)}</div>
        <div class="btns mt"><button class="btn" onclick="location.reload()">Reintentar</button>
        ${NATIVE || S.server ? '<button class="btn ghost" data-act="forget-now">Vincular otra PC</button>' : ''}</div></div>`;
    }
    return;
  }
  for (const c of S.meta.champions) S.champ[c.id] = c;
  for (const t of S.meta.runes) for (const s of t.slots) for (const r of s) S.perk[r.id] = r;
  const tab = location.hash.slice(1);
  S.tab = ['home', 'draft', 'champs', 'matches', 'settings'].includes(tab) ? tab : 'home';
  setTab(S.tab);
  connectWs();
  api('/runes/custom').then((c) => { S.custom = c || {}; render(); }).catch(() => {});
  api('/spells/custom').then((c) => { S.spellsSaved = c || {}; render(); }).catch(() => {});
  syncBackgroundAlerts();
  if (!NATIVE && 'serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
