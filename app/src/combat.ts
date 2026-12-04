// Weapon and missile data (DEF.Weapon, DEF.Missile, DEF.Actor [WeaponNN], DEF.Item [WEAPON_NN] Value) and the
// port of C_MissilePhysics. No rendering in here, so it also runs in Node (test/weapons.test.mjs).
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type { Hit, TriWorld } from './physics.ts';
import { CFG } from './physics.ts';

const V = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);

/** Models that are not in the scene graph while C_Weapon / C_MissileSys cast their rays: the barriers
 *  (C_Engine.ScenegraphBarrierOn only during the player's own collision) and the CollideNever sprites (jump pad planes). */
export const RAY_SKIP = /^(_BAR_|JumpPad_)/;
/** C_ActorSys.plProxyName[#actor]: the hit proxies of the local player, bots and network players ("BAX_01_05" = bot 1, proxy 5) */
export const ACTOR_PROXY = /^(PAX|BAX|NAX)_/;
/** Director: model.name.char[1..3] = "MAP". Everything in the collision world except the sky proxy, the pad planes and the actor proxies. */
export const isMapModel = (name: string) => name !== 'SkyProxy' && !name.startsWith('JumpPad_') && !ACTOR_PROXY.test(name);
export const GV_UP = V(0.0001, 1, 0.0001);
const D2R = Math.PI / 180;
/** Director rotation vectors (degrees) rotate about X, then Y, then Z (world axes) */
export const qEuler = (v: Vector3) => new Quaternion().setFromEuler(new Euler(v.x * D2R, v.y * D2R, v.z * D2R, 'ZYX'));
/** Director pointAt: -Z towards the target */
export const qPointAt = (from: Vector3, to: Vector3, up = GV_UP) => new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(from, to, up));

export interface WeaponDef {
  name: string; glb: string; mod: string; sub?: string;
  pos: Vector3; rot: Vector3; scale: number; switchTime: number; bobFactor: number;
  recoil: [Vector3, Vector3]; ret: [number, number]; camShake: [Vector3, Vector3, number, number];
  firePos: Vector3; flare: string; flareScale: number; flareDuration: number; crosshair: string;
  fire: number; aimError: number; maxAmmo: number; defAmmo: number;
  armPos: Vector3; armRot: Vector3; itemValue: number;
}
const W = (d: Partial<WeaponDef>): WeaponDef => ({
  name: 'W_Null', glb: '', mod: '', pos: V(), rot: V(), scale: 1, switchTime: 0, bobFactor: 0,
  recoil: [V(), V()], ret: [0, 0], camShake: [V(), V(), 0, 0], firePos: V(), flare: '', flareScale: 1, flareDuration: 0,
  crosshair: 'crosshair_none', fire: 1, aimError: 0, maxAmmo: 0, defAmmo: 0, armPos: V(), armRot: V(), itemValue: 0, ...d,
});
/** 1-based like the Lingo lists; [0] is unused */
export const WEAPONS: WeaponDef[] = [W({}), W({}),
  W({
    name: 'PulseGun', glb: '63685_gun_pulse_final_005', mod: 'Gun_Pulse', pos: V(6, -8, -19), rot: V(4, 0, 8), scale: 0.3, switchTime: 0.25,
    bobFactor: 0.985, recoil: [V(0, 0, 1), V()], ret: [12, 0], camShake: [V(), V(0, 0, 0.4), 1000, 0.08], firePos: V(0, 0, -19.4),
    flare: 'Flarel~6', flareScale: 24, flareDuration: 0.1, crosshair: 'crosshair_pulse', fire: 0.25, aimError: 2, maxAmmo: 200, defAmmo: 60,
    armPos: V(-1.8, -5, -8), armRot: V(-10, -20, 20), itemValue: 60,
  }),
  W({
    name: 'MachineGun', glb: '63687_gun_machine_final_003', mod: 'Gun_Machine', pos: V(6, -8, -18), rot: V(4, 0, 6), scale: 0.3, switchTime: 0.25,
    bobFactor: 0.98, recoil: [V(0, 0, 1.5), V()], ret: [12, 0], camShake: [V(), V(0, 0, 2), 1600, 0.04], firePos: V(0, 0, -21.4),
    flare: 'CH_FX_Grzeb7_00_s50', flareScale: 16, flareDuration: 0.05, crosshair: 'crosshair_machine', fire: 0.1, aimError: 4, maxAmmo: 200, defAmmo: 80,
    armPos: V(-2.4, -5, -9), armRot: V(-10, -20, 5), itemValue: 80,
  }),
  W({
    name: 'RocketLauncher', glb: '63693_gun_rocket_final_004_2', mod: 'Gun_Rocket', sub: 'Gun_Rocket_Mag', pos: V(8, -5, -19), rot: V(4, 6, 6),
    scale: 0.3, switchTime: 0.25, bobFactor: 0.975, recoil: [V(0, 0, 4), V(2, 0, 0)], ret: [8, 10], camShake: [V(), V(0, 0, 4), 800, 0.2],
    firePos: V(0, 0, -22.6), flare: 'flare2', flareScale: 24, flareDuration: 0.2, crosshair: 'crosshair_rocket', fire: 0.85, aimError: 2.5,
    maxAmmo: 50, defAmmo: 15, armPos: V(-2.5, -8, -5), armRot: V(-20, -25, 0), itemValue: 15,
  }),
  W({
    name: 'SniperRifle', glb: '63691_gun_sniper_final_006', mod: 'Gun_Sniper', pos: V(7, -6, -24), rot: V(0, 0, 4), scale: 0.3, switchTime: 0.25,
    bobFactor: 0.98, recoil: [V(0, 0, 2), V(8, 0, 0)], ret: [8, 10], camShake: [V(), V(0, 0, 2), 1200, 0.1], firePos: V(0, 0, -35.4),
    flare: 'mf_de_fpv00_00', flareScale: 4, flareDuration: 0.1, crosshair: 'crosshair_rifle', fire: 0.75, aimError: 0.75, maxAmmo: 50, defAmmo: 20,
    armPos: V(-1.4, -4.5, -5), armRot: V(5, -20, 10), itemValue: 20,
  }),
];

