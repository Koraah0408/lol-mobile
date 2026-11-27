'use strict';
// Cliente de LoL simulado (npm run mock): sirve para probar la app sin abrir el juego.
// Recorre lobby → cola → partida encontrada → selección de campeones → partida → lobby.
const EventEmitter = require('events');

const ALLIES = [
  { cell: 0, pos: 'top', champ: 266, name: 'Aliado Top' },
  { cell: 1, pos: 'jungle', champ: 64, name: 'Aliado Jungla' },
  { cell: 3, pos: 'bottom', champ: 222, name: 'Aliado ADC' },
  { cell: 4, pos: 'utility', champ: 412, name: 'Aliado Soporte' },
];
const ENEMIES = [86, 121, 238, 51, 89]; // Garen, Kha'Zix, Zed, Caitlyn, Leona
const ME = 2;

class MockLCU extends EventEmitter {
  constructor() {
    super();
    this.connected = false;
    this.phase = 'Lobby';
    this.prefs = { first: 'MIDDLE', second: 'TOP' };
    this.search = null;
    this.rc = null;
    this.session = null;
    this.timers = [];
    this.nextPage = 10;
    this.pages = [
      { id: 1, name: 'Mi página', isDeletable: true, current: true },
      { id: 2, name: 'iTero Recommended Runes', isDeletable: true, current: false },
      { id: 3, name: 'Página de prueba', isDeletable: true, current: false },
    ];
    this.games = makeGames();
  }

  start() {
    setTimeout(() => { this.connected = true; this.emit('connect'); }, 300);
  }

  _emit(uri, data, eventType = 'Update') { this.emit('event', { uri, eventType, data }); }
  _later(ms, fn) { const t = setTimeout(fn, ms); this.timers.push(t); return t; }
  _clear() { this.timers.forEach(clearTimeout); this.timers = []; }

  _setPhase(p) {
    this.phase = p;
    this._emit('/lol-gameflow/v1/gameflow-phase', p);
    if (p === 'Lobby') this._emit('/lol-lobby/v2/lobby', this._lobby());
  }

  _lobby() {
    const member = {
      puuid: 'mock', gameName: 'Invocador', firstPositionPreference: this.prefs.first,
      secondPositionPreference: this.prefs.second,
    };
    return {
      canStartActivity: true,
      gameConfig: { queueId: 420, showPositionSelector: true },
      localMember: member,
      members: [member],
    };
  }

  // ---- cola ----
  _startQueue() {
    if (this.phase !== 'Lobby') return false;
    this._clear();
    this._setPhase('Matchmaking');
    let t = 0;
    this.search = { searchState: 'Searching', timeInQueue: 0, estimatedQueueTime: 95 };
    this._emit('/lol-matchmaking/v1/search', this.search);
    const tick = () => {
      t += 1;
      this.search = { ...this.search, timeInQueue: t };
      this._emit('/lol-matchmaking/v1/search', this.search);
      if (t >= 5) return this._readyCheck();
      this._later(1000, tick);
    };
    this._later(1000, tick);
    return true;
  }

  _stopQueue() {
    this._clear();
    this.search = null;
    this.rc = null;
    this._emit('/lol-matchmaking/v1/search', null, 'Delete');
    this._setPhase('Lobby');
  }

  _readyCheck() {
    this._setPhase('ReadyCheck');
    this.rc = { state: 'InProgress', playerResponse: 'None', timer: 0 };
    this._emit('/lol-matchmaking/v1/ready-check', this.rc);
    const tick = () => {
      if (!this.rc) return;
      this.rc = { ...this.rc, timer: this.rc.timer + 1 };
      this._emit('/lol-matchmaking/v1/ready-check', this.rc);
      if (this.rc.timer >= 12) {
        const accepted = this.rc.playerResponse === 'Accepted';
        this.rc = null;
        this._emit('/lol-matchmaking/v1/ready-check', null, 'Delete');
        if (accepted) return this._startChampSelect();
        return this._stopQueue();
      }
      this._later(1000, tick);
    };
    this._later(1000, tick);
  }

