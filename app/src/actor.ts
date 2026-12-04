// Port of C_Actor (the bot side: model, skin, weapon on the hand bone, muzzle flare, shadow, sounds) and C_BonesControl
// with an emulation of Director's bonesPlayer (play list, play / queue / playNext / removeLast, blendTime, crop times in ms).
// The character GLBs (assets/glb/characters) hold the motions as clips (seconds); DAT.ActorAnim_* gives loop, crop, rate, blend.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { litMaterial, rgb } from './map';
import { PLANE, SpawnFx, shape, spriteMaterial, tex } from './weapons';
import { ITEM_DEFS } from './items';
import { DECAL_OFFSET, WEAPONS, qEuler, qPointAt, random } from './combat';
import type { Bot, BotActor, Motion } from './bot';
import type { Sound } from './sound';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const D2R = Math.PI / 180;
const GV_UP2 = V(0.0002, 1.0, 0.0002);

/** DEF.Actor [Actor01..03]: the model transform is rotation(-90, 90, 0) + rotate(OffsetRot); with the GLB's SceneRoot (-90 about x)
 *  the model faces -z of the actor node at 152 degrees about y (checked in the browser: front view, weapon in the right hand). WeaponBoneId 21 (MA, MB) / 22 (FA) is "Bip01 R Hand". */
export const ACTOR_CLASS = [null,
  { code: 'MA', name: 'MaleA', arm: '0332_MA_L_arm_003_NT', offset: V(0, 1.2, 0), scale: 1.06, skins: ['maleA', 'maleA_blonde', 'maleA_brown'], skinNames: ['Titanium', 'Gunmetal', 'Marine'],
    wPos: [V(), V(), V(0, 8.8, -13.5), V(0, 8.4, -12), V(0, 10.8, -17), V(0, 7.5, -16)], wRot: V(15, -70, -90) },
  { code: 'MB', name: 'MaleB', arm: '0401_MB_L_arm_003_NT', offset: V(0, 1.3, 0), scale: 1.06, skins: ['maleB', 'maleB_african', 'maleB_white'], skinNames: ['Copper', 'Gold', 'Marine'],
    wPos: [V(), V(), V(0, 8.8, -13.5), V(0, 8.4, -12), V(0, 10.8, -17), V(0, 7.5, -16)], wRot: V(15, -70, -90) },
  { code: 'FA', name: 'FemaleA', arm: '0470_FA_L_arm_003_NT', offset: V(0, 4, 0), scale: 1.12, skins: ['femaleA', 'femaleA_asian', 'femaleA_blonde'], skinNames: ['Gunmetal', 'Cherry', 'Marine'],
    wPos: [V(), V(), V(-1, 5.8, -14.2), V(-1, 6, -13), V(-1, 7.5, -16.5), V(-1, 4.4, -16)], wRot: V(9, -90, -120) },
] as const;
const MODEL_ROT_Y = 152, WEAPON_BONE = 'Bip01 R Hand', SHADOW_SCALE = 72, SHADOW_BLEND = 50, SHADOW_INTERVAL = 0.1;
/** DEF.Actor [Weapon02..05]: FlareTex, FlareSize, FlareInterval; pos = vector(0, 0, -1 + FlareZOff) */
const FLARE = [null, null,
  { tex: 'Flarel~6', size: 108, interval: 0.1, z: -19.4 }, { tex: 'CH_FX_Grzeb4_00_sat50', size: 52, interval: 0.075, z: -21.4 },
  { tex: 'flare2', size: 100, interval: 0.15, z: -22.6 }, { tex: 'CH_FX_Grzeb7_00_s50', size: 32, interval: 0.1, z: -35.4 }];
