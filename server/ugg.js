'use strict';
// Estadísticas de u.gg (archivos JSON públicos que usa su web).
// No es una API oficial: si u.gg cambia el formato, aquí es donde hay que ajustar.
const { cached, fetchJson, HOUR } = require('./cache');
const dd = require('./ddragon');

const BASE = 'https://stats2.u.gg/lol/1.5';
const VERSIONS_URL = 'https://static.bigbrain.gg/assets/lol/riot_patch_update/prod/ugg/ugg-api-versions.json';
const REGION = '12'; // 12 = todas las regiones

// Ids de rango verificados sumando partidas (17 = esmeralda + diamante + maestro + GM + challenger, etc.).
const RANKS = {
  emerald_plus: { id: '17', label: 'Esmeralda+' },
  master_plus: { id: '14', label: 'Maestro+ (top jugadores)' },
  diamond_plus: { id: '11', label: 'Diamante+' },
  platinum_plus: { id: '10', label: 'Platino+' },
  overall: { id: '8', label: 'Todos los rangos' },
};
const DEFAULT_RANK = 'emerald_plus';

const ROLES = ['top', 'jungle', 'mid', 'adc', 'support'];
const ROLE_LABEL = { top: 'Top', jungle: 'Jungla', mid: 'Medio', adc: 'ADC', support: 'Soporte', aram: 'ARAM', arena: 'Arena' };
const ROLE_ID = { jungle: '1', support: '2', adc: '3', top: '4', mid: '5' };
const RANKING_ROLE = { top: 'top', jungle: 'jungle', mid: 'mid', adc: 'adc', support: 'supp' };

const STAT_SHARDS = {
  5008: 'Fuerza adaptable', 5005: 'Velocidad de ataque', 5007: 'Aceleración de habilidad',
  5010: 'Velocidad de movimiento', 5001: 'Vida escalable', 5011: 'Vida', 5013: 'Tenacidad y resist. a ralentización',
  5002: 'Armadura', 5003: 'Resistencia mágica',
};

// Filas de fragmentos que acepta el cliente (ofensiva, flexible, defensa).
const SHARD_ROWS = [[5008, 5005, 5007], [5008, 5010, 5001], [5011, 5013, 5001]];

const rankOf =(r) => RANKS[r] ? r : DEFAULT_RANK;

function cmpPatch(a, b) {
  const [a1, a2] = a.split('_').map(Number);
  const [b1, b2] = b.split('_').map(Number);
  return a1 - b1 || a2 - b2;
}

/** Parche que usa u.gg, p. ej. "16_23". */
async function patch() {
  return cached('ugg_patch', 3 * HOUR, async () => {
    const v = await dd.version();
    const [a, b] = v.split('.');
    const want = `${a}_${b}`;
    try {
      const vers = await fetchJson(VERSIONS_URL);
      if (vers[want]) return want;
      return Object.keys(vers).filter((k) => /^\d+_\d+$/.test(k)).sort(cmpPatch).pop() || want;
    } catch {
      return want;
    }
  });
}

function previousPatch(p) {
  const [a, b] = p.split('_').map(Number);
  return b > 1 ? `${a}_${b - 1}` : `${a - 1}_24`;
}

/** Descarga un archivo de u.gg; si el parche nuevo aún no tiene datos, usa el anterior. */
async function fetchUgg(build) {
  const p = await patch();
  try {
    return { patch: p, data: await fetchJson(build(p)) };
  } catch (err) {
    if (err.status !== 403 && err.status !== 404) throw err;
    const prev = previousPatch(p);
    return { patch: prev, data: await fetchJson(build(prev)) };
  }
}

function formatError(what) {
  return Object.assign(new Error(`u.gg cambió el formato de ${what}; actualiza ugg.js`), { status: 502 });
}

// ---------- Tier list (winrate y partidas por rol) ----------

/** { role: { champId: [wins, games] } } */
async function ranking(rank) {
  rank = rankOf(rank);
  const p = await patch();
  return cached(`ugg_ranking_${p}_${rank}`, 6 * HOUR, async () => {
    const { data } = await fetchUgg((pp) => `${BASE}/champion_ranking/world/${pp}/ranked_solo_5x5/${rank}/1.5.0.json`);
    const root = data && data['0'];
    if (!root || !Array.isArray(root.mid)) throw formatError('champion_ranking');
    const out = {};
    for (const role of ROLES) {
      out[role] = {};
      for (const e of root[RANKING_ROLE[role]] || []) {
        const id = Number(e[0]);
        if (id > 0 && e[3] > 0) out[role][id] = [e[2], e[3]];
      }
    }
    return out;
  });
}

