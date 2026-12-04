// Port of C_NetLobby (the game's side: #HOST publishes the host to the lobby, #DATAREQUEST fetches the host list) and
// C_GlobalHostList (the list on the Network page of the settings).
// The lobby itself (#LOBBY: waitForNetConnection on [Network] LobbyIP / LobbyPort) was a separate program on the
// Rasterwerks server; server/mu-server.mjs answers that address now (see there).
// The original turns the lobby off on a Mac (InstantiateMU: no Multiuser Xtra there); the browser has it.
import { Multiuser } from './multiuser.ts';

/** glLocalHostData / glGlobalHostData entries (1-based HD_* indices in the Lingo, 0-based here) */
export const HD = { TYPE: 0, NAME: 1, IP: 2, LOCALIP: 3, PORTINFO: 4, MAP: 5, GAMETYPE: 6, FRAGLIMIT: 7, TIMELIMIT: 8, PLAYERINFO: 9, BOTINFO: 10, PASSWORD: 11, TIMEINFO: 12 } as const;
export type HostData = [number, string, string, string, [number, number], string, number, number, number, [number, number], [number, number], number, [number, number]];

/** what C_NetLobby reads of cNetwork and cGame */
export interface LobbyNet { pHostType: number; pHostName: string; pInternetIP: string; pLocalIP: string; pPort: number; pbUseUDP: number; pHostMaxPlayer: number; pHostPassword: string }
export interface LobbyGame { gameType: number; fragLimit: number; timeLimit: number; playerCnt(): number; botCount: number; botSkill: number }

/** glGlobalHostData: the host list the lobby sent (LGD) */
export let glGlobalHostData: HostData[] = [];

const longTime = () => new Date().toLocaleTimeString('en-US');
const q = (s: string) => '"' + s + '"';

export class NetLobby {
  pmode: 'none' | 'HOST' | 'DATAREQUEST' = 'none'; pStatus: 'idle' | 'Active' | 'CONNECTING' = 'idle';
  pSessionCount = 0; pErr = 0; pMsgErrorCount = 0; pMsgQueueCount = 0; pMsgQueueCountMax = 0;
  readonly pMovieID = 'PHOSPHORLOBBY'; readonly pPassword = 'betapass'; readonly pEncryptionKey = '0a0a41';
  pHostID = 'H0000'; readonly pLobbyID = 'L0000'; pLobbyIP: string; pPort: string; pLocalIP: string;
  pConnectTimer = 0; readonly pConnectTimeOutInterval = 30.0; pUpdateLobbyTimer = 0; readonly pUpdateLobbyInterval = 10;
  private pMU: Multiuser; private pFrameTime = 0; private glLocalHostData: HostData | null = null;
  /** C_GlobalHostList.UpdateReceived (gFS.pGlobalHostList) */
  onDataReceived?: () => void;

  private net: LobbyNet; private game: LobbyGame;
  constructor(net: LobbyNet, game: LobbyGame, lobbyIP: string, lobbyPort: string) {
    this.net = net; this.game = game; this.pLobbyIP = lobbyIP; this.pPort = lobbyPort;
    this.pMU = this.instantiateMU(); this.pLocalIP = this.pMU.getNetAddressCookie(0);
  }
  private instantiateMU() {
    const mu = new Multiuser();
    mu.setNetMessageHandler(() => this.netMessageCallback());
    mu.setNetBufferLimits(1024 * 16, 1024 * 16, 100);
    return mu;
  }
  startSession(mode: 'none' | 'HOST' | 'DATAREQUEST') {
    this.pmode = mode; this.pMsgErrorCount = 0; this.pSessionCount++;
    switch (mode) {
      case 'HOST': this.pUpdateLobbyTimer = this.pUpdateLobbyInterval; this.pStatus = 'Active'; break;
      case 'DATAREQUEST': this.pStatus = 'Active'; break;
      case 'none': this.pStatus = 'idle'; break;
    }
  }
  endSession() { this.cmd('stop'); }
  private getUniqueID(type: 'HOST' | 'DATAREQUEST') { return (type === 'HOST' ? 'H' : 'D') + String(Math.floor(Math.random() * 9998) + 2).padStart(4, '0'); }

