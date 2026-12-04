// The Multiuser Xtra as C_Network and C_NetLobby use it (peer-to-peer mode), over a WebSocket to the relay
// server/mu-server.mjs (it stands in for the host's listening socket; see there).
// Used calls: setNetMessageHandler, setNetBufferLimits, connectToNetServer, waitForNetConnection, sendNetMessage,
// getNetMessage, breakConnection, getPeerConnectionList, getNumberWaitingNetMessages, checkNetMessages,
// getNetErrorString, getNetAddressCookie.
// Messages arrive in a queue; like the Xtra, every arriving message is given to its handler between frames (the
// WebSocket events come between animation frames), and checkNetMessages hands on what is still waiting.
// Contents are Lingo values: numbers, strings, lists (arrays), property lists (Map, ordered, getPropAt), vectors
// (THREE.Vector3) and plain objects; they travel as JSON with tags for Map and Vector3.
import { Vector3 } from 'three';

export interface NetMessage { errorCode: number; recipients: string[]; senderID: string; subject: string; content: unknown; timeStamp: number }
type Handler = () => unknown;

/** Lingo value -> JSON value */
export function encodeValue(v: unknown): unknown {
  if (v instanceof Vector3) return { $v: [v.x, v.y, v.z] };
  if (v instanceof Map) return { $p: [...v].map(([k, x]) => [k, encodeValue(x)]) };
  if (Array.isArray(v)) return v.map(encodeValue);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encodeValue(x)]));
  return v === undefined ? null : v;
}
/** JSON value -> Lingo value */
export function decodeValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(decodeValue);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.$v) && o.$v.length === 3) return new Vector3(Number(o.$v[0]), Number(o.$v[1]), Number(o.$v[2]));
    if (Array.isArray(o.$p)) return new Map((o.$p as [unknown, unknown][]).map(([k, x]) => [k, decodeValue(x)]));
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, decodeValue(x)]));
  }
  return v;
}

/** the relay's error codes (server/mu-server.mjs ERR) and their getNetErrorString texts */
const ERR_TEXT: Record<number, string> = {
  0: 'No error.', 1: 'No server is waiting at that address and port.', 2: 'The server refused the connection.',
  3: 'That user ID is already connected to the server.', 4: 'Another server is already waiting at that address and port.',
  5: 'The server did not answer the logon in time.', 6: 'Bad request.', 7: 'Too many servers from this address.',
  [-1]: 'Not connected to the network.', [-2]: 'The connection to the network was lost.',
};