/** DEF.Shaders [ActorModel] / [ActorWeapon] (ambient 0, useDiffuseWithTexture) */
const ACTOR_SHADER = { emissive: rgb(120, 120, 120), ambient: rgb(0, 0, 0), diffuse: rgb(220, 220, 220) };
const WEAPON_SHADER = { emissive: rgb(100, 100, 100), ambient: rgb(0, 0, 0), diffuse: rgb(200, 200, 200) };
/** C_ActorSys.plMotionGroupDef[2] and C_BonesControl.plFireMotion (symbols compare without case in Lingo) */
const GROUP2 = new Set(['runf_fire', 'runb_fire', 'runl_fire', 'runr_fire', 'biggun_aimed', 'biggun_burst', 'rifle_aimed', 'rifle_burst']);
const FIRE_MOTION = new Set(['biggun_aimed', 'biggun_burst', 'rifle_aimed', 'rifle_burst']);

interface MotionDef { id: string; clip: string; loop: number; start: number; end: number; rate: number; offset: number; blend: number; group: number }
interface ClassData { scene: THREE.Object3D; clips: Map<string, THREE.AnimationClip>; motions: Map<string, MotionDef>; skins: THREE.Texture[] }
const classCache = new Map<number, Promise<ClassData>>();
/** the classes already loaded (C_Actor.SetClass swaps the model at once: C_ActorSys holds every class) */
const classReady = new Map<number, ClassData>();
function loadClass(cls: number): Promise<ClassData> {
  let p = classCache.get(cls);
  if (!p) classCache.set(cls, p = (async () => {
    const c = ACTOR_CLASS[cls]!;
    const [g, txt] = await Promise.all([new GLTFLoader().loadAsync(`/characters/${c.code}.glb`), (await fetch(`/act_core/DAT.ActorAnim_${c.name}.txt`)).text()]);
    const motions = new Map<string, MotionDef>();
    for (const l of txt.split(/\r?\n/)) {
      if (l.trim() === 'END') break;
      const m = l.match(/^\s*([A-Z]{2}_(\w+?)_\d{3})\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\d+)/); if (!m) continue;
      const id = m[2].toLowerCase();
      motions.set(id, { id, clip: m[1], loop: +m[3], start: +m[4], end: +m[5], rate: +m[6], offset: +m[7], blend: +m[8], group: GROUP2.has(id) ? 2 : 1 });
    }
    const skins = await Promise.all(c.skins.map(async s => {
      const t = await new THREE.TextureLoader().loadAsync(`/skins/${s}.jpg`);
      t.colorSpace = THREE.NoColorSpace; t.flipY = false; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
    }));
    const d = { scene: g.scene, clips: new Map(g.animations.map(a => [a.name, a])), motions, skins };
    classReady.set(cls, d);
    return d;
  })());
  return p;
}

/** C_ActorSys.Init3D: every actor class with its skins (the port: into the class cache) */
export async function preloadActorClasses(progress?: (pct: number) => void) {
  let done = 0; const n = ACTOR_CLASS.length - 1;
  await Promise.all(ACTOR_CLASS.slice(1).map((_, i) => loadClass(i + 1).then(() => progress?.(100 * ++done / n))));
}

/** one entry of bonesPlayer.playList; times in ms */
interface Entry { m: MotionDef; loop: boolean; start: number; end: number; scale: number; time: number }

