'use strict';
// Análisis de partidas: compara tus números con lo esperado para tu rol y con tu rival de línea,
// y da consejos concretos de qué mejorar.

const ROLE_FROM = (p) => {
  const lane = String(p.lane || '').toUpperCase();
  const role = String(p.roleTag || '').toUpperCase();
  if (lane === 'TOP') return 'top';
  if (lane === 'JUNGLE') return 'jungle';
  if (lane === 'MIDDLE' || lane === 'MID') return 'mid';
  if (lane === 'BOTTOM' || lane === 'BOT') return role === 'DUO_SUPPORT' || role === 'SUPPORT' ? 'support' : 'adc';
  return null;
};

// Valores de referencia aproximados para un jugador sólido (Esmeralda–Diamante).
const BENCH = {
  top: { csm: 7, vpm: 0.7, kp: 0.45, dmg: 0.22, dpm: 0.22 },
  jungle: { csm: 5.8, vpm: 1.0, kp: 0.6, dmg: 0.17, dpm: 0.2 },
  mid: { csm: 7.5, vpm: 0.75, kp: 0.55, dmg: 0.26, dpm: 0.2 },
  adc: { csm: 8, vpm: 0.65, kp: 0.55, dmg: 0.26, dpm: 0.2 },
  support: { csm: 1.2, vpm: 2.1, kp: 0.6, dmg: 0.1, dpm: 0.22 },
  aram: { csm: 2.5, vpm: 0, kp: 0.6, dmg: 0.2, dpm: 0.45 },
};

const ARAM_QUEUES = new Set([450, 100, 720, 2400, 3270]);

const LABEL = {
  csm: 'CS por minuto', vpm: 'Visión por minuto', kp: 'Participación en asesinatos',
  dmg: 'Parte del daño de tu equipo', dpm: 'Muertes por minuto', gpm: 'Oro por minuto',
};

const TIP = {
  csm: (v, b) => `Farmeaste ${v.toFixed(1)} CS/min; apunta a ${b.toFixed(1)}+. Practica el último golpe, no dejes oleadas sin recoger al moverte y vuelve a la línea después de cada objetivo.`,
  vpm: (v, b) => `Tu visión fue ${v.toFixed(2)} por minuto (meta ${b.toFixed(2)}). Compra una ward de control en cada regreso y usa el amuleto en ríos y entradas de jungla antes de los objetivos.`,
  kp: (v, b) => `Participaste en el ${Math.round(v * 100)}% de los asesinatos (meta ${Math.round(b * 100)}%). Mira el minimapa y únete a las peleas por dragón, heraldo y barón.`,
  dmg: (v, b) => `Hiciste el ${Math.round(v * 100)}% del daño de tu equipo (esperado ${Math.round(b * 100)}%). Busca pelear cuando tus habilidades estén listas y colócate donde puedas pegar sin morir.`,
  dpm: (v, b) => `Moriste ${(v * 10).toFixed(1)} veces cada 10 min (meta ${(b * 10).toFixed(1)} o menos). Antes de avanzar, revisa dónde está la jungla rival y no persigas sin visión.`,
};

function grade(ratio) {
  if (ratio >= 1.1) return 'A';
  if (ratio >= 0.9) return 'B';
  if (ratio >= 0.7) return 'C';
  return 'D';
}

/** Métricas de un jugador en una partida. */
function metrics(p, team, min) {
  const teamKills = team.reduce((s, x) => s + x.k, 0) || 1;
  const teamDmg = team.reduce((s, x) => s + x.dmg, 0) || 1;
  return {
    csm: p.cs / min,
    gpm: p.gold / min,
    vpm: p.vision / min,
    kp: (p.k + p.a) / teamKills,
    dmg: p.dmg / teamDmg,
    dpm: p.d / min,
    kda: (p.k + p.a) / Math.max(1, p.d),
  };
}

