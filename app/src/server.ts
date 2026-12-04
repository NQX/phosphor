// Port of C_Server: the players of a game as C_Network's session lists them (plSession_Info: the local player, the
// host's bots, the net players), their stats (plPlayerStats in session order, plPlayerStatsSorted), the entity lists
// (plEntityAll, plEntityAllPlayer without the spectators, plEntityAllPlayerXSelf), spawning (SpawnEntity: the host
// picks the player start and weapon, a client takes them from the session) and Exec, through which the entities
// report what happens (respawn, end of the spawn, frags, weapon, jump, fire, items, world) and which passes it to
// C_Network by mode: in a single player game (#none) only the local steps run.
import type { Network } from './network.ts';
import { SS, ET } from './network.ts';
import type { Entity } from './combat.ts';

/** an entity as C_Server handles it: cPlayer, clBot[i], clNetPlayer[i] */
export interface ServerEntity extends Entity {
  gameState: Entity['gameState'];
  activate(id: string, spawnNode?: number, spawnWeapon?: number): void;
  spawn(spawnNode?: number, spawnWeapon?: number): void;
  deactivate(): void;
  setPosOffWorld(): void;
}
export interface ServerBot extends ServerEntity { ai: { buildEnemyEntityList(): void } }
export interface ServerNetPlayer extends ServerEntity {
  setClass(cls: number): void; setSkin(skin: number): void; setDisplayName(n: string): void;
}
export interface PlayerStatEntry { name: string; frags: number; deaths: number; wins: number; entity: ServerEntity }

/** the globals C_Server reaches */
export interface ServerGame {
  player: ServerEntity;
  /** clBot and clNetPlayer (index i is entity index i + 1) */
  bots(): ServerBot[]; netPlayers(): ServerNetPlayer[];
  nav: { getPlayerStart(): number; releasePlayerStart(node?: number): void };
  game: {
    getRandomWeapon(): number; fragCheck(frags: number): void; startMatchPostSpawn(): void;
    endMatch(winner: ServerEntity): void; setLevel(l: number): void; startMatch(): void; switchStateRun(): void;
    /** cGame.pPlayerCnt */
    playerCnt: number;
  };
  items: { resetAll(opt?: 'ROT'): void };
  missiles: { updateHitModelList(list: Entity[]): void };
  /** cOverlay.pScoreBoard: #UPDATEIFVISIBLE unless it shows the greeting */
  scoreBoard: { greeting(): boolean; updateIfVisible(): void };
  /** cOverlay.plgActorTag: hidden, then attached to the bots and net players (in session order) */
  attachTags(list: Entity[]): void;
}

export class Server {
  plPlayerStats: PlayerStatEntry[] = []; plPlayerStatsSorted: PlayerStatEntry[] = [];
  /** the session IDs of plPlayerStats / plPlayerStatsSorted (getPropAt) */
  statIDs: string[] = []; sortedIDs: string[] = [];
  /** plEntityAll / plEntityAllPlayer / plEntityAllPlayerXSelf; plEntityAllPlayer is the list the bots and missiles use */
  plEntityAll: ServerEntity[] = []; readonly plEntityAllPlayer: Entity[]; plEntityAllPlayerXSelf: ServerEntity[] = [];
  private g: ServerGame; private net!: Network;
  constructor(g: ServerGame, entityAllPlayer: Entity[]) { this.g = g; this.plEntityAllPlayer = entityAllPlayer; }
  setNetwork(n: Network) { this.net = n; }

  startGame() {
    this.plEntityAll = []; this.plEntityAllPlayer.length = 0; this.plEntityAllPlayerXSelf = [];
    this.plPlayerStats = []; this.statIDs = []; this.plPlayerStatsSorted = []; this.sortedIDs = [];
    this.g.game.playerCnt = 0;
  }
  /** the stats entry of a session ID (plPlayerStats[aID]) */
  stat(id: string) { const i = this.statIDs.indexOf(id); return i < 0 ? undefined : this.plPlayerStats[i]; }

