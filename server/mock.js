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
const QUEUE = Number(process.env.LOLM_MOCK_QUEUE) || 420;
const ARAM_POOL = [1, 22, 25, 51, 53, 81, 99, 103, 110, 115, 126, 133, 145, 202, 221, 222, 236, 268, 360, 498, 518, 526, 711, 777, 901];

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
      { id: 1, name: 'Mi página', isDeletable: true, current: true, primaryStyleId: 8100, subStyleId: 8200, selectedPerkIds: [8112, 8139, 8140, 8106, 8226, 8237, 5005, 5008, 5011] },
      { id: 2, name: 'iTero Recommended Runes', isDeletable: true, current: false, primaryStyleId: 8000, subStyleId: 8400, selectedPerkIds: [8010, 9111, 9104, 8299, 8444, 8451, 5005, 5008, 5001] },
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
      gameConfig: { queueId: QUEUE, showPositionSelector: QUEUE === 420 },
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
    if (QUEUE === 450) return this._startAram();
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

  // ARAM: cada uno recibe un campeón al azar, hay banca y se puede volver a tirar.
  _startAram() {
    const pool = ARAM_POOL.slice().sort(() => Math.random() - 0.5);
    const myTeam = [0, 1, 2, 3, 4].map((cell) => ({
      cellId: cell, assignedPosition: '', gameName: cell === ME ? 'Invocador' : `Aliado ${cell + 1}`,
      puuid: cell === ME ? 'mock' : `ally${cell}`, championId: pool.pop(), championPickIntent: 0, spell1Id: 4, spell2Id: 32,
    }));
    this.aramPool = pool;
    this.rerolls = 2;
    this.session = {
      localPlayerCellId: ME, queueId: QUEUE, myTeam, theirTeam: [0, 1, 2, 3, 4].map((i) => ({ cellId: 5 + i, championId: 0 })),
      actions: [], bans: { myTeamBans: [], theirTeamBans: [] },
      benchEnabled: true, benchChampions: [pool.pop(), pool.pop()].map((championId) => ({ championId, isPriority: false })),
      timer: { phase: 'BAN_PICK', adjustedTimeLeftInPhase: 40000, totalTimeInPhase: 40000 },
      trades: [], pickOrderSwaps: [], positionSwaps: [],
    };
    this.phaseEnds = Date.now() + 40000;
    this.step = 99;
    this._setPhase('ChampSelect');
    this._push();
    // Un aliado vuelve a tirar y deja su campeón en la banca.
    this._later(6000, () => {
      const s = this.session; if (!s) return;
      const mate = s.myTeam[0];
      s.benchChampions.push({ championId: mate.championId, isPriority: false });
      mate.championId = this.aramPool.pop();
      this._push();
    });
    this._later(40000, () => {
      const s = this.session; if (!s) return;
      s.theirTeam.forEach((p) => { p.championId = this.aramPool.pop(); });
      this._startGame();
    });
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
    this.gameEnemies = s.theirTeam.map((p) => p.championId);
    this.gameAllies = s.myTeam.map((p) => ({ championId: p.championId, name: p.gameName, me: p.cellId === ME, spells: [p.spell1Id, p.spell2Id] }));
    this._setPhase('GameStart');
    this._later(2000, () => { this.gameStart = Date.now(); this._setPhase('InProgress'); });
    this._later(90000, () => this._setPhase('EndOfGame'));
    this._later(94000, () => { this.game = null; this.gameStart = null; this._setPhase('Lobby'); });
  }

  /** Imitación de https://127.0.0.1:2999/liveclientdata/allgamedata (1 s real = 20 s de partida). */
  async liveClient() {
    if (!this.gameStart) throw new Error('sin partida');
    const t = ((Date.now() - this.gameStart) / 1000) * 20;
    const spellName = { 4: 'SummonerFlash', 14: 'SummonerDot', 12: 'SummonerTeleport', 11: 'SummonerSmite', 7: 'SummonerHeal', 3: 'SummonerExhaust', 32: 'SummonerSnowball', 21: 'SummonerBarrier', 6: 'SummonerHaste' };
    const sp = (id) => ({ rawDisplayName: `GeneratedTip_SummonerSpell_${spellName[id] || 'SummonerFlash'}_DisplayName` });
    const grow = (n) => Math.floor((n * t) / 600);
    const pos = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
    const allies = this.gameAllies.map((p, i) => ({
      championId: p.championId, riotIdGameName: p.me ? 'Invocador' : p.name, team: 'ORDER', position: pos[i], level: Math.min(18, 1 + grow(4)),
      scores: { kills: grow(i % 3 + 1), deaths: grow((i + 1) % 2 + 1), assists: grow(2), creepScore: grow(i === 4 ? 6 : 70), wardScore: grow(8) },
      items: [{ itemID: 1056 }, ...(t > 600 ? [{ itemID: 3020 }] : []), ...(t > 1000 ? [{ itemID: 6655 }] : [])],
      isDead: Math.floor(t / 90) % 7 === i, respawnTimer: 14, summonerSpells: { summonerSpellOne: sp(p.spells[0]), summonerSpellTwo: sp(p.spells[1]) },
    }));
    const enemies = this.gameEnemies.map((c, i) => ({
      championId: c, riotIdGameName: `Rival ${i + 1}`, team: 'CHAOS', position: pos[i], level: Math.min(18, 1 + grow(4)),
      scores: { kills: grow((i + 1) % 3 + 1), deaths: grow(i % 2 + 1), assists: grow(2), creepScore: grow(i === 4 ? 6 : 65), wardScore: grow(7) },
      items: [{ itemID: 1055 }, ...(t > 700 ? [{ itemID: 3006 }] : []), ...(t > 1100 ? [{ itemID: 3031 }] : [])],
      isDead: false, respawnTimer: 0, summonerSpells: { summonerSpellOne: sp(4), summonerSpellTwo: sp(i === 1 ? 11 : 14) },
    }));
    const ev = [];
    const add = (at, e) => { if (t >= at) ev.push({ EventTime: at, ...e }); };
    add(0, { EventName: 'GameStart' });
    add(370, { EventName: 'DragonKill', DragonType: 'Fire', KillerName: 'Aliado Jungla', Stolen: 'False' });
    add(500, { EventName: 'HordeKill', KillerName: 'Rival 2' });
    add(510, { EventName: 'HordeKill', KillerName: 'Rival 2' });
    add(520, { EventName: 'HordeKill', KillerName: 'Rival 2' });
    add(690, { EventName: 'DragonKill', DragonType: 'Water', KillerName: 'Rival 2', Stolen: 'False' });
    add(840, { EventName: 'TurretKilled', TurretKilled: 'Turret_T2_L_03_A', KillerName: 'Aliado ADC' });
    add(1010, { EventName: 'HeraldKill', KillerName: 'Aliado Jungla' });
    add(1300, { EventName: 'InhibKilled', InhibKilled: 'Barracks_T2_L1', KillerName: 'Invocador' });
    return {
      activePlayer: { riotIdGameName: 'Invocador', currentGold: grow(300) % 3200, level: Math.min(18, 1 + grow(4)) },
      allPlayers: [...allies, ...enemies],
      events: { Events: ev },
      gameData: { gameTime: t, gameMode: QUEUE === 450 ? 'ARAM' : 'CLASSIC' },
    };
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

    if ((m = /^POST \/lol-champ-select\/v1\/session\/bench\/swap\/(\d+)$/.exec(route))) {
      const s = this.session; const id = Number(m[1]);
      const i = s && (s.benchChampions || []).findIndex((b) => b.championId === id);
      if (!s || i < 0) return res(400, { message: 'No está en la banca' });
      const me = s.myTeam.find((x) => x.cellId === ME);
      s.benchChampions[i] = { championId: me.championId, isPriority: false };
      me.championId = id;
      this._push();
      return res(204);
    }
    if (route === 'POST /lol-champ-select/v1/session/my-selection/reroll') {
      const s = this.session;
      if (!s || !this.rerolls) return res(400, { message: 'No te quedan rerolls' });
      this.rerolls -= 1;
      const me = s.myTeam.find((x) => x.cellId === ME);
      s.benchChampions.push({ championId: me.championId, isPriority: false });
      me.championId = this.aramPool.pop();
      this._push();
      return res(204);
    }
    if (route === 'GET /lol-summoner/v1/current-summoner/rerollPoints') return res(200, { numberOfRolls: this.rerolls || 0 });
    if ((m = /^GET \/lol-match-history\/v1\/products\/lol\/([^/]+)\/matches$/.exec(route)) && m[1] !== 'current-summoner') {
      return res(200, { games: { games: playerGames(decodeURIComponent(m[1])) } });
    }
    if ((m = /^GET \/lol-champion-mastery\/v1\/([^/]+)\/champion-mastery$/.exec(route))) {
      const h = hash(decodeURIComponent(m[1]));
      return res(200, [7, 103, 238, 266, 64, 222, 412, 86, 121, 51, 89].map((c, i) => ({ championId: c, championLevel: 1 + ((h + i) % 30), championPoints: ((h * (i + 3)) % 700) * 1000 })));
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

const hash = (str) => [...String(str)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);

/** Historial de otro jugador: los aliados 0 y 1 juegan en dúo (comparten partidas). */
function playerGames(puuid) {
  const h = hash(puuid);
  const duo = puuid === 'ally0' || puuid === 'ally1';
  const champs = [266, 64, 222, 412, 86, 121, 238, 51, 89, 7, 103];
  const main = champs[h % champs.length];
  const now = Date.now();
  return Array.from({ length: 20 }, (_, i) => ({
    gameId: duo && i % 3 === 0 ? 50000 + i : 100000 + (h % 1000) * 100 + i,
    queueId: 420, gameCreation: now - (i + 1) * 5 * 3600 * 1000, gameDuration: 1700,
    participants: [{
      championId: puuid === 'ally0' ? 266 : i % 3 === 0 ? main : champs[(h + i) % champs.length],
      stats: { win: puuid === 'enemy2' ? i >= 4 : ((h >> i) & 1) === 1, kills: (h + i) % 9, deaths: (h + 2 * i) % 7, assists: (h + 3 * i) % 11 },
    }],
  }));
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
      timeline: { lane: ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'BOTTOM'][j % 5], role: ['SOLO', 'NONE', 'SOLO', 'DUO_CARRY', 'DUO_SUPPORT'][j % 5] },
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
