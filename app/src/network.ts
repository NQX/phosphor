// Port of C_Network: the multiplayer session over the Multiuser Xtra in peer-to-peer mode (multiuser.ts).
// The host ("Server" / "LAN Server", ID "S000") waits for connections; a client ("Client" / "LAN Client", ID "C###")
// logs on with movie ID "PHOSPHOR" and the password, then sends CLI (its session info and internet IP). The host keeps
// plSession_Info (an ordered property list: ID -> [name, entity type, entity index, class, skin, weapon, spawn node,
// stats, detail]) with itself first, then its bots ("B###"), then the clients, and sends it to everybody (SIC / SID /
// NMT). Every 0.15 s each side sends SYN (position, rotation, fire position and direction) of its player (the host also
// of its bots) to everybody else, every 3 s ISC (the inventory); events (FST, FSP, WPN, SKN, JMP, IPU, IAP, TST, TSP,
// TNT, DIE, WAC, WSM, TLK) go out as they happen; the host sends the match flow (RSP, EMT, NMT) to the clients.
// The game parts (C_Server, C_Game, C_NetPlayer, ...) are reached through NetGame. Lists are 1-based like the Lingo
// (index 0 unused) where the original indexes them by number.
import { Vector3 } from 'three';
import { Multiuser, type NetMessage } from './multiuser.ts';

export const SS = { NAME: 1, ETYPE: 2, EINDEX: 3, CLASS: 4, SKIN: 5, WEAPON: 6, SPAWN: 7, STATS: 8, DETAIL: 9 } as const;
export const ET = { PLAYER: 0, BOT: 1, NETPLAYER: 2 } as const;
export const ST = { FRAGS: 1, DEATHS: 2, WINS: 3 } as const;
export const DT = { SPECTATOR: 1, GAMETYPE: 2, FRAGLIMIT: 3, TIMELIMIT: 4, BOTSKILL: 5 } as const;
/** a session entry, 1-based like the Lingo list: [, name, etype, eindex, class, skin, weapon, spawn, [, frags, deaths,
 *  wins], [, spectator, gametype, fraglimit, timelimit, botskill]] */
export type SessionInfo = [null, string, number, number, number, number, number, number, number[], unknown[]];
/** SYN content: [netID, ms, position, rotation, fire position, fire direction] and as kept: [ms, pos, rot, firePos, fireDirN] */
export type SyncSend = [string, number, Vector3, Vector3, Vector3, Vector3];
export type SyncReceive = [number, Vector3, Vector3, Vector3, Vector3];

export interface NetEntityBot {
  gameState: string; displayName: string; actorClass: number; actorSkin: number; netID: string;
  /** pvRotation.y / pvModRotation.y (degrees; C_Bot turns about y only) */
  position: Vector3; rotation: number; modRotation: number; modTurnLocked: boolean; firePos: Vector3; fireDirN: Vector3;
  inventory: unknown; setSkill(v: number): void;
}
export interface NetPlayerEntity {
  netID: string; gameState: string; spectator: boolean;
  netCmd(c: string, a1?: unknown, a2?: unknown): void; setSkin(skin: number): void; deactivate(): void;
}
/** what C_Network reaches of the game (globals of the original) */
export interface NetGame {
  /** gCurMilliSeconds */
  now(): number;
  player: { displayName: string; actorClass: number; actorSkin: number; gameState: string; position: Vector3; rotation: Vector3; inventory: unknown };
  /** cWeapon.pvFirePos / pvFireDirN */
  weapon: { firePos: Vector3; fireDirN: Vector3 };
  /** clBot (1-based) and clNetPlayer (1-based, gNetPlayerAlloc of them), glNetPlayerID (1-based) */
  bots(): NetEntityBot[]; netPlayers(): NetPlayerEntity[]; netPlayerIDs: string[];
  game: {
    spectator: boolean; gameType: number; fragLimit: number; timeLimit: number; botSkill: number;
    setEnumProperty(p: 'GAMETYPE' | 'BOTSKILL', v: number): void; checkNetPlayerAlloc(n: number): void; getRandomWeapon(): number;
    startMatchNewNetPlayer(): void;
  };
  server: {
    plPlayerStats: { frags: number; deaths: number; wins: number }[];
    deactivateEntityType(t: 'all'): void; updateMissileSys(): void; initPlayerStats(): void; updateScoreBoard(): void;
    buildEntityLists(): void; attachTags(): void; exec(c: string, a1?: unknown, a2?: unknown): void;
  };
  /** cNavNet.GetPlayerStart */
  getPlayerStart(): number;
  items: { netPickup(np: NetPlayerEntity, a: unknown): void; placeAuxItem(type: unknown, sub: unknown, pos: unknown, value: unknown, opt: 'NETMSG'): void };
  /** cWorld: the frag source "W000", ActivateCmd, StartMover */
  world: { entity: unknown; activateCmd(a: unknown, b: unknown, c: unknown, opt: 'NETMSG'): void; startMover(a: unknown, opt: 'NETMSG'): void };
  /** cPlayer / clBot[i] as DIE sources */
  playerEntity: unknown; botEntity(i: number): unknown; netPlayerEntity(i: number): unknown;
  /** cOverlay.pMsgBox.cmd(#print, ...) and pgNetStat */
  print(msg: string): void; netStat(text: string): void;
  /** gF_Main.ReturnToStart / ClientConnectSuccess */
  returnToStart(): void; clientConnectSuccess(): void;
  /** cNetLobby (publishing the host) */
  lobby: { setLocalHostList(): void; startSession(m: 'HOST'): void; step(dt: number): void };
}