  initPlayerStats() {
    const prev = new Map(this.statIDs.map((id, i) => [id, this.plPlayerStats[i]]));
    const n = this.net, bots = this.g.bots(), nps = this.g.netPlayers();
    this.plPlayerStats = []; this.statIDs = [];
    let I = 0;
    for (const [id, s] of n.plSession_Info) {
      I++;
      const p = prev.get(id);
      let entity: ServerEntity;
      switch (s[SS.ETYPE]) {
        case ET.PLAYER: entity = this.g.player; break;
        case ET.BOT: entity = bots[n.pIndexMap_SI2BT[I] - 1]; break;
        default: entity = nps[n.pIndexMap_SI2NP[I] - 1]; break;
      }
      this.plPlayerStats.push({ frags: p?.frags ?? 0, deaths: p?.deaths ?? 0, wins: p?.wins ?? 0, name: s[SS.NAME], entity });
      this.statIDs.push(id);
    }
    this.g.game.playerCnt = this.plPlayerStats.length;
  }
  /** SortPlayerStats: by the key StringPadZero(frags, 3) & StringPadZero(999 - deaths, 3), ascending (a property list sort) */
  sortPlayerStats() {
    const key = (p: PlayerStatEntry) => String(p.frags).padStart(3, '0') + String(999 - p.deaths).padStart(3, '0');
    const idx = this.plPlayerStats.map((_, i) => i).sort((a, b) => { const ka = key(this.plPlayerStats[a]), kb = key(this.plPlayerStats[b]); return ka < kb ? -1 : ka > kb ? 1 : 0; });
    this.plPlayerStatsSorted = idx.map(i => this.plPlayerStats[i]);
    this.sortedIDs = idx.map(i => this.statIDs[i]);
  }
  resetPlayerStats() { for (const s of this.plPlayerStats) { s.frags = 0; s.deaths = 0; } }
  updateScoreBoard() {
    this.sortPlayerStats();
    if (!this.g.scoreBoard.greeting()) this.g.scoreBoard.updateIfVisible();
  }
  updatePlayerStats(ev: 'FRAG' | 'MATCHWIN', sourceID: string, targetID?: string) {
    if (ev === 'FRAG') {
      if (sourceID !== '' && sourceID !== targetID && sourceID !== 'W000') {
        const s = this.stat(sourceID);
        if (s) { s.frags++; if (this.net.pmode !== 'CLIENT') this.g.game.fragCheck(s.frags); }
      }
      if (targetID) { const d = this.stat(targetID); if (d) d.deaths++; }
      this.sortPlayerStats();
    } else if (sourceID !== '') { const s = this.stat(sourceID); if (s) s.wins++; }
  }

