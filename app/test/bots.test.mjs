// Headless check of the bot port (C_Bot, C_BotAI, C_NavNet, M_AStar) on the real map: node test/bots.test.mjs [seconds]
// Three skill 5 bots and a standing target ("player") with real missiles; the actors are stubs.
import fs from 'node:fs';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { TriWorld } from '../src/physics.ts';
import { PADS, NO_COLLIDE, addExtras } from '../src/level.ts';
import { Mover, MOVERS } from '../src/world.ts';
import { NavNet, binSpaceDef } from '../src/navnet.ts';
import { Bot, ActorProxy } from '../src/bot.ts';
import { MISSILES, MissilePhysics, applyMissileHit, random } from '../src/combat.ts';

const A = new URL('../../assets/', import.meta.url);
const world = new TriWorld();
for (const f of ['1212_map_dm_cliffs_150_wrl.glb', '1214_map_dm_cliffs_153_mo.glb']) {
  const d = fs.readFileSync(new URL('glb/map_dm_acheron_bluffs/' + f, A)), n = d.readUInt32LE(12), g = JSON.parse(d.subarray(20, 20 + n)), b = d.subarray(28 + n);
  const acc = i => { const a = g.accessors[i], v = g.bufferViews[a.bufferView], k = a.type === 'VEC3' ? 3 : 1, s = { 5126: 4, 5125: 4, 5123: 2 }[a.componentType], o = (v.byteOffset ?? 0) + (a.byteOffset ?? 0), st = v.byteStride ?? k * s;
    const rd = { 5126: 'readFloatLE', 5125: 'readUInt32LE', 5123: 'readUInt16LE' }[a.componentType];
    return Array.from({ length: a.count }, (_, j) => Array.from({ length: k }, (_, c) => b[rd](o + j * st + c * s))); };
  const walk = (i, m) => {
    const nd = g.nodes[i], l = nd.matrix ? new Matrix4().fromArray(nd.matrix) : new Matrix4().compose(new Vector3(...(nd.translation ?? [0, 0, 0])), new Quaternion(...(nd.rotation ?? [0, 0, 0, 1])), new Vector3(...(nd.scale ?? [1, 1, 1])));
    const w = m.clone().multiply(l);
    if (nd.mesh !== undefined && !NO_COLLIDE.test(nd.name)) for (const p of g.meshes[nd.mesh].primitives) {
      const v = acc(p.attributes.POSITION).map(x => new Vector3(...x).applyMatrix4(w)); if (nd.name === '_BAR_sloped_ceilings') v.forEach(x => { x.y -= 16; });
      const ix = p.indices !== undefined ? acc(p.indices).map(x => x[0]) : v.map((_, j) => j);
      for (let t = 0; t + 2 < ix.length; t += 3) world.add(nd.name, v[ix[t]], v[ix[t + 1]], v[ix[t + 2]]);
    }
    for (const c of nd.children ?? []) walk(c, w);
  };
  for (const r of g.scenes[0].nodes) walk(r, new Matrix4());
}
addExtras(world);
const ini = t => { const o = {}; let sec = ''; for (const l of t.split(/\r?\n/)) { const m = l.match(/^\[(.*)\]/); if (m) { sec = m[1]; o[sec] = {}; } else { const kv = l.match(/^([^;=]+?)\s*=\s*(.*)$/); if (kv && sec) o[sec][kv[1]] = kv[2].trim(); } } return o; };
const mapDef = ini(fs.readFileSync(new URL('text/map_dm_acheron_bluffs/MAP.dm_acheron_bluffs.txt', A), 'utf8'));
const nav = new NavNet(fs.readFileSync(new URL('text/map_dm_acheron_bluffs/NAV.dm_acheron_bluffs.txt', A), 'utf8'), binSpaceDef(mapDef.NAV));
nav.initSpecialNodes(world, PADS.map(p => p.model));
let bad = 0; const check = (ok, msg) => { if (!ok) { bad++; console.log('  FAIL', msg); } };
console.log('nav nodes', nav.nodes.length - 1, 'player starts', nav.plPlayerStartNode.length, 'jump pad nodes', nav.jumpPad2NavNode);
check(nav.plPlayerStartNode.length === 11, 'player start count');
check(nav.jumpPad2NavNode.filter(Boolean).length === 3, 'every jump pad has a jump spot');
// A* between all player starts
let noPath = 0, maxLen = 0;
for (const a of nav.plPlayerStartNode) for (const b of nav.plPlayerStartNode) { const p = nav.findPath(a, b); if (!p.length) noPath++; maxLen = Math.max(maxLen, p.length); if (p.length) check(p[0] === a && p[p.length - 1] === b, `path ${a}->${b} ends`); }
console.log('paths between starts: missing', noPath, 'longest', maxLen);

