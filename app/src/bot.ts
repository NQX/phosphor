// Port of C_Bot, C_BotAI and C_BotSkill (plus the hit proxies of C_Actor / C_ActorSys.GetActorProxy).
// No rendering in here (the model, animations, weapon and sounds sit behind BotActor), so it also runs in Node
// (test/bots.test.mjs). Names and order follow the Lingo source; lists that are 1-based in Lingo stay 1-based.
import { Matrix4, Quaternion, Vector3 } from 'three';
import { Collision, CFG, Trajectory, type JumpPad, type TriWorld } from './physics.ts';
import type { NavNet } from './navnet.ts';
import type { Mover } from './world.ts';
import { GV_UP, RAY_SKIP, WEAPONS, WORLD_SOURCE, qEuler, qPointAt, random, type Entity, type GameState, type HitSource } from './combat.ts';
import { ACTOR_PROXY_TRIS } from './proxy.ts';

const V = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const angleBetween = (a: Vector3, b: Vector3) => (a.lengthSq() && b.lengthSq() ? a.angleTo(b) * R2D : 0);
const Sign = (n: number) => (n < 0 ? -1 : n > 0 ? 1 : 0);
const RandomSign = () => (random(2) === 1 ? -1 : 1);
/** -transform.zAxis of a node with rotation vector(0, yaw, 0) */
const fwd = (yaw: number) => V(-Math.sin(yaw * D2R), 0, -Math.cos(yaw * D2R));
/** M_Util.Vec2Rot2D: the y rotation that points -z along the vector */
export function Vec2Rot2D(v: Vector3) {
  let rotY = v.z === 0 ? 90 : Math.abs(Math.atan(v.x / v.z) * 57.2958);
  if (v.z > 0) rotY = 180 - rotY;
  if (v.x > 0) rotY = -rotY;
  return rotY;
}
/** SafePointAt(node, target, gvUP) for a node at `from` that turns about y only: the new yaw, or `yaw` when the target is the position */
const pointYaw = (from: Vector3, to: Vector3, yaw: number) => (to.distanceTo(from) < 0.0001 ? yaw : Vec2Rot2D(to.clone().sub(from)));

export { WORLD_SOURCE, type Entity, type GameState, type HitSource, type PlayerType } from './combat.ts';

/** C_ActorSys.GetActorProxy: the five hit proxies ("BAX_01_01".."BAX_01_05") in the collision world, following pActorModelNode */
export class ActorProxy {
  readonly names: string[]; readonly prefix: string; private world: TriWorld; private m = new Matrix4(); private q = new Quaternion();
  constructor(world: TriWorld, prefix: string) {
    this.world = world; this.prefix = prefix;
    this.names = ACTOR_PROXY_TRIS.map((tris, i) => {
      const name = `${prefix}_${String(i + 1).padStart(2, '0')}`;
      for (let k = 0; k < tris.length; k += 9) world.add(name, V(tris[k], tris[k + 1], tris[k + 2]), V(tris[k + 3], tris[k + 4], tris[k + 5]), V(tris[k + 6], tris[k + 7], tris[k + 8]));
      return name;
    });
    this.set(false);
  }
  /** position and y rotation (degrees) of pActorModelNode */
  place(pos: Vector3, yaw: number) {
    this.m.compose(pos, this.q.setFromAxisAngle(V(0, 1, 0), yaw * D2R), V(1, 1, 1));
    for (const n of this.names) this.world.setTransform(n, this.m);
  }
  /** the model-to-world matrix of the proxy (the editor shows the proxies) */
  get matrix() { return this.m; }
  /** UnCullProxy / CullProxy */
  enabled = true;
  set(on: boolean) { this.enabled = on; for (const n of this.names) this.world.setEnabled(n, on); }
}

export type Motion = string;
export type AimStatus = 'none' | 'INSIDEAIMCONE' | 'OUTSIDEAIMCONE' | 'OUTSIDESIGHTCONE';
/** C_Actor as C_Bot uses it (pActor) */
export interface BotActor {
  /** pAnimControl.PlayMotion(aMotionID, aForce) */
  playMotion(id: Motion, force?: boolean): void;
  /** C_Actor.Spawn (pose, blend 0, spawn FX) */
  spawn(position: Vector3, groundPosition: Vector3, yaw: number): void;
  setBlend(blend: number, opt?: 'WEAPONONLY' | 'ACTORONLY'): void;
  switchWeapon(idx: number): void;
  /** FireWeapon_BotPrep: weapon on the bone, flare on; returns pvFirePos (the flare's world position) */
  fireWeaponBotPrep(): Vector3;
  /** FireWeapon_Bot for #OUTSIDEAIMCONE / #OUTSIDESIGHTCONE: flare off */
  flareOff(): void;
  fireStart(): void; fireStop(): void;
  playSound(cmd: 'fire' | 'ENDFIRE' | 'jumppad' | 'HEADSHOT' | 'GRUNT' | 'DEATH' | 'TAUNT'): void;
  /** Step_Bot: model node transform and the looping fire sound */
  stepBot(dt: number): void;
  /** the transform of pActorModelNode, set at the end of C_Bot.Step */
  setNode(position: Vector3, yaw: number): void;
  /** Deactivate: Decommission + CullAll */
  deactivate(): void;
  /** #Spawn: pSpawnParSys.pModel.rotate, emitter.loop = 0 near the end; Expire when the spawn is over */
  spawnFxStep?(dt: number, endLoop: boolean): void;
  spawnFxExpire?(): void;
}

export interface ItemRef { state: string; sub: number }
/** what C_Bot / C_BotAI reach through the globals */
export interface BotGame {
  world: TriWorld; nav: NavNet; pads: JumpPad[]; movers: Mover[];
  /** gCurMilliSeconds */
  now(): number;
  /** gfps */
  fps: number;
  /** cServer.plEntityAllPlayer */
  entities: Entity[];
  /** cServer.SpawnEntity: cNavNet.GetPlayerStart() */
  getPlayerStart(): number;
  /** cItemSys.plHealthNode / plAmmoNode / plWeaponNode: [nav node, item] */
  itemNodes: { HEALTH: [number, ItemRef][]; AMMO: [number, ItemRef][]; WEAPON: [number, ItemRef][] };
  /** cMissileSys.LAUNCH */
  launch(type: number, pos: Vector3, dirN: Vector3, owner: Bot): void;
  /** cItemSys.PlaceAuxItem */
  placeAux(sub: number, pos: Vector3, value: number): void;
  /** cOverlay.pMsgBox.cmd(#print, ...) */
  print(msg: string): void;
  /** cServer.UpdatePlayerStats(#FRAG, aSourceID, aTargetID) */
  frag(sourceID: string, targetID: string): void;
  /** cGame.GetKillVerbIdx / GetKillVerb(aIdx) */
  killVerb(idx?: number): string; killVerbIdx?(): number;
  /** cServer.Exec(aCmd, aID, a1, a2) (without it: the single player steps of C_Server inline) */
  exec?(cmd: string, id: string, a1?: unknown, a2?: unknown): void;
  /** MAP [GAME] AudibleFallHeight / FatalFallHeight */
  fatalFallHeight: number;
  /** cEditor.ShowPath (with pDebug) / HidePath */
  showPath?(path: number[], owner: Bot): void; hidePath?(): void;
}

// Lingo string() of the values the debug messages print (put)
const lf = (x: number) => Number.isInteger(x) ? String(x) : x.toFixed(4);
const vstr = (v: Vector3) => `vector( ${lf(v.x)}, ${lf(v.y)}, ${lf(v.z)} )`;
const lval = (x: unknown): string => typeof x === 'number' ? lf(x) : typeof x === 'string' ? '#' + x : x instanceof Vector3 ? vstr(x) : Array.isArray(x) ? lstr(x) : x === undefined ? '<Void>' : instStr(x);
const lstr = (l: unknown[]): string => '[' + l.map(lval).join(', ') + ']';
/** a property list [elapsed: node, ...] */
const plstr = (l: [number, number][]) => '[' + l.map(([k, v]) => `${lf(k)}: ${v}`).join(', ') + ']';
/** an object instance: <offspring "C_Bot" ...> */
const instStr = (o: unknown) => o == null ? '<Void>' : `<offspring "${(o as { playerType?: string }).playerType === 'BOT' ? 'C_Bot' : (o as { playerType?: string }).playerType === 'local' ? 'C_Player' : 'C_NetPlayer'}">`;
/** the long time */
const longTime = () => new Date().toLocaleTimeString('en-US');

// C_Game.plGameStateInterval
export const GAME_STATE_INTERVAL = { Spawn: 2.0, deathFall: 2.0, deathLay: 1.0, deathFade: 2.0 };
/** C_Weapon.plFireInterval / plAimErrorMax (DEF.Weapon), 1-based */
const FIRE_INTERVAL = WEAPONS.map(w => w.fire), AIM_ERROR_MAX = WEAPONS.map(w => w.aimError);
/** C_Player.plHealthMax / plAmmoMax */
const HEALTH_MAX = [0, 100, 100], AMMO_MAX = WEAPONS.map(w => w.maxAmmo);
const HIT_PUSH_VECTOR_FACTOR = 12.0; // cPlayer.pHitPushVectorFactor

type MoveState = 'idle' | 'RUNTO' | 'jump' | 'FALL' | 'SwitchWeapon' | 'none';
type TaskState = 'none' | 'RUNNAVNETWORK' | 'WAITFOREXIT' | 'SwitchWeapon';
type MoveDir = 'forward' | 'back' | 'left' | 'right' | 'STOPPED';
type Cmd = [string, unknown?, unknown?];

