'use strict';
// Información para la partida: rangos de los jugadores, consejos contra los rivales
// y ajustes de la build según el equipo enemigo.
const ugg = require('./ugg');
const dd = require('./ddragon');
const { damageType, isFrontline } = require('./recommend');
const { scoutAll } = require('./scout');

const { ROLES, ROLE_LABEL } = ugg;
const pct = (x) => (x * 100).toFixed(1) + '%';

const POS = { TOP: 'top', JUNGLE: 'jungle', MIDDLE: 'mid', MID: 'mid', BOTTOM: 'adc', ADC: 'adc', UTILITY: 'support', SUPPORT: 'support' };

// Campeones con mucha curación o robo de vida (para recomendar antiheal).
const HEALERS = new Set([16, 350, 266, 8, 517, 19, 36, 50, 267, 37, 233, 420, 114, 235, 147, 902, 154, 57, 106, 75, 48, 2, 77, 223, 5, 200, 799, 24, 10, 120, 427]);

// Objetos por situación (se filtran contra Data Dragon por si Riot cambia o quita alguno).
const SITUATIONAL = {
  antiheal: { AP: [3165, 3916], ADC: [3033, 3123], AD: [6609, 3123], TANK: [3075, 3076] },
  armorPen: { AP: [3135, 4645, 6653], ADC: [3036, 3033], AD: [3071, 6694, 3036], TANK: [] },
  vsAD: { AP: [3157], ADC: [3026, 6333], AD: [6333, 3026, 3143], TANK: [3143, 3110, 3075] },
  vsAP: { AP: [3102, 4401], ADC: [3156, 3139], AD: [3156, 3065, 6665], TANK: [2504, 4401, 3065] },
  boots: { vsAD: 3047, vsAP: 3111 },
};

const rankCache = new Map();

/** Rango de Solo/Dúo de cualquier jugador (por puuid). */
async function playerRank(lcu, puuid) {
  if (!puuid) return null;
  const hit = rankCache.get(puuid);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.value;
  const r = await lcu.get(`/lol-ranked/v1/ranked-stats/${encodeURIComponent(puuid)}`).catch(() => null);
  const q = r && r.queueMap && r.queueMap.RANKED_SOLO_5x5;
  const value = q && q.tier && q.tier !== 'NONE'
    ? { tier: q.tier, division: q.division, lp: q.leaguePoints, wins: q.wins, losses: q.losses }
    : { tier: null, wins: (q && q.wins) || 0, losses: (q && q.losses) || 0 };
  rankCache.set(puuid, { at: Date.now(), value });
  return value;
}

/** Winrate del campeón en ese rol según u.gg. */
function champWinrate(ranking, id, role) {
  if (!id) return null;
  const roles = role && ranking[role] && ranking[role][id] ? [role] : ROLES.filter((r) => ranking[r][id]);
  let best = null;
  for (const r of roles) {
    const [w, g] = ranking[r][id];
    if (!best || g > best.games) best = { role: r, winrate: w / g, games: g };
  }
  return best;
}

function buildClass(champ) {
  if (!champ) return 'AD';
  const tags = champ.tags || [];
  if (tags[0] === 'Tank' || (tags.includes('Tank') && tags[0] === 'Support')) return 'TANK';
  if (tags[0] === 'Marksman') return 'ADC';
  return damageType(champ) === 'AP' ? 'AP' : 'AD';
}

/**
 * Ajustes a la build según el equipo rival: objetos de resistencias, antiheal y penetración.
 * Primero se prefieren objetos que los mejores jugadores ya usan con ese campeón (opciones de u.gg).
 */
