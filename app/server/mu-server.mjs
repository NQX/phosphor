// Phosphor multiuser relay: stands in for the Shockwave Multiuser Server in the peer-to-peer mode the original uses
// (C_Network: the host calls waitForNetConnection, the clients connectToNetServer to its IP and port, then everybody
// sendNetMessage's to user IDs). Browsers cannot accept connections, so the host's browser registers here under its
// address and port, and this server passes the logons and messages on. The host still decides every logon
// (WaitForNetConnection_Callback: movie ID, password, max players, bans) and runs the match; this server only relays.
//
// Addresses: a host is found under the public IP this server sees for it (what the original's WAN IP scripts returned)
// and the port it waits on. A client that asks for a private address (192.168.x.x, 10.x, 172.16-31.x, 127.x) reaches a
// host behind the same public IP: that is a LAN game.
//
// Also serves the WAN IP scripts of [Network] ScriptPath: /script/sv_remote_addr_text.asp ("REMOTE_ADDR:<ip>") and
// /script/sv_remote_addr.asp ("<ip>").
//
// The lobby: C_NetLobby in #LOBBY mode ran on the Rasterwerks server at [Network] LobbyIP / LobbyPort of base.ini
// (169.53.53.67 : 10888), long gone. This server answers that address itself (LOBBY_IP / LOBBY_PORT) with the lobby's
// logic: hosts publish themselves (HLI, answer LUC), the settings page asks for the list (DLI, answer LGD), entries
// not renewed for 25 s go. One change: a host's entry is filed under the public IP this server sees for it (the
// original took the host's own word for its HD_IP), so nobody can replace another host's entry.
//
// Run:  node server/mu-server.mjs   (PORT, default 5200; HOST; TRUST_PROXY=1 behind a reverse proxy that sets X-Forwarded-For)
import http from 'node:http';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT ?? 5200);
const HOST = process.env.HOST; // e.g. 127.0.0.1 behind a reverse proxy (default: all interfaces)
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
// limits (setNetBufferLimits(16 KB, 16 KB, 100) in the original)
const MAX_MSG_BYTES = 16 * 1024;
const MAX_MSG_PER_SEC = 400;          // a host with 7 bots sends ~60 SYN/s plus events
const MAX_SOCKETS_PER_IP = 32;
const MAX_HOSTS_PER_IP = 4;
const MAX_CONNECTIONS = 16;           // cap for waitForNetConnection #maxConnections (the original asks for 7)
const LOGON_TIMEOUT_MS = 10000;

/** error codes for the System messages (the client's getNetErrorString knows them) */
const ERR = { OK: 0, NO_HOST: 1, REFUSED: 2, USER_IN_USE: 3, ADDRESS_IN_USE: 4, TIMEOUT: 5, BAD_REQUEST: 6, LIMIT: 7 };

const isPrivate = ip => /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|localhost$)/i.test(ip);
const remoteIP = req => {
  let ip = (TRUST_PROXY && String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim()) || req.socket.remoteAddress || '0.0.0.0';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
};

// ------------------------------------------------------------------------------------------------ HTTP
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const ip = remoteIP(req);
  const send = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(text); };
  switch (url.pathname) {
    case '/script/sv_remote_addr_text.asp': return send(200, 'REMOTE_ADDR:' + ip);
    case '/script/sv_remote_addr.asp': return send(200, ip);
    default: return send(404, 'not found');
  }
});

// ------------------------------------------------------------------------------------------------ rooms
/** host key "ip|port" -> room */
const rooms = new Map();
const socketsPerIP = new Map();
const hostsPerIP = new Map();
const inc = (m, k, d) => { const v = (m.get(k) ?? 0) + d; if (v <= 0) m.delete(k); else m.set(k, v); return v; };

class Room {
  constructor(host, key, userID, maxConnections) {
    this.host = host; this.key = key; this.hostID = userID; this.maxConnections = maxConnections;
    /** userID -> socket of the clients that are in */
    this.clients = new Map();
    /** userID -> { socket, timer } of logons the host has not answered */
    this.pending = new Map();
  }
  member(id) { return id === this.hostID ? this.host : this.clients.get(id); }
}

