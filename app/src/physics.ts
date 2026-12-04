// Port of C_PhysLegacy/C_PhysTrajectory, C_Collision and the movement part of C_Player.Step (pPhysicsType #LEGACY).
// Names follow the Lingo source. No rendering in here, so it also runs in Node (test/walk.test.mjs).
import { StatsEntity } from './stats.ts';
import { Matrix4, Vector3 } from 'three';

const V = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const angleBetween = (a: Vector3, b: Vector3) => (a.lengthSq() && b.lengthSq() ? a.angleTo(b) * 180 / Math.PI : 0);
const norm = (v: Vector3) => v.clone().normalize();

export interface Hit { distance: number; position: Vector3; normal: Vector3; model: string }

/** Stand-in for G3D.modelsUnderRay(origin, dir, 1, #detailed): nearest front face (face normal, like Director).
 *  Triangles are grouped per model; a model can be moved rigidly with setTransform (movers, fan, radar). */
interface Group { tris: number[]; m: Matrix4 | null; inv: Matrix4 | null; off: boolean; sc: number }
/** a model name filter for one ray: a RegExp of models to skip, or a predicate of models to test */
export type RayFilter = RegExp | ((model: string) => boolean);
export class TriWorld {
  private groups = new Map<string, Group>();
  get count() { let n = 0; for (const g of this.groups.values()) n += g.tris.length / 12; return n; }
  add(model: string, a: Vector3, b: Vector3, c: Vector3, doubleSided = false) {
    const e1 = b.clone().sub(a), e2 = c.clone().sub(a), n = e1.clone().cross(e2);
    if (n.lengthSq() < 1e-10) return;
    n.normalize();
    let g = this.groups.get(model); if (!g) this.groups.set(model, g = { tris: [], m: null, inv: null, off: false, sc: 1 });
    g.tris.push(a.x, a.y, a.z, e1.x, e1.y, e1.z, e2.x, e2.y, e2.z, n.x, n.y, n.z);
    if (doubleSided) this.add(model, a, c, b);
  }
  /** Transform from the model's rest pose (as added) to its current pose (rigid, or with a uniform scale: C_Map.ScaleMap); null = rest. */
  setTransform(model: string, m: Matrix4 | null) {
    const g = this.groups.get(model); if (!g) return;
    g.m = m ? m.clone() : null; g.inv = m ? m.clone().invert() : null; g.sc = m ? m.getMaxScaleOnAxis() : 1;
  }
  /** model.parent = pNodeOutWorld / pNodeWorld: a culled model is invisible to every ray (actor proxies) */
  setEnabled(model: string, on: boolean) { const g = this.groups.get(model); if (g) g.off = !on; }
  /** skip: models culled from the scene graph for this ray (e.g. the barriers, which F_Main only attaches for the player);
   *  a function instead selects the models to test (modelsUnderRay #modelList). maxDist: #maxDistance */
  ray(o: Vector3, dir: Vector3, skip?: RayFilter, maxDist = Infinity): Hit | null {
    const len = dir.length(); if (!len) return null;
    let best = maxDist, bestG: Group | null = null, bi = -1, bestName = '';
    const lo = new Vector3(), ld = new Vector3();
    for (const [name, g] of this.groups) {
      if (g.off || (skip && (typeof skip === 'function' ? !skip(name) : skip.test(name)))) continue;
      lo.copy(o); ld.copy(dir).divideScalar(len);
      if (g.inv) { lo.applyMatrix4(g.inv); ld.transformDirection(g.inv); }
      // (the local distance is the world distance / the model's scale)
      const i = rayTris(g.tris, lo.x, lo.y, lo.z, ld.x, ld.y, ld.z, best / g.sc);
      if (i >= 0) { best = hitT * g.sc; bestG = g; bi = i; bestName = name; }
    }
    if (!bestG) return null;
    const T = bestG.tris, n = V(T[bi + 9], T[bi + 10], T[bi + 11]);
    if (bestG.m) n.transformDirection(bestG.m);
    return { distance: best, position: o.clone().addScaledVector(dir, best / len), normal: n, model: bestName };
  }
}