  step(dt: number) {
    this.pFrameTime = dt;
    switch (this.pmode) {
      case 'HOST':
        if (this.pStatus === 'Active') {
          this.pUpdateLobbyTimer += dt;
          if (this.pUpdateLobbyTimer > this.pUpdateLobbyInterval) {
            this.pUpdateLobbyTimer = 0; this.updateLocalHostList(); this.pHostID = this.getUniqueID('HOST'); this.cmd('HOST_START');
          }
        } else if (this.pStatus === 'CONNECTING') {
          this.pConnectTimer += dt;
          if (this.pConnectTimer > this.pConnectTimeOutInterval) { this.pStatus = 'Active'; this.printMsg('CONNECT_TIMEOUT'); }
        }
        break;
      case 'DATAREQUEST':
        if (this.pStatus === 'Active') { this.pHostID = this.getUniqueID('DATAREQUEST'); this.cmd('DATAREQUEST_START'); }
        else if (this.pStatus === 'CONNECTING') {
          this.pConnectTimer += dt;
          if (this.pConnectTimer > this.pConnectTimeOutInterval) { this.pStatus = 'idle'; this.printMsg('CONNECT_TIMEOUT'); }
        }
        break;
    }
  }

  cmd(c: 'HOST_START' | 'DATAREQUEST_START' | 'stop' | 'HOST_DISCONNECT' | 'SENDCLIENT', a1?: string[], a2?: string, a3?: unknown) {
    if (this.pmode === 'none') return;
    switch (c) {
      case 'HOST_START': case 'DATAREQUEST_START':
        this.pErr = this.pMU.connectToNetServer({ logonInfo: { userID: this.pHostID, password: this.pPassword, movieID: this.pMovieID }, remoteAddress: this.pLobbyIP, remoteTCPPort: this.pPort });
        this.pStatus = 'CONNECTING'; this.pConnectTimer = 0;
        if (c === 'HOST_START') this.printMsg('HOST_START');
        break;
      case 'stop':
        if (this.pmode === 'HOST') { this.pErr = this.pMU.breakConnection(this.pHostID); this.pStatus = 'idle'; this.printMsg('HOST_STOP'); }
        break;
      case 'HOST_DISCONNECT': this.pErr = this.pMU.breakConnection(this.pHostID); this.printMsg('HOST_DISCONNECT'); break;
      case 'SENDCLIENT': this.pErr = this.pMU.sendNetMessage({ recipients: a1!, subject: a2!, content: a3, udp: 0 }); break;
    }
  }

  private netMessageCallback() {
    const m = this.pMU.getNetMessage();
    if (!m || m.subject === undefined) { this.pMsgErrorCount++; console.log('ERROR: C_NetLobby.pMsg = ' + JSON.stringify(m)); return; }
    if (m.senderID === 'System') {
      if (m.subject === 'ConnectionProblem') {
        if (this.pmode === 'HOST' && m.recipients.length === 1 && m.recipients[0] === '') {
          if (this.pStatus === 'CONNECTING') { this.printMsg('CONNECT_RETRY'); this.pStatus = 'Active'; this.pUpdateLobbyTimer = this.pUpdateLobbyInterval - 1.0; }
          else { this.pStatus = 'idle'; this.printMsg('DISCONNECTED'); }
        }
      } else if (m.subject === 'ConnectToNetServer') {
        if (m.errorCode === 0) {
          if (this.pmode === 'HOST') this.pErr = this.pMU.sendNetMessage({ recipients: this.pLobbyID, subject: 'HLI', content: this.glLocalHostData, udp: 0 });
          else if (this.pmode === 'DATAREQUEST') this.pErr = this.pMU.sendNetMessage({ recipients: this.pLobbyID, subject: 'DLI', content: [this.net.pHostType, this.net.pInternetIP], udp: 0 });
        } else {
          this.pStatus = 'Active';
          this.printMsg(this.pConnectTimer < 5 ? 'CONNECT_NORESPONSE' : 'CONNECT_TIMEOUT');
        }
      }
    } else {
      switch (m.subject) {
        case 'LUC': this.cmd('HOST_DISCONNECT'); this.pStatus = 'Active'; this.printMsg('HOST_UPDATECONFIRMED'); break; // Event_UpdateSent
        case 'LGD':
          glGlobalHostData = Array.isArray(m.content) ? m.content as HostData[] : [];
          this.cmd('HOST_DISCONNECT'); this.pStatus = 'idle';
          this.onDataReceived?.(); // Event_DataReceived
          break;
      }
    }
    // CheckMsgQueue
    this.pMsgQueueCount = this.pMU.getNumberWaitingNetMessages();
    if (this.pMsgQueueCount > 0) { if (this.pMsgQueueCount > this.pMsgQueueCountMax) this.pMsgQueueCountMax = this.pMsgQueueCount; this.pErr = this.pMU.checkNetMessages(this.pMsgQueueCount); }
  }

