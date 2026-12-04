// Port of C_ItemSys and C_Item: health, armor, ammo and weapon pickups on the #INVENTORYSPOT nav nodes.
// Item models: cloneModelFromCastmember of model[1] of the DEF.Item members (assets/glb/phosphor_beta2_043), with the
// script transform (position + offset, rotation about y, uniform scale). The pickup fx are C_Object3D sprites.
import * as THREE from 'three';
import { litMaterial, rgb } from './map';
import type { Sound } from './sound';
import { PLANE, qPointAt, shape, spriteMaterial, tex, type ShapePart } from './weapons';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const D2R = Math.PI / 180;

/** DEF.Item; index 1-based like the Lingo lists ([0] unused, AMMO_01 / WEAPON_01 are the null entries) */
export interface ItemDef {
  name: string; glb: string; snd: string | null; offset: THREE.Vector3; scale: number; rotSpeed: number;
  radius: number; respawn: number; value: number; displayName: string;
}
const I = (name: string, glb: string, snd: string | null, offY: number, scale: number, rotSpeed: number, respawn: number, value: number, displayName: string): ItemDef =>
  ({ name, glb, snd, offset: V(0, offY, 0), scale, rotSpeed, radius: 60, respawn, value, displayName });
export const ITEM_DEFS: Record<'HEALTH' | 'AMMO' | 'WEAPON', (ItemDef | null)[]> = {
  HEALTH: [null,
    I('H_Health', '63679_Cross_002', 'Health_Powerup', 8, 1.0, 90, 20, 20, 'a Health Pack '),
    I('H_Armor', '63681_Shield_004', 'Pickup_Armour01', 12, 1.2, 90, 30, 100, 'Armor Enhancement')],
  AMMO: [null, null,
    I('A_PulseG', '63671_Ammo_002_pulse', 'Pickup_Ammo01', 5, 0.9, 90, 20, 25, 'a Pulse Cell'),
    I('A_MachineG', '63673_Ammo_002_bullet', 'Pickup_Ammo01', 5, 0.9, 90, 20, 50, 'a Machine Gun Magazine'),
    I('A_RocketL', '63675_Ammo_002_rocket', 'Pickup_Ammo01', 5, 0.9, 90, 20, 10, 'a Rocket Pack'),
    I('A_SniperR', '63677_Ammo_002_sniper', 'Pickup_Ammo01', 5, 0.9, 90, 20, 10, 'Sniper Rifle Bullets')],
  WEAPON: [null, null,
    I('W_PulseG', '63685_gun_pulse_final_005', 'Gun_Weapon_Pickup20', 16, 1.0, 45, 25, 60, 'the Pulse Gun'),
    I('W_MachineG', '63687_gun_machine_final_003', 'Gun_Weapon_Pickup20', 16, 1.0, 45, 25, 80, 'the Machine Gun'),
    I('W_RocketL', '63689_gun_rocket_final_004', 'Gun_Weapon_Pickup20', 16, 1.0, 45, 25, 15, 'the Rocket Launcher'),
    I('W_SniperR', '63691_gun_sniper_final_006', 'Gun_Weapon_Pickup20', 16, 1.0, 45, 25, 20, 'the Sniper Rifle')],
};
const TYPE_IDX = { HEALTH: 1, AMMO: 2, WEAPON: 3 } as const;
const SUB_IDX: Record<string, number> = { HL: 1, AR: 2, PR: 2, MG: 3, RL: 4, SR: 5 };

/** NAV.dm_acheron_bluffs: the #IS_<type>_<subtype> nodes in file order (C_ItemSys.Init3D_Map numbers them 1..n) */
export const ITEM_SPOTS: [string, number, number, number][] = [
  ['HL_HL', 1570.22, -476.41, 1007.30], // NN 071
  ['WP_RL', 279.30, -470.71, 1153.95], // NN 072
  ['AM_RL', 1299.72, 160.00, 533.76], // NN 073
  ['WP_MG', 1038.17, 50.17, -35.04], // NN 074
  ['HL_HL', 1204.22, 54.91, 203.45], // NN 075
  ['WP_PR', -1885.20, 39.69, -2178.58], // NN 076
  ['HL_HL', -1338.68, 39.69, -628.96], // NN 077
  ['AM_RL', -593.76, 97.23, -2125.79], // NN 078
  ['AM_MG', 777.24, 39.69, -899.20], // NN 079
  ['HL_AR', -396.52, 143.56, 117.53], // NN 080
  ['AM_PR', 1360.44, 50.12, -1401.07], // NN 081
  ['AM_PR', -385.31, -56.51, 679.99], // NN 082
  ['AM_MG', 373.50, -56.51, 675.83], // NN 083
  ['AM_SR', -301.64, -56.51, -207.62], // NN 084
  ['WP_SR', -2139.83, 529.00, 519.63], // NN 085
  ['AM_RL', 386.62, -56.51, -86.60], // NN 087
  ['HL_HL', 0.06, -201.00, -55.26], // NN 092
  ['WP_PR', 1781.58, 39.69, 293.57], // NN 094
  ['WP_MG', -2011.74, 39.69, 0.66], // NN 095
  ['HL_HL', -2053.87, 529.00, 692.17], // NN 096
  ['HL_HL', 9.43, -457.75, -890.72], // NN 097
];