  _respond(answer) {
    if (!this.rc) return false;
    this.rc = { ...this.rc, playerResponse: answer };
    this._emit('/lol-matchmaking/v1/ready-check', this.rc);
    if (answer === 'Accepted') {
      this._later(1500, () => {
        this._clear();
        this.rc = null;
        this._emit('/lol-matchmaking/v1/ready-check', null, 'Delete');
        this._startChampSelect();
      });
    } else {
      this._later(500, () => this._stopQueue());
    }
    return true;
  }

  // ---- selección de campeones ----
  _startChampSelect() {
    let id = 1;
    const action = (actorCellId, type, ally = true) => ({
      id: id++, actorCellId, type, championId: 0, completed: false, isInProgress: false, isAllyAction: ally,
    });
    const myTeam = [...ALLIES.map((a) => ({ cellId: a.cell, assignedPosition: a.pos, gameName: a.name, puuid: `ally${a.cell}` })),
      { cellId: ME, assignedPosition: 'middle', gameName: 'Invocador', puuid: 'mock' }]
      .sort((a, b) => a.cellId - b.cellId)
      .map((p) => ({ ...p, championId: 0, championPickIntent: 0, spell1Id: 4, spell2Id: 14 }));
    const theirTeam = ENEMIES.map((_, i) => ({ cellId: 5 + i, championId: 0, assignedPosition: '' }));

    // Turnos: mi baneo, picks 1-2-2-2-2-1 (simplificado).
    const steps = [
      [action(ME, 'ban')],
      [action(0, 'pick')],
      [action(5, 'pick', false), action(6, 'pick', false)],
      [action(1, 'pick'), action(ME, 'pick')],
      [action(7, 'pick', false), action(8, 'pick', false)],
      [action(3, 'pick'), action(4, 'pick')],
      [action(9, 'pick', false)],
    ];
    this.session = {
      localPlayerCellId: ME, queueId: 420, myTeam, theirTeam, actions: steps,
      bans: { myTeamBans: [], theirTeamBans: [] },
      timer: { phase: 'BAN_PICK', adjustedTimeLeftInPhase: 30000, totalTimeInPhase: 30000 },
      trades: [], pickOrderSwaps: [],
      positionSwaps: [{ id: 1, cellId: 0, state: 'AVAILABLE' }],
    };
    this.step = 0;
    this._setPhase('ChampSelect');
    this._beginStep();
  }

  _push() {
    // Igual que el cliente real: el tiempo restante baja aunque haya otras actualizaciones.
    const s = this.session;
    if (s && s.timer && this.phaseEnds) s.timer.adjustedTimeLeftInPhase = Math.max(0, this.phaseEnds - Date.now());
    this._emit('/lol-champ-select/v1/session', JSON.parse(JSON.stringify(s)));
  }

  _beginStep() {
    const s = this.session;
    if (!s) return;
    if (this.step >= s.actions.length) {
      s.timer = { phase: 'FINALIZATION', adjustedTimeLeftInPhase: 8000, totalTimeInPhase: 8000 };
      this.phaseEnds = Date.now() + 8000;
      this._push();
      this._later(8000, () => this._startGame());
      return;
    }
    const group = s.actions[this.step];
    group.forEach((a) => { a.isInProgress = true; });
    const mine = group.some((a) => a.actorCellId === ME);
    const time = mine ? 30000 : 4000;
    s.timer = { phase: 'BAN_PICK', adjustedTimeLeftInPhase: time, totalTimeInPhase: time };
    this.phaseEnds = Date.now() + time;
    this._push();
    // Los demás eligen solos; si se te acaba el tiempo, el simulador fija por ti.
    group.filter((a) => a.actorCellId !== ME).forEach((a) => {
      this._later(1500 + Math.random() * 2000, () => this._completeBot(a));
    });
    this.stepTimer = this._later(time, () => {
      group.filter((a) => !a.completed).forEach((a) => {
        if (a.actorCellId === ME) this._complete(a, a.championId || (a.type === 'ban' ? 0 : 103));
        else this._completeBot(a);
      });
    });
  }