  setLocalHostList() {
    const n = this.net, g = this.game;
    this.glLocalHostData = [n.pHostType, n.pHostName, n.pInternetIP, n.pLocalIP, [n.pPort, n.pbUseUDP], 'default', g.gameType, g.fragLimit, g.timeLimit,
      [g.playerCnt(), n.pHostMaxPlayer], [g.botCount, g.botSkill], n.pHostPassword === '' ? 0 : 1, [0, 0]];
  }
  updateLocalHostList() { if (this.glLocalHostData) this.glLocalHostData[HD.PLAYERINFO] = [this.game.playerCnt(), this.net.pHostMaxPlayer]; }

  private printMsg(id: string) {
    const t = ', ' + longTime();
    let msg = '';
    switch (id) {
      case 'CONNECT_RETRY': msg = 'ERROR: C_NetLobby: Re-trying connection...' + t; break;
      case 'CONNECT_NORESPONSE': msg = 'ERROR: C_NetLobby: Unable to connect to server at: ' + this.pLobbyIP + t; break;
      case 'CONNECT_TIMEOUT': msg = 'ERROR: C_NetLobby: TIMEOUT: Unable to connect to server at: ' + this.pLobbyIP + t; break;
    }
    if (msg) console.log(msg); // put / cp
  }
}

/** a string padded with spaces to n chars (or cut): StringPadSpace(s, n, #end) */
const padEnd = (s: unknown, n: number) => { const x = String(s); return x.length < n ? x + ' '.repeat(n - x.length) : x.slice(0, n); };
const padStart = (s: unknown, n: number) => { const x = String(s); return x.length < n ? ' '.repeat(n - x.length) + x : x.slice(0, n); };

interface HostDisplay { name: string; ip: string; portudp: [number, number]; map: string; game: string; FRAG: number; time: number; player: string; BOT: string; pW: string }
/** what C_GlobalHostList needs of the settings stage */
export interface HostListStage {
  sprText: { locV: number; spriteNum: number }; sprHilite: { locV: number; blend: number; spriteNum: number };
  mouseV(): number; setList(text: string, lineColors: string[]): void; setStatus(text: string): void;
  /** SetTargetTextMembers: textServerIPVal (and its _Offscreen), textPortVal, checkBoxUDP, textServerNameVal */
  setTarget(ip: string, ipOffscreen: string | null, port: string, udp: boolean, name: string): void;
}