const longTime = () => new Date().toLocaleTimeString('en-US');
const q = (s: unknown) => '"' + s + '"';
const pad3 = (n: number) => String(n).padStart(3, '0');
const padSpace = (s: string, n: number) => s.length < n ? ' '.repeat(n - s.length) + s : s.length === n ? s : s.slice(0, n);
const random = (n: number) => 1 + Math.floor(Math.random() * n);
/** getPropAt / [I] on an ordered property list */
const keyAt = <K, V>(m: Map<K, V>, i: number) => [...m.keys()][i - 1];
const valAt = <K, V>(m: Map<K, V>, i: number) => [...m.values()][i - 1];

export class Network {
  pDebug = 0; pSimNetFlag = 0; private plSimNetAgg = { timer: 0, interval: 5.0, min: 0.1, range: 0.3 };
  plCmdHistory: unknown[] = []; plMsgHistory: unknown[] = [];
  pStatus: 'idle' | 'CONNECTING' | 'Active' = 'idle';
  pmode: 'none' | 'CLIENT' | 'SERVER' = 'none'; pHostType = 1;
  pLocalIP = '192.168.1.1'; readonly pMovieID = 'PHOSPHOR'; readonly pEncryptionKey = '0a0a41'; readonly pMaxConnections = 7;
  pClientID = 'C000'; readonly pServerID = 'S000'; pLocalID = ''; pLocalName = '';
  pRemoteHostName = ''; pServerIP = '192.168.1.100'; pPort = 1626; pPortUDP = 1627; pbUseUDP = 0;
  pPassword = ''; pHostName = ''; pHostPassword = ''; pbHostPublish = 0; pHostMaxPlayer = 8; pInternetIP = '0.0.0.0';
  plInvalidClientID = new Map<string, number>(); plBannedIP: string[] = [];
  pMU: Multiuser | 0 = 0; pMUInstalled = 1; private pErr = 0; private pMsg: NetMessage | null = null;
  private pConnectTimer = 0; readonly pConnectTimeOutInterval = 30.0; private pConnectingTimer = 0; readonly pConnectingInterval = 1.0; pConnectingString = '';
  private pSyncTimer = 0; pSyncTimerInterval = 0.15; private pInventorySyncTimer = 0; readonly pInventorySyncInterval = 3.0;
  private plInventorySyncSend: unknown[] = [];
  private pSystemTimer = 0; readonly pSystemInterval = 5.0;
  pMsgQueueCount = 0; pMsgQueueCountMax = 0; pMsgErrorCount = 0; pMsgDiscardCount = 0; pPing = 0; pSessionCount = 0;
  pSession_PlayerInfo!: SessionInfo;
  plSession_Info = new Map<string, SessionInfo>(); plSession_IP = new Map<string, string>();
  plSession_SyncSend = new Map<string, SyncSend>(); plSession_SyncReceive = new Map<string, SyncReceive>();
  pIndex_Player2SI = 1; pIndexMap_NP2SI: number[] = []; pIndexMap_SI2NP: number[] = []; pIndexMap_BT2SI: number[] = []; pIndexMap_SI2BT: number[] = [];
  plRecipientAll: string[] = []; plRecipientAllXSelf: string[] = []; plRecipientAllClient: string[] = []; plRecipientAllClientXSelf: string[] = [];
  plNewNetPlayerIDs: string[] = []; plEntityToActivateID: string[] = [];
  private pFrameTime = 0;

  private g: NetGame;
  constructor(g: NetGame, base: { ServerIP?: string; ServerPort?: string; UDP?: string }) {
    this.g = g;
    // [Network] of DEF.Base
    if (base.ServerIP) this.pServerIP = base.ServerIP;
    if (base.ServerPort) this.pPort = Number(base.ServerPort);
    this.pbUseUDP = Number(base.UDP) || 0;
    this.pPortUDP = this.pPort + 1;
    this.instantiateMU();
  }