  _completeBot(a) {
    if (a.completed) return;
    const s = this.session;
    if (a.type === 'ban') return this._complete(a, 0);
    const ally = ALLIES.find((x) => x.cell === a.actorCellId);
    const champ = ally ? ally.champ : ENEMIES[a.actorCellId - 5];
    if (!ally) s.theirTeam.find((p) => p.cellId === a.actorCellId).championId = champ;
    this._complete(a, champ);
  }

  _complete(a, champ) {
    const s = this.session;
    if (!s || a.completed) return;
    a.championId = champ;
    a.completed = true;
    a.isInProgress = false;
    const mate = s.myTeam.find((p) => p.cellId === a.actorCellId);
    if (mate && a.type === 'pick') { mate.championId = champ; mate.championPickIntent = 0; }
    if (a.type === 'ban' && champ) s.bans.myTeamBans.push(champ);
    const group = s.actions[this.step];
    if (group.every((x) => x.completed)) {
      clearTimeout(this.stepTimer);
      this.step += 1;
      this._push();
      this._later(600, () => this._beginStep());
    } else {
      this._push();
    }
  }

  _startGame() {
    const s = this.session;
    const me = s.myTeam.find((p) => p.cellId === ME);
    const pos = { top: 'TOP', jungle: 'JUNGLE', middle: 'MIDDLE', bottom: 'BOTTOM', utility: 'UTILITY' };
    this.game = {
      gameData: {
        teamOne: s.myTeam.map((p) => ({ championId: p.championId, puuid: p.puuid, gameName: p.gameName, selectedPosition: pos[p.assignedPosition] })),
        teamTwo: s.theirTeam.map((p, i) => ({ championId: p.championId, puuid: `enemy${i}`, gameName: `Rival ${i + 1}`, selectedPosition: ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'][i] })),
      },
    };
    void me;
    this.session = null;
    this._emit('/lol-champ-select/v1/session', null, 'Delete');
    this._setPhase('GameStart');
    this._later(2000, () => this._setPhase('InProgress'));
    this._later(90000, () => this._setPhase('EndOfGame'));
    this._later(94000, () => { this.game = null; this._setPhase('Lobby'); });
  }

  _myAction(id) {
    return this.session && this.session.actions.flat().find((a) => a.id === Number(id) && a.actorCellId === ME);
  }

  // ---- API simulada ----
  async get(p) {
    const r = await this.request('GET', p);
    return r.status >= 200 && r.status < 300 ? r.data : null;
  }

  async request(method, p, body) {
    const res = (status, data = null) => ({ status, data });
    const route = `${method} ${p.split('?')[0]}`;
    let m;

    if (route === 'GET /lol-gameflow/v1/gameflow-phase') return res(200, this.phase);
    if (route === 'GET /lol-summoner/v1/current-summoner') {
      return res(200, { gameName: 'Invocador', tagLine: 'LAN', summonerLevel: 217, profileIconId: 4073, summonerId: 1, puuid: 'mock' });
    }
    if (route === 'GET /lol-ranked/v1/current-ranked-stats') {
      return res(200, { queueMap: { RANKED_SOLO_5x5: { tier: 'DIAMOND', division: 'II', leaguePoints: 47, wins: 61, losses: 52 } } });
    }
    if (route === 'GET /lol-gameflow/v1/session') return this.game ? res(200, this.game) : res(404);
    if ((m = /^GET \/lol-ranked\/v1\/ranked-stats\/(.+)$/.exec(route))) {
      const tiers = ['GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER'];
      const h = [...m[1]].reduce((a, c) => a + c.charCodeAt(0), 0);
      const wins = 20 + (h % 60);
      return res(200, { queueMap: { RANKED_SOLO_5x5: { tier: tiers[h % 5], division: ['I', 'II', 'III', 'IV'][h % 4], leaguePoints: h % 100, wins, losses: 15 + ((h * 7) % 60) } } });
    }
    if (route === 'GET /lol-lobby/v2/lobby') return ['Lobby', 'Matchmaking', 'ReadyCheck'].includes(this.phase) ? res(200, this._lobby()) : res(404);
    if (route === 'PUT /lol-lobby/v2/lobby/members/localMember/position-preferences') {
      this.prefs = { first: body.firstPreference, second: body.secondPreference };
      this._emit('/lol-lobby/v2/lobby', this._lobby());
      return res(201);
    }
    if (route === 'POST /lol-lobby/v2/lobby/matchmaking/search') return this._startQueue() ? res(204) : res(400, { message: 'No estás en el lobby' });
    if (route === 'DELETE /lol-lobby/v2/lobby/matchmaking/search') { this._stopQueue(); return res(204); }
    if (route === 'GET /lol-matchmaking/v1/search') return this.search ? res(200, this.search) : res(404);
    if (route === 'GET /lol-matchmaking/v1/ready-check') return this.rc ? res(200, this.rc) : res(404);
    if (route === 'POST /lol-matchmaking/v1/ready-check/accept') return this._respond('Accepted') ? res(204) : res(400, { message: 'No hay partida que aceptar' });
    if (route === 'POST /lol-matchmaking/v1/ready-check/decline') return this._respond('Declined') ? res(204) : res(400, { message: 'No hay partida que rechazar' });

    if (route === 'GET /lol-champ-select/v1/session') return this.session ? res(200, this.session) : res(404);
    if ((m = /^PATCH \/lol-champ-select\/v1\/session\/actions\/(\d+)$/.exec(route))) {
      const a = this._myAction(m[1]);
      if (!a || a.completed) return res(400, { message: 'Acción inválida' });
      a.championId = body.championId;
      const me = this.session.myTeam.find((x) => x.cellId === ME);
      if (a.type === 'pick') me.championPickIntent = body.championId;
      this._push();
      return res(204);
    }
    if ((m = /^POST \/lol-champ-select\/v1\/session\/actions\/(\d+)\/complete$/.exec(route))) {
      const a = this._myAction(m[1]);
      if (!a || !a.isInProgress) return res(400, { message: 'No es tu turno' });
      this._complete(a, a.championId);
      return res(204);
    }
    if (route === 'PATCH /lol-champ-select/v1/session/my-selection') {
      const me = this.session && this.session.myTeam.find((x) => x.cellId === ME);
      if (!me) return res(404);
      Object.assign(me, { spell1Id: body.spell1Id, spell2Id: body.spell2Id });
      this._push();
      return res(204);
    }
    if ((m = /^POST \/lol-champ-select\/v1\/session\/position-swaps\/(\d+)\/request$/.exec(route))) {
      const sw = this.session && this.session.positionSwaps.find((x) => x.id === Number(m[1]));
      if (!sw) return res(404);
      sw.state = 'SENT';
      this._push();
      this._later(2500, () => {
        // El aliado acepta: intercambian rol.
        const s = this.session;
        if (!s) return;
        const me = s.myTeam.find((x) => x.cellId === ME);
        const other = s.myTeam.find((x) => x.cellId === sw.cellId);
        [me.assignedPosition, other.assignedPosition] = [other.assignedPosition, me.assignedPosition];
        s.positionSwaps = [];
        this._push();
      });
      return res(204);
    }

    if (route === 'GET /lol-perks/v1/pages') return res(200, this.pages);
    if (route === 'GET /lol-perks/v1/inventory') return res(200, { canAddCustomPage: this.pages.length < 3, ownedPageCount: 3 });
    if ((m = /^DELETE \/lol-perks\/v1\/pages\/(\d+)$/.exec(route))) {
      this.pages = this.pages.filter((x) => x.id !== Number(m[1]));
      return res(204);
    }
    if (route === 'POST /lol-perks/v1/pages') {
      if (this.pages.length >= 3) return res(400, { message: 'Max pages reached' });
      if (!Array.isArray(body.selectedPerkIds) || body.selectedPerkIds.length !== 9) return res(400, { message: 'Página inválida' });
      this.pages.forEach((x) => { x.current = false; });
      const page = { id: this.nextPage++, name: body.name, isDeletable: true, current: true, ...body };
      this.pages.push(page);
      console.log(`  [simulado] Página de runas creada: ${body.name} → ${body.selectedPerkIds.join(', ')}`);
      return res(200, page);
    }

    if ((m = /^GET \/lol-champions\/v1\/inventories\/\d+\/champions-minimal$/.exec(route))) {
      return res(200, [1, 103, 238, 7, 4, 99, 61, 134, 112, 69, 268, 517, 245, 84, 157, 777, 893, 910].map((id) => ({ id, ownership: { owned: true } })));
    }
    if (route === 'GET /lol-match-history/v1/products/lol/current-summoner/matches') {
      return res(200, { games: { games: this.games.map((g) => ({ ...g, participants: [g.participants[0]], participantIdentities: [g.participantIdentities[0]] })) } });
    }
    if ((m = /^GET \/lol-match-history\/v1\/games\/(\d+)$/.exec(route))) {
      const g = this.games.find((x) => x.gameId === Number(m[1]));
      return g ? res(200, g) : res(404);
    }
    return res(404, { message: `Simulador: ${route} no implementado` });
  }
}

function makeGames() {
  const pool = [103, 238, 7, 4, 99, 61, 134, 112, 69, 268, 517, 245, 84, 157, 777, 266, 64, 222, 412, 86, 121, 51, 89, 25, 117, 497, 498, 21, 24, 75];
  const rnd = (n) => Math.floor(Math.random() * n);
  const games = [];
  const now = Date.now();
  for (let i = 0; i < 12; i++) {
    const champs = pool.slice().sort(() => Math.random() - 0.5).slice(0, 10);
    const winTeam = Math.random() < 0.55 ? 100 : 200;
    const duration = 1200 + rnd(1000);
    const participants = champs.map((c, j) => ({
      participantId: j + 1, teamId: j < 5 ? 100 : 200, championId: c, spell1Id: 4, spell2Id: j % 5 === 1 ? 11 : 14,
      stats: {
        win: (j < 5 ? 100 : 200) === winTeam, kills: rnd(14), deaths: rnd(10), assists: rnd(16),
        totalMinionsKilled: 80 + rnd(180), neutralMinionsKilled: rnd(30), goldEarned: 7000 + rnd(9000),
        totalDamageDealtToChampions: 6000 + rnd(30000), visionScore: 5 + rnd(50), champLevel: 10 + rnd(8),
        item0: 3089, item1: 3020, item2: 3157, item3: 0, item4: 4645, item5: 0, item6: 3340,
        perkPrimaryStyle: 8100, perkSubStyle: 8200, perk0: 8112,
      },
    }));
    const participantIdentities = participants.map((p, j) => ({
      participantId: p.participantId,
      player: j === 0 ? { gameName: 'Invocador', tagLine: 'LAN', puuid: 'mock' } : { gameName: `Jugador ${j + 1}`, tagLine: 'LAN', puuid: `p${j}` },
    }));
    games.push({
      gameId: 9000 + i, queueId: [420, 420, 440, 450, 420][i % 5], gameMode: 'CLASSIC',
      gameCreation: now - (i + 1) * 3.7 * 3600 * 1000, gameDuration: duration, participants, participantIdentities,
    });
  }
  return games;
}

module.exports = { MockLCU };