let hitT = 0;
/** index of the nearest front-facing triangle closer than maxT (distance in hitT), or -1 */
function rayTris(T: number[], ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number): number {
  let best = maxT, bi = -1;
  for (let i = 0; i < T.length; i += 12) {
    const dn = dx * T[i + 9] + dy * T[i + 10] + dz * T[i + 11];
    if (dn > -1e-7) continue; // back face or parallel
    const sx = ox - T[i], sy = oy - T[i + 1], sz = oz - T[i + 2];
    const t = -(sx * T[i + 9] + sy * T[i + 10] + sz * T[i + 11]) / dn;
    if (t < 0 || t >= best) continue;
    const ax = T[i + 3], ay = T[i + 4], az = T[i + 5], bx = T[i + 6], by = T[i + 7], bz = T[i + 8];
    const px = dy * bz - dz * by, py = dz * bx - dx * bz, pz = dx * by - dy * bx, inv = 1 / (ax * px + ay * py + az * pz);
    const u = (sx * px + sy * py + sz * pz) * inv; if (u < -1e-6 || u > 1 + 1e-6) continue;
    const qx = sy * az - sz * ay, qy = sz * ax - sx * az, qz = sx * ay - sy * ax;
    const v = (dx * qx + dy * qy + dz * qz) * inv; if (v < -1e-6 || u + v > 1 + 1e-6) continue;
    best = t; bi = i;
  }
  hitT = best;
  return bi;
}

/** C_PhysLegacy.CreateTrajectory + C_PhysTrajectory. List indices are 1-based as in Lingo. */
export class Trajectory {
  posY: number[] = [NaN]; maxY = -1e6; fallIdx = 0;
  elapsed = 0; launchY = 0; adjust = 0; curY = 0; maxHeight = -1e5;
  terminal: number; resolution: number;
  constructor(gravity: number, initVel: number, terminal: number, resolution: number) {
    this.terminal = terminal; this.resolution = resolution;
    for (let t = 0; ;) {
      const s = t / resolution, y = initVel * s + 0.5 * gravity * s * s;
      this.posY.push(y); t++;
      if (y > this.maxY) { this.maxY = y; this.fallIdx = t; }
      if (t > 1 && y - this.posY[t - 1] < terminal / resolution) break;
    }
  }
  launch(y: number, fall: boolean): number {
    this.maxHeight = -1e5;
    this.elapsed = fall ? this.fallIdx : 2; this.adjust = fall ? -this.maxY : 0;
    this.curY = y + this.adjust + this.posY[this.elapsed];
    // Lingo stores pvPosition by reference and the caller then writes .y, so the launch height moves along
    this.launchY = this.curY;
    return this.curY;
  }
  getPosY(sec: number): number {
    this.elapsed += sec * this.resolution;
    const i = Math.round(this.elapsed);
    this.curY = i < this.posY.length ? this.launchY + this.adjust + this.posY[i] : this.curY + this.terminal * sec;
    this.maxHeight = Math.max(this.maxHeight, this.curY);
    return this.curY;
  }
  land(y: number) { return this.maxHeight - y; }
}

type S1 = '' | 'NOHIT' | 'Hit' | 'TOOFAR' | 'convex';
type S2 = '' | 'NOHIT' | 'Hit' | 'CONTACT' | 'NOCONTACT';

/** C_Collision: sphere against world using a handful of rays. */
export class Collision {
  status1: S1 = ''; status2: S2 = '';
  org: Hit | null = null; scpHit: Hit | null = null;
  optSCP = true; friction = 0; incline: [number, number] | null = null;
  /** SetOption(#SLIDE): off -> on contact the position before the plane (#CONTACTNOSLIDE; C_NavNet's walk test) */
  optSlide = true;
  private inclineTimer = 0; private vN = V();
  private validateTimer = 0; private validated = false; private push = V(); private correction = V();
  private sideDist: number; private validateInterval = 1 / 8; private sideDampen = 10;
  private world: TriWorld; private radius: number; private backoff: number;
  constructor(world: TriWorld, radius: number, backoff: number) { this.world = world; this.radius = radius; this.backoff = backoff; this.sideDist = radius * 0.7; }
  /** InitValidation(aSideRayDist, aValidateInterval, aSideRayDampen); C_Player: (radius * 0.7, 1/8, 10) */
  initValidation(sideDist: number, interval: number, dampen: number) { this.sideDist = sideDist; this.validateInterval = interval; this.sideDampen = dampen; }