const wss = new WebSocketServer({ server, path: '/mu', maxPayload: MAX_MSG_BYTES });

const out = (ws, o) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); };
/** a message as getNetMessage returns it */
const msg = (senderID, subject, content, recipients, errorCode = 0) => ({ t: 'msg', m: { errorCode, recipients, senderID, subject, content, timeStamp: Date.now() } });

/** the public IP of each socket (the lobby files hosts under it) */
const socketIP = new WeakMap();

wss.on('connection', (ws, req) => {
  const ip = remoteIP(req);
  socketIP.set(ws, ip);
  if (inc(socketsPerIP, ip, 1) > MAX_SOCKETS_PER_IP) { inc(socketsPerIP, ip, -1); ws.close(1008, 'too many connections'); return; }
  /** this socket: as host (room) or as client (room + userID) */
  const me = { ip, room: null, userID: '', isHost: false, tokens: MAX_MSG_PER_SEC, last: Date.now() };

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    // token bucket
    const now = Date.now(); me.tokens = Math.min(MAX_MSG_PER_SEC, me.tokens + (now - me.last) * MAX_MSG_PER_SEC / 1000); me.last = now;
    if (me.tokens < 1) return; // dropped, as a full buffer would
    me.tokens--;
    let o; try { o = JSON.parse(String(data)); } catch { return; }
    if (!o || typeof o !== 'object') return;
    switch (o.t) {
      case 'wait': return onWait(ws, me, o);
      case 'connect': return onConnect(ws, me, o);
      case 'accept': return onAccept(me, o);
      case 'send': return onSend(me, o);
      case 'break': return onBreak(ws, me, o);
    }
  });
  ws.on('close', () => { inc(socketsPerIP, ip, -1); leave(me); });
  ws.on('error', () => {});
});

/** waitForNetConnection([#userID, #maxConnections, #localTCPPort]) */
function onWait(ws, me, o) {
  leave(me);
  const port = Number(o.port), userID = String(o.userID ?? '');
  if (!userID || !Number.isInteger(port) || port < 1 || port > 65535) return out(ws, { t: 'waitResult', errorCode: ERR.BAD_REQUEST });
  const key = me.ip + '|' + port;
  if (rooms.has(key)) return out(ws, { t: 'waitResult', errorCode: ERR.ADDRESS_IN_USE });
  if (inc(hostsPerIP, me.ip, 1) > MAX_HOSTS_PER_IP) { inc(hostsPerIP, me.ip, -1); return out(ws, { t: 'waitResult', errorCode: ERR.LIMIT }); }
  const room = new Room(ws, key, userID, Math.max(1, Math.min(MAX_CONNECTIONS, Number(o.maxConnections) || 7)));
  rooms.set(key, room);
  Object.assign(me, { room, userID, isHost: true });
  out(ws, { t: 'waitResult', errorCode: ERR.OK });
}

/** the host for a remote address and port: the public IP as is, a private one means "behind my own public IP" */
function findRoom(clientIP, address, port) {
  const a = String(address ?? '').trim();
  return rooms.get((isPrivate(a) ? clientIP : a) + '|' + port);
}

/** connectToNetServer([#logonInfo: [#userID, #password, #movieID], #remoteAddress, #remoteTCPPort]) */
function onConnect(ws, me, o) {
  leave(me);
  const logon = o.logonInfo && typeof o.logonInfo === 'object' ? o.logonInfo : null, userID = String(logon?.userID ?? '');
  const fail = code => out(ws, msg('System', 'ConnectToNetServer', '', [userID], code));
  if (!userID) return fail(ERR.BAD_REQUEST);
  const room = findRoom(me.ip, o.address, Number(o.port));
  if (!room) return fail(ERR.NO_HOST);
  if (room.member(userID) || room.pending.has(userID)) return fail(ERR.USER_IN_USE);
  if (room.clients.size + room.pending.size >= room.maxConnections) return fail(ERR.REFUSED);
  Object.assign(me, { room, userID, isHost: false });
  const timer = setTimeout(() => { if (room.pending.get(userID)?.socket === ws) { room.pending.delete(userID); me.room = null; fail(ERR.TIMEOUT); } }, LOGON_TIMEOUT_MS);
  room.pending.set(userID, { socket: ws, timer });
  // the host's "WaitForNetConnection" handler sees the logon info as content
  out(room.host, { t: 'logon', m: { errorCode: 0, recipients: [room.hostID], senderID: userID, subject: 'WaitForNetConnection', content: { userID, password: String(logon.password ?? ''), movieID: String(logon.movieID ?? '') }, timeStamp: Date.now() } });
}