const SECONDS = Number(process.argv[2]) || 180, DT = 1 / 60;
let now = 0;
const movers = MOVERS.map(d => new Mover(d)), liftRest = new Vector3(-490, -539.85, -1800), m4 = new Matrix4();
const stats = new Map(), print = [];
const missiles = [];
const inv = { HEALTH: [], AMMO: [], WEAPON: [] }, SUB = { HEALTH: 1, ARMOR: 2, PULSERIFLE: 2, MACHINEGUN: 3, ROCKETLAUNCHER: 4, SNIPERRIFLE: 5 };
nav.nodes.forEach((n, i) => { if (i && n.type === 'INVENTORYSPOT') inv[n.subType].push([i, { state: 'READY', sub: SUB[n.subSubType] }]); });
const game = {
  world, nav, pads: PADS, movers, now: () => now, fps: 60, entities: [], itemNodes: inv, fatalFallHeight: 10000,
  getPlayerStart: () => nav.getPlayerStart(game.entities),
  launch(type, pos, dirN, owner) {
    const d = MISSILES[type], ph = new MissilePhysics(world, d.speed, d.radius, d.collisionFreq);
    ph.launch(pos, dirN, owner); missiles.push({ type, d, ph, owner }); stats.get(owner).shots++;
  },
  placeAux() {}, print: s => print.push(s), killVerb: () => 'kills',
  frag(src, dst) { for (const [e, s] of stats) { if (e.netID === src && src !== dst) s.frags++; if (e.netID === dst) s.deaths++; } },
};
const stub = () => ({ playMotion() {}, spawn() {}, setBlend() {}, switchWeapon() {}, fireWeaponBotPrep() { return this.bot.position.clone().add(new Vector3(0, 10, 0)).add(new Vector3(-Math.sin(this.bot.modelYaw * Math.PI / 180), 0, -Math.cos(this.bot.modelYaw * Math.PI / 180)).multiplyScalar(20)); },
  flareOff() {}, fireStart() {}, fireStop() {}, playSound() {}, stepBot() {}, setNode() {}, deactivate() {} });
