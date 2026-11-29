'use strict';
// Partida en vivo: lee la Live Client Data API que el juego abre en la PC (127.0.0.1:2999)
// y la resume para el celular: marcador, oro por equipo, timers de objetivos y siguiente objeto.
const https = require('https');
const EventEmitter = require('events');
const dd = require('./ddragon');

const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true });

// Tiempos de aparición (segundos de partida). Riot los cambia entre temporadas: ajustar aquí.
const SPAWN = {
  dragon: 5 * 60, dragonRespawn: 5 * 60, elderRespawn: 6 * 60,
  grubs: 8 * 60, grubsEnd: 14 * 60 + 45,
  herald: 16 * 60, heraldEnd: 24 * 60 + 45,
  baron: 25 * 60, baronRespawn: 6 * 60,
  inhib: 5 * 60,
};

const DRAGON_ES = {
  Fire: 'Infernal', Earth: 'Montaña', Water: 'Océano', Air: 'Nube', Hextech: 'Hextech', Chemtech: 'Quimtech', Elder: 'Ancestral',
};

function getJson(path) {
  return new Promise((resolve, reject) => {
    const req = https.get({ host: '127.0.0.1', port: 2999, path, agent, timeout: 1500 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode }));
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

const nameOf = (p) => (p.riotIdGameName || p.summonerName || p.riotId || '').split('#')[0];

class LiveGame extends EventEmitter {
  /** source: función async que devuelve allgamedata (el simulador trae la suya). */
  constructor({ source, buildFor } = {}) {
    super();
    this.source = source || (() => getJson('/liveclientdata/allgamedata'));
    this.buildFor = buildFor || (async () => null);
    this.timer = null;
    this.state = null;
    this.busy = false;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.poll(), 2000);
    this.timer.unref && this.timer.unref();
    this.poll();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    if (this.state) { this.state = null; this.emit('update', null); }
  }

  async poll() {
    if (this.busy) return;
    this.busy = true;
    try {
      const raw = await this.source();
      const next = await this.parse(raw);
      this.state = next;
      this.emit('update', next);
    } catch {
      // El juego todavía carga o ya terminó: se intenta otra vez.
    } finally {
      this.busy = false;
    }
  }

  async parse(raw) {
    if (!raw || !Array.isArray(raw.allPlayers) || !raw.gameData) return null;
    const [champs, items, spells] = await Promise.all([dd.champions(), dd.items(), dd.spells()]);
    const byAlias = Object.fromEntries(champs.map((c) => [c.alias.toLowerCase(), c.id]));
    const spellByIdName = Object.fromEntries(Object.values(spells).map((s) => [String(s.idName || '').toLowerCase(), s]));

    const champId = (p) => {
      if (p.championId) return p.championId; // simulador
      const alias = String(p.rawChampionName || '').replace(/^game_character_displayname_/i, '').toLowerCase();
      return byAlias[alias] || 0;
    };
    const spellOf = (sp) => {
      const raw2 = String((sp && sp.rawDisplayName) || '');
      const m = /SummonerSpell_(\w+?)_DisplayName/i.exec(raw2);
      const s = m && spellByIdName[m[1].toLowerCase()];
      return s ? { id: s.id, cd: s.cooldown || 0 } : null;
    };

    const active = raw.activePlayer || {};
    const myName = nameOf(active).toLowerCase();
    const players = raw.allPlayers.map((p) => {
      const sc = p.scores || {};
      const itemIds = (p.items || []).map((i) => i.itemID).filter(Boolean);
      return {
        name: nameOf(p),
        championId: champId(p),
        team: p.team, // ORDER (azul) o CHAOS (rojo)
        position: String(p.position || '').toLowerCase(),
        level: p.level || 0,
        k: sc.kills || 0, d: sc.deaths || 0, a: sc.assists || 0, cs: sc.creepScore || 0, ward: Math.round(sc.wardScore || 0),
        items: itemIds,
        gold: itemIds.reduce((s, id) => s + ((items[id] && items[id].gold) || 0), 0),
        dead: !!p.isDead,
        respawn: p.isDead ? Math.ceil(p.respawnTimer || 0) : 0,
        spells: [spellOf(p.summonerSpells && p.summonerSpells.summonerSpellOne), spellOf(p.summonerSpells && p.summonerSpells.summonerSpellTwo)],
        me: nameOf(p).toLowerCase() === myName,
      };
    });
    const me = players.find((p) => p.me) || players[0];
    const myTeam = me ? me.team : 'ORDER';
    const teamOfName = Object.fromEntries(players.map((p) => [p.name.toLowerCase(), p.team]));
    const side = (name) => {
      const t = teamOfName[String(name || '').split('#')[0].toLowerCase()];
      if (t) return t === myTeam ? 'ally' : 'enemy';
      // Torres o súbditos: "Turret_T1..." pertenece al equipo 1 (ORDER).
      if (/_T1_|T100/i.test(name || '')) return myTeam === 'ORDER' ? 'ally' : 'enemy';
      if (/_T2_|T200/i.test(name || '')) return myTeam === 'CHAOS' ? 'ally' : 'enemy';
      return null;
    };

    const now = raw.gameData.gameTime || 0;
    const events = (raw.events && raw.events.Events) || [];
    const obj = {
      dragon: { last: null, count: { ally: [], enemy: [] } },
      baron: { last: null, count: { ally: 0, enemy: 0 } },
      herald: { taken: null },
      grubs: { count: { ally: 0, enemy: 0 }, last: null },
      towers: { ally: 0, enemy: 0 },
      inhibs: [],
    };
    for (const e of events) {
      const t = e.EventTime || 0;
      const who = side(e.KillerName);
      switch (e.EventName) {
        case 'DragonKill': {
          obj.dragon.last = { at: t, type: e.DragonType, side: who, stolen: e.Stolen === 'True' };
          if (who && e.DragonType !== 'Elder') obj.dragon.count[who].push(e.DragonType);
          break;
        }
        case 'BaronKill': obj.baron.last = { at: t, side: who }; if (who) obj.baron.count[who]++; break;
        case 'HeraldKill': obj.herald.taken = { at: t, side: who }; break;
        case 'HordeKill': if (who) obj.grubs.count[who]++; obj.grubs.last = t; break;
        case 'TurretKilled': {
          // Quien destruye la torre suma; la torre es del otro equipo.
          if (who) obj.towers[who]++;
          break;
        }
        case 'InhibKilled': {
          const lost = /_T1_|T1_/.test(e.InhibKilled || '') ? 'ORDER' : 'CHAOS';
          obj.inhibs = obj.inhibs.filter((x) => x.id !== e.InhibKilled);
          obj.inhibs.push({ id: e.InhibKilled, side: lost === myTeam ? 'ally' : 'enemy', respawnAt: t + SPAWN.inhib });
          break;
        }
        case 'InhibRespawned': obj.inhibs = obj.inhibs.filter((x) => x.id !== e.InhibRespawned); break;
        default:
      }
    }
    obj.inhibs = obj.inhibs.filter((x) => x.respawnAt > now);

    // ---- Timers ----
    const timers = [];
    const soul = obj.dragon.count.ally.length >= 4 ? 'ally' : obj.dragon.count.enemy.length >= 4 ? 'enemy' : null;
    const dLast = obj.dragon.last;
    const dragonAt = dLast ? dLast.at + (soul || dLast.type === 'Elder' ? SPAWN.elderRespawn : SPAWN.dragonRespawn) : SPAWN.dragon;
    timers.push({
      key: 'dragon', label: soul ? 'Dragón Ancestral' : 'Dragón', at: dragonAt,
      info: dLast ? `Último: ${DRAGON_ES[dLast.type] || dLast.type}${dLast.side ? (dLast.side === 'ally' ? ' (tu equipo)' : ' (rival)') : ''}` : '',
    });
    if (now < SPAWN.grubsEnd && obj.grubs.count.ally + obj.grubs.count.enemy < 3) timers.push({ key: 'grubs', label: 'Larvas del Vacío', at: SPAWN.grubs, until: SPAWN.grubsEnd });
    if (!obj.herald.taken && now < SPAWN.heraldEnd) timers.push({ key: 'herald', label: 'Heraldo', at: SPAWN.herald, until: SPAWN.heraldEnd });
    const bLast = obj.baron.last;
    timers.push({ key: 'baron', label: 'Barón Nashor', at: bLast ? bLast.at + SPAWN.baronRespawn : SPAWN.baron, info: bLast ? `Último: ${bLast.side === 'ally' ? 'tu equipo' : bLast.side === 'enemy' ? 'rival' : '?'}` : '' });
    for (const i of obj.inhibs) timers.push({ key: `inhib-${i.id}`, label: `Inhibidor ${i.side === 'ally' ? 'tuyo' : 'rival'}`, at: i.respawnAt });

    // ---- Equipos ----
    const team = (t) => {
      const list = players.filter((p) => p.team === t);
      return { kills: list.reduce((s, p) => s + p.k, 0), gold: list.reduce((s, p) => s + p.gold, 0) };
    };
    const enemyTeam = myTeam === 'ORDER' ? 'CHAOS' : 'ORDER';

    // ---- Siguiente objeto ----
    let next = null;
    if (me && me.championId) {
      const b = await this.buildFor(me.championId).catch(() => null);
      if (b) {
        const owned = new Set(me.items);
        const plan = [...(b.core || []), ...((b.options || []).map((o) => o[0]))].filter(Boolean);
        const id = plan.find((x) => !owned.has(x));
        if (id && items[id]) {
          next = { id, name: items[id].name, gold: items[id].gold, missing: Math.max(0, items[id].gold - Math.floor(active.currentGold || 0)) };
        }
      }
    }

    return {
      at: Date.now(),
      time: now,
      mode: raw.gameData.gameMode || '',
      myTeam,
      me: me ? { name: me.name, championId: me.championId, gold: Math.floor(active.currentGold || 0), level: active.level || me.level } : null,
      players: players.map((p) => ({ ...p, side: p.team === myTeam ? 'ally' : 'enemy' })),
      teams: { ally: { ...team(myTeam), towers: obj.towers.ally, dragons: obj.dragon.count.ally, barons: obj.baron.count.ally, grubs: obj.grubs.count.ally },
        enemy: { ...team(enemyTeam), towers: obj.towers.enemy, dragons: obj.dragon.count.enemy, barons: obj.baron.count.enemy, grubs: obj.grubs.count.enemy } },
      timers,
      soul,
      next,
    };
  }
}

module.exports = { LiveGame, SPAWN };