/** the host's answer to a logon (the return value of its WaitForNetConnection handler) */
function onAccept(me, o) {
  const room = me.room; if (!room || !me.isHost) return;
  const p = room.pending.get(String(o.userID)); if (!p) return;
  clearTimeout(p.timer); room.pending.delete(String(o.userID));
  const id = String(o.userID);
  if (!o.ok) { out(p.socket, msg('System', 'ConnectToNetServer', '', [id], ERR.REFUSED)); return; }
  room.clients.set(id, p.socket);
  out(p.socket, msg('System', 'ConnectToNetServer', room.hostID, [id], ERR.OK));
}

/** sendNetMessage([#recipients, #subject, #content]): to user IDs of the room ("System" and unknown IDs are ignored) */
function onSend(me, o) {
  const room = me.room; if (!room) return;
  if (!me.isHost && !room.clients.has(me.userID)) return;
  const list = (Array.isArray(o.recipients) ? o.recipients : [o.recipients]).map(String);
  const m = msg(me.userID, String(o.subject ?? ''), o.content ?? null, list);
  const json = JSON.stringify(m);
  for (const id of new Set(list)) { const s = room.member(id); if (s && s.readyState === s.OPEN) s.send(json); }
}

/** breakConnection(userID): a client its own connection; the host a client's (kick) */
function onBreak(ws, me, o) {
  const room = me.room; if (!room) return;
  const id = String(o.userID ?? '');
  if (me.isHost && id !== room.hostID) {
    const s = room.clients.get(id); if (!s) return;
    room.clients.delete(id);
    out(s, msg('System', 'ConnectionProblem', room.hostID, [''])); // the client loses its server
    out(room.host, msg('System', 'ConnectionProblem', id, [room.hostID]));
    return;
  }
  leave(me);
}

/** a socket leaves its room: a client's host hears ConnectionProblem; a host's clients all lose the server */
function leave(me) {
  const room = me.room; if (!room) return;
  me.room = null;
  if (me.isHost) {
    rooms.delete(room.key); inc(hostsPerIP, me.ip, -1);
    for (const s of room.clients.values()) out(s, msg('System', 'ConnectionProblem', room.hostID, ['']));
    for (const p of room.pending.values()) { clearTimeout(p.timer); out(p.socket, msg('System', 'ConnectToNetServer', '', [''], ERR.NO_HOST)); }
    return;
  }
  const p = room.pending.get(me.userID); if (p) { clearTimeout(p.timer); room.pending.delete(me.userID); return; }
  if (room.clients.delete(me.userID)) out(room.host, msg('System', 'ConnectionProblem', me.userID, [room.hostID]));
}

