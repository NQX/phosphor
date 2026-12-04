// Headless check of the movement port on the real map geometry: node test/walk.test.mjs
import fs from 'node:fs';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { Player, TriWorld, CFG } from '../src/physics.ts';
import { Mover, MOVERS } from '../src/world.ts';
import { SPAWNS, PADS, NO_COLLIDE, addExtras, inDamageVolume } from '../src/level.ts';
const dir = new URL('../../assets/glb/map_dm_acheron_bluffs/', import.meta.url);
const world = new TriWorld();
for (const f of ['1212_map_dm_cliffs_150_wrl.glb', '1214_map_dm_cliffs_153_mo.glb']) {
  const d = fs.readFileSync(new URL(f, dir)), n = d.readUInt32LE(12), g = JSON.parse(d.subarray(20, 20 + n)), b = d.subarray(28 + n);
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
console.log('collision triangles', world.count);
const none = { forward: false, back: false, left: false, right: false, jump: false, crouch: false, walk: false };
let bad = 0; const check = (ok, msg) => { if (!ok) { bad++; console.log('  FAIL', msg); } };
const run = (pl, sec, keys, cb) => { for (let t = 0; t < sec; t += 1 / 60) { pl.step(1 / 60, { ...none, ...keys }); cb?.(pl); } };
for (const [i, s] of SPAWNS.entries()) {
  const pl = new Player(world, PADS); pl.spawn(s.pos, s.yaw);
  run(pl, 1, {}); const y0 = pl.position.y, rest = pl.state; let top = -1e9;
  check(rest === 'GROUND' && Math.abs(y0 - s.pos.y) < 25, `spawn ${i}: not standing, ${rest} y ${y0.toFixed(1)} vs ${s.pos.y}`);
  run(pl, 0.2, { jump: true }, p => { top = Math.max(top, p.position.y); }); run(pl, 1.3, {}, p => { top = Math.max(top, p.position.y); });
  check(top - y0 > 60 || [6, 9].includes(i), `spawn ${i}: jump only ${(top - y0).toFixed(1)}`);
  const a = pl.position.clone(); let vmax = 0; run(pl, 3, { forward: true }, p => { vmax = Math.max(vmax, p.speed2D); });
  const r = pl.position; check(r.y > -700 && r.y < 1200 && [r.x, r.y, r.z].every(Number.isFinite), `spawn ${i}: left the map ${r.toArray().map(Math.round)}`);
  console.log(`spawn ${i} ${s.pos.toArray().map(Math.round)} ground:${pl.groundModel} rest dy ${(y0 - s.pos.y).toFixed(1)} jump ${(top - y0).toFixed(1)} run ${a.distanceTo(r).toFixed(0)} vmax ${vmax.toFixed(0)} end ${r.toArray().map(Math.round)} ${pl.state}`);
}
console.log('expected jump height', (CFG.jumpVelocity ** 2 / 2 / CFG.gravity).toFixed(1), '(+ ~3 from the launch quirk)');
for (const p of PADS) { const pl = new Player(world, PADS); pl.spawn(p.pos.clone().add(new Vector3(0, 60, 0)), 0); let top = -1e9; run(pl, 4, {}, q => { top = Math.max(top, q.position.y); }); console.log(p.model, 'apex', (top - p.pos.y).toFixed(0), 'lands', pl.position.toArray().map(Math.round), pl.state, pl.groundModel); check(top - p.pos.y > 200, p.model + ' did not launch'); }
// random walk: 11 players, 60 s each
let died = 0, out = 0, seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; const t0 = performance.now(); let steps = 0;
for (const s of SPAWNS) { const pl = new Player(world, PADS); pl.spawn(s.pos, s.yaw); for (let t = 0; t < 60; t += 0.5) { pl.look((rnd() - .5) * 160, 0); run(pl, 0.5, { forward: true, jump: rnd() < .3 }, () => { steps++; }); if (inDamageVolume(pl.position)) { died++; pl.spawn(s.pos, s.yaw); continue; } if (!(pl.position.y > -3100 && pl.position.y < 2500 && Math.abs(pl.position.x) < 3600 && Math.abs(pl.position.z) < 3600)) { out++; console.log('  OUT', pl.position.toArray().map(Math.round), pl.groundModel); break; } } }
console.log('random walk: died in canyon', died, ' out of map', out, 'of', SPAWNS.length, ' ms/step', ((performance.now() - t0) / steps).toFixed(3)); check(out === 0, 'random walk left the map');
// stream lift: stand on it (NAV 021 #LC), let it trigger and ride up
{ const lift = new Mover(MOVERS[0]), rest = new Vector3(-490, -539.85, -1800), m = new Matrix4();
  const pl = new Player(world, PADS); pl.spawn(new Vector3(-421.41, -454.15, -1799.68), 0); let top = -1e9, started = false;
  for (let t = 0; t < 7; t += 1 / 60) { lift.step(1 / 60); world.setTransform('_stream_lift', m.makeTranslation(lift.offset(rest))); pl.step(1 / 60, none); started ||= lift.touch(pl.groundModel); top = Math.max(top, pl.position.y); }
  console.log('lift: triggered', started, 'player rode up to', top.toFixed(1), '(lift top -46.56 + 39 + ~10)');
  check(started && top > -20, 'lift did not carry the player'); world.setTransform('_stream_lift', null); }
console.log(bad ? `${bad} FAILED` : 'ALL OK'); process.exit(bad ? 1 : 0);