function adaptBuild(build, myChamp, enemyChamps, items) {
  const cls = buildClass(myChamp);
  const exists = (id) => !!items[id]; // la lista ya está curada; solo se descarta lo que Riot quitó
  const known = new Set([...(build.core || []), ...(build.options || []).flat()]);
  const pick = (list) => {
    const ok = list.filter(exists);
    return [...ok.filter((id) => known.has(id)), ...ok.filter((id) => !known.has(id))].slice(0, 2);
  };

  const ad = enemyChamps.filter((c) => damageType(c) === 'AD').length;
  const ap = enemyChamps.filter((c) => damageType(c) === 'AP').length;
  const tanks = enemyChamps.filter(isFrontline).length;
  const healers = enemyChamps.filter((c) => HEALERS.has(c.id));
  const name = (c) => c.name;
  const out = [];

  if (healers.length >= 2 || (healers.length === 1 && enemyChamps.length <= 3)) {
    const ids = pick(SITUATIONAL.antiheal[cls]);
    if (ids.length) out.push({ title: 'Antiheal', reason: `Se curan mucho: ${healers.map(name).join(', ')}. Compra la versión barata temprano.`, items: ids });
  }
  if (tanks >= 2) {
    const ids = pick(SITUATIONAL.armorPen[cls]);
    if (ids.length) out.push({ title: 'Contra tanques', reason: `Tienen ${tanks} campeones resistentes: busca penetración o daño por % de vida.`, items: ids });
  }
  if (ad >= 3 && ad > ap) {
    const ids = pick(SITUATIONAL.vsAD[cls]);
    out.push({ title: 'Armadura', reason: `${ad} de ${enemyChamps.length} rivales hacen daño físico.`, items: [...(items[SITUATIONAL.boots.vsAD] ? [SITUATIONAL.boots.vsAD] : []), ...ids] });
  }
  if (ap >= 3 && ap > ad) {
    const ids = pick(SITUATIONAL.vsAP[cls]);
    out.push({ title: 'Resistencia mágica', reason: `${ap} de ${enemyChamps.length} rivales hacen daño mágico.`, items: [...(items[SITUATIONAL.boots.vsAP] ? [SITUATIONAL.boots.vsAP] : []), ...ids] });
  }
  return { cls, ad, ap, tanks, healers: healers.map((c) => c.id), adjust: out };
}

/** Consejos escritos para la partida. */
async function writtenTips({ me, myChamp, laneOpp, matchup, enemyChamps, comp }) {
  const tips = [];
  if (laneOpp && matchup && matchup.games >= 100) {
    const wr = matchup.winrate;
    const name = laneOpp.name;
    if (wr < 0.47) tips.push({ kind: 'lane', bad: true, text: `Línea difícil: ${myChamp.name} gana solo el ${pct(wr)} contra ${name}. Juega seguro, farmea bajo torre y pide ayuda a tu jungla.` });
    else if (wr > 0.53) tips.push({ kind: 'lane', good: true, text: `Línea favorable: ganas el ${pct(wr)} contra ${name}. Presiona temprano y busca ventaja en los primeros niveles.` });
    else tips.push({ kind: 'lane', text: `Línea pareja (${pct(wr)} contra ${name}): la decide quién juegue mejor sus ventanas de poder.` });
  }
  if (comp.ad >= 4) tips.push({ kind: 'comp', text: 'Casi todo su daño es físico: la armadura rinde mucho esta partida.' });
  if (comp.ap >= 4) tips.push({ kind: 'comp', text: 'Casi todo su daño es mágico: la resistencia mágica rinde mucho esta partida.' });
  if (comp.healers.length) tips.push({ kind: 'comp', text: `Curación rival: ${comp.healers.map((id) => (enemyChamps.find((c) => c.id === id) || {}).name).filter(Boolean).join(', ')}. Alguien del equipo debe llevar antiheal.` });
  if (comp.tanks >= 3) tips.push({ kind: 'comp', text: 'Equipo rival muy tanque: las peleas largas los favorecen; busca castigar a sus carries.' });
  if (comp.tanks === 0 && enemyChamps.length >= 4) tips.push({ kind: 'comp', text: 'No tienen línea frontal: si alguien de tu equipo entra primero, sus carries quedan expuestos.' });
  if (me.role === 'jungle') tips.push({ kind: 'role', text: 'Revisa qué líneas rivales tienen control para ganks y en cuál ganas el enfrentamiento antes de elegir ruta.' });

  const enemyTips = await Promise.all(enemyChamps.map(async (c) => {
    const t = await dd.championTips(c.alias).catch(() => ({ enemy: [] }));
    return { championId: c.id, tips: t.enemy.slice(0, 3) };
  }));
  const mine = await dd.championTips(myChamp.alias).catch(() => ({ ally: [] }));
  return { general: tips, enemies: enemyTips, mine: mine.ally.slice(0, 3) };
}

/**
 * Plan de partida. teams = { me: { championId, role }, allies: [...], enemies: [...] },
 * donde cada jugador puede traer puuid y name.
 */
