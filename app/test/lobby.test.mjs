// C_NetLobby over the relay's lobby: a host publishes itself (HLI -> LUC), the settings page asks for the list
// (DLI -> LGD) and C_GlobalHostList shows it; LAN hosts only for the same Internet IP.
import { spawn } from 'node:child_process';
import { Multiuser } from '../src/multiuser.ts';
import { NetLobby, GlobalHostList, glGlobalHostData } from '../src/lobby.ts';
const PORT = 5297;
const srv = spawn(process.execPath, ['server/mu-server.mjs'], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
const lines = []; srv.stdout.on('data', d => lines.push(...String(d).split('\n').filter(Boolean)));
await new Promise(r => srv.stdout.once('data', r));
Multiuser.url = `ws://127.0.0.1:${PORT}/mu`;
const wait = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const ok = (c, t) => { if (!c) { fails++; console.log('FAIL', t); } };

const net = (type, name) => ({ pHostType: type, pHostName: name, pInternetIP: '127.0.0.1', pLocalIP: '192.168.1.1', pPort: 1626, pbUseUDP: 0, pHostMaxPlayer: 8, pHostPassword: type === 2 ? 'pw' : '' });
const game = { gameType: 1, fragLimit: 10, timeLimit: 15, playerCnt: () => 4, botCount: 3, botSkill: 5 };
const run = async (lobbies, ms) => { for (let t = 0; t < ms; t += 50) { for (const l of lobbies) l.step(0.05); await wait(50); } };

// two hosts publish (one Internet, one LAN)
const h1 = new NetLobby(net(1, 'Zeta Server'), game, '169.53.53.67', '10888');
const h2 = new NetLobby(net(2, 'alpha lan'), game, '169.53.53.67', '10888');
for (const h of [h1, h2]) { h.setLocalHostList(); h.startSession('HOST'); }
await run([h1, h2], 800);
ok(h1.pStatus === 'Active' && h2.pStatus === 'Active', 'hosts back to #Active after LUC: ' + h1.pStatus + ' ' + h2.pStatus);
ok(lines.some(l => l.startsWith('Online: "Zeta Server"')), 'lobby echoes Online');

// the settings page: Internet list
const stage = { text: '', status: '', colors: [], target: null, mv: 0,
  sprText: { locV: 270, spriteNum: 97 }, sprHilite: { locV: -1000, blend: 10, spriteNum: 98 }, mouseV() { return this.mv; },
  setList(t, c) { this.text = t; this.colors = c; }, setStatus(t) { this.status = t; }, setTarget(...a) { this.target = a; } };
const d = new NetLobby(net(1, ''), game, '169.53.53.67', '10888');
const list = new GlobalHostList(stage, d); d.onDataReceived = () => list.updateReceived();
ok(stage.status === ' Global Servers (0) - page 1 / 1', 'empty status: ' + JSON.stringify(stage.status));
list.refresh(); await run([d], 600);
ok(d.pStatus === 'idle', 'data request done');
// (h2 is a LAN host: the Internet list does not have it; both hosts share 127.0.0.1, the lobby files them by IP: the last one wins)
ok(glGlobalHostData.length <= 1, 'internet list: ' + JSON.stringify(glGlobalHostData));
// a LAN client of the same Internet IP sees the LAN host
const d2 = new NetLobby(net(2, ''), game, '169.53.53.67', '10888');
const list2 = new GlobalHostList(stage, d2); d2.onDataReceived = () => list2.updateReceived();
// publish the LAN host again (the lobby keeps one entry per IP)
h2.startSession('HOST'); await run([h2], 800);
list2.refresh(); await run([d2], 600);
ok(glGlobalHostData.length === 1 && glGlobalHostData[0][1] === 'alpha lan', 'LAN list: ' + JSON.stringify(glGlobalHostData));
ok(stage.status === ' Global Servers (1) - page 1 / 1', 'status: ' + JSON.stringify(stage.status));
ok(stage.text.split('\n')[1].startsWith('alpha lan                  default            DM    10    15    4(8)    3(5)   Y'), 'line: ' + JSON.stringify(stage.text.split('\n')[1]));
// hover the first line and click it: the target fields
stage.mv = 270 + 12 + 3; list2.step(98); ok(stage.sprHilite.locV === 282, 'hilite at line 1: ' + stage.sprHilite.locV);
list2.mouseDown(98); ok(stage.sprHilite.blend === 40, 'blend 40');
list2.mouseUp(98); ok(JSON.stringify(stage.target) === JSON.stringify(['192.168.1.1', null, '1626', false, 'alpha lan']), 'target: ' + JSON.stringify(stage.target));

srv.kill();
console.log(fails ? fails + ' FAILED' : 'ALL OK');
process.exit(fails ? 1 : 0);