  test(dt: number, start: Vector3, vel: Vector3): Vector3 {
    const { world, radius, backoff } = this, speed = vel.length();
    if (!speed) return start.clone();
    const vN = this.vN = norm(vel), end = start.clone().add(vel);
    this.status2 = '';
    const org = this.org = world.ray(start, vel);
    if (!org) { this.status1 = 'NOHIT'; return end; }
    this.status1 = 'Hit';
    if (this.incline) {
      if (angleBetween(org.normal, V(0, 1, 0)) < this.incline[0]) { this.optSCP = false; this.inclineTimer = 0; }
      else { this.inclineTimer += dt; if (this.inclineTimer > this.incline[1]) this.optSCP = true; }
    }
    if (org.distance > radius * 4) { this.status1 = 'TOOFAR'; return end; }
    if (!this.optSCP) {
      if (org.distance > speed + radius) { this.status2 = 'NOCONTACT'; return end; }
      this.status2 = 'CONTACT'; this.scpHit = org;
      return org.position.clone().addScaledVector(vN, -radius);
    }
    // sphere contact point
    const startSCP = start.clone().addScaledVector(org.normal, -radius);
    const hit = world.ray(startSCP.clone().addScaledVector(vN, -backoff), vel);
    if (!hit) { this.status2 = 'NOHIT'; return end; }
    this.scpHit = hit; this.status2 = 'Hit';
    // virtual contact point on the plane of the first hit (convex edges)
    if (angleBetween(org.normal, hit.normal) > 1e-3 && Math.abs(angleBetween(org.normal, vN) - 90) > 10) {
      const top = org.normal.dot(startSCP) - org.normal.dot(org.position), m = -top / org.normal.dot(vN);
      const virt = startSCP.clone().addScaledVector(vN, m);
      hit.normal = org.normal.clone(); hit.position = virt;
      hit.distance = (top > 0 ? 1 : -1) * startSCP.distanceTo(virt) + backoff;
      this.status1 = 'convex';
    }
    if (hit.distance > backoff + speed) { this.status2 = 'NOCONTACT'; return end; }
    this.status2 = 'CONTACT';
    const pre = hit.position.clone().addScaledVector(hit.normal, radius);
    if (!this.optSlide) return pre;
    // slide along the plane
    const cosA = -hit.normal.dot(vN), breached = startSCP.clone().add(vel);
    const triA = breached.distanceTo(hit.position) * cosA;
    let post = breached.addScaledVector(hit.normal, triA + radius);
    const slide = post.clone().sub(pre);
    if (this.friction) { slide.multiplyScalar(this.friction); post = pre.clone().add(slide); }
    const sN = norm(slide), sh = world.ray(pre.clone().addScaledVector(sN, -backoff), slide);
    if (!sh) return post;
    const ang = angleBetween(slide.clone().negate(), sh.normal);
    const add = ang < 30 ? 0 : radius / Math.tan(ang * Math.PI / 180) * 0.42;
    if (sh.distance > radius + backoff + slide.length() + add) return post;
    return sh.position.clone().addScaledVector(sN, -(radius + add));
  }

  /** ValidateStep/ValidatePosition: pushes away from walls at the sides. pos = the owner's pvPosition */
  validateStep(dt: number, pos: Vector3): Vector3 {
    const side = this.sideDist;
    this.validateTimer += dt;
    if (this.validateTimer > this.validateInterval) {
      this.validateTimer = 0;
      const left = V(this.vN.z, this.vN.y, -this.vN.x), origin = pos.clone().addScaledVector(this.vN, side), push = V();
      for (const d of [left, left.clone().negate()]) {
        const h = this.world.ray(origin, d);
        if (h && h.distance < side) push.addScaledVector(d, -(side - h.distance));
      }
      this.correction = V(); this.validated = push.length() > 0.01;
      if (this.validated) this.push = push;
    }
    if (this.validated) {
      const diff = this.push.clone().sub(this.correction);
      if (diff.length() > 0.01) this.correction = diff.multiplyScalar(dt * this.sideDampen);
      else { this.validated = false; this.correction = V(); }
    }
    return this.correction;
  }
}