  /** ModifyDisplayName(#ADDSUFFIX): " [H]" for the host, " [S]" for a spectator */
  modifyDisplayName(name: string) {
    let s = '';
    if (this.pmode === 'SERVER') s += 'H';
    if (this.g.game.spectator) s += 'S';
    return s ? name + ' [' + s + ']' : name;
  }
  private initPlayerInfo() {
    if (this.pmode === 'CLIENT') { this.pClientID = this.getUniqueID('CLIENT'); this.pLocalID = this.pClientID; }
    else this.pLocalID = this.pServerID;
    const p = this.g.player, gm = this.g.game;
    this.pLocalName = this.modifyDisplayName(p.displayName);
    this.pSession_PlayerInfo = [null, this.pLocalName, ET.PLAYER, 1, p.actorClass, p.actorSkin, 0, 0, [0, 0, 0, 0],
      [null, gm.spectator ? 1 : 0, gm.gameType, gm.fragLimit, gm.timeLimit, gm.botSkill]];
  }
  private initSession() {
    this.pIndex_Player2SI = 1;
    this.plSession_Info = new Map([[this.pServerID, this.pSession_PlayerInfo]]);
    this.plSession_IP = new Map([[this.pServerID, this.pInternetIP]]);
    this.plSession_SyncSend = new Map([[this.pServerID, ['', 0, new Vector3(), new Vector3(), new Vector3(), new Vector3()]]]);
    this.plSession_SyncReceive = new Map([[this.pServerID, [0, new Vector3(), new Vector3(), new Vector3(), new Vector3()]]]);
    if (this.pmode === 'CLIENT') return;
    this.pIndexMap_BT2SI = []; this.pIndexMap_SI2BT = [];
    this.g.bots().forEach((b, i0) => {
      const I = i0 + 1;
      if (b.gameState === 'INACTIVE') return;
      const id = this.getUniqueID('BOT');
      this.plSession_Info.set(id, [null, b.displayName, ET.BOT, I, b.actorClass, b.actorSkin, 0, 0, [0, 0, 0, 0], [null, 0]]);
      this.plSession_IP.set(id, this.pInternetIP);
      this.plSession_SyncSend.set(id, ['', 0, new Vector3(), new Vector3(), new Vector3(), new Vector3()]);
      this.plSession_SyncReceive.set(id, [0, new Vector3(), new Vector3(), new Vector3(), new Vector3()]);
      this.pIndexMap_BT2SI[I] = this.plSession_Info.size; this.pIndexMap_SI2BT[this.plSession_Info.size] = I;
    });
  }
  /** GetUniqueID(#CLIENT / #BOT): "C" / "B" and 002..999, not in the session yet */
  getUniqueID(type: 'CLIENT' | 'BOT' = 'CLIENT') {
    for (;;) {
      const id = (type === 'CLIENT' ? 'C' : 'B') + pad3(random(998) + 1);
      if (!this.plSession_Info.has(id)) return id;
    }
  }
  /** InstantiateMU: a new Xtra instance (the old connection goes with the old one) */
  instantiateMU() {
    if (this.pMU) this.pMU.destroy();
    this.pMU = 0;
    if (!this.pMUInstalled) return;
    const mu = this.pMU = new Multiuser();
    mu.setNetMessageHandler(() => this.netMessageCallback());
    mu.setNetBufferLimits(1024 * 16, 1024 * 16, 100);
    this.pLocalIP = this.getIP();
  }
  terminate() { if (this.pMU) this.pMU.destroy(); this.pMU = 0; }
  private get mu() { return this.pMU as Multiuser; }

  startGame() {
    this.pSessionCount++; this.pMsgErrorCount = 0;
    this.initPlayerInfo(); this.initSession();
    this.g.server.deactivateEntityType('all');
    switch (this.pmode) {
      case 'CLIENT': this.cmd('CLIENT_START'); break;
      case 'SERVER':
        this.updateSession(); this.cmd('SERVER_START');
        if (this.pbHostPublish) { this.g.lobby.setLocalHostList(); this.g.lobby.startSession('HOST'); }
        break;
      case 'none': this.updateSession(); break;
    }
  }
  endGame() { this.cmd('stop'); }

  /** Settings(#set / #Get, aCmd, aVal) */
  set(c: 'mode' | 'SERVERIP' | 'PORT' | 'udp' | 'password' | 'HOSTNAME' | 'HOSTPASSWORD' | 'HOSTPUBLISH' | 'HOSTMAXPLAYER' | 'LOCALIP' | 'INTERNETIP' | 'REMOTEHOSTNAME', v: string | number) {
    switch (c) {
      case 'mode':
        switch (v) {
          case 'None': this.pmode = 'none'; this.pHostType = 1; if (this.pStatus !== 'idle') this.cmd('stop'); break;
          case 'Client': this.pmode = 'CLIENT'; this.pHostType = 1; break;
          case 'Server': case 'Dedicated': this.pmode = 'SERVER'; this.pHostType = 1; break;
          case 'LAN Client': this.pmode = 'CLIENT'; this.pHostType = 2; break;
          case 'LAN Server': this.pmode = 'SERVER'; this.pHostType = 2; break;
        }
        break;
      case 'SERVERIP': this.pServerIP = String(v); break;
      case 'PORT': this.pPort = Number(v) || 0; this.pPortUDP = this.pPort + 1; break;
      case 'udp': this.pbUseUDP = Number(v); break;
      case 'password': this.pPassword = String(v); break;
      case 'HOSTNAME': this.pHostName = String(v); break;
      case 'HOSTPASSWORD': this.pHostPassword = String(v); break;
      case 'HOSTPUBLISH': this.pbHostPublish = Number(v); break;
      case 'HOSTMAXPLAYER': this.pHostMaxPlayer = Number(v); break;
      case 'LOCALIP': break;
      case 'INTERNETIP': this.pInternetIP = String(v); break;
      case 'REMOTEHOSTNAME': this.pRemoteHostName = String(v); break;
    }
  }
  get(c: 'mode' | 'SERVERIP' | 'PORT' | 'udp' | 'password' | 'HOSTNAME' | 'HOSTPASSWORD' | 'HOSTPUBLISH' | 'HOSTMAXPLAYER' | 'LOCALIP' | 'INTERNETIP' | 'REMOTEHOSTNAME'): string | number {
    switch (c) {
      case 'mode':
        if (this.pmode === 'none') return 'None';
        if (this.pmode === 'CLIENT') return this.pHostType === 2 ? 'LAN Client' : 'Client';
        return this.pHostType === 2 ? 'LAN Server' : 'Server';
      case 'SERVERIP': return this.pServerIP.slice(0, 16) === 'MacromediaSecret' ? 'Encrypted IP' : this.pServerIP;
      case 'PORT': return String(this.pPort);
      case 'udp': return this.pbUseUDP;
      case 'password': return this.pPassword;
      case 'HOSTNAME': return this.pHostName;
      case 'HOSTPASSWORD': return this.pHostPassword;
      case 'HOSTPUBLISH': return this.pbHostPublish;
      case 'HOSTMAXPLAYER': return this.pHostMaxPlayer;
      case 'LOCALIP': return this.pLocalIP.slice(0, 16) === 'MacromediaSecret' ? 'Encrypted IP' : this.pLocalIP;
      case 'INTERNETIP': return this.pInternetIP;
      case 'REMOTEHOSTNAME': return this.pRemoteHostName;
    }
  }

