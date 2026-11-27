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
const ROLE_LABEL = { top: 'Top', jungle: 'Jungla', mid: 'Medio', adc: 'ADC', support: 'Soporte', fill: 'Cualquiera' };
const TIERS = {
  IRON: 'Hierro', BRONZE: 'Bronce', SILVER: 'Plata', GOLD: 'Oro', PLATINUM: 'Platino', EMERALD: 'Esmeralda',
  DIAMOND: 'Diamante', MASTER: 'Maestro', GRANDMASTER: 'Gran Maestro', CHALLENGER: 'Retador',
};
const PHASES = {
  None: 'Sin lobby', Lobby: 'En el lobby', Matchmaking: 'Buscando partida', ReadyCheck: '¡Partida encontrada!',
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
    throw Object.assign(new Error('No se pudo conectar con tu PC. ¿Está abierto el programa y el celular en el mismo WiFi?'), { status: 0, code: 'NET' });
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
  if (live.phase !== 'ChampSelect') S.mine = null;
  S.lastPhase = live.phase;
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
        title: '¡Partida encontrada!',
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
setInterval(() => {
  const L = S.live;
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

function renderHome() {
  mount('home', `<div id="h-profile"></div><div id="h-state"></div><div id="h-auto"></div><div id="h-roles"></div>`);
  const L = S.live;
  const s = L.summoner;

  patch('h-profile', s ? `
    <div class="card profile">
      <img src="${esc(profileIcon(s.icon))}" alt="">
      <div class="grow">
        <div class="name ellipsis">${esc(s.name)} <span class="muted small">#${esc(s.tag)}</span></div>
        <div class="small muted">Nivel ${s.level}</div>
        <div class="small gold-t">Solo/Dúo: ${esc(rankText(s.solo))}</div>
        ${s.flex ? `<div class="small muted">Flex: ${esc(rankText(s.flex))}</div>` : ''}
      </div>
    </div>` : '');

  let state;
  if (!S.wsUp) {
    state = `<div class="muted">No hay conexión con el servidor de tu PC.</div>
      <div class="big">Sin conexión</div>
      <div class="small muted">Revisa que el programa siga abierto y que el celular esté en el mismo WiFi.</div>`;
  } else if (!L.connected) {
    state = `<div class="big">Abre League of Legends</div>
      <div class="small muted">En cuanto abras el cliente en tu PC, esto se conecta solo.</div>`;
  } else if (L.phase === 'Matchmaking' || (L.search && L.phase !== 'ReadyCheck')) {
    state = `<div class="muted">Buscando partida</div>
      <div class="clock" data-clock="queue">${mmss(L.search ? L.search.time : 0)}</div>
      <div class="small muted">Tiempo estimado ${mmss(L.search ? L.search.estimated : 0)}</div>
      <button class="btn bad block mt" data-act="queue-stop">Cancelar búsqueda</button>`;
  } else if (L.phase === 'ReadyCheck') {
    state = `<div class="big">¡Partida encontrada!</div>
      <div class="btns mt"><button class="btn good" data-act="accept">Aceptar</button><button class="btn ghost" data-act="decline">Rechazar</button></div>`;
  } else if (L.phase === 'ChampSelect') {
    state = `<div class="big">Selección de campeones</div>
      <button class="btn primary block mt" data-act="tab" data-tab="draft">Ir al draft</button>`;
  } else if (L.phase === 'Lobby') {
    state = `<div class="muted">Estás en el lobby</div>
      <div class="big">Listo para jugar</div>
      <button class="btn gold big mt" data-act="queue-start" ${L.lobby && !L.lobby.canStart ? 'disabled' : ''}>Buscar partida</button>
      ${L.lobby && !L.lobby.canStart ? '<div class="small muted mt">Solo el líder del grupo puede iniciar la búsqueda.</div>' : ''}`;
  } else {
    state = `<div class="big">${esc(PHASES[L.phase] || L.phase)}</div>
      ${L.phase === 'None' ? '<div class="small muted">Crea un lobby en el cliente para buscar partida desde aquí.</div>' : ''}`;
  }
  patch('h-state', `<div class="card state">${state}</div>`);

  const st = S.meta.settings;
  patch('h-auto', `
    <div class="card">
      <h3>Automático</h3>
      <label class="switch"><span>Aceptar partida sola<br><span class="small muted">Espera ${st.acceptDelay} s y acepta</span></span>
        <input type="checkbox" data-setting="autoAccept" ${st.autoAccept ? 'checked' : ''}></label>
      <label class="switch"><span>Poner runas al fijar campeón<br><span class="small muted">Usa las de ${esc(rankLabel(st.rank))}</span></span>
        <input type="checkbox" data-setting="autoRunes" ${st.autoRunes ? 'checked' : ''}></label>
    </div>`);

  const lb = L.lobby;
  if (L.connected && lb && lb.showRoles && ['Lobby', 'Matchmaking'].includes(L.phase)) {
    const row = (slot, value, withFill) => `<div class="roles">${[...ROLES, ...(withFill ? ['fill'] : [])].map((r) => `
      <button class="chip ${value === r ? 'on' : ''}" data-act="role" data-slot="${slot}" data-role="${r}" ${L.phase !== 'Lobby' ? 'disabled' : ''}>${ROLE_SHORT[r]}</button>`).join('')}</div>`;
    patch('h-roles', `
      <div class="card">
        <h3>Roles <small>${L.phase !== 'Lobby' ? '(cancela la búsqueda para cambiarlos)' : ''}</small></h3>
        <div class="small muted">Principal</div>${row('first', lb.first, true)}
        ${lb.first !== 'fill' ? `<div class="small muted mt">Secundario</div>${row('second', lb.second, true)}` : ''}
      </div>`);
  } else {
    patch('h-roles', '');
  }
}

const rankLabel = (id) => ((S.meta.ranks.find((r) => r.id === id) || {}).label || id);

// ---------------------------------------------------------------------------
// Draft
// ---------------------------------------------------------------------------

function renderDraft() {
  const cs = S.live.champSelect;
  if (cs) {
    mount('draft-live', `<div id="d-turn"></div><div id="d-teams"></div><div id="d-swaps"></div><div id="d-mine"></div><div id="d-rec"></div>`);
    patch('d-turn', turnHtml(cs));
    patch('d-teams', teamsHtml(cs));
    patch('d-swaps', swapsHtml(cs));
    patch('d-mine', mineHtml(cs));
  } else {
    mount('draft-manual', `<div id="m-head"></div><div id="m-teams"></div><div id="d-rec"></div>`);
    patch('m-head', `
      <div class="card">
        <div class="row between"><h3 style="margin:0">Simulador de draft</h3><button class="btn sm ghost" data-act="m-clear">Limpiar</button></div>
        <p class="small muted">No estás en selección de campeones. Arma un draft para ver qué te conviene; durante una partida real esto se llena solo.</p>
        <div class="small muted">Tu rol</div>
        <div class="roles" style="grid-template-columns:repeat(5,1fr)">${ROLES.map((r) => `<button class="chip ${S.draft.role === r ? 'on' : ''}" data-act="m-role" data-role="${r}">${ROLE_SHORT[r]}</button>`).join('')}</div>
      </div>`);
    patch('m-teams', manualTeamsHtml());
  }
  ensureRec();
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
        <div class="row between"><div><b style="font-size:18px">${isBan ? 'Te toca banear' : 'Te toca elegir'}</b>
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

function teamsHtml(cs) {
  const er = (S.rec && S.rec.enemyRoles) || {};
  const ally = cs.team.map((p) => {
    const id = p.championId || p.intent;
    return `<div class="slot ${p.isMe ? 'me' : ''} ${p.picking ? 'picking' : ''}">
      ${id ? champIco(id, p.championId ? '' : 'ghost') : '<div class="ph">?</div>'}
      <div class="grow"><div class="nm ellipsis">${p.isMe ? 'Tú' : esc(p.name || 'Aliado')}</div>
      <div class="small muted ellipsis">${p.position ? `<span class="role">${ROLE_SHORT[p.position]}</span> ` : ''}${id ? esc(champName(id)) : p.picking ? 'eligiendo…' : ''}</div></div>
    </div>`;
  }).join('');
  const enemy = cs.enemies.map((p) => {
    const pos = p.position || er[p.championId];
    return `<div class="slot ${p.picking ? 'picking' : ''}">
      ${p.championId ? champIco(p.championId) : '<div class="ph">?</div>'}
      <div class="grow"><div class="nm ellipsis">${p.championId ? esc(champName(p.championId)) : p.picking ? 'eligiendo…' : 'Rival'}</div>
      <div class="small muted">${pos && p.championId ? `<span class="role">${ROLE_SHORT[pos]}</span>` : ''}</div></div>
    </div>`;
  }).join('');
  const bans = cs.bans.length ? `<div class="small muted mt">Baneos</div><div class="bans">${cs.bans.map((b) => `<img src="${esc(champImg(b.championId))}" alt="${esc(champName(b.championId))}">`).join('')}</div>` : '';
  return `<div class="card"><div class="teams"><div><h3>Tu equipo</h3>${ally}</div><div class="enemy"><h3 style="text-align:right">Rivales</h3>${enemy}</div></div>${bans}</div>`;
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
  const id = (cs.pick && cs.pick.championId) || me.intent;
  if (!id) return '';
  const role = me.position || S.draft.role;
  const key = `${id}:${role}:${S.meta.settings.rank}`;
  if (!S.mine || S.mine.key !== key) {
    S.mine = { key, build: null, err: null };
    api(`/build/${id}?role=${role}&rank=${S.meta.settings.rank}`)
      .then((b) => { if (S.mine && S.mine.key === key) S.mine.build = b; })
      .catch((e) => { if (S.mine && S.mine.key === key) S.mine.err = e.message; })
      .finally(() => { if (S.tab === 'draft') renderDraft(); });
  }
  const b = S.mine.build;
  const body = S.mine.err ? `<div class="small bad-t">${esc(S.mine.err)}</div>`
    : !b ? '<div class="skel"></div>'
      : `<div class="row">
          ${runeMini(b)}
          <div class="grow small muted">${esc(champName(id))} ${ROLE_LABEL[b.role]} · ${pct(b.winrate)} en ${num(b.games)} partidas</div>
        </div>
        <div class="btns mt">
          <button class="btn gold" data-act="apply-runes" data-id="${id}" data-role="${b.role}">Poner runas</button>
          <button class="btn" data-act="apply-spells" data-a="${b.spells[0] || ''}" data-b="${b.spells[1] || ''}" ${b.spells.length === 2 ? '' : 'disabled'}>Poner hechizos ${b.spells.map(spellIco).join('')}</button>
        </div>`;
  return `<div class="card"><h3>Tu build ${cs.pick && cs.pick.completed ? '' : '<small>(campeón mostrado)</small>'}</h3>${body}</div>`;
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
      return `<div class="slot me"><div class="ph">★</div><div class="grow"><div class="nm">Tú</div><div class="small muted"><span class="role">${ROLE_SHORT[r]}</span></div></div></div>`;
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
    <div class="row between wrap"><h3 style="margin:0">Picks recomendados <small>${ROLE_LABEL[req.role]} · ${esc(rankLabel(st.rank))}</small></h3></div>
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
  const bad = r.bad.length ? `<div class="card"><h3>Picks malos para este draft</h3>${r.bad.map((x) => card(x, true)).join('')}</div>` : '';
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
      <div class="grow"><h2>${esc(c ? c.name : v.id)}</h2><div class="small muted">${esc(c ? c.title : '')}</div>
      <div class="small muted">${esc(c ? c.tags.join(' · ') : '')}</div></div>
    </div>
    <div class="chips scroll">${(b ? b.roles : (c ? c.roles.map((r) => ({ role: r })) : [])).map((r) => `
      <button class="chip ${v.role === r.role ? 'on' : ''}" data-act="champ-role" data-role="${r.role}">${ROLE_LABEL[r.role]}${r.games ? ` <span style="opacity:.7">${num(r.games)}</span>` : ''}</button>`).join('')}</div>
    <div class="chips scroll mt">${S.meta.ranks.map((r) => `<button class="chip ${v.rank === r.id ? 'on' : ''}" data-act="champ-rank" data-rank="${r.id}">${esc(r.label)}</button>`).join('')}</div>
    <div class="sep"></div>`);

  if (v.err) { patch('cd-body', `<div class="card"><div class="bad-t">${esc(v.err)}</div><button class="btn mt" data-act="champ-retry">Reintentar</button></div>`); return; }
  if (!b) { patch('cd-body', `<div class="card"><div class="skel"></div><div class="skel"></div><div class="skel" style="height:120px"></div></div>`); return; }

  const connected = S.live.connected;
  const runes = `
    <div class="card">
      <div class="row between"><h3 style="margin:0">Runas</h3><span class="small muted">${b.runes.winrate != null ? `${pct(b.runes.winrate)} · ${num(b.runes.games)} partidas` : ''}</span></div>
      <div class="runes mt">
        ${treeHtml(b.runes.primary, b.runes.primaryPerks, true)}
        <div>${treeHtml(b.runes.sub, b.runes.subPerks, false)}
          <div class="shards">${b.runes.shardNames.map((s) => `<div class="shard">${esc(s)}</div>`).join('')}</div>
        </div>
      </div>
      <button class="btn gold block mt" data-act="apply-runes" data-id="${v.id}" data-role="${b.role}" data-rank="${v.rank}" ${connected && b.runes.valid ? '' : 'disabled'}>
        ${connected ? 'Poner estas runas en el cliente' : 'Abre LoL en la PC para poner runas'}</button>
    </div>`;

  const items = (ids) => ids.filter(Boolean).map((id) => `<img src="${esc(itemImg(id))}" alt="${esc((S.meta.items[id] || {}).name || id)}" title="${esc((S.meta.items[id] || {}).name || '')}" loading="lazy">`).join('');
  const order = (b.skills.order || []).slice(0, 18);
  const build = `
    <div class="card">
      <h3>Build</h3>
      <div class="stats3">
        <div class="stat"><b class="${b.winrate >= 0.5 ? 'good-t' : 'bad-t'}">${pct(b.winrate)}</b><span>Victorias</span></div>
        <div class="stat"><b>${num(b.games)}</b><span>Partidas</span></div>
        <div class="stat"><b>${esc(b.patch)}</b><span>Parche</span></div>
      </div>
      <div class="sep"></div>
      <div class="row between"><span class="small muted">Hechizos</span><span class="row" style="gap:4px">${b.spells.map((id) => { const s = S.meta.spells[id]; return s ? `<img class="ico sm" src="${esc(s.img)}" alt="${esc(s.name)}">` : ''; }).join('')}</span></div>
      <div class="small muted mt">Objetos iniciales</div><div class="items">${items(b.start)}</div>
      <div class="small muted mt">Objetos clave</div><div class="items">${items(b.core)}</div>
      ${b.options.length ? `<div class="small muted mt">Opciones 4.º, 5.º y 6.º objeto</div>${b.options.map((o, i) => `<div class="items" style="margin-top:4px"><span class="arrow">${i + 4}.º</span>${items(o)}</div>`).join('')}` : ''}
      ${b.skills.priority ? `<div class="small muted mt">Habilidades · prioridad <b class="gold-t">${esc(b.skills.priority.split('').join(' › '))}</b></div>
        <div class="skills mt">${order.map((k) => `<span class="${esc(k)}">${esc(k)}</span>`).join('')}</div>` : ''}
    </div>`;

  let counters = '';
  if (v.counters) {
    const list = (arr) => arr.map((x) => `
      <button class="mu" data-act="champ-open" data-id="${x.id}">${champIco(x.id, 'sm')}<span class="ellipsis">${esc(champName(x.id))}</span>
      <span class="wr ${x.winrate >= 0.5 ? 'good-t' : 'bad-t'}">${pct(x.winrate)}</span></button>`).join('') || '<div class="small muted">Sin datos</div>';
    counters = `
      <div class="card">
        <h3>Enfrentamientos en ${ROLE_LABEL[v.counters.role] || ''} <small>(winrate de ${esc(c ? c.name : '')})</small></h3>
        <div class="teams"><div><div class="small good-t">Le gana a</div>${list(v.counters.strong)}</div>
        <div><div class="small bad-t">Pierde contra</div>${list(v.counters.weak)}</div></div>
      </div>`;
  }

  let vs = '';
  const vr = v.vsRes;
  const vsBody = !v.vs ? '<div class="small muted">Elige un rival para ver cómo le va.</div>'
    : vr === 'loading' ? '<div class="skel"></div>'
      : vr && vr.error ? `<div class="small bad-t">${esc(vr.error)}</div>`
        : vr && vr.games ? `<div class="row">${champIco(v.id, 'sm')}<b>vs</b>${champIco(v.vs, 'sm')}<div class="grow">
            <div><b class="${vr.winrate >= 0.5 ? 'good-t' : 'bad-t'}">${pct(vr.winrate)}</b> de victorias contra ${esc(champName(v.vs))}</div>
            <div class="small muted">${num(vr.games)} partidas en ${ROLE_LABEL[vr.role] || ''}</div></div></div>
            <div class="bar mt"><i style="width:${(vr.winrate * 100).toFixed(1)}%"></i></div>`
          : `<div class="small muted">No hay suficientes partidas de ${esc(champName(v.id))} contra ${esc(champName(v.vs))} en ese rol.</div>`;
  vs = `<div class="card"><div class="row between"><h3 style="margin:0">Comparar contra…</h3><button class="btn sm" data-act="vs-pick">${v.vs ? 'Cambiar' : 'Elegir rival'}</button></div><div class="mt">${vsBody}</div></div>`;

  patch('cd-body', runes + build + counters + vs);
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

async function applyRunesUI(championId, role, rank, replacePageId) {
  try {
    const r = await api('/runes/apply', { method: 'POST', body: { championId: Number(championId), role, rank, replacePageId } });
    closeModal();
    toast(`Runas listas en el cliente: ${r.name}${r.replaced && !/^LoL Mobile/.test(r.replaced) ? ` (reemplazó «${r.replaced}»)` : ''}`);
  } catch (e) {
    if (e.code === 'NO_SLOT') {
      S.pendingRunes = { championId, role, rank };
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
  mount('matches', `<div class="row between" style="margin-bottom:10px"><h3 class="gold-t" style="margin:0;font-size:13px;letter-spacing:.8px">HISTORIAL</h3><button class="btn sm" data-act="matches-refresh">Actualizar</button></div><div id="m-list"></div>`);
  if (S.matches === null && !S.matchesLoading && S.live.connected) loadMatches();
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
    const g = await api(`/matches/${id}`);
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
  patch('s-body', `
    <div class="card">
      <h3>Estadísticas</h3>
      <div class="field"><label for="s-rank">Rango de donde salen runas, builds y recomendaciones</label>
        <select id="s-rank" class="input" data-setting-select="rank">${S.meta.ranks.map((r) => `<option value="${r.id}" ${st.rank === r.id ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select></div>
      <div class="small muted">«Maestro+» usa solo partidas de los mejores jugadores; «Esmeralda+» tiene más partidas y es más estable. Fuente: u.gg, parche ${esc(S.meta.patch || '?')}.</div>
    </div>

    <div class="card">
      <h3>Automático</h3>
      <label class="switch"><span>Aceptar partida sola</span><input type="checkbox" data-setting="autoAccept" ${st.autoAccept ? 'checked' : ''}></label>
      <div class="field" style="margin:4px 0 8px"><label>Esperar antes de aceptar: <b id="s-delay-v">${st.acceptDelay}</b> s</label>
        <input type="range" min="0" max="8" step="1" value="${st.acceptDelay}" data-setting-range="acceptDelay"></div>
      <label class="switch"><span>Poner runas al fijar campeón</span><input type="checkbox" data-setting="autoRunes" ${st.autoRunes ? 'checked' : ''}></label>
      <label class="switch"><span>Poner hechizos recomendados al fijar</span><input type="checkbox" data-setting="autoSpells" ${st.autoSpells ? 'checked' : ''}></label>
      <label class="switch"><span>Recomendar solo campeones que tengo</span><input type="checkbox" data-setting="onlyOwned" ${st.onlyOwned ? 'checked' : ''}></label>
    </div>

    <div class="card">
      <h3>Aviso con la pantalla apagada</h3>
      <p class="small muted">Con el celular bloqueado la app no puede sonar. Para recibir una notificación instala la app gratuita <b>ntfy</b>, suscríbete a un tema secreto y escríbelo aquí.</p>
      <div class="field"><label for="s-ntfy">Tema de ntfy (inventa uno difícil de adivinar)</label>
        <input id="s-ntfy" class="input" value="${esc(st.ntfyTopic)}" placeholder="p. ej. lol-akine-7f3k9q" autocomplete="off"></div>
      <div class="btns"><button class="btn" data-act="ntfy-save">Guardar</button><button class="btn ghost" data-act="ntfy-test" ${st.ntfyTopic ? '' : 'disabled'}>Probar</button></div>
    </div>

    <div class="card">
      <h3>Acerca de</h3>
      <div class="small muted">Versión del juego ${esc(S.meta.version)} · ${S.meta.champions.length} campeones${S.meta.mock ? ' · <b class="gold-t">modo simulado</b>' : ''}</div>
      <div class="small muted mt">Para instalarla: en Chrome toca ⋮ → «Agregar a la pantalla principal».</div>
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
  'apply-spells': (d) => run(() => api('/champselect/spells', { method: 'POST', body: { spell1Id: Number(d.a), spell2Id: Number(d.b) } }), 'Hechizos cambiados'),
  'apply-runes': (d) => applyRunesUI(d.id, d.role, d.rank),
  'replace-page': (d) => { const p = S.pendingRunes; if (p) applyRunesUI(p.championId, p.role, p.rank, d.page); },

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

  'matches-refresh': () => { S.matches = null; render(); },
  'match-open': (d) => openMatch(d.id),

  pick: (d) => { const p = S.picker; closeModal(); if (p) p.onPick(Number(d.id)); },
  'pick-clear': () => { const p = S.picker; closeModal(); if (p) p.onPick(0); },
  'p-role': (d) => { S.picker.role = d.role; updatePicker(); },
  'close-modal': () => closeModal(),

  'ntfy-save': () => saveSetting('ntfyTopic', $('#s-ntfy').value.trim()).then(() => toast('Guardado')),
  'ntfy-test': () => run(() => api('/notify/test', { method: 'POST' }), 'Notificación enviada'),
  forget: () => {
    if (!confirm('¿Desvincular este celular? Tendrás que volver a abrir el enlace de la PC.')) return;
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
  else if (t.dataset.settingRange) { const v = $('#s-delay-v'); if (v) v.textContent = t.value; }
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
  if (!NATIVE && 'serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
