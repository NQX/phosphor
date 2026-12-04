// Headless check of the C_MissilePhysics port on the real map geometry: node test/weapons.test.mjs
// Every missile type is fired from every spawn in 12 directions; the missile must stop exactly where the launch ray
// hits the map (or fly its RANGE when the ray hits nothing / the sky), and never pass through geometry.
import fs from 'node:fs';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { TriWorld } from '../src/physics.ts';
import { SPAWNS, NO_COLLIDE, addExtras } from '../src/level.ts';
import { MISSILES, MissilePhysics, RAY_SKIP, isMapModel } from '../src/combat.ts';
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
let bad = 0, shots = 0, hits = 0, ranged = 0, sky = 0; const check = (ok, msg) => { if (!ok) { bad++; if (bad < 20) console.log('  FAIL', msg); } };
const dt = 1 / 60;
for (let t = 2; t < MISSILES.length; t++) {
  const d = MISSILES[t]; let maxErr = 0, maxLate = 0;
  for (const s of SPAWNS) for (let k = 0; k < 12; k++) {
    const yaw = k * 30 * Math.PI / 180, pitch = [-20, 0, 15][k % 3] * Math.PI / 180;
    const dirN = new Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    const pos = s.pos.clone().add(new Vector3(0, 31, 0));
    const ray = world.ray(pos, dirN, RAY_SKIP);
    const m = new MissilePhysics(world, d.speed, d.radius, d.collisionFreq); m.launch(pos, dirN); shots++;
    let hit = null, time = 0;
    for (; time < 10 && !hit && m.travelDistance <= d.range; time += dt) hit = m.step(dt);
    // C_MissileSys checks the hit before the range, and the stage-2 test fires up to 2 frame steps early
    const reach = d.range + 3 * d.speed * dt; // + 1 step: the range is only checked after a whole step
    if (ray && ray.distance < reach && isMapModel(ray.model)) {
      check(hit && hit.model === ray.model && hit.position.distanceTo(ray.position) < 0.01, `${d.name} from ${s.pos.toArray().map(Math.round)} k${k}: expected ${ray.model} at ${ray.distance.toFixed(0)}, got ${hit?.model} ${hit?.position.toArray().map(Math.round)}`);
      if (hit) { hits++; maxErr = Math.max(maxErr, hit.position.distanceTo(ray.position)); maxLate = Math.max(maxLate, time - ray.distance / d.speed); }
    } else if (ray && !isMapModel(ray.model) && ray.distance < d.range) {
      sky++; check(hit && hit.model === ray.model, `${d.name}: expected an impact on ${ray.model}`);
    } else { ranged++; check(!hit && m.travelDistance > d.range, `${d.name}: should fly its range, hit ${hit?.model} ray ${ray?.distance.toFixed(1)} travel ${m.travelDistance.toFixed(1)} reach ${reach.toFixed(1)}`); }
  }
  console.log(`${d.name.padEnd(16)} speed ${d.speed} ray ${d.collisionFreq}/s  max position error ${maxErr.toFixed(4)}  impact up to ${(maxLate * 1000).toFixed(0)} ms after the straight flight time`);
}
console.log(`shots ${shots}: map hits ${hits}, sky/pad hits ${sky}, out of range ${ranged}`);
console.log(bad ? `${bad} FAILED` : 'ALL OK'); process.exit(bad ? 1 : 0);