  step(dt: number) {
    if (!this.pMU) return;
    this.pFrameTime = dt;
    switch (this.pStatus) {
      case 'CONNECTING':
        if ((this.pConnectingTimer += dt) > this.pConnectingInterval) {
          this.pConnectingTimer = 0; this.pConnectingString += '.';
          if (this.pConnectingString.length > 5) this.pConnectingString = '.';
        }
        if ((this.pConnectTimer += dt) > this.pConnectTimeOutInterval) {
          this.pStatus = 'idle'; this.eventClientDisconnect(); this.printMsg('CONNECT_TIMEOUT');
        }
        break;
      case 'Active': {
        if (this.pSimNetFlag) {
          const a = this.plSimNetAgg;
          if ((a.timer += dt) > a.interval) { a.timer = 0; this.pSyncTimerInterval = a.min + random(100) / 100 * a.range; }
        }
        const g = this.g;
        if ((this.pSyncTimer += dt) > this.pSyncTimerInterval) {
          this.pSyncTimer = 0;
          const s = valAt(this.plSession_SyncSend, this.pIndex_Player2SI);
          s[0] = this.pLocalID; s[1] = g.now(); s[2] = g.player.position; s[3] = g.player.rotation; s[4] = g.weapon.firePos; s[5] = g.weapon.fireDirN;
          this.pErr = this.mu.sendNetMessage({ recipients: this.plRecipientAllXSelf, subject: 'SYN', content: s, udp: this.pbUseUDP });
          if (this.pmode === 'SERVER') this.g.bots().forEach((b, i0) => {
            if (b.gameState === 'INACTIVE') return;
            const t = valAt(this.plSession_SyncSend, this.pIndexMap_BT2SI[i0 + 1]);
            t[0] = b.netID; t[1] = g.now(); t[2] = b.position; t[4] = b.firePos; t[5] = b.fireDirN;
            t[3] = new Vector3(0, b.modTurnLocked ? b.rotation : b.modRotation, 0);
            this.pErr = this.mu.sendNetMessage({ recipients: this.plRecipientAllXSelf, subject: 'SYN', content: t, udp: this.pbUseUDP });
          });
        }
        if ((this.pInventorySyncTimer += dt) > this.pInventorySyncInterval) {
          this.pInventorySyncTimer = 0;
          this.plInventorySyncSend = [this.pLocalID, g.player.inventory];
          this.pErr = this.mu.sendNetMessage({ recipients: this.plRecipientAllXSelf, subject: 'ISC', content: this.plInventorySyncSend, udp: this.pbUseUDP });
          if (this.pmode === 'SERVER') for (const b of g.bots()) {
            if (b.gameState === 'INACTIVE') continue;
            this.plInventorySyncSend = [b.netID, b.inventory];
            this.pErr = this.mu.sendNetMessage({ recipients: this.plRecipientAllXSelf, subject: 'ISC', content: this.plInventorySyncSend, udp: this.pbUseUDP });
          }
        }
        if ((this.pSystemTimer += dt) > this.pSystemInterval) {
          this.pSystemTimer = 0;
          g.netStat(padSpace('Q:' + this.pMsgQueueCountMax + ' P:' + this.pPing, 10));
          this.cmd('ping');
          this.pMsgQueueCountMax = 0; this.pMsgDiscardCount = 0;
        }
        if (this.pmode === 'SERVER' && this.pbHostPublish) g.lobby.step(dt);
        this.checkMsgQueue();
        break;
      }
    }
    if (this.plEntityToActivateID.length) { this.g.server.exec('ACTIVATENEW'); this.plEntityToActivateID = []; }
  }

