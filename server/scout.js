'use strict';
// "Espiar" a los jugadores de la partida: racha, campeones que juegan, maestría y quiénes van juntos.
// Todo sale de la API local del cliente (historial y maestría por puuid).

const HIST = 20;
const cache = new Map();

async function history(lcu, puuid) {
  const r = await lcu.get(`/lol-match-history/v1/products/lol/${encodeURIComponent(puuid)}/matches?begIndex=0&endIndex=${HIST}`);
  const games = (r && r.games && r.games.games) || [];
  return games
    .map((g) => {
      const p = (g.participants || [])[0] || {};
      const st = p.stats || {};
      return {
        gameId: g.gameId, queueId: g.queueId, created: g.gameCreation, duration: g.gameDuration,
        championId: p.championId, win: !!st.win, k: st.kills || 0, d: st.deaths || 0, a: st.assists || 0,
        remake: (g.gameDuration || 0) < 300,
      };
    })
    .sort((a, b) => b.created - a.created);
}

async function mastery(lcu, puuid) {
  const list = await lcu.get(`/lol-champion-mastery/v1/${encodeURIComponent(puuid)}/champion-mastery`).catch(() => null);
  const out = {};
  for (const m of Array.isArray(list) ? list : []) {
    out[m.championId] = { level: m.championLevel, points: m.championPoints, last: m.lastPlayTime };
  }
  return out;
}

/** Datos de un jugador (con caché de 10 min). */
async function player(lcu, puuid) {
  if (!puuid) return null;
  const hit = cache.get(puuid);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.value;
  const [games, mast] = await Promise.all([history(lcu, puuid).catch(() => []), mastery(lcu, puuid).catch(() => ({}))]);
  const value = { games, mastery: mast };
  cache.set(puuid, { at: Date.now(), value });
  return value;
}

/** Resumen del jugador con su campeón actual y etiquetas en español. */
function summarize(data, championId) {
  if (!data) return null;
  const real = data.games.filter((g) => !g.remake);
  let streak = 0;
  for (const g of real) {
    if (streak === 0) streak = g.win ? 1 : -1;
    else if ((streak > 0) === g.win) streak += streak > 0 ? 1 : -1;
    else break;
  }
  const wins = real.filter((g) => g.win).length;
  const onChamp = real.filter((g) => g.championId === championId);
  const champWins = onChamp.filter((g) => g.win).length;
  const m = data.mastery[championId] || null;

  const counts = {};
  for (const g of real) counts[g.championId] = (counts[g.championId] || 0) + 1;
  const main = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];

  const tags = [];
  if (streak >= 3) tags.push({ good: true, text: `Racha de ${streak} victorias` });
  if (streak <= -3) tags.push({ bad: true, text: `Racha de ${-streak} derrotas` });
  if (championId && real.length >= 8 && onChamp.length / real.length >= 0.6) tags.push({ good: true, text: 'One-trick' });
  if (championId && m && m.points >= 500000) tags.push({ good: true, text: `Main (${Math.round(m.points / 1000)}k pts)` });
  if (championId && !onChamp.length && (!m || m.points < 8000) && real.length) tags.push({ bad: true, text: 'Casi nunca lo juega' });
  if (onChamp.length >= 4 && champWins / onChamp.length >= 0.7) tags.push({ good: true, text: `${Math.round((100 * champWins) / onChamp.length)}% con él` });
  if (onChamp.length >= 4 && champWins / onChamp.length <= 0.3) tags.push({ bad: true, text: `${Math.round((100 * champWins) / onChamp.length)}% con él` });
  const lastGame = data.games[0];
  if (lastGame && Date.now() - lastGame.created > 14 * 24 * 3600 * 1000) tags.push({ text: 'Vuelve tras días sin jugar' });

  return {
    recent: { games: real.length, wins },
    streak,
    champ: { games: onChamp.length, wins: champWins, mastery: m },
    main: main ? { championId: Number(main[0]), games: main[1] } : null,
    tags,
    gameIds: data.games.map((g) => g.gameId),
  };
}

/**
 * Agrupa a los jugadores que comparten 2 o más partidas recientes (probable dúo o premade).
 * players: [{ key, puuid, team }]  →  [{ team, keys: [...], shared }]
 */
function premades(players, infos) {
  const ids = players.map((p) => new Set((infos[p.key] && infos[p.key].gameIds) || []));
  const parent = players.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const shared = {};
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      if (players[i].team !== players[j].team) continue;
      let n = 0;
      for (const g of ids[i]) if (ids[j].has(g)) n++;
      if (n >= 2) { parent[find(i)] = find(j); shared[`${i}-${j}`] = n; }
    }
  }
  const groups = {};
  players.forEach((p, i) => { (groups[find(i)] = groups[find(i)] || []).push(i); });
  return Object.values(groups).filter((g) => g.length >= 2).map((g) => {
    let max = 0;
    for (const a of g) for (const b of g) if (shared[`${a}-${b}`] > max) max = shared[`${a}-${b}`];
    return { team: players[g[0]].team, keys: g.map((i) => players[i].key), shared: max };
  });
}

/** Analiza una lista de jugadores { key, puuid, championId, team } en paralelo. */
async function scoutAll(lcu, players) {
  const infos = {};
  const raw = {};
  await Promise.all(players.map(async (p) => {
    if (!p.puuid) return;
    raw[p.key] = await player(lcu, p.puuid).catch(() => null);
    infos[p.key] = summarize(raw[p.key], p.championId);
  }));
  const groups = premades(players.filter((p) => infos[p.key]), infos);
  for (const info of Object.values(infos)) if (info) delete info.gameIds;
  return { players: infos, premades: groups };
}

module.exports = { scoutAll, summarize, premades };