/** Director's bonesPlayer as far as C_BonesControl uses it */
class BonesPlayer {
  playList: Entry[] = []; blendTime = 0; playRate = 1;
  private from: { e: Entry; time: number } | null = null; private blendT = 0; private blendDur = 0;
  private mixer: THREE.AnimationMixer; private actions = new Map<string, THREE.AnimationAction>(); private live = new Set<THREE.AnimationAction>();
  constructor(root: THREE.Object3D, private clips: Map<string, THREE.AnimationClip>) { this.mixer = new THREE.AnimationMixer(root); }
  private action(name: string) {
    let a = this.actions.get(name);
    if (!a) {
      const clip = this.clips.get(name); if (!clip) return null;
      a = this.mixer.clipAction(clip); a.play(); a.paused = true; a.enabled = false; this.actions.set(name, a);
    }
    return a;
  }
  private entry(m: MotionDef, loop: boolean, start: number, end: number, scale: number, offset: number): Entry {
    return { m, loop, start, end, scale, time: Math.min(end, Math.max(start, offset)) };
  }
  /** a new motion at the head: blend from the pose of the previous head over blendTime */
  private headChanged(prev: Entry | undefined) {
    const head = this.playList[0];
    if (prev && head && prev !== head && this.blendTime > 0 && prev.m.clip !== head.m.clip) { this.from = { e: prev, time: prev.time }; this.blendT = 0; this.blendDur = this.blendTime; }
    else this.from = null;
  }
  play(m: MotionDef, loop: boolean, start: number, end: number, scale: number, offset: number) {
    const prev = this.playList[0]; this.playList.unshift(this.entry(m, loop, start, end, scale, offset)); this.headChanged(prev);
  }
  queue(m: MotionDef, loop: boolean, start: number, end: number, scale: number, offset: number) {
    const prev = this.playList[0]; this.playList.push(this.entry(m, loop, start, end, scale, offset)); if (!prev) this.headChanged(prev);
  }
  playNext() { const prev = this.playList.shift(); this.headChanged(prev); }
  removeLast() { this.playList.pop(); }
  step(dt: number) {
    const e = this.playList[0]; if (!e) return;
    e.time += dt * 1000 * e.scale * this.playRate;
    if (e.time >= e.end) {
      if (e.loop) { const len = e.end - e.start; e.time = len > 0 ? e.start + (e.time - e.end) % len : e.end; }
      else if (this.playList.length > 1) { e.time = e.end; this.playNext(); }
      else e.time = e.end; // the last motion holds its end pose
    }
    if (this.from && (this.blendT += dt * 1000) >= this.blendDur) this.from = null;
  }
  /** pose the skeleton */
  apply() {
    const e = this.playList[0];
    const used = new Map<THREE.AnimationAction, [number, number]>();
    if (e) {
      const w = this.from ? this.blendT / this.blendDur : 1;
      const a = this.action(e.m.clip); if (a) used.set(a, [e.time, w]);
      if (this.from) { const b = this.action(this.from.e.m.clip); if (b && b !== a) used.set(b, [this.from.time, 1 - w]); }
    }
    for (const a of this.live) if (!used.has(a)) a.enabled = false;
    this.live.clear();
    for (const [a, [t, w]] of used) { a.enabled = true; a.time = t / 1000; a.setEffectiveWeight(w); this.live.add(a); }
    this.mixer.update(0);
  }
}

export class Actor implements BotActor {
  bot!: Bot;
  readonly node = new THREE.Group();
  private cls: number; private data!: ClassData; private model!: THREE.Object3D; private hand!: THREE.Object3D;
  private actorMats: THREE.ShaderMaterial[] = []; private skinMats: THREE.ShaderMaterial[] = []; private holder: THREE.Group | null = null; private weaponMats: THREE.ShaderMaterial[][] = [];
  private weapons: (THREE.Group | null)[] = []; private weapon: THREE.Group | null = null;
  private flares: (THREE.Mesh | null)[] = []; private flare: THREE.Mesh | null = null; private flareOn = false; private flareTimer = 0; private flareDuration = 0;
  private shadow!: THREE.Mesh; private shadowMat!: THREE.ShaderMaterial; private shadowTimer = 0;
  private bones!: BonesPlayer; private motionId = 'idle_rest'; private active = false;
  /** pSpawnParSys (cActorSys.GetSpawnFX: C_ParSysBurst05 with the class's SpawnTex) */
  private spawnFx!: SpawnFx;
  private fireSndType: 'none' | 'ONESHOT' | 'LOOPING' = 'none'; private fireSndChannel = 0; private fireSndTimer = 0; private fireSndInterval = 0;
  private gruntTime = 0; private wPos = V(); private wRot = V(); private firePos = V();
  constructor(private scene: THREE.Scene, private snd: Sound, cls: number, private skin: number, private now: () => number) { this.cls = cls; }