export type ImpactType = 'PS_BURST01' | 'PS_BURST02' | 'SHAPE' | 'OB_COMP01' | 'PS_COMP01';
export interface MissileDef {
  name: string; type: 'SHAPE' | 'SPRITE'; glb: string; count: number; size: number; radius: number;
  /** TR_MEMBERNAME; TR_TYPE #PS_TRAIL02 unless trType says #PS_TRAIL01 (no missile of the game uses C_ParSysTrail01 or C_ParSysBurst02) */
  trail?: string; trType?: 'PS_TRAIL01' | 'PS_TRAIL02'; impact: ImpactType; imMember: string; imGlb?: string; imSize: number[]; imFrame: string[]; imFrameCnt: number[]; imRate: number[];
  decal: string; decalCnt: number; decalSize: number; speed: number; range: number; collisionFreq: number;
  damage: number; splashRadius: number; impactPlayer: boolean;
  /** LIGHTCOLOR / IM_LIGHTCOLOR (#point lights, LIGHTATTEN / IM_LIGHTATTEN vector(0, 0, 0.00005) for all types) */
  light?: [number, number, number]; imLight?: [number, number, number];
}
export const MISSILES: (MissileDef | null)[] = [null, null,
  { name: 'MSL_LaserBlue', type: 'SHAPE', glb: '63657_laserbolt_6_002', count: 16, size: 1.4, radius: 8, impact: 'PS_BURST01', imMember: 'triparticle',
    imSize: [8], imFrame: [], imFrameCnt: [1], imRate: [1], decal: 'burnmark3', decalCnt: 15, decalSize: 11,
    speed: 1800, range: 2048, collisionFreq: 10, damage: 20, splashRadius: 0, impactPlayer: false },
  { name: 'MSL_MachineGun', type: 'SHAPE', glb: '63659_bulletTracer_005', count: 12, size: 6, radius: 1, impact: 'SHAPE', imMember: 'bullet_impact_001', imGlb: '63661_bullet_impact_001',
    imSize: [0.6], imFrame: ['Impact_a_s50_00'], imFrameCnt: [5], imRate: [0.25], decal: 'bullethole1', decalCnt: 20, decalSize: 8,
    speed: 6400, range: 2048, collisionFreq: 20, damage: 10, splashRadius: 0, impactPlayer: false },
  { name: 'MSL_Rocket', type: 'SHAPE', glb: '63663_rocket_009', count: 12, size: 1.4, radius: 48, trail: 'smokepuff', impact: 'OB_COMP01',
    imMember: 'we_b00|Exp2_b00|Exp3_c00', imSize: [96, 84, 72], imFrame: ['we_b00', 'Exp2_b00', 'Exp3_c00'], imFrameCnt: [16, 18, 9],
    imRate: [1.0, 1.2, 0.4], decal: 'burnmark1', decalCnt: 8, decalSize: 72,
    speed: 1200, range: 4096, collisionFreq: 15, damage: 75, splashRadius: 168, impactPlayer: true, light: [255, 64, 32], imLight: [255, 220, 200] },
  { name: 'MSL_SniperRifle', type: 'SPRITE', glb: 'clear_8x8', count: 4, size: 1, radius: 8, impact: 'PS_COMP01', imMember: 'us1_a05|stone_gib2',
    imSize: [16], imFrame: [], imFrameCnt: [1], imRate: [1], decal: 'ceramic_mrk_a80', decalCnt: 8, decalSize: 9,
    speed: 9600, range: 4096, collisionFreq: 30, damage: 45, splashRadius: 0, impactPlayer: false },
];
/** C_MissileSys.Init3D: scale of the four corner rays of DecalTestForOverhang, per missile type */
export const DECAL_SCALE = [0, 1, 3.5, 2.4, 25.0, 3.0];
/** pDecalOffset and the camera hither (24 bit depth buffer by default) */
export let DECAL_OFFSET = 2.0, HITHER = 1.0;
/** C_Engine.SetDecalOffset by the depth buffer (Video Depthbuffer): 16 bit -> pDecalOffset 4.0, hither 1.44; otherwise 2.0 / 1.0 */
export function setDecalOffset(depth: number) { if (depth === 16) { DECAL_OFFSET = 4.0; HITHER = 1.44; } else { DECAL_OFFSET = 2.0; HITHER = 1.0; } }
/** C_Game.GetRandomWeapon: random(4) + 1 */
export const randomWeapon = () => 2 + Math.floor(Math.random() * 4);
/** Lingo random(n): 1..n */
export const random = (n: number) => 1 + Math.floor(Math.random() * n);