/** DEF.ConfigFile [Player] */
export const CFG = {
  ground: { speed: 400, accel: 2000, friction: 800 }, air: { speed: 400, accel: 200, friction: 0 },
  jumpVelocity: 360, gravity: 950, terminal: -2200, resolution: 120,
  collisionHeight: 39, collisionRadius: 21, baseEyeHeight: 31, maxStepHeight: 25, viewBobRate: 1.5, fov: 68.9975,
};

export interface Keys { forward: boolean; back: boolean; left: boolean; right: boolean; jump: boolean; crouch: boolean; walk: boolean }
export interface JumpPad { model: string; spring: number; accel: Vector3 }

export class Player {
  position = V(); yaw = 0; pitch = 0; // degrees, like pvRotation.y / .x
  state: 'GROUND' | 'AIR' = 'GROUND';
  velocity2D = V(); speed2D = 0; viewPosition = V(); groundModel = ''; fallHeight = 0;
  viewBob = 0.01;
  private ext = V(); private jumpReady = 0; private viaPad = false;
  private jumpTraj: Trajectory; private traj: Trajectory; private padTraj: Trajectory[]; private hitTraj: Trajectory;
  private main: Collision; private vert: Collision; private vertOffset: Vector3;
  walkBob = V(); // pvWalkBob, incl. the landing compression (C_Weapon damps it with BOBFACTOR)
  private eye = V(); private eyeHeight = CFG.baseEyeHeight; private bobTime = 0;
  private landing = 0; private justLanded = false;
  /** C_Player.PlaySound calls of the last step: #jump, #LANDING, #jumppad, #Step */
  events: ('jump' | 'land' | 'jumppad' | 'step')[] = [];
  private prevWalkBobY = 0; private bobSign = 1; private prevBobSign = 1; private stepSoundPos = V();
  static AUDIBLE_FALL_HEIGHT = 16; // MAP [GAME] AudibleFallHeight
  static STEP_SOUND_MIN_DIST = 96; // pStepSoundMinDist
  private pads: JumpPad[];
  /** pStatsEntity (C_StatsEntity) */
  readonly stats = new StatsEntity();

  /** pGroundSpeed .. pWaterFriction, pGravity, pJumpVelocity of this player (console commands change them) */
  readonly cfg = { ground: { ...CFG.ground }, air: { ...CFG.air }, water: { speed: 200, accel: 50, friction: 10 }, gravity: CFG.gravity, jumpVelocity: CFG.jumpVelocity };
  /** plCollisionMask[1] = 0 (C_Game.SetCheat #ghost) */
  ghost = false;
  /** C_Player.SetJump(aGravity, aJumpVelocity): new trajectories (VOID terminal -2200, resolution 60); not while in the air */
  setJump(gravity: number, jumpVelocity: number) {
    if (this.state === 'AIR') return;
    const c = this.cfg; c.gravity = Math.max(10, gravity); c.jumpVelocity = jumpVelocity;
    this.jumpTraj = this.traj = new Trajectory(-c.gravity, c.jumpVelocity, -2200, 60);
    this.hitTraj = new Trajectory(-c.gravity, c.jumpVelocity / 2, -2200 / 2, 60);
  }
  constructor(world: TriWorld, pads: JumpPad[] = []) {
    this.pads = pads;
    const t = (v: number) => new Trajectory(-this.cfg.gravity, v, CFG.terminal, CFG.resolution);
    this.jumpTraj = this.traj = t(this.cfg.jumpVelocity); this.padTraj = pads.map(p => t(p.spring));
    this.hitTraj = new Trajectory(-this.cfg.gravity, this.cfg.jumpVelocity / 2, CFG.terminal / 2, CFG.resolution); // pHitJump
    const r = CFG.collisionRadius;
    this.main = new Collision(world, r, r + 12);
    this.vert = new Collision(world, r - 2, r + 12);
    this.vert.optSCP = false; this.vert.friction = 0.8; this.vert.incline = [50, 0.5];
    this.vertOffset = V(0, CFG.collisionHeight - (r - 2), 0);
  }