export class Bot implements Entity {
  readonly playerType = 'BOT' as const;
  /** pDebug (M_UtilBot.SetBotDebug: console "bot n debug v") and pCmdHistory (the last 50 commands while debugging) */
  debug = 0; cmdHistory: [string, unknown, unknown, string][] = [];
  index: number; displayName: string; proxyName: string; netID: string;
  actorClass: number; actorSkin = 0; actor: BotActor; proxy: ActorProxy; ai: BotAI;
  gameState: GameState = 'INACTIVE';
  collisionHeight = 39; collisionRadius = 32;
  position = V(); positionPrev = V(); positionLastValid = V(); invalidPositionCnt = 0;
  /** pvRotation.y, pControlNode's y rotation, pvModRotation.y and pActorModelNode's y rotation (degrees) */
  rotation = 0; controlYaw = 0; modRotation = 0; modelYaw = 0;
  health = [0, 0, 0]; healthMax = HEALTH_MAX.slice(); ammo = [0, 0, 0, 0, 0, 0]; ammoMax = AMMO_MAX.slice(); weaponInv = [0, 1, 0, 0, 0, 0];
  weaponCurIdx = 2; weaponNextIdx = 0; fireTimer = 0; fireInterval = FIRE_INTERVAL.slice();
  firing = false; fireOnTurnCompletion = false; sendFireStart = false;
  hitDisabled = true; damageMultiplier = 1.0; fatalHitFlag = false; fragSource: HitSource = WORLD_SOURCE;
  groundModel = ''; groundPosition = V(); groundNormal = V(0, 1, 0);
  positionState: 'GROUND' | 'AIR' | 'none' = 'GROUND'; moveState: MoveState = 'idle'; taskState: TaskState = 'none';
  turnState: 'stop' | 'TURNTO' = 'stop'; modTurnState: 'stop' | 'TURNMODELTO' = 'stop';
  modTurnLocked = true; modTurnLockSwitching: 0 | 'LOCKMODTURN' | 'UNLOCKMODTURN' = 0;
  moveDirection: MoveDir = 'forward'; moveDirectionPrev: MoveDir = 'forward'; triggerRunAnim = false; walk = false;
  speed2D = 0; maxSpeed2D = 0; accel2D = 0; runSpeed = 0;
  velocity2D = V(); velocity2DN = V(); frameVelocity2D = V(); frameVelocityY = V(0.0001, 0, 0.0001); travelVelocity = V();
  collisionCorrection = V(); collisionVertDownward = true;
  targetPos = V(); distToTarget = 100000; prevDistToTarget = 0; flagArrivedAtTarget = false; targetDistThreshold = 64;
  stoppedTimer = 0; stoppedSpeedPercent = 0.8; stoppedTimeMax = 0.75;
  curNavNode = 0; prevNavNode = 0; nextNavNode = 0; navNodeData: { timeStamp: number }[] = [];
  binSpaceXYZ: [number, number, number] = [1, 1, 1];
  cmdStack: Cmd[] = []; cmdCurrent: Cmd = ['none'];
  spawnTimer = 0; spawnDuration = 0; timer = 0; deathStage = 0; deathDuration = 0; delayTimer = 0; delayDuration = 0;
  /** pActor.pvFirePos / pvFireDirN (the SYN of the host sends them) */
  firePos = V(); fireDirN = V();
  spawnNode = 0; spawnWeapon = 0; fallHeight = 0; moverInUse = 0; preAirMoveState: MoveState = 'idle';
  // turning
  private turnTargetRot = 0; private turnTargetZ = V(); private turnVelocity = 0; private turnDiffAngle = 0; private turnPrevDiffAngle = 0;
  private modTurnTargetRot = 0; private modTurnTargetZ = V(); private modTurnVelocity = 0; private modTurnDiffAngle = 0;
  private turnBaseVelocity = 360; private modTurnBaseVelocity = 360; // pvTurnBaseVelocity = vector(16, 360, 12), .y
  /** pModelTargetNode's y rotation (it is only turned on reaching a model turn) */
  private modelTargetYaw = 0;
  // physics
  private game: BotGame; private collision: Collision; private collisionVert: Collision; private vertOffset: Vector3;
  private jumpTraj: Trajectory; private hitJump: Trajectory; private padTraj: Trajectory[]; private jump: Trajectory;
  private jumpSave: Trajectory | null = null; private jumpViaJumpPad = false; private gravity = CFG.gravity;
  private frameTime = 0;

  constructor(game: BotGame, index: number, actorClass: number, actor: BotActor) {
    this.game = game; this.index = index; this.actorClass = actorClass; this.actor = actor;
    const nn = String(index).padStart(2, '0');
    this.displayName = 'Bot Player ' + nn; this.proxyName = 'BAX_' + nn; this.netID = 'B0' + nn;
    // SetJump(pGravity, pJumpVelocity, pTerminalVelocity, 120)
    this.jumpTraj = this.jump = new Trajectory(-CFG.gravity, CFG.jumpVelocity, CFG.terminal, 120);
    this.hitJump = new Trajectory(-CFG.gravity, CFG.jumpVelocity / 2, CFG.terminal / 2, 120);
    this.padTraj = game.pads.map(p => new Trajectory(-CFG.gravity, p.spring, CFG.terminal, CFG.resolution)); // cWorld.plJumpPad[i][JP_TRAJ]
    const r = this.collisionRadius, n = 2;
    this.collision = new Collision(game.world, r, r + 12);
    this.collision.initValidation(r * 0.7, 1 / 6, 2.5);
    this.collisionVert = new Collision(game.world, r - n, r + 12);
    this.collisionVert.optSCP = false; this.collisionVert.friction = 0.8; this.collisionVert.incline = [50, 0.5];
    this.vertOffset = V(0, this.collisionHeight - (r - n), 0);
    this.ai = new BotAI(this, game);
    this.proxy = new ActorProxy(game.world, this.proxyName);
    this.setRunSpeed(CFG.ground.speed);
    this.deactivate();
  }

  setRunSpeed(s: number) { this.runSpeed = s; this.accel2D = s * 2; }
  /** SetSkill (C_Network.UpdateSession: the host's bot skill) */
  setSkill(v: number) { this.ai.setSkill(v); }
  setPosOffWorld() { this.position = V(this.index * -120, -100000, 0); }
  deactivate() {
    this.gameState = 'INACTIVE'; this.netID = '';
    this.setPosOffWorld(); this.rotation = 0;
    this.proxy.place(this.position, 0); this.proxy.set(false); this.actor.deactivate();
  }

  /** Activate(aID, aSpawnNode, aSpawnWeapon): the session ID, then Spawn */
  activate(id: string, spawnNode?: number, spawnWeapon?: number) { this.netID = id; this.spawn(spawnNode, spawnWeapon); }
  /** the inventory as ISC sends it: [plHealth, plAmmo, plWeaponInv] (1-based lists without the 0 slot) */
  get inventory() { return [this.health.slice(1), this.ammo.slice(1), this.weaponInv.slice(1)]; }
  /** Spawn(aSpawnNode, aSpawnWeapon) */
  spawn(spawnNode?: number, spawnWeapon?: number) {
    const g = this.game, nav = g.nav;
    this.spawnNode = spawnNode ?? g.getPlayerStart();
    this.spawnWeapon = spawnWeapon ?? random(4) + 1; // cGame.GetRandomWeapon
    this.curNavNode = this.spawnNode;
    this.health[1] = this.healthMax[1]; this.health[2] = 0;
    this.hitDisabled = true; this.damageMultiplier = 1.0; this.fatalHitFlag = false;
    this.navNodeData = nav.nodes.map(() => ({ timeStamp: g.now() })); // InitNav
    this.moverInUse = 0; this.cmdStack = [];
    this.ammo = [0, 0, 0, 0, 0, 0]; this.weaponInv = [0, 1, 0, 0, 0, 0];
    this.switchWeapon(this.spawnWeapon);
    this.weaponInv[this.weaponCurIdx] = 1;
    this.ammo[this.weaponCurIdx] = WEAPONS[this.weaponCurIdx].itemValue; // cItemSys.plItemDef[#WEAPON][i][#value]
    this.prevNavNode = this.curNavNode;
    const node = nav.nodes[this.curNavNode];
    this.position = node.position.clone();
    const adjacent = node.target.length ? node.target[0] : node.connect.length ? node.connect[0] : this.curNavNode;
    const adjacentPos = nav.nodes[adjacent].position.clone(); adjacentPos.y = this.position.y;
    this.controlYaw = pointYaw(this.position, adjacentPos, this.controlYaw);
    this.rotation = this.controlYaw; this.modRotation = this.rotation; // NormalizeRotY
    this.targetPos = this.position.clone().add(V(1, 0, 1)); this.distToTarget = 100000;
    if (this.jumpViaJumpPad) { this.jump = this.jumpSave!; this.jumpSave = null; this.jumpViaJumpPad = false; }
    this.fallHeight = 0; this.positionState = 'GROUND';
    this.moveDirection = 'forward'; this.moveDirectionPrev = this.moveDirection; this.walk = false; this.triggerRunAnim = false;
    this.modTurnLocked = true; this.modTurnLockSwitching = 0; this.modelYaw = this.rotation;
    this.cmd('idle');
    this.taskState = 'none'; this.sendFireStart = false;
    this.groundNormal = V(0, 1, 0); this.groundPosition = this.position.clone().sub(V(0, this.collisionHeight, 0));
    this.binSpaceXYZ = nav.binSpaceXYZ(this.position);
    this.spawnTimer = 0; this.spawnDuration = GAME_STATE_INTERVAL.Spawn;
    this.actor.spawn(this.position, this.groundPosition, this.rotation);
    this.actor.playMotion('Idle_Rest');
    this.gameState = 'SPAWN';
    this.ai.spawn();
    this.proxy.place(this.position, this.rotation); this.proxy.set(true);
  }

  stampNode(i: number) { if (this.navNodeData[i]) this.navNodeData[i].timeStamp = this.game.now(); }
  pushCmd(c: string, a1?: unknown, a2?: unknown) { this.cmdStack.unshift([c, a1, a2]); }
  popCmd() { const c = this.cmdStack.shift(); if (!c) return false; this.cmd(c[0], c[1], c[2]); return true; }
  clearCmdStack() {
    if (this.debug && this.cmdStack.length > 0) console.log(`clBot[${this.index}].ClearCmdStack: ${lstr(this.cmdStack)}`);
    this.cmdStack = [];
  }
  /** for cMissileSys: the ray from the owner's centre at #PREPMOVE (#BOT) */
  get center() { return this.position; }
  cullProxy() { this.proxy.set(false); }
  unCullProxy() { if (this.gameState === 'DEAD' || this.gameState === 'INACTIVE') return; this.proxy.set(true); }