/** Roles en los que se juega cada campeón (>= 8% de sus partidas), ordenados. */
async function championRoles(rank) {
  const r = await ranking(rank);
  const totals = {};
  for (const role of ROLES) {
    for (const [id, [, g]] of Object.entries(r[role])) totals[id] = (totals[id] || 0) + g;
  }
  const out = {};
  for (const id of Object.keys(totals)) {
    out[id] = ROLES
      .map((role) => ({ role, share: ((r[role][id] || [0, 0])[1]) / totals[id] }))
      .filter((x) => x.share >= 0.08)
      .sort((a, b) => b.share - a.share)
      .map((x) => x.role);
  }
  return out;
}

// ---------- Build (runas, hechizos, objetos, habilidades) ----------

// Modos: Grieta (clasificatoria), ARAM y Arena. ARAM y Arena solo tienen "todos los rangos".
const QUEUE = { sr: 'ranked_solo_5x5', aram: 'normal_aram', arena: 'arena' };
const modeOf = (m) => (QUEUE[m] ? m : 'sr');

async function overview(champId, rank, mode) {
  mode = modeOf(mode);
  rank = mode === 'sr' ? rankOf(rank) : 'overall';
  const p = await patch();
  return cached(`ugg_overview_${p}_${champId}_${rank}${mode === 'sr' ? '' : '_' + mode}`, 6 * HOUR, async () => {
    let got;
    try {
      got = await fetchUgg((pp) => `${BASE}/overview/${pp}/${QUEUE[mode]}/${champId}/1.5.0.json`);
    } catch (e) {
      if (mode === 'arena' && (e.status === 403 || e.status === 404)) {
        throw Object.assign(new Error('Arena no está disponible en este parche: u.gg no tiene datos'), { status: 404 });
      }
      throw e;
    }
    const { data } = got;
    const byRank = data && data[REGION] && data[REGION][RANKS[rank].id];
    if (!byRank) throw formatError('overview');
    const out = {};
    const roleIds = mode === 'sr' ? ROLE_ID : { [mode]: Object.keys(byRank)[0] };
    for (const role of Object.keys(roleIds)) {
      const d = byRank[roleIds[role]] && byRank[roleIds[role]][0];
      if (!Array.isArray(d) || !Array.isArray(d[0]) || !Array.isArray(d[0][4])) continue;
      const total = Array.isArray(d[6]) ? { wins: d[6][0], games: d[6][1] } : { wins: 0, games: 0 };
      if (!total.games) continue;
      const opts = Array.isArray(d[5]) ? d[5].slice(0, 3).map((slot) => (slot || []).slice(0, 3).map((x) => x[0])) : [];
      out[role] = {
        games: total.games,
        wins: total.wins,
        runes: {
          games: d[0][0], wins: d[0][1],
          primary: d[0][2], sub: d[0][3], perks: d[0][4],
          shards: Array.isArray(d[8]) && Array.isArray(d[8][2]) ? d[8][2].map(Number) : [],
        },
        spells: Array.isArray(d[1]) ? d[1][2] : [],
        start: Array.isArray(d[2]) ? d[2][2] : [],
        core: Array.isArray(d[3]) ? d[3][2] : [],
        options: opts,
        skills: Array.isArray(d[4]) ? { order: d[4][2] || [], priority: d[4][3] || '' } : { order: [], priority: '' },
      };
    }
    return out;
  });
}

/**
 * Build listo para mostrar y para mandar al cliente.
 * role: rol pedido; si no hay datos se usa el rol más jugado.
 */