  cmd(c: string, a1?: unknown, a2?: unknown, a3?: unknown): unknown {
    if (this.pmode === 'none') return;
    if (this.pDebug) { this.plCmdHistory.push([c, a1, a2, longTime()]); if (this.plCmdHistory.length > 25) this.plCmdHistory.shift(); }
    const mu = this.mu, all = this.plRecipientAllXSelf, cl = this.plRecipientAllClient;
    const send = (recipients: string | string[], subject: string, content: unknown) => { this.pErr = mu.sendNetMessage({ recipients, subject, content, udp: 0 }); };
    switch (c) {
      case 'CLIENT_START':
        this.pErr = mu.connectToNetServer({ logonInfo: { userID: this.pClientID, password: this.pPassword, movieID: this.pMovieID }, remoteAddress: this.pServerIP, remoteTCPPort: this.pPort });
        if (this.pDebug) console.log('C_Network: #CLIENT_START, pErr = ' + mu.getNetErrorString(this.pErr));
        this.pStatus = 'CONNECTING'; this.pConnectTimer = 0; this.pConnectingTimer = 0; this.pConnectingString = '.';
        this.printMsg('CLIENT_START');
        break;
      case 'SERVER_START':
        this.pErr = mu.setNetMessageHandler(() => this.waitForNetConnectionCallback(), 'WaitForNetConnection', 'System');
        if (this.pDebug) console.log('C_Network: #SERVER_START Step 1, pErr = ' + mu.getNetErrorString(this.pErr));
        if (this.pErr === 0) {
          this.pErr = mu.waitForNetConnection({ userID: this.pServerID, maxConnections: this.pMaxConnections, localTCPPort: this.pPort });
          if (this.pDebug) console.log('C_Network: #SERVER_START Step 2, pErr = ' + mu.getNetErrorString(this.pErr));
          this.pStatus = 'Active';
          this.printMsg('SERVER_START');
        }
        break;
      case 'stop':
        if (this.pmode === 'CLIENT') {
          this.pErr = mu.breakConnection(this.pClientID);
          if (this.pDebug) console.log('C_Network: #STOP, pErr = ' + mu.getNetErrorString(this.pErr));
          this.pStatus = 'idle'; this.printMsg('CLIENT_STOP'); this.deactivateAllNetPlayers();
        } else if (this.pmode === 'SERVER') {
          this.instantiateMU(); this.pStatus = 'idle'; this.printMsg('SERVER_STOP'); this.deactivateAllNetPlayers();
        }
        break;
      case 'SERVER_KICKPLAYER': this.pErr = mu.breakConnection(keyAt(this.plSession_Info, a1 as number)); break;
      case 'SERVER_KICKALL':
        for (const id of this.cmd('SERVER_GETCLIENTS') as string[]) {
          this.pErr = mu.breakConnection(id);
          if (this.pDebug) console.log('C_Network: #STOP, pErr = ' + mu.getNetErrorString(this.pErr));
        }
        this.printMsg('SERVER_KICKALL');
        break;
      case 'SERVER_GETCLIENTS': return mu.getPeerConnectionList();
      case 'BROADCAST_TALK': send(all, 'TLK', a1); break;
      case 'SENDALLCLIENTS': send(cl, a1 as string, a2); break;
      case 'ping': send(this.pServerID, 'PMS', Math.round(performance.now())); break;
      case 'FIRESTART': send(all, 'FST', [a1, a2]); break;
      case 'FIRESTOP': send(all, 'FSP', [a1]); break;
      case 'WEAPON': send(all, 'WPN', [a1, a2]); break;
      case 'SKIN': send(all, 'SKN', [a1, a2]); break;
      case 'jump': send(all, 'JMP', [a1, a2]); break;
      case 'ITEMPICKUP': send(all, 'IPU', [a1, a2]); break;
      case 'AUXITEMPLACE': send(all, 'IAP', [a1, a2]); break;
      case 'TALKSTART': send(all, 'TST', [a1]); break;
      case 'TALKSTOP': send(all, 'TSP', [a1]); break;
      case 'TAUNT': send(all, 'TNT', [a1]); break;
      case 'FRAGGED': send(all, 'DIE', [a1, a2, a3]); break;
      case 'WORLDACTIVATECMD': send(all, 'WAC', [a1]); break;
      case 'WORLDSTARTMOVER': send(all, 'WSM', [a1]); break;
      case 'SV_RESPAWN': send(cl, 'RSP', [a1, a2]); break;
      case 'SV_ENDMATCH': send(cl, 'EMT', [a1]); break;
      case 'SV_NEWMATCH': this.setSessionInfoFromPlayerStats(); send(cl, 'NMT', this.plSession_Info); break;
    }
  }

  /** WaitForNetConnection_Callback: the movie ID must match and a password be given; a wrong password or a full game
   *  is let in and refused after its CLI (PVF / MVF) */
  private waitForNetConnectionCallback() {
    const m = this.pMsg = this.mu.getNetMessage(), c = m.content as Record<string, unknown> | null;
    let accept = false;
    if (m.errorCode === 0 && c && c.movieID !== undefined && c.movieID === this.pMovieID && c.password !== undefined) {
      accept = true;
      if (c.password === this.pHostPassword) { if (this.plSession_Info.size + 1 > this.pHostMaxPlayer) this.plInvalidClientID.set(String(c.userID), 2); }
      else this.plInvalidClientID.set(String(c.userID), 1);
    }
    if (!accept) this.printMsg('CONNECT_ERROR', this.mu.getNetErrorString(m.errorCode));
    return accept;
  }
  private netMessageCallback() { this.pMsg = this.mu.getNetMessage(); this.netMessageExec(); }