  /** Pickup(alItemTypeIndex, aCount) */
  pickup(type: number, idx: number, count: number): boolean {
    if (type === 1) {
      if (this.health[idx] >= this.healthMax[idx]) return false;
      this.health[idx] = Math.min(this.healthMax[idx], this.health[idx] + count);
    } else if (type === 2) {
      if (idx >= 2 && idx <= 5) {
        if (this.ammo[idx] >= this.ammoMax[idx]) return false;
        this.ammo[idx] = Math.min(this.ammoMax[idx], this.ammo[idx] + count);
      }
    } else if (type === 3) {
      if (this.weaponInv[idx] === 1 && this.ammo[idx] >= this.ammoMax[idx]) return false;
      if (this.weaponInv[idx] === 0) { this.weaponInv[idx] = 1; this.switchWeapon(idx); }
      this.pickup(2, idx, count);
    }
    return true;
  }
  /** DropItem(#CURRENTWEAPON) */
  dropItem() { this.game.placeAux(this.weaponCurIdx, this.position.clone(), this.ammo[this.weaponCurIdx]); }
  switchWeapon(idx: number) {
    this.weaponCurIdx = idx; this.weaponNextIdx = 0; this.fireTimer = 0;
    this.actor.switchWeapon(idx);
    if (this.weaponCurIdx > 1) this.game.exec?.('WEAPON', this.netID, this.weaponCurIdx);
  }
  /** FireWeapon: 1 fired, 0 no ammo, -1 / -2 the enemy is outside the aim / sight cone */
  fireWeapon(): number {
    if (this.ammo[this.weaponCurIdx] === 0) return 0;
    const firePos = this.actor.fireWeaponBotPrep();
    const dir = this.ai.aimWeapon(this.weaponCurIdx, firePos);
    this.firePos = firePos.clone(); this.fireDirN = dir.clone();
    if (this.sendFireStart) { this.game.exec?.('FIRESTART', this.netID, [this.game.now(), this.firePos.clone(), this.fireDirN.clone()]); this.sendFireStart = false; }
    switch (this.ai.aimWeaponStatus) {
      case 'INSIDEAIMCONE':
        this.game.launch(this.weaponCurIdx, firePos.clone().addScaledVector(dir, 1), dir, this);
        this.actor.playSound('fire');
        this.ammo[this.weaponCurIdx] = Math.max(0, this.ammo[this.weaponCurIdx] - 1);
        return 1;
      case 'OUTSIDEAIMCONE': this.actor.flareOff(); return -1;
      case 'OUTSIDESIGHTCONE': this.actor.flareOff(); return -2;
    }
    return 0; // (#none cannot happen: AimWeapon always sets a status)
  }

  cmd(c: string, a1?: any, a2?: any) {
    this.cmdCurrent = [c, a1, a2];
    if (this.debug) { this.cmdHistory.push([c, a1, a2, longTime()]); if (this.cmdHistory.length > 50) this.cmdHistory.shift(); }
    const nav = this.game.nav, anim = (m: Motion, f?: boolean) => this.actor.playMotion(m, f);
    switch (c) {
      case 'idle': case 'STAND':
        this.speed2D = 0; this.maxSpeed2D = 0; this.velocity2D = V(); this.velocity2DN = V(); this.frameVelocity2D = V(); this.frameVelocityY.y = 0;
        this.turnState = 'stop'; this.modTurnState = 'stop'; this.modTurnLockSwitching = 0;
        if (this.positionState !== 'AIR') this.moveState = 'idle';
        if (c === 'idle') { this.taskState = 'none'; anim('Idle_Rest'); } else anim('Idle_Ready');
        break;
      case 'DIE': {
        if (this.positionState !== 'AIR') {
          this.speed2D = 0; this.maxSpeed2D = 0; this.velocity2D = V(); this.velocity2DN = V(); this.frameVelocity2D = V(); this.frameVelocityY.y = 0;
        }
        this.turnState = 'stop'; this.modTurnState = 'stop'; this.modTurnLockSwitching = 0;
        this.moveState = 'idle'; this.taskState = 'none'; this.gameState = 'DEAD';
        this.timer = 0; this.deathStage = 1;
        this.deathDuration = GAME_STATE_INTERVAL.deathFall;
        anim(['', 'DeathF', 'DeathB', 'DeathL', 'DeathR', 'DeathF'][a1 as number]);
        this.ai.cmd('DIE');
        break;
      }
      case 'WAITFOREXIT': this.taskState = 'WAITFOREXIT'; break;
      case 'TURNTHENRUNTO': this.targetPos = (a1 as Vector3); this.pushCmd('RUNTO', this.targetPos); this.cmd('TURNTO', this.targetPos); break;
      case 'TURNTHENJUMPTO': this.targetPos = (a1 as Vector3); this.pushCmd('jump'); this.cmd('TURNTO', this.targetPos); break;
      case 'TURNTO': {
        const t = V((a1 as Vector3).x, this.position.y, (a1 as Vector3).z); // pControlNode.transform.position.y
        // SafePointAt(pTargetNode, ...): pTargetNode sits at pvPosition with pvRotation
        const ty = pointYaw(this.position, t, this.rotation);
        this.turnTargetZ = fwd(ty).negate(); this.turnTargetRot = Vec2Rot2D(fwd(ty));
        let dist = this.turnTargetRot - Vec2Rot2D(fwd(this.controlYaw));
        if (dist > 180) dist = -(360 - dist); else if (dist < -180) dist = -(-360 - dist);
        this.turnVelocity = Sign(dist) * this.turnBaseVelocity;
        this.turnDiffAngle = 100000; this.turnPrevDiffAngle = 0;
        if (Math.abs(dist) > 10 && this.speed2D === 0) {
          if (this.turnVelocity > 0) anim('TurnL');
          if (this.turnVelocity < 0) anim('TurnR');
        }
        if (Math.abs(dist) > 150) {
          if (this.debug) console.log(`clBot[${this.index}] turn around, pSpeed2D: old=${this.speed2D} new=${this.speed2D / 16}`);
          this.speed2D /= 16;
        }
        this.turnState = 'TURNTO';
        break;
      }
      case 'TURNMODELTO': {
        if (this.modTurnLockSwitching !== 0) return;
        this.modTurnLocked = false;
        const t = V((a1 as Vector3).x, this.position.y, (a1 as Vector3).z);
        this.modRotation = Vec2Rot2D(fwd(this.modelYaw));
        this.modelTargetYaw = pointYaw(this.position, t, this.modelTargetYaw);
        this.modTurnTargetZ = fwd(this.modelTargetYaw).negate(); this.modTurnTargetRot = Vec2Rot2D(fwd(this.modelTargetYaw));
        let dist = this.modTurnTargetRot - this.modRotation;
        if (dist > 180) dist = -(360 - dist); else if (dist < -180) dist = -(-360 - dist);
        this.modTurnVelocity = Sign(dist) * this.modTurnBaseVelocity;
        this.modTurnDiffAngle = 100000;
        this.modTurnState = 'TURNMODELTO';
        break;
      }
      case 'SWITCHMODTURN_LOCK':
        if (this.modTurnLockSwitching !== 0) return;
        this.cmd('TURNMODELTO', this.position.clone().add(fwd(this.controlYaw)));
        this.modTurnLockSwitching = 'LOCKMODTURN';
        break;
      case 'SWITCHMODTURN_UNLOCK':
        if (this.modTurnLockSwitching !== 0) return;
        this.cmd('TURNMODELTO', this.position.clone().add(fwd(this.modelYaw)));
        this.modTurnLockSwitching = 'UNLOCKMODTURN';
        break;
      case 'RUNTO': {
        this.targetPos = (a1 as Vector3);
        const t2 = this.targetPos.clone(); t2.y = this.position.y;
        this.controlYaw = pointYaw(this.position, t2, this.controlYaw); // SafePointAt(pControlNode, pvTargetPos2D)
        if (this.positionState !== 'AIR') this.velocity2DN = fwd(this.controlYaw);
        this.distToTarget = 100000;
        this.maxSpeed2D = this.walk ? this.runSpeed / 2 : this.runSpeed;
        this.triggerRunAnim = true; this.moveState = 'RUNTO';
        break;
      }
      case 'jump': {
        this.position.y = this.jump.launch(this.position.y, false);
        this.positionState = 'AIR'; this.preAirMoveState = this.moveState; this.moveState = 'jump';
        const lTarget = nav.nodes[this.curNavNode].target;
        if (lTarget.length >= 1) this.nextNavNode = lTarget[random(lTarget.length) - 1];
        this.ai.getNextNavNode();
        this.velocity2D = this.velocity2DN.clone().multiplyScalar(this.speed2D);
        anim(this.velocity2D.length() > 10 ? 'Jump_Run' : 'Jump_Stand');
        this.game.exec?.('jump', this.netID, 1);
        break;
      }
      case 'HITJUMP':
        this.jumpSave = this.jump; this.jump = this.hitJump; this.jumpViaJumpPad = true;
        this.velocity2D = (a1 as Vector3).clone(); this.velocity2D.y = 0;
        this.frameVelocity2D = this.velocity2D.clone().multiplyScalar(this.frameTime);
        this.position.y = this.jump.launch(this.position.y, false);
        this.positionState = 'AIR'; this.preAirMoveState = this.moveState; this.moveState = 'jump';
        this.nextNavNode = this.curNavNode;
        break;
      case 'JumpPadLaunch': {
        const padIdx = a1 as number, pad = this.game.pads[padIdx - 1];
        this.jumpSave = this.jump; this.jump = this.padTraj[padIdx - 1]; this.jumpViaJumpPad = true;
        this.velocity2D = pad.accel.clone(); // ilk(tJumpPad[4]) = #vector
        this.frameVelocity2D = this.velocity2D.clone().multiplyScalar(this.frameTime);
        this.position.y = this.jump.launch(this.position.y, false);
        this.positionState = 'AIR'; this.preAirMoveState = this.moveState; this.moveState = 'jump';
        if (this.gameState !== 'DEAD') { anim('RunF'); anim('Jump_Run'); }
        const padNode = nav.jumpPad2NavNode[padIdx];
        let warn = false;
        if (this.curNavNode === padNode) {
          const lTarget = nav.nodes[this.curNavNode].target;
          if (lTarget.length >= 1) { this.nextNavNode = lTarget[random(lTarget.length) - 1]; this.ai.getNextNavNode(); }
          else { warn = true; this.nextNavNode = 0; if (this.ai.pathTask !== 'none') this.ai.cmd('CLEARPATH'); }
          this.stampNode(this.curNavNode);
        } else if (padNode) {
          const lTarget = nav.nodes[padNode].target;
          if (lTarget.length >= 1) this.nextNavNode = lTarget[random(lTarget.length) - 1]; else { warn = true; this.nextNavNode = 0; }
          this.curNavNode = padNode; this.stampNode(padNode);
          if (this.ai.pathTask !== 'none') this.ai.cmd('CLEARPATH');
        }
        if (warn) console.log(`WARNING: clBot[${this.index}].Cmd(#JUMPPADLAUNCH) cNavNet.plNavNode[${padNode}] missing plTarget info`);
        this.actor.playSound('jumppad');
        this.game.exec?.('jump', this.netID, 2);
        break;
      }
      case 'FALL': {
        this.position.y = this.positionPrev.y;
        this.position.y = this.jump.launch(this.position.y, true);
        this.positionState = 'AIR';
        this.velocity2D = this.velocity2DN.clone().multiplyScalar(this.speed2D);
        this.preAirMoveState = this.moveState; this.moveState = 'FALL';
        const lTarget = nav.nodes[this.prevNavNode].target;
        if (lTarget.length >= 1) {
          this.nextNavNode = lTarget[random(lTarget.length) - 1];
          if (this.debug) console.log(`clBot[${this.index}] Fall: pNextNavNode = ${this.nextNavNode}`);
        }
        break;
      }
      case 'ENTERMOVER': {
        this.nextNavNode = 0;
        const lTarget = nav.nodes[this.curNavNode].target;
        if (lTarget.length >= 1) this.nextNavNode = lTarget[random(lTarget.length) - 1];
        this.cmd('STAND');
        if (this.nextNavNode === 0) this.cmd('WAITFOREXIT');
        else {
          this.targetPos = nav.nodes[this.nextNavNode].position;
          this.pushCmd('WAITFOREXIT');
          this.cmd('TURNTO', this.targetPos);
          if (!this.modTurnLocked) this.cmd('SWITCHMODTURN_LOCK');
        }
        break;
      }
      case 'RUNNAVNETWORK': this.moveState = 'RUNTO'; this.taskState = 'RUNNAVNETWORK'; break;
      case 'fire':
        this.fireTimer = this.fireInterval[this.weaponCurIdx];
        if (!this.ai.movingRangeAttackActive) {
          const m = [, , 'Biggun_Burst', 'Biggun_Burst', 'Biggun_Aimed', 'Rifle_Aimed'][this.weaponCurIdx];
          if (m) anim(m);
        }
        this.firing = true; this.sendFireStart = true;
        this.actor.fireStart();
        break;
      case 'ENDFIRE': this.firing = false; this.actor.fireStop(); this.game.exec?.('FIRESTOP', this.netID); break;
      case 'RUNFIREON': anim({ forward: 'RunF_Fire', back: 'RunB_Fire', left: 'RunL_Fire', right: 'RunR_Fire', STOPPED: '' }[this.moveDirection]); break;
      case 'RUNFIREOFF': anim({ forward: 'RunF', back: 'RunB', left: 'RunL', right: 'RunR', STOPPED: '' }[this.moveDirection]); break;
      case 'SwitchWeapon': // (not used by the AI; #WEAPON_SWITCH is not in the motion list, so PlayMotion only reports an error)
        this.speed2D = 0; this.moveState = 'SwitchWeapon'; this.weaponNextIdx = a1 as number;
        anim('WEAPON_SWITCH'); this.delayDuration = 0; this.delayTimer = 0;
        break;
      default: console.log(`clBot[${this.index}].Cmd() ERROR: unknown command: ${c}`);
    }
  }