/** C_GlobalHostList */
export class GlobalHostList {
  private plDisplay: HostDisplay[] = [];
  private readonly pDisplayHeader = 'NAME                       MAP                GAME  FRAG  TIME  PLAYER  BOT    PW';
  pPageIndex = 1; pPageCount = 1; pIndex = 0; pListIndex = 0; pPageLineCount = 0;
  private st: HostListStage; private lobby: NetLobby; private pPageMaxLineCount: number; private pSpacing: number;
  constructor(st: HostListStage, lobby: NetLobby, pageMaxLineCount = 10, spacing = 12) {
    this.st = st; this.lobby = lobby; this.pPageMaxLineCount = pageMaxLineCount; this.pSpacing = spacing;
    this.refreshStatus(); this.refreshList();
  }
  mouseDown(rollOver: number) { if (rollOver === this.st.sprHilite.spriteNum) this.st.sprHilite.blend = 40; }
  mouseUp(rollOver: number) {
    if (rollOver !== this.st.sprHilite.spriteNum) return;
    this.st.sprHilite.blend = 10;
    this.pListIndex = (this.pPageIndex - 1) * this.pPageMaxLineCount + this.pIndex;
    const d = this.plDisplay[this.pListIndex - 1]; if (!d) return;
    const enc = d.ip.slice(0, 16) === 'MacromediaSecret';
    this.st.setTarget(enc ? 'Encrypted IP' : d.ip, enc ? d.ip : null, String(d.portudp[0]), !!d.portudp[1], d.name);
  }
  step(rollOver: number) {
    const s = this.st;
    if (rollOver === s.sprText.spriteNum || rollOver === s.sprHilite.spriteNum) {
      this.pIndex = Math.trunc((s.mouseV() - s.sprText.locV) / this.pSpacing);
      if (this.pIndex > this.pPageLineCount) this.pIndex = 0;
      s.sprHilite.locV = this.pIndex ? s.sprText.locV + this.pIndex * this.pSpacing : -1000;
    } else { s.sprHilite.locV = -1000; s.sprHilite.blend = 10; }
  }
  refresh() { if (this.lobby.pStatus === 'idle') this.lobby.startSession('DATAREQUEST'); }
  updateReceived() {
    this.processGlobalHostData();
    this.pPageCount = Math.trunc((this.plDisplay.length - 1) / this.pPageMaxLineCount) + 1;
    this.pPageIndex = 1; this.refreshStatus(); this.refreshList();
  }
  previousPage() { if (--this.pPageIndex < 1) this.pPageIndex = 1; else { this.refreshStatus(); this.refreshList(); } }
  nextPage() { if (++this.pPageIndex > this.pPageCount) this.pPageIndex = this.pPageCount; else { this.refreshStatus(); this.refreshList(); } }
  private refreshStatus() {
    this.st.setStatus(' Global Servers (' + this.plDisplay.length + ') - page ' + padEnd(this.pPageIndex, 2) + '/' + padStart(this.pPageCount, 2));
  }
  private refreshList() {
    const startIdx = (this.pPageIndex - 1) * this.pPageMaxLineCount + 1;
    const endIdx = Math.min(startIdx + this.pPageMaxLineCount - 1, this.plDisplay.length);
    this.pPageLineCount = Math.max(0, endIdx - startIdx + 1);
    let str = this.pDisplayHeader + '\n';
    for (let I = startIdx; I <= endIdx; I++) {
      const d = this.plDisplay[I - 1];
      str += padEnd(d.name, 27) + padEnd(d.map, 19) + padEnd(d.game, 6) + padEnd(d.FRAG, 6) + padEnd(d.time, 6) + padEnd(d.player, 8) + padEnd(d.BOT, 7) + padEnd(d.pW, 2) + '\n';
    }
    this.st.setList(str, ['#EEEEEE', ...Array(this.pPageMaxLineCount).fill('#BBBBBB')]);
  }
  private processGlobalHostData() {
    this.plDisplay = glGlobalHostData.map(h => ({
      name: String(h[HD.NAME]), ip: String(h[HD.TYPE] === 2 ? h[HD.LOCALIP] : h[HD.IP]), portudp: h[HD.PORTINFO], map: String(h[HD.MAP]),
      game: h[HD.GAMETYPE] === 1 ? 'DM' : '', FRAG: h[HD.FRAGLIMIT], time: h[HD.TIMELIMIT],
      player: h[HD.PLAYERINFO][0] + '(' + h[HD.PLAYERINFO][1] + ')', BOT: h[HD.BOTINFO][0] + '(' + h[HD.BOTINFO][1] + ')', pW: h[HD.PASSWORD] ? 'Y' : 'N',
    }));
    // plGlobaHostDataDisplay.sort(): a property list sorts by its properties (the names; Lingo compares strings without case)
    this.plDisplay.sort((a, b) => { const x = a.name.toLowerCase(), y = b.name.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; });
  }
}