/** Análisis de una partida (objeto de C.matchDetail). */
function analyzeGame(g) {
  const min = Math.max(1, g.duration / 60);
  const me = g.players.find((p) => p.puuid && p.puuid === g.me.puuid) || g.me;
  const team = g.players.filter((p) => p.teamId === me.teamId);
  const enemies = g.players.filter((p) => p.teamId !== me.teamId);
  const aram = ARAM_QUEUES.has(Number(g.queueId));
  const role = aram ? 'aram' : ROLE_FROM(me);
  const bench = BENCH[role] || null;
  const m = metrics(me, team, min);

  const opp = !aram && role ? enemies.find((p) => ROLE_FROM(p) === role) : null;
  const om = opp ? metrics(opp, enemies, min) : null;

  const grades = {};
  if (bench) {
    for (const k of ['csm', 'vpm', 'kp', 'dmg', 'dpm']) {
      if (!bench[k]) continue;
      const ratio = k === 'dpm' ? bench[k] / Math.max(0.01, m[k]) : m[k] / bench[k];
      grades[k] = { value: m[k], bench: bench[k], ratio, grade: grade(ratio), label: LABEL[k] };
    }
  }
  const ratios = Object.values(grades).map((x) => Math.min(1.4, x.ratio));
  const score = ratios.length ? Math.round(Math.min(100, (ratios.reduce((s, x) => s + x, 0) / ratios.length) * 75)) : null;

  const tips = Object.entries(grades)
    .filter(([, x]) => x.ratio < 0.9)
    .sort((a, b) => a[1].ratio - b[1].ratio)
    .slice(0, 3)
    .map(([k, x]) => TIP[k](x.value, x.bench));
  const good = Object.values(grades).filter((x) => x.ratio >= 1.1).map((x) => x.label);

  return {
    gameId: g.gameId, queue: g.queue, mode: aram ? 'aram' : 'sr', role, win: me.win, remake: g.remake,
    championId: me.championId, duration: g.duration, created: g.created,
    stats: { ...m, dmgShare: m.dmg, k: me.k, d: me.d, a: me.a, cs: me.cs, gold: me.gold, dmg: me.dmg, vision: me.vision },
    grades, score, tips, good,
    opponent: opp ? {
      championId: opp.championId, name: opp.name,
      stats: { ...om, dmgShare: om.dmg, k: opp.k, d: opp.d, a: opp.a, cs: opp.cs, gold: opp.gold, dmg: opp.dmg, vision: opp.vision },
    } : null,
    teamRank: {
      dmg: 1 + team.filter((p) => p.dmg > me.dmg).length,
      gold: 1 + team.filter((p) => p.gold > me.gold).length,
      vision: 1 + team.filter((p) => p.vision > me.vision).length,
    },
  };
}

/** Resumen de varias partidas ya analizadas. */
function summarize(list) {
  const games = list.filter((a) => !a.remake);
  if (!games.length) return { games: 0 };
  const avg = (f) => games.reduce((s, a) => s + f(a), 0) / games.length;
  const wins = games.filter((a) => a.win).length;

  const byChamp = {};
  const byRole = {};
  for (const a of games) {
    const c = (byChamp[a.championId] = byChamp[a.championId] || { championId: a.championId, games: 0, wins: 0, k: 0, d: 0, a: 0 });
    c.games++; if (a.win) c.wins++; c.k += a.stats.k; c.d += a.stats.d; c.a += a.stats.a;
    if (a.role) {
      const r = (byRole[a.role] = byRole[a.role] || { role: a.role, games: 0, wins: 0 });
      r.games++; if (a.win) r.wins++;
    }
  }
  const champs = Object.values(byChamp).map((c) => ({ ...c, winrate: c.wins / c.games, kda: (c.k + c.a) / Math.max(1, c.d) }))
    .sort((x, y) => y.games - x.games || y.winrate - x.winrate);

  // Promedio de cada nota (ratio contra la referencia de su rol).
  const sums = {};
  for (const a of games) {
    for (const [k, g] of Object.entries(a.grades)) {
      sums[k] = sums[k] || { label: g.label, ratio: 0, value: 0, bench: 0, n: 0 };
      sums[k].ratio += g.ratio; sums[k].value += g.value; sums[k].bench += g.bench; sums[k].n++;
    }
  }
  const areas = Object.entries(sums).map(([k, x]) => ({
    key: k, label: x.label, value: x.value / x.n, bench: x.bench / x.n, ratio: x.ratio / x.n, grade: grade(x.ratio / x.n),
  })).sort((a, b) => a.ratio - b.ratio);

  const tips = areas.filter((x) => x.ratio < 0.95).slice(0, 3).map((x) => TIP[x.key](x.value, x.bench));
  const strong = areas.filter((x) => x.ratio >= 1.05).map((x) => x.label);
  if (!tips.length) tips.push('Tus números están al nivel de tu rol. Para subir, enfócate en tomar mejores decisiones en objetivos y en cerrar partidas con ventaja.');

  const recent = games.slice(0, 5);
  const older = games.slice(5, 15);
  const trend = older.length >= 3 ? {
    recentWr: recent.filter((a) => a.win).length / recent.length,
    olderWr: older.filter((a) => a.win).length / older.length,
    recentScore: recent.reduce((s, a) => s + (a.score || 0), 0) / recent.length,
    olderScore: older.reduce((s, a) => s + (a.score || 0), 0) / older.length,
  } : null;

  const enough = champs.filter((c) => c.games >= 2);
  return {
    games: games.length,
    wins,
    winrate: wins / games.length,
    kda: avg((a) => a.stats.k + a.stats.a) / Math.max(0.1, avg((a) => a.stats.d)),
    avg: { k: avg((a) => a.stats.k), d: avg((a) => a.stats.d), a: avg((a) => a.stats.a), csm: avg((a) => a.stats.csm), vpm: avg((a) => a.stats.vpm), score: avg((a) => a.score || 0) },
    champs: champs.slice(0, 8),
    roles: Object.values(byRole).map((r) => ({ ...r, winrate: r.wins / r.games })).sort((a, b) => b.games - a.games),
    areas, tips, strong, trend,
    best: enough.slice().sort((a, b) => b.winrate - a.winrate || b.kda - a.kda)[0] || null,
    worst: enough.slice().sort((a, b) => a.winrate - b.winrate || a.kda - b.kda)[0] || null,
  };
}

module.exports = { analyzeGame, summarize, ROLE_FROM };