async function build(champId, role, rank, mode) {
  mode = modeOf(mode);
  rank = mode === 'sr' ? rankOf(rank) : 'overall';
  const [ov, trees, p] = await Promise.all([overview(champId, rank, mode), dd.runes(), patch()]);
  const roles = Object.keys(ov).sort((a, b) => ov[b].games - ov[a].games);
  if (!roles.length) throw Object.assign(new Error('No hay datos de este campeón en este parche'), { status: 404 });
  const useRole = ov[role] ? role : roles[0];
  const b = ov[useRole];

  // El cliente espera las runas en orden de fila: piedra angular, fila 1, 2, 3; luego las secundarias.
  const slotOf = (treeId, perk) => {
    const tree = trees.find((t) => t.id === treeId);
    if (!tree) return 99;
    const i = tree.slots.findIndex((s) => s.some((r) => r.id === perk));
    return i < 0 ? 99 : i;
  };
  const primaryPerks = b.runes.perks.filter((x) => slotOf(b.runes.primary, x) < 99)
    .sort((x, y) => slotOf(b.runes.primary, x) - slotOf(b.runes.primary, y));
  const subPerks = b.runes.perks.filter((x) => slotOf(b.runes.sub, x) < 99)
    .sort((x, y) => slotOf(b.runes.sub, x) - slotOf(b.runes.sub, y));

  return {
    championId: Number(champId),
    mode,
    role: useRole,
    roles: roles.map((r) => ({ role: r, games: ov[r].games })),
    rank,
    patch: p.replace('_', '.'),
    games: b.games,
    winrate: b.wins / b.games,
    runes: {
      primary: b.runes.primary,
      sub: b.runes.sub,
      primaryPerks,
      subPerks,
      shards: b.runes.shards,
      shardNames: b.runes.shards.map((s) => STAT_SHARDS[s] || `Fragmento ${s}`),
      games: b.runes.games,
      winrate: b.runes.games ? b.runes.wins / b.runes.games : null,
      valid: primaryPerks.length === 4 && subPerks.length === 2 && b.runes.shards.length === 3,
    },
    spells: b.spells,
    start: b.start,
    core: b.core,
    options: b.options,
    skills: b.skills,
  };
}

/** Winrate de cada campeón en ARAM: { champId: [wins, games] } */
async function aramRanking() {
  const p = await patch();
  return cached(`ugg_aram_ranking_${p}`, 6 * HOUR, async () => {
    const { data } = await fetchUgg((pp) => `${BASE}/champion_ranking/world/${pp}/normal_aram/overall/1.5.0.json`);
    const list = Array.isArray(data) && data[0] && data[0].none;
    if (!Array.isArray(list)) throw formatError('champion_ranking ARAM');
    const out = {};
    for (const e of list) { const id = Number(e[0]); if (id > 0 && e[3] > 0) out[id] = [e[2], e[3]]; }
    return out;
  });
}

// ---------- Enfrentamientos y sinergias ----------

function parseRoleLists(data, what, rank) {
  const byRank = data && data[REGION] && data[REGION][RANKS[rank].id];
  if (!byRank) throw formatError(what);
  const out = {};
  for (const role of ROLES) {
    const list = byRank[ROLE_ID[role]] && byRank[ROLE_ID[role]][0];
    if (!Array.isArray(list)) continue;
    out[role] = list.filter((e) => Array.isArray(e) && e[2] > 0).map((e) => [e[0], e[1], e[2]]);
  }
  return out;
}

/** Contra rivales de línea: { role: [[enemyId, winsDelCampeón, partidas]] } */
async function matchups(champId, rank) {
  rank = rankOf(rank);
  const p = await patch();
  return cached(`ugg_matchups_${p}_${champId}_${rank}`, 6 * HOUR, async () => {
    const { data } = await fetchUgg((pp) => `${BASE}/matchups/${pp}/ranked_solo_5x5/${champId}/1.5.0.json`);
    return parseRoleLists(data, 'matchups', rank);
  });
}

/** Con aliados: { role: [[allyId, winsJuntos, partidas]] } */
async function duos(champId, rank) {
  rank = rankOf(rank);
  const p = await patch();
  return cached(`ugg_duos_${p}_${champId}_${rank}`, 6 * HOUR, async () => {
    const { data } = await fetchUgg((pp) => `${BASE}/champion_duos/${pp}/ranked_solo_5x5/${champId}/1.5.0.json`);
    return parseRoleLists(data, 'champion_duos', rank);
  });
}

/** A quién le gana y contra quién pierde un campeón en un rol. */
async function counters(champId, role, rank) {
  const mu = await matchups(champId, rank);
  const roles = Object.keys(mu).sort((a, b) => sumGames(mu[b]) - sumGames(mu[a]));
  const useRole = mu[role] ? role : roles[0];
  const list = mu[useRole] || [];
  const total = sumGames(list);
  const min = Math.max(40, total * 0.004);
  const rows = list.filter((e) => e[2] >= min).map(([id, w, g]) => ({ id, winrate: w / g, games: g }));
  rows.sort((a, b) => b.winrate - a.winrate);
  return {
    role: useRole,
    strong: rows.slice(0, 8),
    weak: rows.slice(-8).reverse(),
    all: rows,
  };
}

function sumGames(list) {
  return (list || []).reduce((s, e) => s + e[2], 0);
}

module.exports = {
  RANKS, DEFAULT_RANK, ROLES, ROLE_LABEL, STAT_SHARDS, SHARD_ROWS,
  patch, ranking, championRoles, overview, build, matchups, duos, counters, aramRanking, modeOf,
};