  step(dt: number) {
    if (this.gameState === 'INACTIVE') return;
    const g = this.game, nav = g.nav, ai = this.ai;
    this.frameTime = dt;
    this.cullProxy();
    this.positionPrev.copy(this.position);
    if (this.turnState === 'TURNTO') {
      this.rotation += this.turnVelocity * dt; this.controlYaw = this.rotation;
      if (this.positionState !== 'AIR') this.velocity2DN = fwd(this.controlYaw);
      this.turnPrevDiffAngle = this.turnDiffAngle;
      this.turnDiffAngle = angleBetween(this.turnTargetZ, fwd(this.controlYaw).negate());
      if (this.turnDiffAngle >= this.turnPrevDiffAngle) {
        this.rotation = this.turnTargetRot; this.controlYaw = this.rotation; this.turnState = 'stop';
        if (this.taskState === 'RUNNAVNETWORK' && this.positionState !== 'AIR') this.popCmd();
      }
    }
    if (this.modTurnState === 'TURNMODELTO') {
      this.modRotation += this.modTurnVelocity * dt; this.modelYaw = this.modRotation;
      if (this.modTurnLockSwitching === 'LOCKMODTURN') { this.modTurnTargetZ = fwd(this.controlYaw).negate(); this.modTurnTargetRot = Vec2Rot2D(fwd(this.controlYaw)); }
      this.modTurnDiffAngle = angleBetween(this.modTurnTargetZ, fwd(this.modelYaw).negate());
      if (this.modTurnDiffAngle <= this.modTurnBaseVelocity * dt * 2) {
        this.modRotation = this.modTurnTargetRot; this.modelYaw = this.modRotation; this.modelTargetYaw = this.modRotation;
        this.modTurnState = 'stop';
        if (this.modTurnLockSwitching === 'LOCKMODTURN') { this.modTurnLocked = true; this.modTurnLockSwitching = 0; }
        else if (this.modTurnLockSwitching === 'UNLOCKMODTURN') { this.modTurnLocked = false; this.modTurnLockSwitching = 0; }
        if (this.fireOnTurnCompletion) { this.fireOnTurnCompletion = false; this.cmd('fire'); }
      }
    }
    // cEngine.ScenegraphBarrierOn(): the barriers are always in this port's collision world
    this.flagArrivedAtTarget = false;
    if (this.moveState === 'RUNTO') {
      this.speed2D = Math.min(this.maxSpeed2D, this.speed2D + this.accel2D * dt);
      this.frameVelocity2D = this.velocity2DN.clone().multiplyScalar(this.speed2D * dt);
      this.position = this.collision.test(dt, this.position, this.frameVelocity2D);
      if (this.gameState !== 'DEAD') { this.collisionCorrection = this.collision.validateStep(dt, this.position).clone(); this.position.add(this.collisionCorrection); }
      this.prevDistToTarget = this.distToTarget;
      this.distToTarget = Math.round(this.position.distanceTo(this.targetPos));
      if (ai.strafeActive) { if (this.distToTarget < this.speed2D * dt * 2) this.flagArrivedAtTarget = true; }
      else if (this.distToTarget < this.targetDistThreshold) this.flagArrivedAtTarget = true;
      if (!this.flagArrivedAtTarget && ai.attackState === 'none') {
        this.travelVelocity = this.position.clone().sub(this.positionPrev).divideScalar(dt);
        if (this.travelVelocity.length() < this.speed2D * this.stoppedSpeedPercent) {
          this.stoppedTimer += dt;
          if (this.stoppedTimer > this.stoppedTimeMax) {
            if (this.debug) console.log(`clBot[${this.index}] stopped, AI: #FINDNEARESTNAVNODE`);
            ai.cmd('FINDNEARESTNAVNODE', 'self', this);
          }
        } else this.stoppedTimer = 0;
      }
    } else if (this.moveState === 'jump' || this.moveState === 'FALL') {
      this.frameVelocity2D = this.velocity2D.clone().multiplyScalar(dt);
    }
    switch (this.taskState) {
      case 'RUNNAVNETWORK':
        if (this.firing) {
          this.fireTimer += dt;
          if (this.fireTimer > this.fireInterval[this.weaponCurIdx]) {
            this.fireTimer = 0;
            const r = this.fireWeapon();
            if (r === 0) {
              const w = ai.selectWeapon('HASAMMO');
              if (w) this.switchWeapon(w); else { ai.cmd('SEEKWEAPONORAMMO'); this.flagArrivedAtTarget = false; }
              console.log(`clBot[${this.index}].FireWeapon() = 0, pAI.SelectWeapon(#HASAMMO) = ${w}`);
            } else if (r === -2) ai.cmd('ENDATTACK'); // (-1 falls through to the empty case (-1): in Lingo)
          }
        }
        if (this.flagArrivedAtTarget) {
          if (!ai.strafeActive) {
            this.stampNode(this.curNavNode);
            const node = nav.nodes[this.curNavNode];
            if (node.type === 'JUMPSPOT') { if (node.subType !== 'jumppad') this.cmd('jump'); }
            else if (node.type === 'LIFTCENTER') {
              this.moverInUse = 0; // cWorld.CheckTriggers(me): the first mover whose model we stand on and that waits for #TOUCH
              g.movers.forEach((m, i) => { if (m.touch(this.groundModel)) this.moverInUse = i + 1; });
              if (this.moverInUse !== 0) this.cmd('ENTERMOVER');
            } else {
              const next = ai.getNextNavNode();
              if (next) {
                this.prevNavNode = this.curNavNode; this.curNavNode = next;
                let targetPos: Vector3;
                if (ai.endOfPath) {
                  const p = ai.path, last = nav.nodes[p[p.length - 1]].position;
                  if (p.length === 1) targetPos = last.clone().add(last.clone().sub(this.position).normalize().multiplyScalar(this.targetDistThreshold));
                  else targetPos = last.clone().add(last.clone().sub(nav.nodes[p[p.length - 2]].position).normalize().multiplyScalar(this.targetDistThreshold));
                  ai.endOfPath = false;
                } else targetPos = nav.nodes[this.curNavNode].position;
                this.cmd('TURNTHENRUNTO', targetPos);
              } else ai.cmd('FINDNEARESTNAVNODE', 'self', this);
            }
          } else {
            if (++ai.strafeAreaIdx > ai.strafeAreaPos.length) ai.strafeAreaIdx = 1;
            this.cmd('TURNTHENRUNTO', ai.strafeAreaPos[ai.strafeAreaIdx - 1]);
          }
        }
        break;
      case 'WAITFOREXIT':
        if (g.movers[this.moverInUse - 1]?.state === 'wait') {
          this.taskState = 'RUNNAVNETWORK';
          if (this.nextNavNode !== 0) {
            this.prevNavNode = this.curNavNode; this.curNavNode = this.nextNavNode; this.nextNavNode = 0;
            this.cmd('RUNTO', nav.nodes[this.curNavNode].position);
          } else ai.cmd('FINDNEARESTNAVNODE', 'self', this);
        }
        break;
      case 'SwitchWeapon':
        if ((this.delayTimer += dt) > this.delayDuration) { this.delayDuration = 0; this.switchWeapon(this.weaponNextIdx); }
        break;
    }
    // vertical collision (plCollisionMask[2])
    const off = this.vertOffset, vert = this.collisionVert;
    if (this.positionState === 'GROUND') {
      this.position = vert.test(dt, this.position.clone().sub(off), V(-0.0001, -this.gravity * dt, -0.0001)).add(off);
      this.collisionVertDownward = true;
    } else if (this.positionState === 'AIR') {
      this.frameVelocityY.y = this.jump.getPosY(dt) - this.position.y;
      const vy = this.frameVelocityY.y;
      if (Math.abs(vy) < this.frameVelocityY.x) this.collisionVertDownward = true;
      else if (vy < 0) { this.position = vert.test(dt, this.position.clone().sub(off), this.frameVelocityY).add(off); this.collisionVertDownward = true; } // + pvLandingOffset (VOID)
      else { this.position = vert.test(dt, this.position.clone().add(off), this.frameVelocityY).sub(off); this.collisionVertDownward = false; }
      const lower = this.collision.test(dt, this.positionPrev.clone().sub(off), this.frameVelocity2D);
      this.position.x = lower.x; this.position.z = lower.z;
      this.position.add(this.collisionCorrection);
    }
    if (vert.status1 === 'NOHIT') {
      console.log(`clBot[${this.index}] pCollisionVert.plStatus[1] = #NOHIT`);
      this.position.copy(this.positionLastValid); this.positionPrev.copy(this.positionLastValid);
      this.invalidPositionCnt++;
      if (this.invalidPositionCnt > 2) this.positionLastValid.y += 6;
      if (this.invalidPositionCnt > 12) this.positionLastValid = V(59.07, -496.87, -1059.1).add(V(0, 39, 0));
    } else {
      if (!(Math.abs(this.frameVelocityY.y) < 0.001 && this.positionState === 'AIR') && vert.org) {
        this.groundPosition = vert.org.position.clone(); this.groundNormal = vert.org.normal.clone();
      }
      this.positionLastValid.copy(this.position); this.invalidPositionCnt = 0;
    }
    if (!this.collisionVertDownward && !(Math.abs(this.frameVelocityY.y) < 0.001 && this.positionState === 'AIR')) {
      const h = g.world.ray(this.position, V(0, -1, 0));
      if (h) { this.groundPosition.y = h.position.y; this.groundNormal = h.normal.clone(); }
    }
    if (vert.status2 === 'CONTACT') {
      this.groundModel = vert.scpHit!.model;
      if (this.positionState === 'AIR') {
        if (this.frameVelocityY.y <= 0) {
          if (ai.strafeActive) ai.cmd('ENDATTACK');
          this.fallHeight = this.jump.land(this.position.y);
          this.positionState = 'GROUND'; this.frameVelocityY.y = 0;
          if (this.jumpViaJumpPad) { this.jump = this.jumpSave!; this.jumpSave = null; this.jumpViaJumpPad = false; }
          this.stampNode(this.curNavNode);
          if (this.gameState !== 'DEAD') {
            this.moveState = this.preAirMoveState;
            if (this.preAirMoveState !== 'RUNTO') this.moveState = 'RUNTO';
            if (this.nextNavNode !== 0) {
              this.curNavNode = this.nextNavNode; this.nextNavNode = 0;
              this.cmd('TURNTHENRUNTO', nav.nodes[this.curNavNode].position);
            } else if (this.moveState !== 'idle') ai.cmd('FINDNEARESTNAVNODE', 'self', this);
          }
          if (this.fallHeight > g.fatalFallHeight) this.hit(10, 200, 1, null, WORLD_SOURCE);
          this.frameVelocity2D = V();
          this.velocity2DN = fwd(this.controlYaw);
        } else {
          if (this.jumpViaJumpPad) { this.jump = this.jumpSave!; this.jumpSave = null; this.jumpViaJumpPad = false; }
          this.position.y = this.jump.launch(this.position.y, true); // hit the ceiling
          this.positionState = 'AIR';
        }
      }
    } else if (this.positionState === 'GROUND') this.cmd('FALL');
    // cEngine.ScenegraphBarrierOff()
    const pad = g.pads.findIndex(p => p.model === this.groundModel);
    if (pad >= 0 && this.positionState === 'GROUND') this.cmd('JumpPadLaunch', pad + 1);
    this.binSpaceXYZ = nav.binSpaceXYZ(this.position);
    switch (this.gameState) {
      case 'LIVE':
        ai.step(dt);
        this.proxy.place(this.position, this.rotation); // C_Actor.Step_Bot: the proxies follow pvPosition / pvRotation
        this.actor.stepBot(dt);
        break;
      case 'SPAWN': {
        this.spawnTimer += dt;
        let bld = Math.round(this.spawnTimer / this.spawnDuration * 100);
        this.actor.spawnFxStep?.(dt, this.spawnTimer > this.spawnDuration - 1.0);
        if (this.spawnTimer > this.spawnDuration) {
          if (g.exec) g.exec('ENDSPAWN', this.netID, this.spawnNode); else g.nav.releasePlayerStart(this.spawnNode); // cServer.Exec(#ENDSPAWN)
          bld = 100; this.hitDisabled = false; this.actor.spawnFxExpire?.();
          this.cmd('RUNNAVNETWORK'); this.gameState = 'LIVE';
        }
        this.actor.setBlend(bld);
        break;
      }
      case 'DEAD':
        this.timer += dt;
        if (this.deathStage === 1) {
          if (this.timer > this.deathDuration) {
            this.timer = 0; this.deathDuration = GAME_STATE_INTERVAL.deathLay; this.deathStage = 2;
            g.frag(this.fragSource.netID, this.netID);
            this.fragSource.enemyKilled?.(this);
            this.dropItem();
            this.actor.setBlend(0, 'WEAPONONLY');
          }
        } else if (this.deathStage === 2) {
          if (this.timer > this.deathDuration) { this.timer = 0; this.deathDuration = GAME_STATE_INTERVAL.deathFade; this.deathStage = 3; }
        } else if (this.deathStage === 3) {
          this.actor.setBlend(100 - Math.round(this.timer / this.deathDuration * 100), 'ACTORONLY');
          if (this.timer > this.deathDuration) { this.timer = 0; this.deathDuration = 0; this.deathStage = 0; if (g.exec) g.exec('respawn', this.netID); else this.spawn(); } // cServer.Exec(#respawn)
        }
        break;
    }
    this.unCullProxy();
    // pControlNode / pTargetNode / pActorModelNode
    this.controlYaw = this.rotation;
    this.modelYaw = this.modTurnLocked ? this.rotation : this.modRotation;
    this.actor.setNode(this.position, this.modelYaw);
    const mf = fwd(this.modelYaw), cf = fwd(this.controlYaw);
    const ang = angleBetween(mf, cf) * Sign(mf.clone().cross(cf).y);
    this.moveDirectionPrev = this.moveDirection;
    if (ang >= 0) this.moveDirection = ang >= 45 && ang < 135 ? 'left' : ang >= 135 ? 'back' : 'forward';
    else this.moveDirection = ang <= -45 && ang > -135 ? 'right' : ang <= -135 ? 'back' : 'forward';
    if (this.moveDirection !== this.moveDirectionPrev && this.positionState === 'GROUND') {
      if (this.debug) console.log(`clBot[${this.index}] move direction change, pSpeed2D: old=${this.speed2D} new=${this.speed2D / 8}`);
      this.speed2D /= 8;
      if (this.speed2D > 0.0001) this.triggerRunAnim = true;
    }
    if (this.triggerRunAnim) {
      this.triggerRunAnim = false;
      const d = this.moveDirection as Exclude<MoveDir, 'STOPPED'>;
      if (this.walk) this.actor.playMotion({ forward: 'WalkF', back: 'WalkB', left: 'WalkL', right: 'WalkR' }[d]);
      else if (ai.movingRangeAttackActive && ai.attackState === 'ATTACK') this.actor.playMotion({ forward: 'RunF_Fire', back: 'RunB_Fire', left: 'RunL_Fire', right: 'RunR_Fire' }[d]);
      else this.actor.playMotion({ forward: 'RunF', back: 'RunB', left: 'RunL', right: 'RunR' }[d]);
    }
  }