  spawn(pos: Vector3, yaw: number) {
    this.position = pos.clone(); this.yaw = yaw; this.pitch = 0; this.velocity2D = V(); this.ext = V(); this.speed2D = 0;
    this.traj = this.jumpTraj; this.viaPad = false; this.jumpReady = 0; this.state = 'GROUND';
    this.eye = pos.clone().add(V(0, CFG.baseEyeHeight, 0)); this.landing = 0; this.justLanded = false;
    this.viewPosition = this.eye.clone(); this.bobSign = 1; this.events = [];
  }

  look(dYaw: number, dPitch: number) {
    this.yaw -= dYaw; this.pitch = Math.max(-90, Math.min(90, this.pitch - dPitch));
    if (this.yaw > 180) this.yaw -= 360; if (this.yaw < -180) this.yaw += 360;
  }

  private launch(traj: Trajectory, fall: boolean) {
    this.traj = traj; this.position.y = traj.launch(this.position.y, fall); this.state = 'AIR'; this.justLanded = false;
  }
  /** C_Player.HitJumpLaunch: the hit trajectory with the push as external force (pbJumpViaJumpPad = 1) */
  hitLaunch(v: Vector3) {
    this.ext = V(v.x, 0, v.z); this.viaPad = true; this.launch(this.hitTraj, false);
  }
  private endPad() { this.traj = this.jumpTraj; this.viaPad = false; }

  step(dt: number, k: Keys) {
    this.events = [];
    if (dt <= 0) return;
    const prev = this.position.clone(), c = this.state === 'GROUND' ? this.cfg.ground : this.cfg.air;
    let maxSpeed = c.speed;
    if (this.jumpReady === 3 && !k.jump) this.jumpReady = 0;
    const dir = V(+k.right - +k.left, 0, +k.back - +k.forward);
    if (this.state === 'GROUND') {
      if (k.jump && this.jumpReady === 0) { this.jumpReady = 1; this.state = 'AIR'; this.events.push('jump'); }
      this.eyeHeight = k.crouch ? 0 : CFG.baseEyeHeight;
      if (k.crouch) maxSpeed *= 0.5;
      if (k.walk) maxSpeed *= 0.5;
    }
    // velocity
    const accel = dir.applyAxisAngle(V(0, 1, 0), this.yaw * Math.PI / 180).multiplyScalar(c.accel), moving = accel.lengthSq() > 0;
    let sp = Math.max(0, this.velocity2D.length() - (moving ? 1 : 2) * c.friction * dt);
    this.velocity2D.normalize().multiplyScalar(sp).addScaledVector(accel, dt);
    sp = this.velocity2D.length();
    if (sp > maxSpeed) this.velocity2D.normalize().multiplyScalar(maxSpeed);
    const es = this.ext.length(); if (es > 0) this.ext.normalize().multiplyScalar(Math.max(0, es - 2 * c.friction * dt));
    const frame2D = this.velocity2D.clone().add(this.ext).multiplyScalar(dt);
    // horizontal collision (plCollisionMask[1]; off: the ghost cheat)
    let corr = V();
    if (!this.ghost) {
      this.position = this.main.test(dt, this.position, frame2D);
      corr = this.main.validateStep(dt, this.position).clone();
      this.position.add(corr);
    } else this.position.add(frame2D);
    if (this.jumpReady === 1) { this.launch(this.traj, false); this.jumpReady = 2; this.stats.cmd('JUMPLAUNCH', this.position); }
    // vertical collision
    const off = this.vertOffset, vert = this.vert, LAND = 18;
    let vy = 0;
    if (this.state === 'GROUND') {
      vy = -this.cfg.gravity * dt;
      this.position = vert.test(dt, this.position.clone().sub(off), V(-0.0001, vy, -0.0001)).add(off);
      if (this.position.y - prev.y > CFG.maxStepHeight) this.position.y = prev.y;
    } else {
      vy = this.traj.getPosY(dt) - this.position.y;
      const v = V(0.0001, vy, 0.0001);
      if (Math.abs(vy) >= 0.0001) {
        if (vy < 0) { // legs are pulled up by the landing offset while falling
          const o = off.clone(); o.y -= LAND;
          this.position = vert.test(dt, this.position.clone().sub(o), v).add(o);
        } else { this.position = vert.test(dt, this.position.clone().add(off), v).sub(off); }
      }
      const low = prev.clone().sub(off); low.y += LAND;
      const p = this.main.test(dt, low, frame2D);
      this.position.x = p.x; this.position.z = p.z; this.position.add(corr);
    }
    if (vert.status2 === 'CONTACT') {
      this.groundModel = vert.scpHit!.model;
      if (this.state === 'AIR') {
        if (vy <= 0) {
          this.fallHeight = this.traj.land(this.position.y); this.state = 'GROUND'; this.jumpReady = 3;
          if (this.viaPad) this.endPad();
          if (this.fallHeight > Player.AUDIBLE_FALL_HEIGHT) this.events.push('land');
          this.justLanded = true; this.landing = LAND; this.position.y += LAND;
          this.stats.cmd('JUMPLAND', this.position);
        } else { if (this.viaPad) this.endPad(); this.launch(this.traj, true); } // hit the ceiling
      }
    } else if (this.state === 'GROUND') { this.position.y = prev.y; this.launch(this.traj, true); } // walked off a ledge
    if (vert.status1 === 'NOHIT') { this.position.y = prev.y; if (this.state === 'AIR') this.state = 'GROUND'; }
    this.speed2D = Math.hypot(this.position.x - prev.x, this.position.z - prev.z) / dt;
    if (this.speed2D < 0.01) this.speed2D = 0;
    // jump pads
    const pi = this.state === 'GROUND' ? this.pads.findIndex(p => p.model === this.groundModel) : -1;
    if (pi >= 0) {
      this.velocity2D = V(); this.ext = V(this.pads[pi].accel.x, 0, this.pads[pi].accel.z);
      this.viaPad = true; this.launch(this.padTraj[pi], false); this.events.push('jumppad'); this.stats.cmd('JUMPLAUNCH', this.position);
    }
    this.view(dt, moving);
    this.stats.step(dt, this.position, maxSpeed);
  }