  deactivateEntityType(t: 'local' | 'BOT' | 'network' | 'all') {
    if (t === 'local' || t === 'all') this.g.player.deactivate();
    if (t === 'BOT' || t === 'all') for (const b of this.g.bots()) b.deactivate();
    if (t === 'network' || t === 'all') for (const p of this.g.netPlayers()) p.deactivate();
  }
  /** GetEntityFromID(aID): a session ID or a session index */
  getEntityFromID(id: string | number): ServerEntity | undefined {
    const n = this.net, s = typeof id === 'number' ? [...n.plSession_Info.values()][id - 1] : n.plSession_Info.get(id);
    if (!s) return undefined;
    switch (s[SS.ETYPE]) {
      case ET.PLAYER: return this.g.player;
      case ET.BOT: return this.g.bots()[s[SS.EINDEX] - 1];
      default: return this.g.netPlayers()[s[SS.EINDEX] - 1];
    }
  }
  buildEntityLists() {
    const n = this.net, cnt = n.plSession_Info.size, list = [...n.plSession_Info.values()];
    this.plEntityAll = []; this.plEntityAllPlayer.length = 0; this.plEntityAllPlayerXSelf = [];
    for (let I = 1; I <= cnt; I++) { const e = this.getEntityFromID(I); if (e) this.plEntityAll.push(e); }
    for (let I = 1; I <= cnt; I++) {
      if ((list[I - 1][SS.DETAIL] as unknown[])[1] !== 0) continue; // a spectator
      const e = this.getEntityFromID(I); if (!e) continue;
      this.plEntityAllPlayer.push(e);
      if (I !== n.pIndex_Player2SI) this.plEntityAllPlayerXSelf.push(e);
    }
    for (let I = 1; I <= cnt; I++) if (list[I - 1][SS.ETYPE] === ET.BOT) (this.getEntityFromID(I) as ServerBot | undefined)?.ai.buildEnemyEntityList();
  }
  prepForNewMatch() { for (let I = 1; I <= this.net.plSession_Info.size; I++) this.getEntityFromID(I)?.setPosOffWorld(); }
  getBotCount() { let c = 0; for (const id of this.net.plSession_Info.keys()) if (id.charAt(0) === 'B') c++; return c; }
  attachTags() {
    const n = this.net, list: Entity[] = [];
    for (const s of n.plSession_Info.values()) {
      if (s[SS.ETYPE] === ET.BOT) list.push(this.g.bots()[s[SS.EINDEX] - 1]);
      else if (s[SS.ETYPE] === ET.NETPLAYER) { const p = this.g.netPlayers()[s[SS.EINDEX] - 1]; p.setDisplayName(s[SS.NAME]); list.push(p); }
    }
    this.g.attachTags(list);
  }

  spawnEntity(id: string, opt?: 'Activate') {
    const n = this.net, s = n.plSession_Info.get(id); if (!s) return;
    const g = this.g, act = opt === 'Activate';
    if (n.pmode === 'CLIENT') {
      if (s[SS.ETYPE] === ET.PLAYER) {
        if (act) g.player.activate(id, s[SS.SPAWN], s[SS.WEAPON]); else g.player.spawn(s[SS.SPAWN], s[SS.WEAPON]);
      } else if (s[SS.ETYPE] === ET.NETPLAYER) {
        const p = g.netPlayers()[s[SS.EINDEX] - 1];
        if (act) { p.setClass(s[SS.CLASS]); p.setSkin(s[SS.SKIN]); p.activate(id, s[SS.SPAWN], s[SS.WEAPON]); }
        else p.spawn(s[SS.SPAWN], s[SS.WEAPON]);
      }
      return;
    }
    switch (s[SS.ETYPE]) {
      case ET.PLAYER: case ET.BOT: {
        const node = g.nav.getPlayerStart(); s[SS.SPAWN] = node;
        const w = g.game.getRandomWeapon(); s[SS.WEAPON] = w;
        const e = s[SS.ETYPE] === ET.PLAYER ? g.player : g.bots()[s[SS.EINDEX] - 1];
        if (act) e.activate(id, node, w); else e.spawn(node, w);
        break;
      }
      case ET.NETPLAYER: {
        const p = g.netPlayers()[s[SS.EINDEX] - 1];
        if (act) { p.setClass(s[SS.CLASS]); p.setSkin(s[SS.SKIN]); p.activate(id, s[SS.SPAWN], s[SS.WEAPON]); }
        else p.spawn(s[SS.SPAWN], s[SS.WEAPON]);
        break;
      }
    }
  }
  updateMissileSys() { this.g.missiles.updateHitModelList(this.plEntityAllPlayer); }