  hit(weapon: number, damage: number, proxy: number, push: Vector3 | null, source: HitSource) {
    if (this.hitDisabled || this.gameState !== 'LIVE') return;
    if (!proxy) proxy = 1;
    let special = 0; // nSpecialHit
    if (weapon === 4) this.speed2D /= 2; // (case 1: 2: 3: are empty)
    else if (weapon === 5) {
      if (proxy === 5) { proxy = random(4); damage = 100; special = 1; this.game.print('HEADSHOT!'); this.actor.playSound('HEADSHOT'); }
      this.speed2D /= 2;
    }
    if (push) {
      const p = push.clone(); p.y = 0; p.normalize();
      if (this.positionState === 'GROUND') { this.cmd('ENDFIRE'); this.cmd('HITJUMP', p.multiplyScalar(damage * HIT_PUSH_VECTOR_FACTOR)); }
    }
    const dmg = damage * this.damageMultiplier;
    if (this.health[2] > 0) {
      this.health[2] = Math.round(this.health[2] - dmg);
      if (this.health[2] < 0) { this.health[1] = Math.max(0, this.health[1] + this.health[2]); this.health[2] = 0; }
    } else this.health[1] = Math.max(0, Math.round(this.health[1] - dmg));
    this.ai.eventHit(dmg, source);
    if (this.health[1] <= 0) {
      this.health[1] = 0; this.gameState = 'DEAD'; this.hitDisabled = true; this.fatalHitFlag = true;
      this.cmd('DIE', proxy);
      this.actor.playSound('DEATH');
      const verbIdx = this.game.killVerbIdx?.() ?? 0;
      this.game.print(`${source.displayName} ${this.game.killVerb(verbIdx || undefined)} ${this.displayName}!`);
      this.fragSource = source;
      this.game.exec?.('FRAGGED', this.netID, this.fragSource.netID, [proxy, verbIdx, special]);
      return;
    }
    this.actor.playSound('GRUNT');
    this.actor.playMotion(['', 'HitF', 'HitB', 'HitL', 'HitR', 'HitF'][proxy], true);
  }