  private view(dt: number, moving: boolean) {
    if (this.state === 'GROUND') {
      this.prevWalkBobY = this.walkBob.y;
      const s = Math.min(this.speed2D, this.cfg.ground.speed), r = CFG.viewBobRate;
      this.bobTime += dt * (s < 10 || !moving ? 0.2 : 0.3 + 0.7 * s / this.cfg.ground.speed);
      const y = this.yaw * Math.PI / 180;
      this.walkBob = V(Math.cos(y), 0, -Math.sin(y)).multiplyScalar(0.65 * this.viewBob * s * Math.sin(r * 6 * this.bobTime));
      this.walkBob.y = this.viewBob * (s < 10 ? 30 : s) * Math.sin(r * 12 * this.bobTime);
      if (s >= 10) { // a step sound at each upward turn of the bob, at least 96 units apart
        this.prevBobSign = this.bobSign; this.bobSign = this.walkBob.y > this.prevWalkBobY ? 1 : -1;
        if (this.bobSign > this.prevBobSign && this.position.distanceTo(this.stepSoundPos) > Player.STEP_SOUND_MIN_DIST) {
          this.stepSoundPos.copy(this.position); this.events.push('step');
        }
      }
    }
    if (this.justLanded) {
      this.landing -= this.landing * Math.min(6 * dt, 1); this.walkBob.y -= this.landing;
      if (this.landing < 0.1) { this.landing = 0; this.justLanded = false; }
    }
    const target = this.position.y + this.eyeHeight;
    this.eye.x = this.position.x; this.eye.z = this.position.z;
    this.eye.y += (target - this.eye.y) * Math.min(10 * dt, 1);
    const d = target - this.eye.y; if (Math.abs(d) > 12) this.eye.y = target - 12 * Math.sign(d);
    this.viewPosition.copy(this.eye).add(this.walkBob);
  }
}