export interface MissileHit { model: string; position: Vector3; normal: Vector3 }

export type GameState = 'INACTIVE' | 'AVAIL' | 'SPAWN' | 'LIVE' | 'DEAD' | 'SPECTATOR'; // (#AVAIL: C_Game.CheckBotPlayerAlloc; #SPECTATOR: C_Player, C_NetPlayer)
export type PlayerType = 'local' | 'BOT' | 'network' | 'world';
/** aSource of Hit: an entity or cWorld (pDisplayName "World", pNetID "W000") */
export interface HitSource { playerType: PlayerType; displayName: string; netID: string; enemyKilled?(fragged: Entity): void }
export const WORLD_SOURCE: HitSource = { playerType: 'world', displayName: 'World', netID: 'W000' };
/** what other systems use of cPlayer / clBot[i] / clNetPlayer[i] */
export interface Entity extends HitSource {
  index: number; proxyName: string;
  position: Vector3; gameState: GameState; collisionRadius: number; fatalHitFlag: boolean;
  groundModel: string; groundPosition: Vector3; groundNormal: Vector3;
  hit(weapon: number, damage: number, proxy: number, push: Vector3 | null, source: HitSource): void;
  enemyKilled(fragged: Entity): void;
  cullProxy(): void; unCullProxy(): void;
}
const PROXY_TYPE: Record<string, PlayerType> = { PAX: 'local', BAX: 'BOT', NAX: 'network' };
export interface MissileHitResult { pHit: 0 | 1 | 2; map: boolean; misc: boolean; actor: boolean; inst: Entity[] }
/** The hit part of C_MissileSys.Step: a proxy hit damages its entity ("BAX_02_05": bot 2, proxy 5), then the splash damages
 *  every other live entity within the radius (plHitInst keeps the direct hit out). missilePos = pPhysics.pvPosition. */
export function applyMissileHit(type: number, def: MissileDef, ret: MissileHit, missilePos: Vector3, owner: HitSource, entities: Entity[]): MissileHitResult {
  const r: MissileHitResult = { pHit: 0, map: false, misc: false, actor: false, inst: [] };
  const pt = PROXY_TYPE[ret.model.slice(0, 3)];
  if (pt) {
    const idx = Number(ret.model.slice(4, 6)), proxy = Number(ret.model.slice(7, 9));
    const e = entities.find(x => x.playerType === pt && x.index === idx);
    if (e) {
      if (e.gameState === 'LIVE') e.hit(type, def.damage, proxy, def.splashRadius > 0 ? e.position.clone().sub(ret.position).normalize() : null, owner);
      r.inst.push(e);
    }
    r.actor = true; r.pHit = 1;
  } else { if (isMapModel(ret.model)) r.map = true; else r.misc = true; r.pHit = 2; }
  if (def.splashRadius > 0) for (const e of entities) {
    const d = missilePos.distanceTo(e.position), rad = def.splashRadius;
    if (d < rad && e.gameState === 'LIVE' && !r.inst.includes(e)) {
      e.hit(type, Math.round(def.damage * (rad - d) / rad), random(5), e.position.clone().sub(ret.position).normalize(), owner);
      r.inst.push(e); r.actor = true;
    }
  }
  return r;
}
/** what C_MissilePhysics needs of pMissile.pOwner */
export interface MissileOwner {
  /** pProxyName, e.g. "BAX_01" */
  proxyName: string;
  /** #BOT / #network: pvPosition (the entity ray test at #PREPMOVE); null for the local player */
  center: Vector3 | null;
  cullProxy(): void; unCullProxy(): void;
}