  enemyKilled(fragged: Entity) {
    if (this.ai.attackState === 'ATTACK' && this.ai.enemyEntity === fragged) this.ai.cmd('ENDATTACK');
  }
}

// ---------------------------------------------------------------- C_BotSkill

interface Skill {
  selfPreservation: boolean; selfPreservationPct: number; sightRadius: number; peripheralVision: number; sightInterval: number;
  enemyNotInViewInterval: number; hearingRadius: number; nearRadius: number; enemyEntitySelectInterval: number;
  canStrafe: boolean; strafePct: number; strafeAreaRadiusMin: number; strafeAreaRadiusMax: number;
  modelTurnDistance: number; modelTurnInterval: number; modelTurnAttackInterval: number;
  movingRangeAttack: boolean; movingRangeAttackPct: number; targettedAimPct: number; aimErrorFactor: number; aimErrorMotionFactor: number;
  aimConeAngleMax: number; attackIntervalMin: number; attackIntervalMax: number; timeBetweenAttacks: number; hasRangedAttack: boolean; sightBeforeAttack: boolean;
}
const S = (a: (number | boolean)[]): Skill => {
  const k = ['selfPreservation', 'selfPreservationPct', 'sightRadius', 'peripheralVision', 'sightInterval', 'enemyNotInViewInterval', 'hearingRadius',
    'nearRadius', 'enemyEntitySelectInterval', 'canStrafe', 'strafePct', 'strafeAreaRadiusMin', 'strafeAreaRadiusMax', 'modelTurnDistance',
    'modelTurnInterval', 'modelTurnAttackInterval', 'movingRangeAttack', 'movingRangeAttackPct', 'targettedAimPct', 'aimErrorFactor',
    'aimErrorMotionFactor', 'aimConeAngleMax', 'attackIntervalMin', 'attackIntervalMax', 'timeBetweenAttacks', 'hasRangedAttack', 'sightBeforeAttack'];
  return Object.fromEntries(k.map((n, i) => [n, a[i]])) as unknown as Skill;
};
/** C_BotSkill.SetBotSkill 1..5 (1 - Recruit, 2 - Soldier, 3 - Mercenary, 4 - Warrior, 5 - Champion) */
export const BOT_SKILL: Skill[] = [S([]),
  S([false, 0, 1680, 70, 1.5, 10.0, 240, 120, 1.25, false, 0, 70, 100, 240, 1.6, 0.8, false, 0, 0, 2.0, 1.8, 30, 1.0, 2.0, 1.5, true, false]),
  S([true, 10, 1800, 80, 1.25, 8.0, 300, 140, 1.0, true, 30, 70, 100, 360, 1.4, 0.7, true, 40, 15, 1.9, 1.7, 30, 0.5, 3.0, 0.5, true, true]),
  S([true, 20, 1920, 90, 1.0, 6.0, 360, 160, 0.75, true, 50, 70, 100, 480, 1.2, 0.6, true, 50, 30, 1.8, 1.6, 30, 0.75, 3.0, 0, true, true]),
  S([true, 30, 2040, 90, 0.75, 4.0, 420, 180, 0.5, true, 70, 70, 100, 600, 1.0, 0.5, true, 60, 45, 1.7, 1.5, 30, 0.75, 4.0, 0, true, true]),
  S([true, 40, 2160, 90, 0.5, 4.0, 480, 200, 0.25, true, 90, 70, 100, 720, 0.8, 0.4, true, 70, 60, 1.6, 1.4, 30, 0.75, 5.0, 0, true, true]),
];
const AIM_OFFSET = {
  default: [V(), V(), V(0, 12, 0), V(0, 12, 0), V(0, 12, 0), V(0, 12, 0)],
  TARGETTED: [V(), V(), V(0, 12, 0), V(0, 12, 0), V(0, -19, 0), V(0, 33, 0)],
};
const TARGETTED_AIM_FACTOR = [0, 1.0, 1.0, 1.0, 1.4, 0.4];

// ---------------------------------------------------------------- C_BotAI

type SortedList = [number, number][]; // a sorted Lingo property list: [distance, enemy index]
const sortList = (l: SortedList) => l.sort((a, b) => a[0] - b[0]);

export class BotAI {
  skill = 0; s!: Skill; aimErrorMax: number[] = []; aimErrorHalf: number[] = [];
  attitude: 'HATE' | 'FEAR' = 'HATE';
  entityInRange: SortedList = []; entityInView: SortedList = []; entityInAim: SortedList = [];
  sightTimer = 0; scan = false; scanIdx = 0; enemyInView = false; enemyNotInViewTimer = 0;
  enemyEntities: Entity[] = []; enemyEntitySelectTimer = 0; enemyEntity: Entity | null = null; enemyIndex = 0; enemyDistance = 0;
  hitRecord: number[] = [];
  path: number[] = []; pathTask = 'none'; pathLoop = false; pathTargetNode = 0; pathIdx = 0; endOfPath = false;
  strafeActive = false; strafeAreaPos: Vector3[] = []; strafeAreaIdx = 0;
  modelTurnActive = false; modelTurnTimer = 0; movingRangeAttackActive = false;
  aimWeaponStatus: AimStatus = 'none'; fireAim = V(0, 0, -1); weaponAim = V(0, 0, -1);
  attackState: 'none' | 'ATTACK' = 'none'; attackTimer = 0; attackInterval = 0; noAttackTimer = 0; preAttackNavNode = 0;
  processState: 'none' | 'FINDNEARESTNAVNODE' = 'none'; processTimer = 0;
  /** pDebug (1: messages, 2: also CanSee / GetNextConnectNode) and pCmdHistory */
  debug = 0; cmdHistory: [string, string][] = []; private scanTime = 0;
  private nearestSubjectType: 'self' | 'entity' = 'self'; private nearestSubject: { position: Vector3; binSpaceXYZ?: [number, number, number]; collisionHeight?: number } | null = null;
  private nearestDist = 0; private nearestIdx = 0; private nearBy: number[] = []; private nearByCounter = 1; private nearByLoopCounter = 0; private findIteration = 1;
  private losDist = 0;
  private static EYE = V(0, CFG.baseEyeHeight, 0); // cPlayer.pvBaseEyeHeight
  private static CONNECTED_EPSILON = 500;

  private owner: Bot; private game: BotGame;
  constructor(owner: Bot, game: BotGame) { this.owner = owner; this.game = game; }

  setSkill(skill: number) {
    this.skill = skill; this.s = { ...BOT_SKILL[skill] };
    this.aimErrorMax = AIM_ERROR_MAX.map(a => a * this.s.aimErrorFactor);
    this.aimErrorHalf = this.aimErrorMax.map(a => a / 2);
    this.s.enemyNotInViewInterval = 60; // the last line of SetBotSkill
  }

  spawn() {
    const bots = this.game.entities.filter(e => e.playerType === 'BOT').length;
    this.attitude = 'HATE';
    this.entityInRange = []; this.entityInView = []; this.entityInAim = [];
    this.sightTimer = this.s.sightInterval * ((this.owner.index - 1) / bots);
    this.scan = false; this.enemyInView = false; this.enemyNotInViewTimer = 0;
    this.enemyEntitySelectTimer = this.s.enemyEntitySelectInterval * ((this.owner.index - 1) / bots);
    this.hitRecord = Array(bots + 2).fill(0);
    this.cmd('CLEARPATH');
    this.strafeActive = false; this.strafeAreaPos = [];
    this.modelTurnActive = false; this.modelTurnTimer = 0; this.movingRangeAttackActive = false;
    this.fireAim = V(0, 0, -1); this.weaponAim = V(0, 0, -1);
    this.attackTimer = 0; this.attackInterval = 0; this.noAttackTimer = 0;
    this.selectRandomEnemy();
    this.attackState = 'none'; this.processState = 'none';
  }

  /** BuildEnemyEntityList (cServer.BuildEntityLists) */
  buildEnemyEntityList() {
    const prev = this.enemyEntity;
    this.enemyEntities = this.game.entities.filter(e => e !== this.owner);
    if (this.enemyIndex && !this.enemyEntities.includes(prev!)) {
      this.selectRandomEnemy(); this.entityInRange = []; this.entityInView = []; this.entityInAim = [];
      if (this.attackState === 'ATTACK') this.cmd('ENDATTACK');
      if (this.modelTurnActive) { this.modelTurnActive = false; this.owner.cmd('SWITCHMODTURN_LOCK'); }
    }
  }