  private netMessageExec() {
    const m = this.pMsg!, g = this.g;
    if (this.pDebug) { this.plMsgHistory.push([m, longTime()]); if (this.plMsgHistory.length > 25) this.plMsgHistory.shift(); }
    if (!m || typeof m !== 'object' || m.subject === undefined) { this.pMsgErrorCount++; console.log('ERROR: C_Network.pMsg = ' + JSON.stringify(m)); return; }
    const si = (id: unknown) => this.plSession_Info.get(String(id));
    const np = (id: unknown) => g.netPlayers()[si(id)![SS.EINDEX] - 1];
    const c = m.content as any;
    if (m.senderID === 'System') {
      switch (m.subject) {
        case 'ConnectionProblem':
          if (this.pmode === 'CLIENT') {
            if (m.recipients.length === 1 && m.recipients[0] === '') {
              if (this.pStatus === 'CONNECTING') { this.printMsg('CONNECT_RETRY'); this.cmd('CLIENT_START'); }
              else {
                this.pStatus = 'idle'; this.eventClientDisconnect();
                if (si(c) !== undefined) { this.printMsg('DISCONNECTED', si(c)![SS.NAME]); this.deactivateAllNetPlayers(); }
              }
            }
          } else if (this.pmode === 'SERVER' && c !== '' && si(c) !== undefined) {
            const saveName = si(c)![SS.NAME];
            this.printMsg('DISCONNECTED', saveName);
            this.plSession_Info.delete(c); this.plSession_IP.delete(c);
            this.updateSession();
            this.cmd('SENDALLCLIENTS', 'SID', [this.plSession_Info, saveName]);
          }
          break;
        case 'ConnectToNetServer':
          if (m.errorCode === 0) this.pErr = this.mu.sendNetMessage({ recipients: this.pServerID, subject: 'CLI', content: [this.pSession_PlayerInfo, this.pInternetIP], udp: 0 });
          else {
            this.pStatus = 'idle'; this.eventClientDisconnect();
            this.printMsg(this.pConnectTimer < 5 ? 'CONNECT_NORESPONSE' : 'CONNECT_TIMEOUT');
          }
          break;
      }
    } else switch (m.subject) {
      case 'SYN': {
        const id = c[0], r = this.plSession_SyncReceive.get(id);
        if (r) { r[0] = c[1]; r[1] = c[2]; r[2] = c[3]; r[3] = c[4]; r[4] = c[5]; }
        if (si(id)?.[SS.ETYPE] === ET.NETPLAYER) np(id).netCmd('SETSYNC', r);
        break;
      }
      case 'FST': np(c[0]).netCmd('FIRESTART', c[1]); break;
      case 'FSP': np(c[0]).netCmd('FIRESTOP'); break;
      case 'WPN': si(c[0])![SS.WEAPON] = c[1]; np(c[0]).netCmd('WEAPON', c[1]); break;
      case 'SKN': si(c[0])![SS.SKIN] = c[1]; np(c[0]).setSkin(si(c[0])![SS.SKIN]); break;
      case 'JMP': np(c[0]).netCmd('jump', c[1]); break;
      case 'IPU': g.items.netPickup(np(c[0]), c[1]); break;
      case 'IAP': g.items.placeAuxItem(c[1][0], c[1][1], c[1][2], c[1][3], 'NETMSG'); break;
      case 'TST': np(c[0]).netCmd('TALKSTART'); break;
      case 'TSP': np(c[0]).netCmd('TALKSTOP'); break;
      case 'TNT': np(c[0]).netCmd('TAUNT'); break;
      case 'ISC': if (si(c[0])?.[SS.ETYPE] === ET.NETPLAYER) np(c[0]).netCmd('INVSYNC', c[1]); break;
      case 'DIE': {
        let src: unknown;
        if (c[1] === 'W000') src = g.world.entity;
        else {
          const s = si(c[1])!;
          src = s[SS.ETYPE] === ET.PLAYER ? g.playerEntity : s[SS.ETYPE] === ET.BOT ? g.botEntity(s[SS.EINDEX]) : g.netPlayerEntity(s[SS.EINDEX]);
        }
        np(c[0]).netCmd('FRAGGED', src, c[2]);
        break;
      }
      case 'WAC': g.world.activateCmd(c[0][0], c[0][1], c[0][2], 'NETMSG'); break;
      case 'WSM': g.world.startMover(c[0], 'NETMSG'); break;
      case 'TLK': this.printMsg('TALK', si(m.senderID)![SS.NAME] + ': ' + c); break;
      case 'RSP': g.server.exec('SV_RESPAWN', c[0], c[1]); break;
      case 'EMT': g.server.exec('SV_ENDMATCH', c[0]); break;
      case 'NMT': {
        this.plSession_Info = c as Map<string, SessionInfo>;
        this.setPlayerStatsFromSessionInfo();
        let I = 0;
        for (const [id, s] of this.plSession_Info) {
          I++;
          if (this.pLocalID === id) { s[SS.ETYPE] = ET.PLAYER; s[SS.EINDEX] = 1; }
          else if (s[SS.ETYPE] === ET.PLAYER || s[SS.ETYPE] === ET.BOT) s[SS.ETYPE] = ET.NETPLAYER;
          g.netPlayers().forEach((p, j) => { if (p.netID === id) s[SS.EINDEX] = j + 1; });
        }
        g.server.exec('SV_NEWMATCH');
        break;
      }
      case 'PMS': this.pErr = this.mu.sendNetMessage({ recipients: m.senderID, subject: 'PMC', content: c, udp: 0 }); break;
      case 'PMC': this.pPing = Math.round(performance.now()) - c; break;
      case 'CLI': {
        const err = this.plInvalidClientID.get(m.senderID);
        if (err === 1 || err === 2) {
          this.plInvalidClientID.delete(m.senderID);
          this.pErr = this.mu.sendNetMessage({ recipients: m.senderID, subject: err === 1 ? 'PVF' : 'MVF', content: [], udp: 0 });
          return;
        }
        if (this.plBannedIP.includes(c[1])) { this.pErr = this.mu.sendNetMessage({ recipients: m.senderID, subject: 'IVF', content: [], udp: 0 }); return; }
        this.plSession_Info.set(m.senderID, c[0]); this.plSession_IP.set(m.senderID, c[1]);
        this.updateSession();
        this.cmd('SENDALLCLIENTS', 'SIC', [this.plSession_Info, m.senderID]);
        this.printMsg('CLIENTCONNECTED', si(m.senderID)![SS.NAME]);
        break;
      }
      case 'SIC':
        this.plSession_Info = c[0];
        this.updateSession();
        if (this.pClientID === c[1]) {
          this.printMsg('CONNECTEDTOSERVER', valAt(this.plSession_Info, 1)[SS.NAME]);
          this.pSystemTimer = 0; this.pStatus = 'Active'; this.eventClientConnect();
        } else this.printMsg('CLIENTCONNECTED', si(c[1])![SS.NAME]);
        break;
      case 'SID': this.plSession_Info = c[0]; this.updateSession(); this.printMsg('DISCONNECTED', c[1]); break;
      case 'PVF': this.pStatus = 'idle'; this.eventClientDisconnect(); this.printMsg('CONNECT_INVALIDPASSWORD'); break;
      case 'MVF': this.pStatus = 'idle'; this.eventClientDisconnect(); this.printMsg('CONNECT_MAXPLAYEREXCEEDED'); break;
      case 'IVF': this.pStatus = 'idle'; this.eventClientDisconnect(); this.printMsg('CONNECT_BANNEDIP'); break;
    }
    this.checkMsgQueue();
  }