// ------------------------------------------------------------------------------------------------ lobby (C_NetLobby #LOBBY)
const LOBBY_IP = process.env.LOBBY_IP ?? '169.53.53.67', LOBBY_PORT = Number(process.env.LOBBY_PORT ?? 10888);
const HD = { TYPE: 0, NAME: 1, IP: 2, LOCALIP: 3, PORTINFO: 4, MAP: 5, GAMETYPE: 6, FRAGLIMIT: 7, TIMELIMIT: 8, PLAYERINFO: 9, BOTINFO: 10, PASSWORD: 11, TIMEINFO: 12 };
const LOBBY_MAX_HOSTS = 500, PURGE_INTERVAL_MS = 15000, HOST_DATA_LIFESPAN_MS = (10 * 2 + 5) * 1000; // pHostDataLifespan = pUpdateLobbyInterval * 2 + 5
/** glGlobalHostData: HD_IP -> host data */
const glGlobalHostData = new Map();
const lobbyTime = () => new Date().toLocaleTimeString('en-US');
const lobbySocket = { OPEN: 1, readyState: 1, send(json) { const o = JSON.parse(json); queueMicrotask(() => lobbyReceive(o)); } };
const lobbyRoom = new Room(lobbySocket, LOBBY_IP + '|' + LOBBY_PORT, 'L0000', 16); // pMaxConnections
const lobbyMe = { room: lobbyRoom, userID: 'L0000', isHost: true };
rooms.set(lobbyRoom.key, lobbyRoom);
const lobbySend = (to, subject, content) => onSend(lobbyMe, { recipients: [to], subject, content });
/** a host entry as the lobby keeps it: 13 values of the right kinds, short strings */
function cleanHostData(c, ip) {
  if (!Array.isArray(c) || c.length < 13) return null;
  const str = (v, n) => String(v ?? '').slice(0, n), num = v => Number.isFinite(Number(v)) ? Number(v) : 0, pair = v => Array.isArray(v) ? [num(v[0]), num(v[1])] : [0, 0];
  return [num(c[HD.TYPE]) === 2 ? 2 : 1, str(c[HD.NAME], 25), ip, str(c[HD.LOCALIP], 64), pair(c[HD.PORTINFO]), str(c[HD.MAP], 32), num(c[HD.GAMETYPE]),
    num(c[HD.FRAGLIMIT]), num(c[HD.TIMELIMIT]), pair(c[HD.PLAYERINFO]), pair(c[HD.BOTINFO]), num(c[HD.PASSWORD]) ? 1 : 0, [0, 0]];
}
/** NetMessage_Exec of the lobby */
function lobbyReceive(o) {
  // WaitForNetConnection_Callback: every logon without an error is taken
  if (o.t === 'logon') return onAccept(lobbyMe, { userID: o.m.senderID, ok: o.m.errorCode === 0 });
  if (o.t !== 'msg') return;
  const m = o.m;
  if (m.senderID === 'System') return; // ConnectionProblem: #HOST_DISCONNECTED prints nothing
  switch (m.subject) {
    case 'HLI': { // UpdateGlobalHostList, #LOBBY_ECHOONLINE, answer LUC
      const ip = socketIP.get(lobbyRoom.clients.get(m.senderID)) ?? '0.0.0.0', h = cleanHostData(m.content, ip);
      if (!h) break;
      const old = glGlobalHostData.get(ip), now = Date.now();
      if (!old && glGlobalHostData.size >= LOBBY_MAX_HOSTS) break;
      h[HD.TIMEINFO] = [old ? old[HD.TIMEINFO][0] : now, now];
      if (!old) console.log(`Online: "${h[HD.NAME]}" : ${ip}, ${lobbyTime()}`);
      glGlobalHostData.set(ip, h);
      lobbySend(m.senderID, 'LUC', []);
      break;
    }
    case 'DLI': { // GetInternetHostList / GetLanHostList(aInternetIP), answer LGD
      const c = Array.isArray(m.content) ? m.content : [], all = [...glGlobalHostData.values()];
      if (c[0] === 1) lobbySend(m.senderID, 'LGD', all.filter(h => h[HD.TYPE] === 1));
      else if (c[0] === 2) lobbySend(m.senderID, 'LGD', all.filter(h => h[HD.TYPE] === 2 && h[HD.IP] === String(c[1])));
      break;
    }
  }
}
// PurgeGlobalHostList, #LOBBY_ECHOREMOVE
setInterval(() => {
  const now = Date.now();
  for (const [ip, h] of glGlobalHostData) if (now - h[HD.TIMEINFO][1] > HOST_DATA_LIFESPAN_MS) { console.log(`Remove: "${h[HD.NAME]}" : ${ip}, ${lobbyTime()}`); glGlobalHostData.delete(ip); }
}, PURGE_INTERVAL_MS).unref();

server.listen(PORT, HOST, () => console.log(`phosphor mu-server on :${PORT} (ws /mu, /script/sv_remote_addr*.asp)`));