/** C_MissilePhysics (pbRayTest = 1; the entity test at #PREPMOVE only runs for bots and network players). */
export class MissilePhysics {
  position = V(); positionPrev = V(); velocityN = V(); velocity = V(); frameVelocity = V();
  moveState: 'STOPPED' | 'PREPMOVE' | 'MOVING' = 'STOPPED';
  travelDistance = 0; posRadiusOffset = V();
  private rayTimer = 0; private rayInterval: number; private rayPos = V(); private stage = 0;
  private mapPos = V(); private mapNormal = V(); private mapModel = ''; private mapDist = 0;
  private world: TriWorld; readonly speed: number; readonly radius: number;
  private owner: MissileOwner | null = null; private entityRay = false; private entityPos = V(); private entityVel = V();
  constructor(world: TriWorld, speed: number, radius: number, collisionFreq: number) {
    this.world = world; this.speed = speed; this.radius = radius; this.rayInterval = 1 / collisionFreq;
  }
  launch(pos: Vector3, velN: Vector3, owner: MissileOwner | null = null) {
    this.owner = owner;
    this.position = pos.clone(); this.positionPrev = pos.clone();
    this.velocityN = velN.clone(); this.velocity = velN.clone().multiplyScalar(this.speed);
    this.travelDistance = 0; this.rayTimer = 100000; this.rayPos.copy(pos);
    this.stage = 1; this.mapModel = ''; this.mapDist = 100000;
    // #BOT, #network: a ray from the owner's centre (at the launch height) to the launch position catches walls in between
    this.entityRay = !!owner?.center;
    if (owner?.center) { this.entityPos = owner.center.clone(); this.entityPos.y = pos.y; this.entityVel = pos.clone().sub(this.entityPos).normalize(); }
    this.moveState = 'PREPMOVE';
  }
  expire() { this.moveState = 'STOPPED'; }
  private ray(): Hit | null { return this.world.ray(this.rayPos, this.velocity, RAY_SKIP); }
  step(dt: number): MissileHit | null {
    let ret: MissileHit | null = null;
    this.positionPrev.copy(this.position);
    if (this.moveState === 'MOVING') {
      this.frameVelocity = this.velocity.clone().multiplyScalar(dt);
      this.position.add(this.frameVelocity);
      this.travelDistance += this.frameVelocity.length();
      this.owner?.cullProxy();
      if (this.stage === 1) {
        this.rayTimer += dt;
        if (this.rayTimer > this.rayInterval) {
          this.rayTimer = 0;
          const h = this.ray();
          if (h) {
            if (isMapModel(h.model)) { this.stage = 2; this.mapPos = h.position; this.mapNormal = h.normal; this.mapModel = h.model; }
            if (h.distance < this.position.distanceTo(this.rayPos)) {
              ret = { model: h.model, position: h.position, normal: h.normal };
              this.posRadiusOffset = h.position.clone().addScaledVector(this.velocityN, -this.radius);
              this.expire();
            }
          }
          this.rayPos.copy(this.position);
        }
      } else if (this.stage === 2) {
        this.rayTimer += dt;
        if (this.rayTimer > this.rayInterval) {
          // plCollisionOptions: #modelList = the actor proxies (UpdateHitModelList), #maxDistance = player collision height * 1.4142
          this.rayTimer = 0;
          const own = this.owner?.proxyName;
          const h = this.world.ray(this.rayPos, this.velocity, n => ACTOR_PROXY.test(n), CFG.collisionHeight * 1.4142);
          if (h && !(own && h.model.startsWith(own)) && h.distance < this.position.distanceTo(this.rayPos)) {
            ret = { model: h.model, position: h.position, normal: h.normal };
            this.posRadiusOffset = h.position.clone().addScaledVector(this.velocityN, -this.radius);
            this.expire();
          }
          this.rayPos.copy(this.position);
        }
        this.mapDist = this.position.distanceTo(this.mapPos);
        if (this.mapDist < this.frameVelocity.length() * 2) {
          ret = { model: this.mapModel, position: this.mapPos.clone(), normal: this.mapNormal.clone() };
          this.posRadiusOffset = this.mapPos.clone().addScaledVector(this.velocityN, -this.radius);
          this.expire();
        }
      }
      this.owner?.unCullProxy();
    } else if (this.moveState === 'PREPMOVE') {
      this.moveState = 'MOVING';
      if (this.entityRay) { // (the owner's proxies are not culled here; the ray starts inside them and only meets back faces)
        const h = this.world.ray(this.entityPos, this.entityVel);
        if (h && h.distance < this.position.distanceTo(this.entityPos)) {
          ret = { model: h.model, position: h.position, normal: h.normal };
          this.posRadiusOffset = h.position.clone().addScaledVector(h.normal, this.radius);
          this.expire();
        }
      }
    }
    return ret;
  }
}