/** what C_Item needs from C_Player: pGameState, pvPosition and Pickup(alItemTypeIndex, aCount) */
export interface ItemOwner { live: boolean; position: THREE.Vector3; netID: string; pickup(type: number, sub: number, value: number, displayName: string): boolean }
/** C_ItemSys.Index2Symbol / AddAuxItem: the weapon sub types as the network sends them (#WEAPON, #PULSERIFLE ..) */
const WEAPON_SYMBOL = ['', '', 'PULSERIFLE', 'MACHINEGUN', 'ROCKETLAUNCHER', 'SNIPERRIFLE'];

/** C_Object3D #sprite with #MODSCALEFADEIN / #MODSCALEFADEOUT. The members share one shader (GetShader("SPR_" & member)). */
class FadeSprite {
  readonly mesh: THREE.Mesh; private playing = false; private timer = 0; position = V();
  constructor(private mat: THREE.ShaderMaterial, private fadeIn: boolean, private rate: number, private base: number, private target: number) {
    this.mesh = new THREE.Mesh(PLANE, mat); this.mesh.visible = false; this.mesh.renderOrder = 10;
  }
  place(p: THREE.Vector3) { this.position.copy(p); this.mesh.visible = true; }
  /** PlayAnim(#start) only restarts a stopped animation */
  start() { if (!this.playing) { this.timer = 0; this.playing = true; } }
  /** returns true (#done) when it expires */
  step(dt: number) {
    if (!this.playing) return false;
    this.timer += dt; let done = false;
    if (this.timer > this.rate) { this.playing = false; this.mesh.visible = false; done = true; } // Expire
    const s = this.base + (this.target - this.base) * this.timer / this.rate;
    this.mesh.scale.setScalar(s);
    const blend = this.fadeIn ? 100 * this.timer / this.rate : 100 - 100 * this.timer / this.rate;
    this.mat.uniforms.opacity.value = Math.max(0, Math.min(100, blend)) / 100;
    return done;
  }
  render(cam: THREE.Camera) { this.mesh.position.copy(this.position); this.mesh.quaternion.copy(qPointAt(this.position, cam.position)); }
}

type State = 'INACTIVE' | 'READY' | 'RESPAWNDELAY' | 'RESPAWNING';
class Item {
  state: State = 'READY'; private timer = 0; private pickupTimer = 0; private rotY = 0; value: number; respawn: number;
  constructor(readonly index: number, readonly def: ItemDef, readonly type: number, readonly sub: number,
    public position: THREE.Vector3, readonly model: THREE.Object3D, readonly halo: THREE.Object3D | null) {
    this.value = def.value; this.respawn = def.respawn; this.reset();
  }
  /** Place: an aux item reused at a new position */
  place(p: THREE.Vector3, value: number) { this.position = p.clone(); this.value = value; this.reset('ROT'); }
  /** reset(aOpt): #ROT also turns the model (and halo) back */
  reset(opt?: 'ROT') {
    if (opt === 'ROT') { this.rotY = 0; for (const m of [this.model, this.halo]) m?.rotation.set(0, 0, 0); }
    for (const m of [this.model, this.halo]) if (m) { m.position.copy(this.position).add(this.def.offset); m.scale.setScalar(this.def.scale); m.visible = true; }
    this.pickupTimer = 0; this.state = 'READY';
  }
  step(dt: number, sys: ItemSys, owners: ItemOwner[]) {
    switch (this.state) {
      case 'READY': {
        this.rotY += this.def.rotSpeed * dt;
        this.model.rotation.y = this.rotY * D2R;
        if (this.halo) this.halo.rotation.y = this.halo.rotation.y + this.def.rotSpeed * dt * HALO_ANIM_MULT * D2R;
        this.pickupTimer += dt;
        if (this.pickupTimer > 1 / 30) {
          this.pickupTimer = 0;
          // cPlayer first, then clBot[1..n]; the first live one within the radius ends the test, even if it cannot take the item
          for (const o of owners) if (o.live && this.position.distanceTo(o.position) < this.def.radius) { this.pickup(sys, o); break; }
        }
        break;
      }
      case 'RESPAWNDELAY':
        this.timer += dt;
        if (this.timer > this.respawn) { this.timer = 0; sys.triggerFx('IN', this.position.clone().add(this.def.offset), this); this.state = 'RESPAWNING'; }
        break;
    }
  }
  /** Pickup(aOwner, aOpt): #NETMSG (another player took it) always takes it and is not sent on */
  pickup(sys: ItemSys, owner: ItemOwner, opt?: 'NETMSG') {
    let taken = owner.pickup(this.type, this.sub, this.value, this.def.displayName);
    if (opt === 'NETMSG') taken = true;
    if (!taken) return;
    this.remove(); this.timer = 0;
    this.state = this.respawn === -1 ? 'INACTIVE' : 'RESPAWNDELAY';
    sys.triggerFx('OUT', this.position.clone().add(this.def.offset), this);
    if (opt !== 'NETMSG') sys.exec?.('ITEMPICKUP', owner.netID, this.index);
  }
  restore() { this.model.visible = true; if (this.halo) this.halo.visible = true; this.pickupTimer = 0; this.state = 'READY'; }
  remove() { this.model.visible = false; if (this.halo) this.halo.visible = false; this.state = 'INACTIVE'; }
}
const HALO_ANIM_MULT = -2.0, HALO_TEX_ANIM = 2.0;

