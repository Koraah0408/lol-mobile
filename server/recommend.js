'use strict';
// Recomendación de picks según tu rol, el rival de línea, tus aliados y la composición.
const ugg = require('./ugg');
const dd = require('./ddragon');

const { ROLES, ROLE_LABEL } = ugg;
const pct = (x) => (x * 100).toFixed(1) + '%';

// Suavizado bayesiano: con pocas partidas el resultado se acerca al valor base.
const smooth = (wins, games, base, k) => (wins + k * base) / (games + k);

function damageType(champ) {
  if (!champ) return null;
  const { attack = 0, magic = 0 } = champ.info || {};
  if (magic >= attack + 2) return 'AP';
  if (attack >= magic + 2) return 'AD';
  return champ.tags && champ.tags.includes('Mage') ? 'AP' : 'AD';
}

function isFrontline(champ) {
  if (!champ) return false;
  const tags = champ.tags || [];
  return tags.includes('Tank') || (tags[0] === 'Fighter' && (champ.info && champ.info.defense) >= 5);
}

/** Asigna roles probables a campeones sin rol conocido (por ejemplo, el equipo rival). */
function inferRoles(list, ranking, taken = []) {
  const known = {};
  const used = new Set(taken);
  for (const x of list) if (x.role) { known[x.championId] = x.role; used.add(x.role); }
  const unknown = list.filter((x) => !x.role).map((x) => x.championId);
  if (!unknown.length) return known;

  const likelihood = (id, role) => {
    const total = ROLES.reduce((s, r) => s + ((ranking[r][id] || [0, 0])[1]), 0) || 1;
    return Math.log(((ranking[role][id] || [0, 0])[1]) / total + 0.002);
  };
  const free = ROLES.filter((r) => !used.has(r));
  let best = null;
  let bestScore = -Infinity;
  const walk = (i, chosen, score) => {
    if (i === unknown.length || chosen.length === free.length) {
      if (score > bestScore) { bestScore = score; best = chosen.slice(); }
      return;
    }
    for (const r of free) {
      if (chosen.includes(r)) continue;
      chosen.push(r);
      walk(i + 1, chosen, score + likelihood(unknown[i], r));
      chosen.pop();
    }
  };
  walk(0, [], 0);
  unknown.forEach((id, i) => { if (best && best[i]) known[id] = best[i]; });
  return known;
}

/**
 * draft = {
 *   role: 'mid',                                  // tu rol
 *   allies: [{ championId, role? }],              // picks de tu equipo (sin ti)
 *   enemies: [{ championId, role? }],             // picks rivales
 *   bans: [championId], rank, owned: [championId] | null, onlyOwned
 * }
 */