async function gamePlan(lcu, teams, rank, mode = 'sr') {
  const sr = mode === 'sr';
  const [champs, ranking, items, aram] = await Promise.all([
    dd.champions(), ugg.ranking(rank), dd.items(), mode === 'aram' ? ugg.aramRanking().catch(() => ({})) : null,
  ]);
  // Winrate del campeón: en ARAM sale de su propia tier list; en Arena no hay datos por rol.
  const champWr = (id, role) => {
    if (sr) return champWinrate(ranking, id, role);
    const e = aram && aram[id];
    return e ? { role: mode, winrate: e[0] / e[1], games: e[1] } : null;
  };
  const byId = Object.fromEntries(champs.map((c) => [c.id, c]));
  const me = teams.me;
  const myChamp = byId[me.championId];
  if (!myChamp) throw Object.assign(new Error('Todavía no hay campeón elegido'), { status: 409 });

  const decorate = async (p) => ({
    ...p,
    rank: p.puuid ? await playerRank(lcu, p.puuid) : null,
    champ: champWr(p.championId, p.role),
  });
  const [allies, enemies] = await Promise.all([
    Promise.all(teams.allies.map(decorate)),
    Promise.all(teams.enemies.map(decorate)),
  ]);

  // Roles rivales: el cliente los da en partida; si no, se estiman con la tier list.
  const { inferRoles } = require('./recommend');
  if (sr) {
    const roles = inferRoles(enemies.map((e) => ({ championId: e.championId, role: e.role })), ranking);
    for (const e of enemies) e.role = e.role || roles[e.championId] || null;
  }
  const laneOppP = sr ? enemies.find((e) => e.role === me.role) || null : null;
  const laneOpp = laneOppP && byId[laneOppP.championId];

  let matchup = null;
  if (laneOpp) {
    const mu = await ugg.matchups(me.championId, rank).catch(() => ({}));
    const list = mu[me.role] || Object.values(mu).flat();
    const e = list.find((x) => x[0] === laneOpp.id);
    // En el archivo de un campeón, e[1] son las victorias de ese campeón.
    if (e && e[2]) matchup = { vs: laneOpp.id, winrate: e[1] / e[2], games: e[2] };
  }

  const build = await ugg.build(me.championId, me.role, rank, mode).catch(() => null);
  const enemyChamps = enemies.map((e) => byId[e.championId]).filter(Boolean);
  const comp = adaptBuild(build || {}, myChamp, enemyChamps, items);
  const tips = await writtenTips({ me, myChamp, laneOpp, matchup, enemyChamps, comp });

  // Racha, maestría y premades de los 10 jugadores.
  const list = [
    { key: 'me', puuid: me.puuid, championId: me.championId, team: 1 },
    ...allies.map((p, i) => ({ key: `a${i}`, puuid: p.puuid, championId: p.championId, team: 1 })),
    ...enemies.map((p, i) => ({ key: `e${i}`, puuid: p.puuid, championId: p.championId, team: 2 })),
  ];
  const sc = await scoutAll(lcu, list).catch(() => ({ players: {}, premades: [] }));
  allies.forEach((p, i) => { p.scout = sc.players[`a${i}`] || null; });
  enemies.forEach((p, i) => { p.scout = sc.players[`e${i}`] || null; });

  return {
    mode,
    me: { ...me, champ: champWr(me.championId, me.role), rank: me.puuid ? await playerRank(lcu, me.puuid) : null, scout: sc.players.me || null },
    allies, enemies,
    premades: sc.premades,
    laneOpponent: laneOpp ? laneOpp.id : null,
    matchup,
    build,
    adjust: comp.adjust,
    comp: { ad: comp.ad, ap: comp.ap, tanks: comp.tanks, healers: comp.healers },
    tips,
    roleLabel: ROLE_LABEL[me.role] || (sr ? '' : ROLE_LABEL[mode]),
  };
}

/** Equipos de la partida en curso a partir de /lol-gameflow/v1/session. */
function teamsFromGameflow(session, myPuuid) {
  const gd = session && session.gameData;
  if (!gd || !Array.isArray(gd.teamOne) || !gd.teamOne.length) return null;
  const map = (p) => ({
    championId: p.championId || 0,
    role: POS[String(p.selectedPosition || '').toUpperCase()] || null,
    name: p.gameName || p.summonerName || '',
    puuid: p.puuid || null,
  });
  const one = gd.teamOne.map(map);
  const two = (gd.teamTwo || []).map(map);
  const mineIsOne = one.some((p) => p.puuid && p.puuid === myPuuid);
  const myTeam = mineIsOne ? one : two;
  const meP = myTeam.find((p) => p.puuid === myPuuid);
  if (!meP || !meP.championId) return null;
  return {
    me: meP,
    allies: myTeam.filter((p) => p !== meP && p.championId),
    enemies: (mineIsOne ? two : one).filter((p) => p.championId),
  };
}

module.exports = { gamePlan, teamsFromGameflow, playerRank, champWinrate, adaptBuild };