export class ItemSys {
  items: Item[] = []; auxItems: Item[] = [];
  private outFx: FadeSprite[] = []; private inFx: FadeSprite[] = [];
  private outState: number[] = []; private inState: (Item | 0)[] = []; private outIdx = 0; private inIdx = 0;
  private haloMat: THREE.ShaderMaterial | null = null; private haloU = 0; private haloGeo: THREE.BufferGeometry | null = null;
  private scene: THREE.Scene; private snd: Sound;
  constructor(scene: THREE.Scene, snd: Sound) { this.scene = scene; this.snd = snd; }

  /** Init3D + Init3D_Map (call after Weapon.init, which loads the texture manifest) */
  async init() {
    const outMat = spriteMaterial(await tex('rock_concert2_b120_s2_s25')), inMat = spriteMaterial(await tex('rock_concert2_b100_s3_s50'));
    for (let i = 0; i < 4; i++) {
      this.outFx[i] = new FadeSprite(outMat, false, 0.4, 0.1, 320); this.outState[i] = 0;
      this.inFx[i] = new FadeSprite(inMat, true, 0.6, 320, 0.1); this.inState[i] = 0;
      this.scene.add(this.outFx[i].mesh, this.inFx[i].mesh);
    }
    // HaloFX_Base: visibility #both, blend 80, texture scrolled in u
    const haloPart = (await shape('63683_Item_HaloFX_005'))[0]; this.haloGeo = haloPart.geometry;
    if (haloPart.map) haloPart.map.wrapS = haloPart.map.wrapT = THREE.RepeatWrapping;
    this.haloMat = litMaterial(haloPart.map, { ...defaultShader(haloPart), opacity: 0.8, transparent: true });
    this.haloMat.uniforms.uvOff = { value: 0 };
    this.haloMat.fragmentShader = this.haloMat.fragmentShader.replace('uniform sampler2D base;', 'uniform sampler2D base; uniform float uvOff;')
      .replace('texture2D(base, vUv)', 'texture2D(base, vec2(vUv.x - uvOff, vUv.y))');

    let n = 0;
    for (const [code, x, y, z] of ITEM_SPOTS) {
      const kind = ({ HL: 'HEALTH', AM: 'AMMO', WP: 'WEAPON' } as const)[code.slice(0, 2) as 'HL' | 'AM' | 'WP'];
      const sub = SUB_IDX[code.slice(3, 5)], def = ITEM_DEFS[kind][sub]!;
      const model = await baseModel(def.glb); this.scene.add(model);
      let halo: THREE.Mesh | null = null;
      if (kind === 'WEAPON') { halo = new THREE.Mesh(haloPart.geometry, this.haloMat); halo.renderOrder = 5; this.scene.add(halo); }
      this.items.push(new Item(++n, def, TYPE_IDX[kind], sub, V(x, y, z), model, halo));
    }
  }

  triggerFx(type: 'IN' | 'OUT', pos: THREE.Vector3, item: Item) {
    if (type === 'OUT') {
      if (++this.outIdx > this.outFx.length) this.outIdx = 1;
      const f = this.outFx[this.outIdx - 1]; f.place(pos); f.start(); this.outState[this.outIdx - 1] = 1;
      this.snd.playSample(item.def.snd ?? 'Pickup_Ammo01', pos); // pSnd "UDF" -> pOutFxSnd
    } else {
      if (++this.inIdx > this.inFx.length) this.inIdx = 1;
      const f = this.inFx[this.inIdx - 1]; f.place(pos); f.start(); this.inState[this.inIdx - 1] = item;
      this.snd.playSample('Pickup_Misc09', pos);
    }
  }