  /** C_ActorSys.GetActor for pActorClass: the model with its skin under pActorModelNode, the bones player */
  private buildModel() {
    const c = ACTOR_CLASS[this.cls]!;
    this.actorMats = []; this.skinMats = [];
    this.model = cloneSkinned(this.data.scene);
    // "SkinRoot:Group01" carries the W3D model's own transform; C_ActorSys.GetActor replaces it (OffsetPos, rotation)
    this.model.traverse(o => { if (o.name.startsWith('SkinRoot')) { o.position.set(0, 0, 0); o.quaternion.identity(); } });
    this.model.traverse(o => {
      const m = o as THREE.SkinnedMesh; if (!m.isMesh) return;
      const src = m.material as THREE.MeshStandardMaterial;
      const gun = src.name === 'Gun_Bone'; // WeaponShaderId 2: SetSkin leaves it alone
      const mat = litMaterial(gun ? src.map : this.data.skins[this.skin - 1], { ...ACTOR_SHADER, side: THREE.FrontSide, skinned: true });
      if (gun && src.map) src.map.colorSpace = THREE.NoColorSpace;
      m.material = mat; m.frustumCulled = false; this.actorMats.push(mat); if (!gun) this.skinMats.push(mat);
    });
    const holder = new THREE.Group(); holder.position.copy(c.offset); holder.rotation.y = MODEL_ROT_Y * D2R; holder.add(this.model);
    this.holder = holder; this.node.add(holder); this.node.scale.setScalar(c.scale);
    this.hand = this.model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(WEAPON_BONE)) ?? this.model.getObjectByName(WEAPON_BONE)!; // GLTFLoader: "Bip01_R_Hand"
    if (!this.hand) throw new Error('C_Actor: no weapon bone ' + WEAPON_BONE);
    this.bones = new BonesPlayer(this.model, this.data.clips);
  }
  /** C_Actor.SetClass: another class's model (the classes are loaded with the game), skin and weapon kept */
  setClass(cls: number) {
    if (cls < 1 || cls > ACTOR_CLASS.length - 1 || cls === this.cls) return;
    const d = classReady.get(cls); if (!d) return;
    if (this.holder) this.node.remove(this.holder);
    const wasActive = this.active;
    this.cls = cls; this.data = d; this.buildModel(); this.active = wasActive; this.motionId = 'idle_rest';
    if (this.skin > d.skins.length) this.skin = 1;
    this.setSkin(this.skin);
    if (this.bot) this.switchWeapon(this.bot.weaponCurIdx);
  }
  /** C_Actor.SetSkin: the skin texture on every shader but the weapon's */
  setSkin(skin: number) {
    if (skin < 1 || skin > this.data.skins.length) return;
    this.skin = skin;
    for (const m of this.skinMats) m.uniforms.base.value = this.data.skins[skin - 1];
  }
  get actorClass() { return this.cls; }
  get actorSkin() { return this.skin; }

  /** C_ActorSys.GetActor / GetWeapon / GetWeaponFlare / GetActorShadow + C_Actor.Init3D, InitWeapons, SetSkin */
  async init() {
    this.data = await loadClass(this.cls);
    this.buildModel();
    for (let i = 2; i <= 5; i++) {
      const parts = await shape(ITEM_DEFS.WEAPON[i]!.glb), first = parts[0].name, g = new THREE.Group(), mats: THREE.ShaderMaterial[] = [];
      for (const p of parts) if (p.name === first) { const mt = litMaterial(p.map, { ...WEAPON_SHADER, side: THREE.FrontSide }); mats.push(mt); g.add(new THREE.Mesh(p.geometry, mt)); }
      g.visible = false; this.node.add(g); this.weapons[i] = g; this.weaponMats[i] = mats;
      const f = FLARE[i]!, fl = new THREE.Mesh(PLANE, spriteMaterial(await tex(f.tex)));
      fl.scale.setScalar(f.size); fl.visible = false; fl.renderOrder = 10; this.scene.add(fl); this.flares[i] = fl;
    }
    this.spawnFx = new SpawnFx(this.scene, await tex('Flarel~6')); // DEF.Actor SpawnTex (all three classes)
    this.shadowMat = spriteMaterial(await tex('Shadow_64_feather4'), SHADOW_BLEND / 100);
    this.shadow = new THREE.Mesh(PLANE, this.shadowMat); this.shadow.scale.setScalar(SHADOW_SCALE); this.shadow.renderOrder = 4; this.shadow.visible = false;
    this.node.visible = false;
    this.scene.add(this.node, this.shadow);
  }

  // ------------------------------------------------ C_BonesControl
  playMotion(id: Motion, force = false) {
    if (!this.active) return; // pbBonesActive
    const m = this.data.motions.get(id.toLowerCase());
    if (!m) return; // "ERROR: C_BonesControl.PlayMotion(), motion does not exist" (#WEAPON_SWITCH, #WalkF ...)
    const pl = this.bones.playList;
    if (!force && pl.length > 0 && m.clip === pl[0].m.clip) return;
    if (this.data.motions.get(this.motionId)?.loop === 6 && pl.length === 2) return;
    const prev = this.data.motions.get(this.motionId);
    this.motionId = m.id;
    this.bones.blendTime = prev?.group === 1 && m.group === 2 ? 0 : m.blend;
    if (m.loop > 0) while (pl.length > 1) this.bones.removeLast(); // TrimPlayList(1)
    const scale = FIRE_MOTION.has(m.id) ? m.rate * (m.end - m.start) / WEAPONS[this.bot.weaponCurIdx].fire / 1000 : m.rate;
    switch (m.loop) {
      case 0: this.bones.play(m, false, m.start, m.end, scale, m.offset); break;
      case 1: case 2: // (#SYNCHRONIZED is not used by the motion tables)
        if (pl.length) { this.bones.queue(m, true, m.start, m.end, scale, m.offset); this.bones.playNext(); }
        else this.bones.play(m, true, m.start, m.end, scale, m.offset);
        break;
      case 6:
        this.bones.queue(m, false, m.start, m.end, scale, m.offset);
        this.bones.queue(m, true, m.end - 2, m.end, scale / 1000, m.end - 2);
        this.bones.playNext();
        break;
    }
  }
  private resetBonesPlayer() { this.bones.playList.length = 0; this.bones.playRate = 1; this.active = true; }
  /** C_BonesControl.poseMotion(aMotionID, #random / #end): the motion at an offset, then bonesPlayer.pause (C_Actor.PlayerPose) */
  poseMotion(id: Motion, offset: 'random' | 'end') {
    const m = this.data.motions.get(id.toLowerCase()); if (!m) return;
    this.resetBonesPlayer(); this.bones.blendTime = 0;
    this.bones.play(m, false, m.start, m.end, 1, offset === 'end' ? m.end : m.start + Math.floor(Math.random() * (m.end - m.start)) + 1);
    this.bones.playRate = 0;
  }

  // ------------------------------------------------ C_Actor
  spawn(position: THREE.Vector3, ground: THREE.Vector3, yaw: number, opt?: 'NOSPAWNFX') {
    this.setNode(position, yaw);
    this.resetBonesPlayer();
    this.playMotion('Idle_Rest');
    if (opt === 'NOSPAWNFX') return;
    for (const m of this.actorMats) this.setOpacity(m, 0);
    this.fireSndChannel = 0; this.fireSndType = 'none'; this.fireSndTimer = 0; this.fireSndInterval = 0;
    this.gruntTime = this.now();
    this.spawnFx.expire(); this.spawnFx.place(ground); this.spawnFx.play();
  }
  /** C_Bot.Step #Spawn: pSpawnParSys.pModel.rotate(0, 180 * pFrameTime, 0); the loop ends 1 s before the spawn is over */
  spawnFxStep(dt: number, endLoop: boolean) { this.spawnFx.rotate(180 * dt); if (endLoop) this.spawnFx.endLoop(); }
  spawnFxExpire() { this.spawnFx.expire(); }
  /** C_Actor.pause / UnPause: pSpawnParSys.pause() */
  pause(on: boolean) { this.spawnFx.freeze(on); }
  deactivate() {
    this.spawnFx?.expire();
    this.active = false; this.node.visible = false; this.shadow.visible = false;
    for (const f of this.flares) if (f) f.visible = false;
    this.flareOn = false;
  }
  /** port-side: take the actor out of the scene (C_Game.EndGame keeps the bots allocated; the port rebuilds them per game) */
  dispose() { this.deactivate(); this.scene.remove(this.node, this.shadow, ...this.flares.filter(Boolean) as THREE.Object3D[]); }
  setNode(position: THREE.Vector3, yaw: number) { this.node.position.copy(position); this.node.rotation.set(0, yaw * D2R, 0); }
  private setOpacity(m: THREE.ShaderMaterial, o: number) {
    m.uniforms.opacity.value = o; const t = o < 1; if (m.transparent !== t) { m.transparent = t; m.depthWrite = !t; }
  }
  setBlend(blend: number, opt?: 'WEAPONONLY' | 'ACTORONLY') {
    const b = Math.max(0, Math.min(100, blend)) / 100;
    if (opt !== 'WEAPONONLY') for (const m of this.actorMats) this.setOpacity(m, b);
    if (opt !== 'ACTORONLY') for (const m of this.weaponMats[this.bot.weaponCurIdx] ?? []) this.setOpacity(m, b);
    this.shadowMat.uniforms.opacity.value = b * SHADOW_BLEND / 100;
  }
  switchWeapon(idx: number) {
    if (this.weapon) this.weapon.visible = false;
    if (this.flare) this.flare.visible = false;
    const c = ACTOR_CLASS[this.cls]!;
    this.weapon = this.weapons[idx] ?? null;
    if (this.weapon) this.weapon.scale.setScalar(1 / c.scale);
    for (const m of this.weaponMats[idx] ?? []) this.setOpacity(m, 1);
    this.wPos = c.wPos[idx]?.clone() ?? V(); this.wRot = c.wRot.clone();
    this.flare = this.flares[idx] ?? null; this.flareDuration = FLARE[idx]?.interval ?? 1;
    this.flareOn = false;
  }
  /** UpdateWeapon: the weapon on the hand bone, rotated and moved in its own space; steps the flare */
  private updateWeapon(dt: number) {
    const w = this.weapon; if (!w) return;
    this.node.updateMatrixWorld(true);
    const rel = new THREE.Matrix4().copy(this.node.matrixWorld).invert().multiply(this.hand.matrixWorld);
    const p = V(), q = new THREE.Quaternion(), s = V(); rel.decompose(p, q, s);
    q.multiply(qEuler(V(this.wRot.x, this.wRot.y, 0))).multiply(qEuler(V(0, 0, this.wRot.z)));
    w.position.copy(p).add(this.wPos.clone().multiplyScalar(w.scale.x).applyQuaternion(q)); w.quaternion.copy(q);
    w.updateMatrixWorld(true);
    if (this.flareOn) {
      this.flareTimer += dt;
      if (this.flareTimer > this.flareDuration) { this.flareOn = false; if (this.flare) this.flare.visible = false; }
    }
  }
  private flareWorldPos() {
    const z = FLARE[this.bot.weaponCurIdx]?.z ?? 0;
    return this.weapon ? this.weapon.localToWorld(V(0, 0, -1 + z)) : this.bot.position.clone();
  }
  fireWeaponBotPrep() {
    this.updateWeapon(0);
    this.flareOn = true; this.flareTimer = 0;
    if (this.flare) { this.flare.visible = this.node.visible; this.flare.userData.roll = random(360); }
    this.firePos = this.flareWorldPos();
    return this.firePos.clone();
  }
  /** FireWeapon_Net: the flare, then the missile from the flare towards what the sender's fire ray hits */
  fireWeaponNet(firePos: THREE.Vector3, fireDirN: THREE.Vector3, ray: (o: THREE.Vector3, d: THREE.Vector3) => THREE.Vector3 | null, launch: (pos: THREE.Vector3, dirN: THREE.Vector3) => void) {
    const p = this.fireWeaponBotPrep();
    const hit = ray(firePos, fireDirN);
    const dir = hit ? hit.clone().sub(p).normalize() : fireDirN.clone();
    launch(p.clone().addScaledVector(dir, 1), dir);
    this.playSound('fire');
  }
  flareOff() { this.flareOn = false; if (this.flare) this.flare.visible = false; }
  fireStart() {
    const i = this.bot.weaponCurIdx;
    if (i === 3) { this.fireSndType = 'LOOPING'; this.fireSndTimer = 0; this.fireSndInterval = this.snd.sampleDuration('WEAPON', i, 'fire'); }
    else this.fireSndType = 'ONESHOT';
    this.fireSndChannel = 0;
  }
  fireStop() { this.playSound('ENDFIRE'); this.fireSndType = 'none'; }
  playSound(cmd: 'fire' | 'ENDFIRE' | 'jumppad' | 'HEADSHOT' | 'GRUNT' | 'DEATH' | 'TAUNT') {
    const b = this.bot, pos = b.position, pt = (b as { playerType?: 'BOT' | 'network' }).playerType ?? 'BOT'; // pOwner.pPlayerType
    switch (cmd) {
      case 'fire':
        if (this.fireSndType !== 'LOOPING' || this.fireSndChannel === 0) this.fireSndChannel = this.snd.play(pt, 'WEAPON', b.weaponCurIdx, 'fire', pos);
        break;
      case 'ENDFIRE':
        if (this.fireSndType === 'LOOPING' && this.fireSndChannel) { this.snd.play(pt, 'WEAPON', b.weaponCurIdx, 'ENDFIRE', pos, this.fireSndChannel); this.fireSndChannel = 0; }
        break;
      case 'jumppad': this.snd.play('world', 'world', 1, 'jumppad', pos); break;
      case 'HEADSHOT': this.snd.play('world', 'ANNOUNCER', 1, 'HEADSHOT', null); break;
      case 'GRUNT':
        if (this.now() - this.gruntTime > 1000) { this.snd.play(pt, 'actor', this.cls, 'GRUNT', pos); this.gruntTime = this.now(); }
        break;
      case 'DEATH':
        if (this.fireSndChannel) this.playSound('ENDFIRE');
        this.snd.play(pt, 'actor', this.cls, 'DEATH', pos);
        break;
      case 'TAUNT': this.snd.play(pt, 'actor', this.cls, 'TAUNT', pos); break;
    }
  }
  /** Step_Bot: the looping fire sound (the node and proxies are placed by the bot) */
  stepBot(dt: number) {
    if (this.fireSndType === 'LOOPING' && (this.fireSndTimer += dt) > this.fireSndInterval) {
      this.fireSndTimer = 0; this.fireSndChannel = 0; this.playSound('fire');
    }
  }

  /** the render part of F_Main: the bones player runs, then C_Bot.UnCull -> C_Actor.UnCull (weapon, shadow) */
  render(dt: number, cam: THREE.Camera) {
    const b = this.bot, on = b.gameState !== 'INACTIVE' && this.active;
    this.node.visible = on; this.shadow.visible = on;
    this.spawnFx.step(dt); this.spawnFx.render(cam);
    if (!on) { if (this.flare) this.flare.visible = false; return; }
    this.bones.step(dt); this.bones.apply();
    if (this.weapon) this.weapon.visible = true;
    this.updateWeapon(dt);
    this.shadow.position.copy(b.groundPosition).addScaledVector(b.groundNormal, DECAL_OFFSET);
    if ((this.shadowTimer += dt) > SHADOW_INTERVAL) {
      this.shadowTimer = 0;
      this.shadow.quaternion.copy(qPointAt(this.shadow.position, this.shadow.position.clone().add(b.groundNormal), GV_UP2));
    }
    if (this.flare && this.flareOn) { // StepSprite: the sprite faces the camera
      const p = this.flareWorldPos();
      this.flare.visible = true; this.flare.position.copy(p);
      this.flare.quaternion.copy(qPointAt(p, cam.position)).multiply(qEuler(V(0, 0, this.flare.userData.roll ?? 0)));
    }
  }
}
