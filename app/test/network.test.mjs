// C_Network host + client over the relay with stand-in game parts: logon, session (SIC), SYN to the net players,
// talk, wrong password (PVF), kick, host stop.
import { spawn } from 'node:child_process';
import { Vector3 } from 'three';
import { Multiuser } from '../src/multiuser.ts';
import { Network, SS, ET } from '../src/network.ts';
const PORT = 5298;
const srv = spawn(process.execPath, ['server/mu-server.mjs'], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise(r => srv.stdout.once('data', r));
Multiuser.url = `ws://127.0.0.1:${PORT}/mu`;
const wait = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const ok = (c, t) => { if (!c) { fails++; console.log('FAIL', t); } };
const origLog = console.log; console.log = (...a) => { if (!String(a[0]).startsWith('pl') && !String(a[0]).startsWith('gl')) origLog(...a); };

function game(name, nBots) {
  const g = {
    log: [], msgs: [], returned: 0, connected: 0, activated: 0,
    now: () => Date.now(),
    player: { displayName: name, actorClass: 1, actorSkin: 1, gameState: 'LIVE', position: new Vector3(1, 2, 3), rotation: new Vector3(0, 90, 0), inventory: [1, 2] },
    weapon: { firePos: new Vector3(), fireDirN: new Vector3(0, 0, -1) },
    _bots: Array.from({ length: nBots }, (_, i) => ({ gameState: 'LIVE', displayName: 'Bot Player 0' + (i + 1), actorClass: 2, actorSkin: 1, netID: '',
      position: new Vector3(i, 0, 0), rotation: 0, modRotation: 0, modTurnLocked: true, firePos: new Vector3(), fireDirN: new Vector3(), inventory: [], setSkill() {} })),
    bots() { return this._bots; },
    _nps: [], netPlayerIDs: [''],
    netPlayers() { return this._nps; },
    game: { spectator: false, gameType: 1, fragLimit: 10, timeLimit: 15, botSkill: 3, setEnumProperty() {}, getRandomWeapon: () => 2, startMatchNewNetPlayer() {},
      checkNetPlayerAlloc(n) { while (g._nps.length < n) { const i = g._nps.length; g.netPlayerIDs.push(''); g._nps.push({ get netID() { return g.netPlayerIDs[i + 1]; }, gameState: 'INACTIVE', spectator: false, syncs: 0,
        netCmd(c, a) { g.log.push([c, a]); if (c === 'SETSYNC') this.syncs++; }, setSkin() {}, deactivate() { this.gameState = 'INACTIVE'; } }); } } },
    server: { plPlayerStats: [], deactivateEntityType() { for (const b of g._bots) b.gameState = 'INACTIVE'; }, updateMissileSys() {}, initPlayerStats() { g.server.plPlayerStats = Array.from({ length: 10 }, () => ({ frags: 0, deaths: 0, wins: 0 })); },
      updateScoreBoard() {}, buildEntityLists() {}, attachTags() {}, exec(c) {
        if (c !== 'ACTIVATENEW') return; g.activated++;
        for (const id of g.net.plEntityToActivateID) { // C_Server.Exec(#ACTIVATENEW): Activate(id) of the entity
          const s = g.net.plSession_Info.get(id);
          if (s[SS.ETYPE] === ET.BOT) Object.assign(g._bots[s[SS.EINDEX] - 1], { netID: id, gameState: 'LIVE' });
          else if (s[SS.ETYPE] === ET.NETPLAYER) g._nps[s[SS.EINDEX] - 1].gameState = 'LIVE';
        }
      } },
    getPlayerStart: () => 5,
    items: { netPickup() {}, placeAuxItem() {} }, world: { entity: 'world', activateCmd() {}, startMover() {} },
    playerEntity: 'player', botEntity: i => 'bot' + i, netPlayerEntity: i => 'np' + i,
    print: t => g.msgs.push(t), netStat() {},
    returnToStart() { g.returned++; }, clientConnectSuccess() { g.connected++; },
    lobby: { setLocalHostList() {}, startSession() {}, step() {} },
  };
  return g;
}
const gh = game('Host', 2), gc = game('Client', 0), gc2 = game('Bad', 0);
const host = new Network(gh, { ServerIP: '192.168.1.100', ServerPort: '1626' }), cl = new Network(gc, {}), cl2 = new Network(gc2, {});
gh.net = host; gc.net = cl; gc2.net = cl2;
host.set('mode', 'Server'); host.set('HOSTPASSWORD', 'pw'); host.set('HOSTMAXPLAYER', 8);
cl.set('mode', 'Client'); cl.set('SERVERIP', '127.0.0.1'); cl.set('PORT', '1626'); cl.set('password', 'pw');
cl2.set('mode', 'Client'); cl2.set('SERVERIP', '127.0.0.1'); cl2.set('PORT', '1626'); cl2.set('password', 'nope');
host.startGame(); host.step(0);
ok(host.plSession_Info.size === 3 && [...host.plSession_Info.keys()][1].startsWith('B'), 'host session: self + 2 bots');
await wait(100);
cl.startGame(); await wait(300);
ok(cl.pStatus === 'Active' && gc.connected === 1, 'client connected');
ok(host.plSession_Info.size === 4 && cl.plSession_Info.size === 4, 'both see 4 session entries');
ok([...cl.plSession_Info.values()].filter(s => s[SS.ETYPE] === ET.NETPLAYER).length === 3, 'client: host + bots are net players');
ok(gh.msgs.some(t => t.startsWith('"Client" has connected')), 'host message: ' + gh.msgs.at(-1));
ok(gc.msgs.some(t => t.startsWith('Connection successful, server "Host [H]"')), 'client message: ' + gc.msgs.join('|'));
ok(JSON.stringify(cl.plRecipientAllXSelf) === JSON.stringify(['S000']), 'client recipients ' + cl.plRecipientAllXSelf);
for (let i = 0; i < 10; i++) { host.step(0.05); cl.step(0.05); await wait(20); }
await wait(100);
ok(gc._nps.some(p => p.syncs > 0) && gh._nps[0].syncs > 0, 'SYN both ways');
const botNP = gc._nps.find(p => p.netID.startsWith('B'));
ok(botNP && botNP.syncs > 0, 'client gets bot SYN ' + JSON.stringify(gc._nps.map(p => [p.netID, p.syncs])) + JSON.stringify(gh._bots.map(b => b.netID)) + JSON.stringify([...cl.plSession_Info].map(([k, s]) => [k, s[2], s[3]])));
cl.cmd('BROADCAST_TALK', 'hello'); await wait(100);
ok(gh.msgs.includes('Client: hello'), 'talk');
cl2.startGame(); await wait(300);
ok(gc2.msgs.some(t => t.includes('Invalid password')) && gc2.returned === 1, 'wrong password -> PVF');
ok(host.plSession_Info.size === 4, 'bad client not in session');
host.kickPlayer(4); await wait(200);
ok(gc.returned === 1 && cl.pStatus === 'idle', 'kicked client back to start');
ok(host.plSession_Info.size === 3 && gh.msgs.some(t => t.startsWith('"Client" has disconnected')), 'host drops kicked client');
cl.startGame(); await wait(300);
ok(cl.pStatus === 'Active', 'reconnect');
host.endGame(); await wait(200);
ok(gc.returned === 2, 'host stop -> client back to start');
host.terminate(); cl.terminate(); cl2.terminate(); srv.kill();
console.log = origLog;
console.log(fails ? fails + ' FAILED' : 'ALL OK');