  /** cServer.Exec(#ITEMPICKUP / #AUXITEMPLACE, aID, a1) */
  exec?: (cmd: 'ITEMPICKUP' | 'AUXITEMPLACE', id: string, a1: unknown) => void;
  /** NetPickup(aEntity, aItemIdx): a map item (index < 1000) or an aux item (1000 + n) another player took */
  netPickup(owner: ItemOwner, idx: number) {
    const it = idx < 1000 ? this.items[idx - 1] : this.auxItems[idx - 1001];
    it?.pickup(this, owner, 'NETMSG');
  }
  /** PlaceAuxItem with the symbols of the network (#WEAPON, #PULSERIFLE ..), #NETMSG */
  placeAuxNet(type: unknown, sub: unknown, pos: THREE.Vector3, value: number) {
    const n = WEAPON_SYMBOL.indexOf(String(sub).toUpperCase());
    if (String(type).toUpperCase() === 'WEAPON' && n >= 2) void this.placeAux(n, pos, value, 'NETMSG');
  }
  /** PlaceAuxItem (only #WEAPON is implemented in the Lingo): a dropped weapon, never respawns */
  async placeAux(sub: number, pos: THREE.Vector3, value: number, opt?: 'NETMSG') {
    if (opt !== 'NETMSG') this.exec?.('AUXITEMPLACE', 'W000', ['WEAPON', WEAPON_SYMBOL[sub], pos.clone(), value]); // cWorld.pNetID
    const free = this.auxItems.find(a => a.sub === sub && a.state === 'INACTIVE');
    if (free) { free.place(pos, value); return; }
    const def = ITEM_DEFS.WEAPON[sub]!, model = await baseModel(def.glb), halo = new THREE.Mesh(this.haloGeo!, this.haloMat!);
    halo.renderOrder = 5; this.scene.add(model, halo);
    const it = new Item(1000 + this.auxItems.length + 1, def, 3, sub, pos.clone(), model, halo);
    it.respawn = -1; it.value = value; this.auxItems.push(it);
  }
  /** ResetAll: map items back, aux items deleted */
  resetAll(opt?: 'ROT') {
    for (const it of this.items) it.reset(opt);
    for (const a of this.auxItems) { this.scene.remove(a.model); if (a.halo) this.scene.remove(a.halo); }
    this.auxItems = [];
  }

  /** cItemSys.plHealthNode / plAmmoNode / plWeaponNode: [nav node, item] (the item spots are the #INVENTORYSPOT nodes) */
  itemNodes(nodes: ({ position: THREE.Vector3 } | null)[]) {
    const out = { HEALTH: [] as [number, Item][], AMMO: [] as [number, Item][], WEAPON: [] as [number, Item][] };
    for (const it of this.items) {
      const n = nodes.findIndex(nd => !!nd && nd.position.distanceTo(it.position) < 0.5);
      if (n > 0) out[(['', 'HEALTH', 'AMMO', 'WEAPON'] as const)[it.type] as 'HEALTH'].push([n, it]);
    }
    return out;
  }

  step(dt: number, owners: ItemOwner[]) {
    for (const it of this.items) it.step(dt, this, owners);
    for (const it of this.auxItems) it.step(dt, this, owners);
    for (let i = 0; i < this.inState.length; i++) {
      const s = this.inState[i];
      if (s && this.inFx[i].step(dt)) { s.restore(); this.inState[i] = 0; }
      if (this.outState[i] && this.outFx[i].step(dt)) this.outState[i] = 0;
    }
    this.haloU += HALO_TEX_ANIM * dt;
    if (this.haloMat) this.haloMat.uniforms.uvOff.value = this.haloU;
  }
  render(cam: THREE.Camera) {
    for (let i = 0; i < this.inFx.length; i++) {
      if (this.inState[i]) this.inFx[i].render(cam);
      if (this.outState[i]) this.outFx[i].render(cam);
    }
  }
}

/** Director #standard shader as the W3D member brings it. The GLB keeps only the diffuse colour, so ambient and
 *  emissive follow map.ts objectMaterial (ambient 150, emissive 0); textured: diffuse white. */
export function defaultShader(p: ShapePart) {
  const d = p.map ? rgb(255, 255, 255) : new THREE.Vector3(p.color.r, p.color.g, p.color.b);
  return { ambient: rgb(150, 150, 150), diffuse: d, emissive: rgb(0, 0, 0) };
}
/** cloneModelFromCastmember(name, member.model[1].name, member): the first model of the member, its own shaders */
export async function baseModel(glb: string) {
  const parts = await shape(glb), first = parts[0].name, g = new THREE.Group();
  for (const p of parts) if (p.name === first) g.add(new THREE.Mesh(p.geometry, litMaterial(p.map, defaultShader(p))));
  return g;
}
