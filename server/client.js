'use strict';
// Acciones de alto nivel sobre el cliente de LoL (funcionan igual con el LCU real o el simulado).

const POS_FROM_LCU = { top: 'top', jungle: 'jungle', middle: 'mid', bottom: 'adc', utility: 'support' };
const POS_TO_LOBBY = { top: 'TOP', jungle: 'JUNGLE', mid: 'MIDDLE', adc: 'BOTTOM', support: 'UTILITY', fill: 'FILL' };
const POS_FROM_LOBBY = Object.fromEntries(Object.entries(POS_TO_LOBBY).map(([k, v]) => [v, k]));

const PAGE_PREFIX = 'LoL Mobile';
// Páginas que otras apps (iTero, Blitz, etc.) crean y que se pueden reutilizar si no hay espacio.
const TOOL_PAGE_RE = /^(LoL Mobile|LM:)/i;

// Modo de juego según la cola: ARAM (y sus variantes) y Arena usan otros datos que la Grieta.
const ARAM_QUEUES = new Set([450, 100, 720, 2400, 3270]);
const ARENA_QUEUES = new Set([1700, 1710, 1810, 1820]);
function modeOfQueue(q) {
  const n = Number(q);
  if (ARAM_QUEUES.has(n)) return 'aram';
  if (ARENA_QUEUES.has(n)) return 'arena';
  return 'sr';
}