  exec(c: string, id?: string, a1?: unknown, a2?: unknown) {
    const n = this.net, g = this.g, mode = n.pmode;
    const si = (x: string) => n.plSession_Info.get(x);
    switch (c) {
      case 'ACTIVATENEW':
        for (const x of n.plEntityToActivateID) this.spawnEntity(x, 'Activate');
        if (n.plEntityToActivateID.includes(n.pLocalID)) g.game.startMatchPostSpawn();
        g.items.resetAll();
        this.updateMissileSys();
        return;
      case 'ENDSPAWN': {
        g.nav.releasePlayerStart(a1 as number);
        const s = si(id!); if (s) s[SS.SPAWN] = 0;
        return;
      }
    }
    if (mode === 'none') {
      switch (c) {
        case 'respawn': this.spawnEntity(id!); break;
        case 'NEWMATCH': this.newMatch(); break;
      }
      return;
    }
    switch (c) {
      case 'FRAGGED': n.cmd('FRAGGED', id, a1, a2); return;
      case 'WEAPON': { const s = si(id!); if (s) s[SS.WEAPON] = a1 as number; n.cmd('WEAPON', id, a1); return; }
      case 'SKIN': { const s = si(id!); if (s) s[SS.SKIN] = a1 as number; n.cmd('SKIN', id, a1); return; }
      case 'jump': n.cmd('jump', id, a1); return;
      case 'FIRESTART': n.cmd('FIRESTART', id, a1); return;
      case 'FIRESTOP': n.cmd('FIRESTOP', id); return;
      case 'ITEMPICKUP': n.cmd('ITEMPICKUP', id, a1); return;
      case 'AUXITEMPLACE': n.cmd('AUXITEMPLACE', id, a1); return;
      case 'WORLDACTIVATECMD': n.cmd('WORLDACTIVATECMD', a1); return;
      case 'WORLDSTARTMOVER': n.cmd('WORLDSTARTMOVER', a1); return;
    }
    if (mode === 'CLIENT') {
      switch (c) {
        case 'SV_RESPAWN': {
          const s = si(id!); if (!s) return;
          const r = a1 as [number, number];
          s[SS.SPAWN] = r[0]; s[SS.WEAPON] = r[1];
          this.spawnEntity(id!);
          break;
        }
        case 'SV_ENDMATCH': { const e = this.getEntityFromID(id!); if (e) g.game.endMatch(e); break; }
        case 'SV_NEWMATCH':
          g.game.setLevel(1); g.game.startMatch();
          for (const x of n.plSession_Info.keys()) this.spawnEntity(x);
          g.game.startMatchPostSpawn();
          g.items.resetAll('ROT');
          g.game.switchStateRun();
          break;
      }
      return;
    }
    // #SERVER
    switch (c) {
      case 'respawn': {
        const s = si(id!); if (!s) return;
        if (s[SS.ETYPE] === ET.NETPLAYER) { s[SS.SPAWN] = g.nav.getPlayerStart(); s[SS.WEAPON] = g.game.getRandomWeapon(); }
        this.spawnEntity(id!);
        n.cmd('SV_RESPAWN', id, [s[SS.SPAWN], s[SS.WEAPON]]);
        break;
      }
      case 'EndMatch': n.cmd('SV_ENDMATCH', id); break;
      case 'NEWMATCH': this.newMatch(); n.cmd('SV_NEWMATCH'); break;
    }
  }
  /** Exec(#NEWMATCH): everybody spawns again (the host picks the net players' starts and weapons), the stats but the
   *  wins go back to 0, the items reset */
  private newMatch() {
    const n = this.net, g = this.g;
    this.spawnEntity(g.player.netID);
    for (const b of g.bots()) if (b.gameState !== 'INACTIVE' && b.gameState !== 'AVAIL') this.spawnEntity(b.netID);
    for (const p of g.netPlayers()) {
      if (p.gameState === 'INACTIVE') continue;
      const s = n.plSession_Info.get(p.netID);
      if (s) { s[SS.SPAWN] = g.nav.getPlayerStart(); s[SS.WEAPON] = g.game.getRandomWeapon(); }
      this.spawnEntity(p.netID);
    }
    this.resetPlayerStats();
    g.items.resetAll('ROT');
  }
}