export class Multiuser {
  /** the relay's address: the page's own host, path /mu */
  static url = '';
  private static wsURL() { return Multiuser.url || (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/mu'; }
  private ws: WebSocket | null = null; private open: Promise<boolean> | null = null;
  private handlers: { fn: Handler; subject?: string; sender?: string }[] = [];
  private queue: NetMessage[] = []; private current: NetMessage | null = null;
  private peers: string[] = []; private hostMode = false;
  private delivering = false;

  /** setNetMessageHandler(#handler, object[, subject, sender]): the handler for the messages with that subject (and
   *  sender), or the default handler without them; null removes it */
  setNetMessageHandler(fn: Handler | null, subject?: string, sender?: string) {
    this.handlers = this.handlers.filter(h => h.subject !== subject || h.sender !== sender);
    if (fn) this.handlers.push({ fn, subject, sender });
    return 0;
  }
  /** setNetBufferLimits(tcp, udp, max messages): the relay has its own limits */
  setNetBufferLimits(_tcp: number, _udp: number, _max: number) { return 0; }

  private socket() {
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return this.open!;
    const ws = this.ws = new WebSocket(Multiuser.wsURL());
    this.open = new Promise<boolean>(res => {
      ws.onopen = () => res(true);
      ws.onerror = () => res(false);
    });
    ws.onmessage = e => {
      let o: { t: string; m?: NetMessage; errorCode?: number }; try { o = JSON.parse(String(e.data)); } catch { return; }
      if (o.t === 'msg' || o.t === 'logon') { const m = o.m!; m.content = decodeValue(m.content); this.receive(m, o.t === 'logon'); }
      else if (o.t === 'waitResult' && o.errorCode) {
        console.log('Multiuser: waitForNetConnection failed: ' + this.getNetErrorString(o.errorCode));
        this.hostMode = false;
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      // the network is gone: a client loses its server, a host its clients
      if (this.hostMode) for (const id of this.peers.splice(0)) this.receive(sys('ConnectionProblem', id, [this.hostID]));
      else if (this.connected) this.receive(sys('ConnectionProblem', this.serverID, ['']));
      this.connected = false; this.hostMode = false;
    };
    return this.open;
  }
  private send(o: object) {
    void this.socket().then(ok => { if (ok && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(o)); });
  }
  private connected = false; private serverID = ''; private hostID = '';

  /** connectToNetServer([#logonInfo: [#userID, #password, #movieID], #remoteAddress, #remoteTCPPort, ...]): the
   *  result comes as the System message "ConnectToNetServer" */
  connectToNetServer(o: { logonInfo: { userID: string; password: string; movieID: string }; remoteAddress: string; remoteTCPPort: number | string }) {
    this.hostMode = false; this.connected = false;
    void this.socket().then(ok => {
      if (!ok) { this.receive(sys('ConnectToNetServer', '', [o.logonInfo.userID], -1)); return; }
      this.ws!.send(JSON.stringify({ t: 'connect', logonInfo: o.logonInfo, address: o.remoteAddress, port: Number(o.remoteTCPPort) }));
    });
    return 0;
  }
  /** waitForNetConnection([#userID, #maxConnections, #localTCPPort, ...]): the logons come as "WaitForNetConnection"
   *  messages from "System"; their handler's return value accepts (true) or refuses them */
  waitForNetConnection(o: { userID: string; maxConnections: number; localTCPPort: number | string }) {
    this.hostMode = true; this.hostID = o.userID; this.peers = [];
    this.send({ t: 'wait', userID: o.userID, maxConnections: o.maxConnections, port: Number(o.localTCPPort) });
    return 0;
  }
  /** sendNetMessage([#recipients, #subject, #content, #udp]) */
  sendNetMessage(o: { recipients: string | string[]; subject: string; content: unknown; udp?: unknown }) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return -1;
    this.ws.send(JSON.stringify({ t: 'send', recipients: o.recipients, subject: o.subject, content: encodeValue(o.content) }));
    return 0;
  }
  /** getNetMessage: the message being handled (or the next one waiting) */
  getNetMessage(): NetMessage { return this.current ?? this.queue.shift() ?? sys('', '', [], 0); }
  /** breakConnection(userID): a client its own connection, the host a client's */
  breakConnection(id: string) {
    if (this.hostMode) { this.peers = this.peers.filter(p => p !== id); this.send({ t: 'break', userID: id }); }
    else { this.connected = false; this.send({ t: 'break', userID: id }); }
    return 0;
  }
  /** getPeerConnectionList: the clients connected to this host */
  getPeerConnectionList() { return [...this.peers]; }
  getNumberWaitingNetMessages() { return this.queue.length; }
  /** checkNetMessages(n): hand on up to n waiting messages */
  checkNetMessages(n = 1) { for (let i = 0; i < n && this.queue.length; i++) this.deliver(this.queue.shift()!); return 0; }
  getNetErrorString(code: number) { return ERR_TEXT[code] ?? 'Unknown error ' + code + '.'; }
  /** getNetAddressCookie(0): the local IP; a browser has none to give, so it stays at C_Network's default */
  getNetAddressCookie(_encrypted = 0) { return '192.168.1.1'; }
  /** C_Network.pMU = 0 / a new instance: the connection goes */
  destroy() { const ws = this.ws; this.ws = null; this.hostMode = false; this.connected = false; this.peers = []; ws?.close(); }

  private receive(m: NetMessage, logon = false) {
    if (m.senderID === 'System' && m.subject === 'ConnectToNetServer' && m.errorCode === 0) { this.connected = true; this.serverID = String(m.content); }
    if (logon) { this.queue.push(m); this.deliverLogon(); return; }
    this.queue.push(m);
    if (!this.delivering) { this.delivering = true; queueMicrotask(() => { this.delivering = false; while (this.queue.length) this.deliver(this.queue.shift()!); }); }
  }
  /** a logon: the "WaitForNetConnection" handler decides, the relay hears the answer */
  private deliverLogon() {
    const m = this.queue.pop()!, h = this.handlers.find(x => x.subject === 'WaitForNetConnection');
    this.current = m;
    let ok = false; try { ok = !!h?.fn(); } finally { this.current = null; }
    if (ok) this.peers.push(m.senderID);
    this.send({ t: 'accept', userID: m.senderID, ok });
  }
  private deliver(m: NetMessage) {
    if (this.hostMode && m.senderID === 'System' && m.subject === 'ConnectionProblem') this.peers = this.peers.filter(p => p !== m.content);
    const h = this.handlers.find(x => x.subject === m.subject && (x.sender === undefined || x.sender === m.senderID))
      ?? this.handlers.find(x => x.subject === undefined);
    if (!h) return;
    this.current = m;
    try { h.fn(); } finally { this.current = null; }
  }
}
const sys = (subject: string, content: unknown, recipients: string[], errorCode = 0): NetMessage =>
  ({ errorCode, recipients, senderID: 'System', subject, content, timeStamp: Date.now() });