function fail(message, status = 400, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

function ok(r, what) {
  if (r.status >= 200 && r.status < 300) return r.data;
  const msg = (r.data && (r.data.message || r.data.error)) || `HTTP ${r.status}`;
  console.warn(`[LCU] ${what} → HTTP ${r.status}: ${typeof r.data === 'object' ? JSON.stringify(r.data) : r.data}`);
  throw fail(`${what}: ${msg}`, r.status >= 500 ? 502 : 400);
}

// ---------- Estado general ----------

async function summary(lcu) {
  const [summoner, ranked] = await Promise.all([
    lcu.get('/lol-summoner/v1/current-summoner'),
    lcu.get('/lol-ranked/v1/current-ranked-stats'),
  ]);
  if (!summoner) return null;
  const solo = ranked && ranked.queueMap && ranked.queueMap.RANKED_SOLO_5x5;
  const flex = ranked && ranked.queueMap && ranked.queueMap.RANKED_FLEX_SR;
  const pick = (q) => (q && q.tier && q.tier !== 'NONE' && q.tier !== '')
    ? { tier: q.tier, division: q.division, lp: q.leaguePoints, wins: q.wins, losses: q.losses }
    : null;
  return {
    name: summoner.gameName || summoner.displayName,
    tag: summoner.tagLine || '',
    level: summoner.summonerLevel,
    icon: summoner.profileIconId,
    summonerId: summoner.summonerId,
    solo: pick(solo),
    flex: pick(flex),
  };
}

async function phase(lcu) {
  return (await lcu.get('/lol-gameflow/v1/gameflow-phase')) || 'None';
}

// ---------- Cola y aceptar partida ----------

async function readyCheck(lcu) {
  const rc = await lcu.get('/lol-matchmaking/v1/ready-check');
  if (!rc || rc.state !== 'InProgress') return null;
  return { state: rc.state, response: rc.playerResponse, timer: rc.timer };
}

async function accept(lcu) {
  return ok(await lcu.request('POST', '/lol-matchmaking/v1/ready-check/accept'), 'No se pudo aceptar');
}

async function decline(lcu) {
  return ok(await lcu.request('POST', '/lol-matchmaking/v1/ready-check/decline'), 'No se pudo rechazar');
}

async function startQueue(lcu) {
  return ok(await lcu.request('POST', '/lol-lobby/v2/lobby/matchmaking/search'), 'No se pudo buscar partida');
}

async function stopQueue(lcu) {
  return ok(await lcu.request('DELETE', '/lol-lobby/v2/lobby/matchmaking/search'), 'No se pudo cancelar la búsqueda');
}

// ---------- Lobby y roles ----------

async function lobby(lcu) {
  return mapLobby(await lcu.get('/lol-lobby/v2/lobby'));
}

function mapLobby(l) {
  if (!l || !l.gameConfig) return null;
  const me = l.localMember || {};
  return {
    queueId: l.gameConfig && l.gameConfig.queueId,
    showRoles: !!(l.gameConfig && l.gameConfig.showPositionSelector),
    canStart: !!(l.canStartActivity),
    first: POS_FROM_LOBBY[me.firstPositionPreference] || null,
    second: POS_FROM_LOBBY[me.secondPositionPreference] || null,
    members: (l.members || []).map((m) => ({
      name: m.gameName || m.summonerName || '',
      first: POS_FROM_LOBBY[m.firstPositionPreference] || null,
      second: POS_FROM_LOBBY[m.secondPositionPreference] || null,
      isMe: m.puuid === me.puuid,
    })),
  };
}

async function setRoles(lcu, first, second) {
  if (!POS_TO_LOBBY[first]) throw fail('Rol principal inválido');
  if (first !== 'fill' && !POS_TO_LOBBY[second]) throw fail('Rol secundario inválido');
  const body = {
    firstPreference: POS_TO_LOBBY[first],
    secondPreference: first === 'fill' ? 'UNSELECTED' : POS_TO_LOBBY[second],
  };
  return ok(await lcu.request('PUT', '/lol-lobby/v2/lobby/members/localMember/position-preferences', body),
    'No se pudieron cambiar los roles');
}

// ---------- Selección de campeones ----------

function simplifySession(s) {
  if (!s || !Array.isArray(s.myTeam)) return null;
  const me = s.localPlayerCellId;
  const actions = (s.actions || []).flat();
  const mine = actions.filter((a) => a.actorCellId === me);
  const current = mine.find((a) => a.isInProgress && !a.completed) || null;
  const pick = mine.find((a) => a.type === 'pick') || null;
  const bans = actions.filter((a) => a.type === 'ban' && a.completed && a.championId > 0)
    .map((a) => ({ championId: a.championId, ally: !!a.isAllyAction }));

  // Quién está eligiendo ahora mismo (para mostrar "eligiendo..." en la lista).
  const busy = new Set(actions.filter((a) => a.isInProgress && !a.completed).map((a) => a.actorCellId));

  const avail = (list) => (list || [])
    .filter((x) => x && x.state && x.state !== 'INVALID')
    .map((x) => ({ id: x.id, cellId: x.cellId, state: x.state }));

  return {
    me,
    queueId: s.queueId || null,
    mode: modeOfQueue(s.queueId),
    // ARAM: campeones en la banca que puedes tomar.
    bench: s.benchEnabled ? (s.benchChampions || []).map((b) => b.championId).filter(Boolean) : [],
    team: s.myTeam.map((p) => ({
      cellId: p.cellId,
      championId: p.championId || 0,
      intent: p.championPickIntent || 0,
      position: POS_FROM_LCU[p.assignedPosition] || null,
      name: p.gameName || '',
      puuid: p.puuid || null,
      isMe: p.cellId === me,
      picking: busy.has(p.cellId),
      spell1Id: p.spell1Id,
      spell2Id: p.spell2Id,
    })),
    enemies: (s.theirTeam || []).map((p) => ({
      cellId: p.cellId,
      championId: p.championId || 0,
      position: POS_FROM_LCU[p.assignedPosition] || null,
      picking: busy.has(p.cellId),
    })),
    bans,
    current: current && { id: current.id, type: current.type, championId: current.championId },
    pick: pick && { id: pick.id, championId: pick.championId, completed: !!pick.completed, inProgress: !!pick.isInProgress },
    ban: (() => { const b = mine.find((a) => a.type === 'ban' && !a.completed); return b ? { id: b.id, championId: b.championId, inProgress: !!b.isInProgress } : null; })(),
    // Campeones que ya nadie puede elegir (fijados, baneados o mostrados por aliados).
    taken: actions.filter((a) => a.championId > 0 && (a.completed || (a.type === 'pick' && a.actorCellId !== me && a.isAllyAction))).map((a) => a.championId),
    timer: s.timer ? { phase: s.timer.phase, left: s.timer.adjustedTimeLeftInPhase, total: s.timer.totalTimeInPhase } : null,
    swaps: {
      position: avail(s.positionSwaps),
      pickOrder: avail(s.pickOrderSwaps),
      trades: avail(s.trades),
    },
  };
}

async function champSelect(lcu) {
  return simplifySession(await lcu.get('/lol-champ-select/v1/session'));
}

async function myActions(lcu) {
  const s = await lcu.get('/lol-champ-select/v1/session');
  if (!s) throw fail('No estás en selección de campeones', 409);
  const mine = (s.actions || []).flat().filter((a) => a.actorCellId === s.localPlayerCellId && !a.completed);
  return mine;
}

/** Muestra (hover) un campeón en tu próxima elección o baneo. */
async function hover(lcu, championId, type = 'pick') {
  const action = (await myActions(lcu)).find((a) => a.type === type);
  if (!action) throw fail(type === 'ban' ? 'No tienes baneos pendientes' : 'Ya elegiste campeón', 409);
  return ok(await lcu.request('PATCH', `/lol-champ-select/v1/session/actions/${action.id}`, { championId }),
    'No se pudo mostrar el campeón');
}

/** Fija (lock-in) el campeón en la acción que está en curso. */
async function lock(lcu, championId, type = 'pick') {
  const action = (await myActions(lcu)).find((a) => a.type === type && a.isInProgress);
  if (!action) throw fail('Todavía no es tu turno', 409);
  const champ = championId || action.championId;
  if (!champ) throw fail('Primero elige un campeón');
  // Forma que usa el propio cliente: PATCH con completed. Si esa versión no lo acepta, /complete.
  const r = await lcu.request('PATCH', `/lol-champ-select/v1/session/actions/${action.id}`, { championId: champ, completed: true });
  if (r.status >= 200 && r.status < 300) {
    const after = (await myActions(lcu).catch(() => [])).find((a) => a.id === action.id);
    if (!after) return r.data; // ya no está pendiente: quedó fijado
  } else {
    ok(await lcu.request('PATCH', `/lol-champ-select/v1/session/actions/${action.id}`, { championId: champ }),
      'No se pudo seleccionar');
  }
  return ok(await lcu.request('POST', `/lol-champ-select/v1/session/actions/${action.id}/complete`),
    'No se pudo fijar');
}

/** Revisa que una página de runas sea válida antes de mandarla al cliente. */
function validatePage(page, trees, shardRows) {
  const p = page || {};
  const ids = Array.isArray(p.selectedPerkIds) ? p.selectedPerkIds.map(Number) : [];
  const prim = trees.find((t) => t.id === Number(p.primaryStyleId));
  const sub = trees.find((t) => t.id === Number(p.subStyleId));
  if (!prim || !sub || prim.id === sub.id) throw fail('Elige un árbol principal y uno secundario distintos');
  if (ids.length !== 9) throw fail('La página necesita 4 runas principales, 2 secundarias y 3 fragmentos');
  for (let i = 0; i < 4; i++) {
    if (!prim.slots[i].some((r) => r.id === ids[i])) throw fail(`Falta la runa de la fila ${i + 1} del árbol principal`);
  }
  const subRows = [ids[4], ids[5]].map((id) => sub.slots.findIndex((s, i) => i > 0 && s.some((r) => r.id === id)));
  if (subRows.includes(-1) || subRows[0] === subRows[1]) throw fail('Las 2 runas secundarias deben ser de filas distintas');
  for (let i = 0; i < 3; i++) {
    if (!shardRows[i].includes(ids[6 + i])) throw fail(`Fragmento ${i + 1} inválido`);
  }
  // El cliente espera las secundarias en orden de fila.
  const secondary = subRows[0] < subRows[1] ? [ids[4], ids[5]] : [ids[5], ids[4]];
  return {
    name: String(p.name || '').replace(/[^\p{L}\p{N} '._:+-]/gu, '').trim().slice(0, 30) || 'Mi página',
    primaryStyleId: prim.id,
    subStyleId: sub.id,
    selectedPerkIds: [...ids.slice(0, 4), ...secondary, ...ids.slice(6)],
  };
}

async function setSpells(lcu, spell1Id, spell2Id) {
  return ok(await lcu.request('PATCH', '/lol-champ-select/v1/session/my-selection', { spell1Id, spell2Id }),
    'No se pudieron cambiar los hechizos');
}

/** ARAM: cambia tu campeón por uno de la banca. */
async function benchSwap(lcu, championId) {
  return ok(await lcu.request('POST', `/lol-champ-select/v1/session/bench/swap/${Number(championId)}`), 'No se pudo tomar ese campeón de la banca');
}

/** ARAM: volver a tirar (reroll). */
async function reroll(lcu) {
  return ok(await lcu.request('POST', '/lol-champ-select/v1/session/my-selection/reroll'), 'No se pudo volver a tirar');
}

async function rerollsLeft(lcu) {
  const r = await lcu.get('/lol-summoner/v1/current-summoner/rerollPoints').catch(() => null);
  return r && typeof r.numberOfRolls === 'number' ? r.numberOfRolls : null;
}

const SWAP_KINDS = { position: 'position-swaps', pickOrder: 'pick-order-swaps', trades: 'trades' };
async function swap(lcu, kind, id, op) {
  if (!SWAP_KINDS[kind]) throw fail('Tipo de intercambio inválido');
  if (!['request', 'accept', 'decline', 'cancel'].includes(op)) throw fail('Operación inválida');
  return ok(await lcu.request('POST', `/lol-champ-select/v1/session/${SWAP_KINDS[kind]}/${Number(id)}/${op}`),
    'No se pudo hacer el intercambio');
}

// ---------- Runas ----------

async function runePages(lcu) {
  const [pages, inv] = await Promise.all([
    lcu.get('/lol-perks/v1/pages'),
    lcu.get('/lol-perks/v1/inventory'),
  ]);
  return {
    canAdd: !!(inv && inv.canAddCustomPage),
    pages: (pages || []).filter((p) => p.isDeletable).map((p) => ({ id: p.id, name: p.name, current: !!p.current })),
  };
}

/**
 * Crea la página de runas y la deja activa.
 * Reutiliza la página propia ("LoL Mobile …"); si no existe y no hay espacio,
 * solo reemplaza la página que el usuario elija (replacePageId).
 */
async function applyRunes(lcu, page, replacePageId) {
  const { canAdd, pages } = await runePages(lcu);
  let target = null;
  if (replacePageId) {
    target = pages.find((p) => String(p.id) === String(replacePageId));
    if (!target) throw fail('Esa página de runas ya no existe');
  } else {
    target = pages.find((p) => TOOL_PAGE_RE.test(p.name)) || null;
  }
  if (!target && !canAdd) {
    throw fail('No hay espacio para otra página de runas. Elige cuál reemplazar.', 409,
      { code: 'NO_SLOT', pages });
  }
  if (target) ok(await lcu.request('DELETE', `/lol-perks/v1/pages/${target.id}`), 'No se pudo liberar la página');
  const body = {
    name: `${PAGE_PREFIX}: ${page.name}`.slice(0, 50),
    primaryStyleId: page.primaryStyleId,
    subStyleId: page.subStyleId,
    selectedPerkIds: page.selectedPerkIds,
    current: true,
  };
  const created = ok(await lcu.request('POST', '/lol-perks/v1/pages', body), 'El cliente rechazó la página');
  return { id: created && created.id, name: body.name, replaced: target ? target.name : null };
}

// ---------- Historial ----------

const QUEUES = {
  400: 'Normal (reclutamiento)', 420: 'Clasificatoria Solo/Dúo', 430: 'Normal (ciega)', 440: 'Clasificatoria Flexible',
  450: 'ARAM', 480: 'Partida rápida', 490: 'Partida rápida', 700: 'Clash', 830: 'Co-op vs IA', 840: 'Co-op vs IA',
  850: 'Co-op vs IA', 900: 'URF', 1700: 'Arena', 1710: 'Arena', 1900: 'URF', 0: 'Personalizada',
};

function mapParticipant(p, ident) {
  const st = p.stats || {};
  const player = (ident && ident.player) || {};
  return {
    participantId: p.participantId,
    teamId: p.teamId,
    championId: p.championId,
    name: player.gameName || player.summonerName || '',
    tag: player.tagLine || '',
    puuid: player.puuid || '',
    win: !!st.win,
    k: st.kills || 0, d: st.deaths || 0, a: st.assists || 0,
    cs: (st.totalMinionsKilled || 0) + (st.neutralMinionsKilled || 0),
    gold: st.goldEarned || 0,
    dmg: st.totalDamageDealtToChampions || 0,
    vision: st.visionScore || 0,
    level: st.champLevel || 0,
    spells: [p.spell1Id, p.spell2Id],
    items: [st.item0, st.item1, st.item2, st.item3, st.item4, st.item5, st.item6].map((x) => x || 0),
    perks: [st.perkPrimaryStyle, st.perkSubStyle, st.perk0].filter(Boolean),
    lane: (p.timeline && p.timeline.lane) || '',
    roleTag: (p.timeline && p.timeline.role) || '',
    kp: 0,
    healed: st.totalHeal || 0,
    taken: st.totalDamageTaken || 0,
    wardsPlaced: st.wardsPlaced || 0,
    wardsKilled: st.wardsKilled || 0,
    controlWards: st.visionWardsBoughtInGame || 0,
    turretDmg: st.damageDealtToTurrets || st.damageDealtToBuildings || 0,
    objDmg: st.damageDealtToObjectives || 0,
    firstBlood: !!(st.firstBloodKill || st.firstBloodAssist),
    ccTime: st.timeCCingOthers || 0,
  };
}

function mapGame(g, puuid) {
  const idents = g.participantIdentities || [];
  const players = (g.participants || []).map((p) => mapParticipant(p, idents.find((i) => i.participantId === p.participantId)));
  const me = players.find((p) => p.puuid && p.puuid === puuid) || players[0];
  return {
    gameId: g.gameId,
    queueId: g.queueId,
    queue: QUEUES[g.queueId] || g.gameMode || 'Partida',
    created: g.gameCreation,
    duration: g.gameDuration,
    remake: (g.gameDuration || 0) < 300,
    me,
    players,
  };
}

async function matches(lcu, count = 20) {
  const n = Math.max(1, Math.min(50, Number(count) || 20));
  const [summoner, data] = await Promise.all([
    lcu.get('/lol-summoner/v1/current-summoner'),
    lcu.get(`/lol-match-history/v1/products/lol/current-summoner/matches?begIndex=0&endIndex=${n}`),
  ]);
  const games = (data && data.games && data.games.games) || [];
  const puuid = summoner && summoner.puuid;
  return games.map((g) => {
    const m = mapGame(g, puuid);
    delete m.players; // en la lista solo va el resumen
    return m;
  }).sort((a, b) => b.created - a.created);
}

async function matchDetail(lcu, gameId) {
  const [summoner, g] = await Promise.all([
    lcu.get('/lol-summoner/v1/current-summoner'),
    lcu.get(`/lol-match-history/v1/games/${Number(gameId)}`),
  ]);
  if (!g) throw fail('No se encontró la partida', 404);
  return mapGame(g, summoner && summoner.puuid);
}

module.exports = {
  POS_FROM_LCU, fail, modeOfQueue, benchSwap, reroll, rerollsLeft,
  summary, phase, readyCheck, accept, decline, startQueue, stopQueue,
  lobby, mapLobby, setRoles,
  simplifySession, champSelect, hover, lock, setSpells, swap,
  runePages, applyRunes, validatePage,
  matches, matchDetail,
};