  aimWeapon(curIdx: number, launchPos: Vector3) {
    const s = this.s, e = this.enemyEntity!;
    const off = random(100) < s.targettedAimPct * TARGETTED_AIM_FACTOR[curIdx] ? AIM_OFFSET.TARGETTED[curIdx] : AIM_OFFSET.default[curIdx];
    const err = V(this.aimErrorHalf[curIdx] - random(100) / 100 * this.aimErrorMax[curIdx], this.aimErrorHalf[curIdx] - random(100) / 100 * this.aimErrorMax[curIdx], 0);
    const motion = 1.0 + (s.aimErrorMotionFactor - 1.0) * (this.owner.speed2D / this.owner.runSpeed);
    err.multiplyScalar(motion);
    const q = qPointAt(launchPos, e.position.clone().add(off), GV_UP).multiply(qEuler(err));
    this.fireAim = V(0, 0, -1).applyQuaternion(q);
    this.weaponAim = fwd(this.owner.modelYaw);
    const cone = angleBetween(this.weaponAim, this.fireAim);
    if (cone < s.aimConeAngleMax) this.aimWeaponStatus = 'INSIDEAIMCONE';
    else {
      this.fireAim = this.weaponAim.clone();
      this.modelTurnTimer = s.modelTurnAttackInterval + 1;
      this.aimWeaponStatus = cone < s.peripheralVision ? 'OUTSIDEAIMCONE' : 'OUTSIDESIGHTCONE';
    }
    return this.fireAim;
  }

  selectWeapon(option?: 'HASAMMO') {
    const o = this.owner;
    for (let i = 5; i >= 2; i--) if (o.weaponInv[i] && (option !== 'HASAMMO' || o.ammo[i] > 0)) return i;
    return 0;
  }

  selectRandomEnemy() {
    const l = this.enemyEntities;
    if (!l.length) { this.enemyIndex = 0; this.enemyEntity = null; return; }
    this.enemyIndex = random(l.length);
    if (l[this.enemyIndex - 1].gameState !== 'LIVE' && ++this.enemyIndex > l.length) this.enemyIndex = 1;
    this.enemyEntity = l[this.enemyIndex - 1];
  }

  selectEnemy() {
    const s = this.s, timeStamp = performance.now();
    sortList(this.entityInRange); sortList(this.entityInView); sortList(this.entityInAim);
    this.enemyInView = false;
    let nextModelTurn = false;
    if (this.entityInAim.length) {
      [this.enemyDistance, this.enemyIndex] = this.entityInAim[0];
      this.enemyInView = true;
      if (this.enemyDistance < s.modelTurnDistance) nextModelTurn = true;
      if (this.enemyEntity?.gameState === 'LIVE' && (this.pathTask === 'none' || this.pathTask === 'SEEKENEMY')) {
        if (s.movingRangeAttack) this.movingRangeAttackActive = random(100) < s.movingRangeAttackPct;
        this.cmd('ATTACK');
      }
    } else if (this.entityInView.length) {
      [this.enemyDistance, this.enemyIndex] = this.entityInView[0];
      this.enemyInView = true;
      if (this.enemyDistance < s.modelTurnDistance) nextModelTurn = true;
      if (this.enemyEntity?.gameState === 'LIVE' && this.enemyDistance < s.nearRadius) this.cmd('ATTACK');
    } else if (this.entityInRange.length) {
      [this.enemyDistance, this.enemyIndex] = this.entityInRange[0];
      if (this.canHear()) nextModelTurn = true;
    } else this.selectRandomEnemy();
    if (this.attitude === 'FEAR') nextModelTurn = false;
    if (this.enemyIndex === 0) return;
    if (this.attackState === 'ATTACK') nextModelTurn = true;
    if (this.modelTurnActive && !nextModelTurn) this.owner.cmd('SWITCHMODTURN_LOCK');
    this.modelTurnActive = nextModelTurn;
    if (this.enemyEntities[this.enemyIndex - 1].gameState !== 'LIVE' && ++this.enemyIndex > this.enemyEntities.length) this.enemyIndex = 1;
    this.enemyEntity = this.enemyEntities[this.enemyIndex - 1];
    if (this.debug) {
      console.log(`clBot[${this.owner.index}].pAI.SelectEnemy(), pEnemyEntity=${instStr(this.enemyEntity)}`);
      console.log(`  time=${(performance.now() - timeStamp) / 1000} sec`);
    }
  }

  /** Scan: one enemy per call */
  scanStep() {
    const timeStamp = performance.now();
    this.scanIdx++;
    if (this.scanIdx === 1) { this.scanTime = 0; this.entityInRange = []; this.entityInView = []; this.entityInAim = []; }
    if (this.scanIdx <= this.enemyEntities.length) {
      const e = this.enemyEntities[this.scanIdx - 1];
      if (e.gameState === 'LIVE') {
        const r = this.canSee(e);
        if (r >= 1) this.entityInRange.push([this.losDist, this.scanIdx]);
        if (r >= 2) this.entityInView.push([this.losDist, this.scanIdx]);
        if (r >= 3) this.entityInAim.push([this.losDist, this.scanIdx]);
      }
    } else {
      this.scan = false;
      if (this.debug) { console.log(`clBot[${this.owner.index}].pAI.Scan()`); console.log(`  time = ${this.scanTime} sec`); }
      return;
    }
    if (this.debug) this.scanTime += (performance.now() - timeStamp) / 1000;
  }

  /** CanSee: 0 no line of sight, 1 within sight radius, 2 within peripheral vision, 3 within the aim cone */
  canSee(e: Entity) {
    const o = this.owner; o.cullProxy();
    let ret = 0;
    const eye = o.position.clone().add(BotAI.EYE), ray = e.position.clone().sub(eye);
    const h = this.game.world.ray(eye, ray, RAY_SKIP); // after ScenegraphBarrierOff
    if (h) {
      this.losDist = Math.round(h.distance);
      if (h.model.slice(0, 6) === e.proxyName && this.losDist < this.s.sightRadius) {
        ret = 1;
        const ang = angleBetween(fwd(o.modelYaw), ray);
        if (ang < this.s.peripheralVision) { ret = 2; if (ang < this.s.aimConeAngleMax) ret = 3; }
      }
    }
    if (this.debug > 1) {
      console.log(`clBot[${o.index}].pAI.CanSee(), aEntity=${instStr(e)}`);
      console.log(`  plLOSRayTest[1].model.name=${h?.model ?? ''}, result: ret =${ret}`);
    }
    o.unCullProxy();
    return ret;
  }
  canHear() { return this.enemyDistance < this.s.hearingRadius; }
  enoughAmmo() { const o = this.owner; for (let i = 5; i >= 2; i--) if (o.weaponInv[i] && o.ammo[i] > 0) return true; return false; }
  enoughHealth() { const o = this.owner; return 100 * (o.health[1] + o.health[2]) / o.healthMax[1] > this.s.selfPreservationPct; }

  eventHit(total: number, source: HitSource) {
    let idx: number;
    if (source.playerType === 'world' || source.playerType === 'network') return;
    if (source.playerType === 'local') idx = this.hitRecord.length - 1; else idx = this.owner.index; // (#BOT records under its own index)
    this.hitRecord[idx] = (this.hitRecord[idx] ?? 0) + total;
    if (this.s.selfPreservation && this.attitude !== 'FEAR' && !this.enoughHealth()) { this.cmd('SEEKHEALTH'); return; }
    if (this.attitude === 'FEAR' && !this.enoughAmmo()) return;
    this.cmd('ATTACK');
    this.attitude = 'HATE';
  }

  getNextNavNode(): number {
    const o = this.owner, nav = this.game.nav;
    if (this.pathTask === 'none') return this.getNextConnectNode(o.curNavNode);
    if (this.path[this.pathIdx - 1] !== o.curNavNode) {
      let offCourse = true;
      const prev = nav.nodes[o.prevNavNode];
      if (prev.connect.includes(this.path[this.pathIdx - 1]) && prev.target.includes(o.curNavNode)) offCourse = false;
      if (offCourse) {
        console.log(`clBot[${o.index}].pAI.GetNextNavNode() path node mismatch: path=${this.path[this.pathIdx - 1]} reached=${o.curNavNode}`);
        const seek = nav.findPath(o.curNavNode, this.pathTargetNode, undefined, this.debug, o.index);
        if (seek.length) { this.cmd('SETPATH', seek); return this.path[0]; }
        this.cmd('CLEARPATH'); return 0;
      }
    }
    this.pathIdx++;
    if (this.pathIdx < this.path.length) return this.path[this.pathIdx - 1];
    if (this.pathIdx === this.path.length) { this.endOfPath = true; return this.path[this.pathIdx - 1]; }
    if (this.pathLoop) { this.pathIdx = 1; return this.path[0]; }
    this.cmd('CLEARPATH');
    this.game.hidePath?.(); // cEditor.HidePath()
    return this.getNextConnectNode(o.curNavNode);
  }

  /** GetNextConnectNode: a random one of the connected nodes not visited for the longest time (within 500 ms of the oldest) */
  getNextConnectNode(navNode: number): number {
    const l = this.game.nav.nodes[navNode].connect;
    if (!l.length) return 0;
    const now = this.game.now(), data = this.owner.navNodeData;
    const elapsed: SortedList = sortList(l.map(n => [now - data[n].timeStamp, n] as [number, number]));
    const last = elapsed[elapsed.length - 1][0], highest: number[] = [];
    for (let i = elapsed.length - 1; i >= 0; i--) { if (Math.abs(elapsed[i][0] - last) < BotAI.CONNECTED_EPSILON) highest.push(elapsed[i][1]); else break; }
    const ret = highest[random(highest.length) - 1];
    if (this.debug > 1) {
      console.log(`clBot[${this.owner.index}].pAI.GetNextConnectNode()`);
      console.log(`  plConnectedNodesElapsedTime = ${plstr(elapsed)}`);
      if (highest.length > 1) console.log(`  plConnectedNodesHighestElapsedTime = ${lstr(highest)}`);
    }
    return ret;
  }

  getStrafingPositions(method: 1 | 2 | 3) {
    const s = this.s, o = this.owner.position, r = () => s.strafeAreaRadiusMin + random(s.strafeAreaRadiusMax - s.strafeAreaRadiusMin);
    const out: Vector3[] = [];
    if (method === 1) for (let i = 0; i < 3; i++) out.push(o.clone().add(V(RandomSign() * r(), 0, RandomSign() * r())));
    else {
      const sign = method === 2 ? [[-1, -1], [1, -1], [1, 1], [-1, 1]] : [[-1, -1], [1, -1], [1, 1]];
      for (const [a, b] of sign) out.push(o.clone().add(V(a * r(), 0, b * r())));
      if (method === 3) out[2].x = RandomSign() * out[2].x;
    }
    return out;
  }