  private checkMsgQueue() {
    if (!this.pMU) return;
    this.pMsgQueueCount = this.mu.getNumberWaitingNetMessages();
    if (this.pMsgQueueCount > 0) {
      if (this.pMsgQueueCount > this.pMsgQueueCountMax) this.pMsgQueueCountMax = this.pMsgQueueCount;
      this.pErr = this.mu.checkNetMessages(this.pMsgQueueCount);
    }
  }

  /** UpdateSession: net players for the new IDs, the index maps, the entities to activate, recipients and stats */
  updateSession() {
    const g = this.g, ids = g.netPlayerIDs, info = this.plSession_Info;
    this.plNewNetPlayerIDs = [];
    for (const [id, s] of info) {
      if (id === this.pLocalID || ids.includes(id)) continue;
      if (this.pmode === 'CLIENT' || (this.pmode === 'SERVER' && s[SS.ETYPE] !== ET.BOT)) this.plNewNetPlayerIDs.push(id);
    }
    for (let I = 1; I < ids.length; I++) if (!info.has(ids[I])) ids[I] = '';
    console.log('plNewNetPlayerIDs=' + JSON.stringify(this.plNewNetPlayerIDs));
    let needed = 0;
    if (this.pmode === 'CLIENT') needed = info.size - 1;
    else if (this.pmode === 'SERVER') { let I = 0; for (const s of info.values()) if (++I >= 2 && (s[SS.ETYPE] === ET.PLAYER || s[SS.ETYPE] === ET.NETPLAYER)) needed++; }
    if (needed > 0) g.game.checkNetPlayerAlloc(needed);
    for (const id of this.plNewNetPlayerIDs) { const j = ids.indexOf('', 1); if (j > 0) ids[j] = id; }
    console.log('glNetPlayerID=' + JSON.stringify(ids.slice(1)));
    this.pIndexMap_NP2SI = []; this.pIndexMap_SI2NP = [];
    this.plSession_SyncSend = new Map(); this.plSession_SyncReceive = new Map();
    let I = 0;
    for (const [id, s] of info) {
      I++;
      this.plSession_SyncSend.set(id, ['', 0, new Vector3(), new Vector3(), new Vector3(), new Vector3()]);
      this.plSession_SyncReceive.set(id, [0, new Vector3(), new Vector3(), new Vector3(), new Vector3()]);
      if (this.pLocalID === id) { this.pIndex_Player2SI = I; s[SS.EINDEX] = 1; continue; }
      const j = ids.indexOf(id, 1);
      if (j > 0) { this.pIndexMap_NP2SI[j] = I; this.pIndexMap_SI2NP[I] = j; s[SS.EINDEX] = j; }
    }
    this.plEntityToActivateID = [];
    const nps = g.netPlayers(), npAt = (I: number) => nps[this.pIndexMap_SI2NP[I] - 1];
    I = 0;
    for (const [id, s] of info) {
      I++;
      if (this.pmode === 'CLIENT') {
        if (I === this.pIndex_Player2SI) { s[SS.ETYPE] = ET.PLAYER; if (g.player.gameState === 'INACTIVE') this.plEntityToActivateID.push(id); continue; }
        if (s[SS.ETYPE] === ET.BOT) s[SS.ETYPE] = ET.NETPLAYER;
        else {
          s[SS.ETYPE] = ET.NETPLAYER;
          npAt(I).spectator = !!s[SS.DETAIL][DT.SPECTATOR];
          if (id === this.pServerID) {
            const d = s[SS.DETAIL] as number[];
            g.game.setEnumProperty('GAMETYPE', d[DT.GAMETYPE]); g.game.fragLimit = d[DT.FRAGLIMIT]; g.game.timeLimit = d[DT.TIMELIMIT];
            g.game.setEnumProperty('BOTSKILL', d[DT.BOTSKILL]);
          }
        }
        if (npAt(I).gameState === 'INACTIVE') this.plEntityToActivateID.push(id);
      } else {
        if (I === this.pIndex_Player2SI) { if (g.player.gameState === 'INACTIVE') this.plEntityToActivateID.push(id); continue; }
        if (s[SS.ETYPE] === ET.BOT) {
          const b = g.bots()[this.pIndexMap_SI2BT[I] - 1];
          if (b.gameState === 'INACTIVE') this.plEntityToActivateID.push(id);
          b.setSkill(this.pSession_PlayerInfo[SS.DETAIL][DT.BOTSKILL] as number);
        } else {
          s[SS.ETYPE] = ET.NETPLAYER;
          const p = npAt(I);
          if (p.gameState === 'INACTIVE') this.plEntityToActivateID.push(id);
          p.spectator = !!s[SS.DETAIL][DT.SPECTATOR];
          if (this.plNewNetPlayerIDs.includes(id)) {
            s[SS.SPAWN] = g.getPlayerStart();
            s[SS.WEAPON] = !p.spectator ? g.game.getRandomWeapon() : 1;
          }
        }
      }
    }
    let deactivated = false;
    for (const p of g.netPlayers()) if (!info.has(p.netID)) { p.deactivate(); deactivated = true; }
    if (deactivated) g.server.updateMissileSys();
    this.buildRecipientLists();
    g.server.initPlayerStats();
    if (this.pmode === 'CLIENT') this.setPlayerStatsFromSessionInfo(); else this.setSessionInfoFromPlayerStats();
    g.server.updateScoreBoard(); g.server.buildEntityLists(); g.server.attachTags();
  }
  setPlayerStatsFromSessionInfo() {
    let I = 0;
    for (const s of this.plSession_Info.values()) {
      const st = this.g.server.plPlayerStats[I++]; if (!st) continue;
      st.frags = s[SS.STATS][ST.FRAGS]; st.deaths = s[SS.STATS][ST.DEATHS]; st.wins = s[SS.STATS][ST.WINS];
    }
  }
  setSessionInfoFromPlayerStats() {
    let I = 0;
    for (const s of this.plSession_Info.values()) {
      const st = this.g.server.plPlayerStats[I++]; if (!st) continue;
      s[SS.STATS][ST.FRAGS] = st.frags; s[SS.STATS][ST.DEATHS] = st.deaths; s[SS.STATS][ST.WINS] = st.wins;
    }
  }
  deactivateAllNetPlayers() { for (const p of this.g.netPlayers()) p.deactivate(); }
  /** BuildRecipientLists: everybody but the bots; without oneself; the clients (all but the host); without oneself */
  buildRecipientLists() {
    this.plRecipientAll = [...this.plSession_Info.keys()].filter(id => id.charAt(0) !== 'B');
    this.plRecipientAllXSelf = this.plRecipientAll.filter(id => id !== this.pLocalID);
    this.plRecipientAllClient = this.plRecipientAll.slice(1);
    this.plRecipientAllClientXSelf = this.plRecipientAllClient.filter(id => id !== this.pLocalID);
  }
  private eventClientConnect() { this.g.game.startMatchNewNetPlayer(); this.g.clientConnectSuccess(); }
  private eventClientDisconnect() { this.g.returnToStart(); }
  getIP() { return this.pMU ? this.mu.getNetAddressCookie(0) : this.pLocalIP; }
  /** BanIP("CLEAR" / ip) */
  banIP(ip: string) { if (ip === 'CLEAR') this.plBannedIP = []; else if (!this.plBannedIP.includes(ip)) this.plBannedIP.push(ip); }
  kickPlayer(idx: number) {
    if (idx < 1 || idx > this.plSession_Info.size || valAt(this.plSession_Info, idx)[SS.ETYPE] === ET.BOT) return;
    this.cmd('SERVER_KICKPLAYER', idx);
  }
  banPlayer(idx: number) {
    if (idx < 1 || idx > this.plSession_Info.size || valAt(this.plSession_Info, idx)[SS.ETYPE] === ET.BOT) return;
    this.banIP(valAt(this.plSession_IP, idx)); this.cmd('SERVER_KICKPLAYER', idx);
  }
  /** GetPlayerList: "(1) name    (2) ..." four to a line */
  getPlayerList() {
    let t = '', c = 1, I = 0;
    const n = this.plSession_Info.size;
    for (const s of this.plSession_Info.values()) {
      I++; t += `(${I}) ${s[1]}    `;
      if (I !== n && ++c > 4) { c = 1; t += '\n'; }
    }
    return t;
  }
  printMsg(id: string, a1?: unknown) {
    const time = ', ' + longTime(), lan = this.pHostType === 2;
    let t = '';
    switch (id) {
      case 'CLIENT_START': t = `${lan ? 'LAN Client' : 'Client'} session #${this.pSessionCount} started on: ${this.get(lan ? 'LOCALIP' : 'INTERNETIP')}${time}`; break;
      case 'SERVER_START': t = `${lan ? 'LAN Server' : 'Server'} session #${this.pSessionCount} started on: ${this.get(lan ? 'LOCALIP' : 'INTERNETIP')}${time}`; break;
      case 'CLIENT_STOP': t = `Client session #${this.pSessionCount} stopped${time}`; break;
      case 'SERVER_STOP': t = `Server session #${this.pSessionCount} stopped${time}`; break;
      case 'SERVER_KICKALL': t = 'Disconnecting all clients from server' + time; break;
      case 'CLIENTCONNECTED': t = q(a1) + ' has connected' + time; break;
      case 'CONNECTEDTOSERVER': t = 'Connection successful, server ' + q(a1) + time; break;
      case 'CONNECT_ERROR': t = 'ERROR: C_Network.WaitForNetConnection_Callback(): ' + a1 + time; break;
      case 'CONNECT_RETRY': t = 'Re-trying connection...' + time; break;
      case 'CONNECT_NORESPONSE': t = 'Unable to connect to server at: ' + this.get('SERVERIP') + time; break;
      case 'CONNECT_TIMEOUT': t = 'TIMEOUT: Unable to connect to server at: ' + this.get('SERVERIP') + time; break;
      case 'CONNECT_INVALIDPASSWORD': t = 'Connection failed: Invalid password' + time; break;
      case 'CONNECT_MAXPLAYEREXCEEDED': t = 'Connection failed: Max number of players exceeded' + time; break;
      case 'CONNECT_BANNEDIP': t = 'Connection failed: Error #187337' + time; break;
      case 'TALK': t = String(a1); break;
      case 'DISCONNECTED': t = q(a1) + ' has disconnected' + time; break;
    }
    if (t) { console.log(t); this.g.print(t); }
  }
  get frameTime() { return this.pFrameTime; }
}