// the standing target: the local player's proxies at a player start
const tgtNode = nav.plPlayerStartNode[0], target = {
  playerType: 'local', index: 1, netID: 'P001', proxyName: 'PAX_01', displayName: 'Default Player', collisionRadius: 21, fatalHitFlag: false,
  position: nav.nodes[tgtNode].position.clone(), gameState: 'LIVE', groundModel: '', groundPosition: new Vector3(), groundNormal: new Vector3(0, 1, 0),
  health: 100, deadTimer: 0, proxy: new ActorProxy(world, 'PAX_01'),
  hit(w, dmg, proxy, push, src) { if (this.gameState !== 'LIVE') return; this.health -= dmg; stats.get(this).hits++; if (this.health <= 0) { this.gameState = 'DEAD'; this.deadTimer = 0; this.proxy.set(false); game.frag(src.netID, this.netID); src.enemyKilled?.(this); } },
  enemyKilled() {}, cullProxy() { this.proxy.set(false); }, unCullProxy() { if (this.gameState === 'LIVE') this.proxy.set(true); },
};
target.proxy.place(target.position, 0); target.proxy.set(true);
game.entities.push(target); stats.set(target, { frags: 0, deaths: 0, shots: 0, hits: 0 });
const bots = [1, 2, 3].map(i => { const a = stub(), b = new Bot(game, i, i, a); a.bot = b; b.ai.setSkill(5); return b; });
for (const b of bots) { game.entities.push(b); stats.set(b, { frags: 0, deaths: 0, shots: 0, hits: 0, finds: 0, nohit: 0, nodes: new Set(), dist: 0, jumps: 0, pads: 0, lift: 0, maxY: -1e9 }); }
const origHit = Bot.prototype.hit;
for (const b of bots) {
  const s = stats.get(b), ai = b.ai, c = ai.cmd.bind(ai), bc = b.cmd.bind(b), sn = b.stampNode.bind(b);
  ai.cmd = (x, ...r) => { if (x === 'FINDNEARESTNAVNODE' && r[0] === 'self') s.finds++; return c(x, ...r); };
  b.cmd = (x, ...r) => { if (x === 'jump') s.jumps++; if (x === 'JumpPadLaunch') s.pads++; if (x === 'ENTERMOVER') s.lift++; return bc(x, ...r); };
  b.stampNode = i => { s.nodes.add(i); return sn(i); };
  b.hit = function (...a) { if (this.gameState === 'LIVE') s.hits++; return origHit.apply(this, a); };
}
for (const b of bots) b.ai.buildEnemyEntityList();
for (const b of bots) b.spawn();
const log = console.log; let nohit = 0; console.log = (...a) => { if (String(a[0]).includes('#NOHIT')) nohit++; else if (!String(a[0]).includes('path node mismatch')) log(...a); };
const t0 = performance.now();
for (let f = 0; f < SECONDS * 60; f++) {
  now += DT * 1000;
  for (const m of movers) { m.step(DT); world.setTransform(m.def.name, m4.makeTranslation(m.offset(liftRest))); }
  nav.releasePlayerStart(); // cGame.Step: the release daemon (pDaemonInterval_ReleasePlayerStart is never set)
  for (const b of bots) { const p = b.position.clone(); b.step(DT); const s = stats.get(b); if (b.gameState === 'LIVE') s.dist += Math.hypot(b.position.x - p.x, b.position.z - p.z); s.maxY = Math.max(s.maxY, b.position.y);
    check([b.position.x, b.position.y, b.position.z].every(Number.isFinite), `bot ${b.index} position not finite`); }
  for (let i = missiles.length - 1; i >= 0; i--) {
    const m = missiles[i], ret = m.ph.step(DT);
    if (ret) { applyMissileHit(m.type, m.d, ret, m.ph.position, m.owner, game.entities); missiles.splice(i, 1); }
    else if (m.ph.travelDistance > m.d.range) missiles.splice(i, 1);
  }
  if (target.gameState === 'DEAD' && (target.deadTimer += DT) > 5) { target.gameState = 'LIVE'; target.health = 100; target.proxy.set(true); }
  if (f % (60 * 30) === 0) log(`t=${f / 60}s`, bots.map(b => `${b.index}:${b.gameState} ${b.position.toArray().map(Math.round)} node ${b.curNavNode} ${b.ai.attackState} w${b.weaponCurIdx}/${b.ammo[b.weaponCurIdx]}`).join(' | '));
}
console.log = log;
const ms = performance.now() - t0;
console.log(`${SECONDS} s simulated in ${(ms / 1000).toFixed(1)} s (${(ms / SECONDS / 60).toFixed(2)} ms per frame for 3 bots), NOHIT messages ${nohit}`);
for (const [e, s] of stats) console.log(e.displayName, JSON.stringify({ ...s, nodes: s.nodes?.size, dist: s.dist && Math.round(s.dist), maxY: s.maxY && Math.round(s.maxY) }));
console.log('messages:', print.slice(0, 8).join(' / '), print.length > 8 ? `... (${print.length})` : '');
for (const b of bots) {
  const s = stats.get(b);
  check(s.nodes.size >= 15, `bot ${b.index} reached only ${s.nodes.size} nav nodes`);
  check(s.dist > SECONDS * 100, `bot ${b.index} ran only ${Math.round(s.dist)}`);
  check(s.finds < SECONDS / 3, `bot ${b.index} got stuck ${s.finds} times`);
}
check(bots.some(b => stats.get(b).shots > 0), 'no bot fired');
check([...stats.values()].some(s => s.deaths > 0), 'nobody died');
console.log(bad ? `${bad} FAILED` : 'ALL OK');