  cmd(c: string, a1?: any, a2?: any, a3?: any) {
    const o = this.owner, s = this.s, nav = this.game.nav, items = this.game.itemNodes;
    if (this.debug) { this.cmdHistory.push([c, longTime()]); if (this.cmdHistory.length > 50) this.cmdHistory.shift(); }
    switch (c) {
      case 'DIE': this.attackState = 'none'; this.processState = 'none'; break;
      case 'ATTACK': {
        if (this.noAttackTimer < s.timeBetweenAttacks) return;
        this.noAttackTimer = 0;
        if (this.attackState === 'none') {
          const doAttack = s.sightBeforeAttack ? this.canSee(this.enemyEntity!) > 0 : true;
          if (!doAttack) break;
          if (o.ammo[o.weaponCurIdx] === 0) {
            const w = this.selectWeapon('HASAMMO');
            if (w) o.switchWeapon(w); else { this.cmd('SEEKWEAPONORAMMO'); return; }
          }
          this.modelTurnActive = true; this.modelTurnTimer = s.modelTurnAttackInterval + 1;
          o.cmd('TURNMODELTO', this.enemyEntity!.position);
          if (this.movingRangeAttackActive) {
            o.cmd('RUNFIREON'); o.clearCmdStack(); o.fireOnTurnCompletion = true;
            if (s.canStrafe && random(100) < s.strafePct) {
              this.strafeActive = true; this.preAttackNavNode = o.curNavNode;
              this.strafeAreaPos = this.getStrafingPositions(3); this.strafeAreaIdx = 1;
              o.cmd('TURNTHENRUNTO', this.strafeAreaPos[0]);
            }
          } else {
            o.cmd('STAND'); o.clearCmdStack(); this.preAttackNavNode = o.curNavNode; o.fireOnTurnCompletion = true;
          }
          this.attackTimer = 0;
          this.attackInterval = random(100) * (s.attackIntervalMax - s.attackIntervalMin) / 100 + s.attackIntervalMin;
          this.attackState = 'ATTACK';
        } else if (this.attackState === 'ATTACK') this.attackTimer = 0;
        break;
      }
      case 'ENDATTACK':
        if (this.movingRangeAttackActive) {
          if (this.strafeActive) {
            this.strafeActive = false; o.curNavNode = this.preAttackNavNode;
            o.cmd('TURNTHENRUNTO', nav.nodes[o.curNavNode].position);
          }
          this.movingRangeAttackActive = false; o.cmd('RUNFIREOFF');
        } else {
          o.curNavNode = this.preAttackNavNode;
          o.cmd('TURNTHENRUNTO', nav.nodes[o.curNavNode].position);
        }
        this.aimWeaponStatus = 'none'; o.cmd('ENDFIRE'); this.attackState = 'none';
        break;
      case 'FINDNEARESTNAVNODE': {
        this.nearestSubjectType = a1; this.nearestSubject = a2;
        this.findIteration = Math.max(1, Math.round(60 / this.game.fps));
        this.nearestIdx = 0; this.nearestDist = 100000; this.nearByCounter = 1; this.nearByLoopCounter = 0;
        const b = a2.binSpaceXYZ ?? nav.binSpaceXYZ(a2.position);
        this.nearBy = nav.nearBy(b[0], b[2]);
        if (!this.nearBy.length) { console.log(`ERROR: clBot[${o.index}].pAI.Cmd(#FINDNEARESTNAVNODE), plNearByNavNodeIdx=[]`); return; }
        if (a1 === 'self') o.cmd('STAND');
        this.processState = 'FINDNEARESTNAVNODE'; this.processTimer = 0;
        break;
      }
      case 'ENDFINDNEARESTNAVNODE':
        if (this.nearestSubjectType === 'self') {
          o.cmd('RUNNAVNETWORK'); o.curNavNode = this.nearestIdx;
          o.cmd('TURNTHENRUNTO', nav.nodes[o.curNavNode].position);
        } else this.cmd('SEEKNODE', this.nearestIdx, 'SEEKENEMY');
        this.processState = 'none';
        if (this.debug) {
          console.log(`clBot[${o.index}] #FINDNEARESTNAVNODE results:`);
          console.log(`  pvPosition         = ${vstr(o.position)}`);
          console.log(`  plNearByNavNodeIdx = ${lstr(this.nearBy)}`);
          console.log(`  pNearestNavNodeIdx = ${this.nearestIdx}`);
          console.log(`  new target pos     = ${vstr(nav.nodes[this.nearestIdx].position)}`);
          console.log(`  total time         = ${this.processTimer} secs, pFindNearestNavNodeIteration = ${this.findIteration}`);
        }
        break;
      case 'SEEKNODE': {
        const seek = nav.findPath(o.curNavNode, a1);
        if (seek.length) { this.pathTargetNode = a1; this.cmd('SETPATH', seek, a2); }
        break;
      }
      case 'SEEKWEAPONORAMMO':
        if (random(2) === 1) this.cmd('SEEKWEAPON');
        else {
          const w = this.selectWeapon();
          const i = items.AMMO.findIndex(([, it]) => it.sub === w);
          this.cmd('SEEKAMMO', i + 1);
        }
        break;
      case 'SEEKHEALTH': case 'SEEKAMMO': case 'SEEKWEAPON': {
        if (this.attackState === 'ATTACK') this.cmd('ENDATTACK');
        this.attitude = 'FEAR';
        const l = c === 'SEEKHEALTH' ? items.HEALTH : c === 'SEEKAMMO' ? items.AMMO : items.WEAPON;
        if (!l.length) return;
        let idx: number = a1 ? a1 : random(l.length);
        const start = idx;
        for (let loop = true; loop;) {
          if (l[idx - 1][1].state === 'READY') {
            this.pathTargetNode = l[idx - 1][0];
            const seek = nav.findPath(o.curNavNode, this.pathTargetNode);
            if (seek.length) { this.cmd('SETPATH', seek, c); loop = false; }
          }
          if (loop) { if (++idx > l.length) idx = 1; if (idx === start) loop = false; }
        }
        break;
      }
      case 'SETPATH':
        if (!Array.isArray(a1) || !a1.length) throw new Error('C_BotAI #SETPATH: empty path'); // put 1 / 0
        this.path = a1; this.pathTask = a2 ?? 'SEEKNODE'; this.pathLoop = !!a3;
        this.pathTargetNode = this.path[this.path.length - 1]; this.pathIdx = 1; this.endOfPath = false;
        if (this.debug) this.game.showPath?.(this.path, o);
        break;
      case 'CLEARPATH': this.path = []; this.pathTask = 'none'; this.pathLoop = false; this.pathTargetNode = 0; this.pathIdx = 0; this.endOfPath = false; break;
      case 'HUNTENEMY': this.cmd('FINDNEARESTNAVNODE', 'entity', this.enemyEntity); break;
      case 'FLEEENEMY': break;
    }
  }

  step(dt: number) {
    const o = this.owner, s = this.s, nav = this.game.nav;
    if (this.scan) this.scanStep();
    else if ((this.sightTimer += dt) > s.sightInterval) { this.sightTimer = 0; this.scan = true; this.scanIdx = 0; }
    if (this.modelTurnActive) {
      this.modelTurnTimer += dt;
      if (this.enemyIndex) {
        const iv = this.attackState === 'ATTACK' ? s.modelTurnAttackInterval : s.modelTurnInterval;
        if (this.modelTurnTimer > iv) { this.modelTurnTimer = 0; o.cmd('TURNMODELTO', this.enemyEntity!.position); }
      }
    }
    if (this.attackState === 'none') {
      this.noAttackTimer += dt;
      if (o.moveState === 'RUNTO') { // #WALKTO, #RUNTO
        if ((this.enemyEntitySelectTimer += dt) > s.enemyEntitySelectInterval) { this.enemyEntitySelectTimer = 0; this.selectEnemy(); }
        if (this.enemyIndex) {
          this.enemyNotInViewTimer = this.enemyInView ? 0 : this.enemyNotInViewTimer + dt;
          if (this.enemyNotInViewTimer > s.enemyNotInViewInterval) {
            this.enemyNotInViewTimer = 0;
            if (this.processState === 'none' && this.pathTask === 'none') this.cmd('HUNTENEMY');
          }
        }
      }
    } else if ((this.attackTimer += dt) > this.attackInterval) { this.attackTimer = 0; this.cmd('ENDATTACK'); }
    if (this.processState === 'FINDNEARESTNAVNODE') {
      this.processTimer += dt;
      const subj = this.nearestSubject!, height = (subj as Bot).collisionHeight ?? CFG.collisionHeight;
      for (let k = 1; k <= this.findIteration; k++) {
        if (!this.nearBy.length) throw new Error(`clBot[${o.index}].pProcessState=#FINDNEARESTNAVNODE, plNearByNavNodeIdx.count = 0`);
        const test = this.nearBy[this.nearByCounter - 1], target = nav.nodes[test].position;
        if (Math.abs(subj.position.y - target.y) < height * 2) {
          let clear = true;
          const ray = target.clone().sub(subj.position), h = this.game.world.ray(subj.position, ray, RAY_SKIP);
          if (h && h.distance < ray.length() - 12.0) clear = false;
          if (clear && subj.position.distanceTo(target) < this.nearestDist) { this.nearestIdx = test; this.nearestDist = subj.position.distanceTo(target); }
        }
        if (++this.nearByCounter > this.nearBy.length) {
          if (this.nearestIdx !== 0) { this.cmd('ENDFINDNEARESTNAVNODE'); break; }
          this.nearByCounter = 1;
          if (++this.nearByLoopCounter > 2) {
            this.nearBy = nav.nodes.map((_, i) => i).slice(1);
            this.nearByLoopCounter = 0; this.findIteration = 1;
          }
          break;
        }
      }
    }
    if (this.attitude === 'FEAR' && this.enoughHealth() && this.enoughAmmo()) this.attitude = 'HATE';
  }
}