async function recommend(draft) {
  const rank = draft.rank;
  const role = ROLES.includes(draft.role) ? draft.role : null;
  if (!role) throw Object.assign(new Error('Elige tu rol para recomendar'), { status: 400 });

  const [ranking, champs] = await Promise.all([ugg.ranking(rank), dd.champions()]);
  const byId = Object.fromEntries(champs.map((c) => [c.id, c]));
  const name = (id) => (byId[id] ? byId[id].name : `#${id}`);

  const allies = (draft.allies || []).filter((x) => x && x.championId > 0);
  const enemies = (draft.enemies || []).filter((x) => x && x.championId > 0);
  const unavailable = new Set([
    ...allies.map((x) => x.championId), ...enemies.map((x) => x.championId), ...(draft.bans || []),
  ]);
  const owned = Array.isArray(draft.owned) && draft.owned.length ? new Set(draft.owned) : null;

  const allyRoles = inferRoles(allies, ranking, [role]);
  const enemyRoles = inferRoles(enemies, ranking);
  const laneOpp = enemies.find((e) => enemyRoles[e.championId] === role) || null;

  // ---- Candidatos: campeones con suficiente presencia en tu rol ----
  const tier = ranking[role];
  const totalGames = Object.values(tier).reduce((s, [, g]) => s + g, 0) || 1;
  // Con una champion pool fija solo se consideran esos campeones (aunque casi nadie los juegue en el rol).
  const pool = Array.isArray(draft.pool) && draft.pool.length ? new Set(draft.pool.map(Number)) : null;
  const candidates = pool
    ? [...pool].filter((id) => byId[id] && !unavailable.has(id)).map((id) => {
      const [w, g] = tier[id] || [0, 0];
      return { id, w, g, pickrate: (2 * g) / totalGames };
    })
    : Object.entries(tier)
      .map(([id, [w, g]]) => ({ id: Number(id), w, g, pickrate: (2 * g) / totalGames }))
      .filter((c) => c.pickrate >= 0.006 && !unavailable.has(c.id) && byId[c.id]);

  // ---- Datos de enfrentamiento y sinergia (un archivo por rival de línea / aliado) ----
  let oppMap = null;
  if (laneOpp) {
    try {
      const mu = await ugg.matchups(laneOpp.championId, rank);
      oppMap = new Map((mu[role] || []).map(([id, w, g]) => [id, { w, g }]));
    } catch { oppMap = null; }
  }

  const allyData = await Promise.all(allies.map(async (a) => {
    const aRole = allyRoles[a.championId];
    if (!aRole) return null;
    try {
      const d = await ugg.duos(a.championId, rank);
      const [aw, ag] = ranking[aRole][a.championId] || [0, 0];
      return {
        id: a.championId, role: aRole,
        base: ag ? smooth(aw, ag, 0.5, 500) : 0.5,
        map: new Map((d[aRole] || []).map(([id, w, g]) => [id, { w, g }])),
      };
    } catch { return null; }
  }));

  // ---- Composición del equipo ----
  const allyChamps = allies.map((a) => byId[a.championId]).filter(Boolean);
  const ad = allyChamps.filter((c) => damageType(c) === 'AD').length;
  const ap = allyChamps.filter((c) => damageType(c) === 'AP').length;
  const front = allyChamps.filter(isFrontline).length;

  const scored = candidates.map((c) => {
    const champ = byId[c.id];
    const base = smooth(c.w, c.g, 0.5, 500);
    const parts = { base: (base - 0.5) * 100 * 0.8, matchup: 0, synergy: 0, comp: 0 };
    const reasons = [];
    let matchup = null;

    if (oppMap && laneOpp) {
      const e = oppMap.get(c.id);
      if (e && e.g >= 15) {
        const myWins = e.g - e.w; // el archivo guarda las victorias del rival
        const mwr = smooth(myWins, e.g, base, 300);
        parts.matchup = (mwr - base) * 100 * 0.7;
        matchup = { vs: laneOpp.championId, winrate: myWins / e.g, games: e.g };
        reasons.push({
          good: parts.matchup >= 0,
          text: `${pct(myWins / e.g)} contra ${name(laneOpp.championId)} (${e.g.toLocaleString('es')} partidas)`,
        });
      }
    }

    const syn = [];
    for (const a of allyData) {
      if (!a) continue;
      const e = a.map.get(c.id);
      if (!e || e.g < 30) continue;
      const delta = (smooth(e.w, e.g, a.base, 200) - a.base) * 100;
      parts.synergy += delta * 0.5;
      syn.push({ id: a.id, delta, winrate: e.w / e.g, games: e.g });
    }
    syn.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
    if (syn[0] && Math.abs(syn[0].delta) >= 0.6) {
      reasons.push({
        good: syn[0].delta > 0,
        text: `${syn[0].delta > 0 ? 'Buena' : 'Mala'} sinergia con ${name(syn[0].id)} (${syn[0].delta > 0 ? '+' : ''}${syn[0].delta.toFixed(1)}% sobre su promedio, ${syn[0].games.toLocaleString('es')} partidas)`,
      });
    }

    const type = damageType(champ);
    if (allyChamps.length >= 2) {
      if (ap === 0 && ad >= 2 && type === 'AP') { parts.comp += 1.5; reasons.push({ good: true, text: 'Tu equipo no tiene daño mágico' }); }
      if (ad === 0 && ap >= 2 && type === 'AD') { parts.comp += 1.5; reasons.push({ good: true, text: 'Tu equipo no tiene daño físico' }); }
      if (ap >= 3 && type === 'AP') { parts.comp -= 1; reasons.push({ good: false, text: 'Demasiado daño mágico en tu equipo' }); }
      if (ad >= 3 && type === 'AD') { parts.comp -= 1; reasons.push({ good: false, text: 'Demasiado daño físico en tu equipo' }); }
      if (front === 0 && isFrontline(champ)) { parts.comp += 1; reasons.push({ good: true, text: 'Aporta línea frontal' }); }
    }

    reasons.unshift(c.g
      ? { good: base >= 0.5, text: `${pct(c.w / c.g)} de victorias en ${ROLE_LABEL[role]} (${pct(c.pickrate)} de selección)` }
      : { good: false, text: `Casi no se juega en ${ROLE_LABEL[role]}` });

    const score = parts.base + parts.matchup + parts.synergy + parts.comp;
    return {
      id: c.id, score, parts, reasons, matchup, damage: type,
      winrate: c.g ? c.w / c.g : null, games: c.g, pickrate: c.pickrate,
      owned: owned ? owned.has(c.id) : null,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  const list = draft.onlyOwned && owned ? scored.filter((x) => x.owned) : scored;

  // "Malos picks": entre los populares del rol, los que peor resultan en este draft.
  const popular = scored.slice().sort((a, b) => b.games - a.games).slice(0, 30);
  const bad = popular.filter((x) => x.score < -1).sort((a, b) => a.score - b.score).slice(0, 6);

  return {
    role, rank: rank || ugg.DEFAULT_RANK,
    laneOpponent: laneOpp ? laneOpp.championId : null,
    enemyRoles, allyRoles,
    team: { ad, ap, frontline: front },
    good: list.slice(0, 12),
    bad,
  };
}

module.exports = { recommend, inferRoles, damageType, isFrontline };
