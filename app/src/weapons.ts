// Port of C_Weapon, C_MissileSys (+ C_Missile), the scope and shake modes of C_Camera, the crosshair/scope part of
// C_Overlay and the effect classes the missiles use: C_Object3D (sprites, decals, impacts), C_Object3DComp01,
// C_ParSysBurst01/03/04, C_ParSysComp01 and C_ParSysTrail02 (Director #particle resources, emulated on the CPU).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { TriWorld } from './physics';
import { PointLight, litMaterial, rgb } from './map';
import type { Sound } from './sound';
import {
  DECAL_OFFSET, DECAL_SCALE, MISSILES, MissilePhysics, RAY_SKIP, WEAPONS, applyMissileHit, isMapModel, qEuler, qPointAt, random,
  type Entity, type HitSource, type MissileDef, type MissileHit, type MissileOwner,
} from './combat';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const D2R = Math.PI / 180;
const OUT_WORLD = V(0, -100000, 0);
export { qPointAt };

// ---------------------------------------------------------------- textures (tools/build_weapons.py)

const gltf = new GLTFLoader();
let manifest: Record<string, { img: string; alpha?: string }> = {};
const canvasCache = new Map<string, Promise<HTMLCanvasElement>>();
const texCache = new Map<string, Promise<THREE.Texture>>();
const image = (url: string) => new Promise<HTMLImageElement>((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = err; i.src = url; });

let manifestP: Promise<void> | null = null;
/** the texture manifest of tools/build_weapons.py (once) */
export function loadTextureManifest() {
  return manifestP ??= fetch('/weapons/manifest.json').then(r => r.json()).then(m => { manifest = m; });
}
/** the cast member as a canvas, with its ALFA plane as alpha */
export function canvasOf(name: string) {
  let p = canvasCache.get(name);
  if (!p) canvasCache.set(name, p = (async () => {
    const m = manifest[name]; if (!m) throw new Error('texture ' + name);
    const img = await image('/weapons/' + m.img), cv = document.createElement('canvas');
    cv.width = img.width; cv.height = img.height;
    const g = cv.getContext('2d', { willReadFrequently: true })!; g.drawImage(img, 0, 0);
    if (m.alpha) {
      const a = await image('/weapons/' + m.alpha), ac = document.createElement('canvas'); ac.width = a.width; ac.height = a.height;
      const ag = ac.getContext('2d', { willReadFrequently: true })!; ag.drawImage(a, 0, 0);
      const d = g.getImageData(0, 0, cv.width, cv.height), ad = ag.getImageData(0, 0, cv.width, cv.height).data;
      for (let i = 0; i < d.data.length; i += 4) d.data[i + 3] = ad[i];
      g.putImageData(d, 0, 0);
    }
    return cv;
  })());
  return p;
}
/** GetTexture: one texture per member, shared */
export function tex(name: string) {
  let p = texCache.get(name);
  if (!p) texCache.set(name, p = canvasOf(name).then(cv => {
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.NoColorSpace; t.flipY = false; t.needsUpdate = true; // v = 0 is the top row, like the GLB textures
    return t;
  }));
  return p;
}
/** frames base00 .. base(n-1) as in C_Object3D.SetAnim #TEXFRAME */
const frames = (first: string, n: number) => {
  const base = first.slice(0, -2), start = Number(first.slice(-2));
  return Promise.all(Array.from({ length: n }, (_, i) => tex(base + String(start + i).padStart(2, '0'))));
};

/** C_Object3D sprite shader: emissive white, no lighting, texture alpha; blend = opacity */
export function spriteMaterial(map: THREE.Texture | null, opacity = 1) {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { map: { value: map }, opacity: { value: opacity } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `uniform sampler2D map; uniform float opacity; varying vec2 vUv;
      void main() { vec4 t = texture2D(map, vUv); if (t.a * opacity < .004) discard; gl_FragColor = vec4(t.rgb, t.a * opacity); }`,
  });
}
/** #plane model resource, 1 x 1, v = 0 at the top */
export const PLANE = new THREE.PlaneGeometry(1, 1);
{ const uv = PLANE.getAttribute('uv'); for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i)); }

export interface ShapePart { geometry: THREE.BufferGeometry; material: string; map: THREE.Texture | null; name: string; color: THREE.Color }
const shapeCache = new Map<string, Promise<ShapePart[]>>();
/** the meshes of a W3D member, in model space (cloneModelFromCastmember; the scripts set the transforms themselves) */
export function shape(glb: string, dir = 'phosphor_beta2_043') {
  let p = shapeCache.get(glb);
  if (!p) shapeCache.set(glb, p = gltf.loadAsync(`/${dir}/${glb}.glb`).then(g => {
    const parts: ShapePart[] = [];
    g.scene.traverse(o => {
      const m = o as THREE.Mesh; if (!m.isMesh) return;
      let node: THREE.Object3D = m; while (node.parent && node.parent.name !== 'SceneRoot') node = node.parent;
      const mat = m.material as THREE.MeshStandardMaterial;
      if (mat.map) { mat.map.colorSpace = THREE.NoColorSpace; mat.map.needsUpdate = true; }
      parts.push({ geometry: m.geometry, material: mat.name, map: mat.map, name: node.name, color: mat.color.clone() });
    });
    return parts;
  }));
  return p;
}
const g3 = (v: number) => rgb(v, v, v);
/** shader values of the missile/impact members (IFX material blocks + C_MissileSys.TweakPostBuild) */
function shapeMaterial(p: ShapePart) {
  switch (p.material) {
    case 'laserboltinner': case 'bulletTracerInner': return litMaterial(null, { emissive: g3(255), ambient: g3(0), diffuse: g3(0) });
    case 'laserboltouter': return litMaterial(null, { emissive: rgb(160, 160, 255), ambient: g3(0), diffuse: g3(0), opacity: 0.4 });
    case 'bulletTracer': return litMaterial(null, { emissive: rgb(255, 208, 94), ambient: g3(0), diffuse: g3(0), opacity: 0.3 });
    case 'rocketbody': return litMaterial(p.map, { emissive: g3(160), ambient: g3(30), diffuse: g3(255) });
    case 'rocketskirt': case 'rocketexhaust':
      return litMaterial(p.map, { emissive: rgb(255, 100, 80), ambient: g3(0), diffuse: g3(0), transparent: true });
    default: return litMaterial(p.map, { emissive: g3(255), ambient: g3(0), diffuse: g3(0), transparent: true });
  }
}

// ---------------------------------------------------------------- particles

interface ParParams {
  color: [THREE.Vector3, THREE.Vector3]; size: [number, number]; blend: [number, number];
  mode: 'burst' | 'stream'; loop: boolean; direction: THREE.Vector3; angle: number;
  drag: number; gravity: THREE.Vector3; wind: THREE.Vector3; speed: [number, number]; count: number; life: number;
}
/** Director #particle model resource, emulated: ages, colour/size/blend tween by age, cone emission. */
class Particles {
  readonly mesh: THREE.Mesh; private n: number;
  private pos: Float32Array; private vel: Float32Array; private age: Float32Array; private alive: Uint8Array;
  private paused = true; private frozen = false; private streamAcc = 0; private emitted = 0;
  /** emitter.region: 1 point, a line (2) or a quad (4 corners) */
  region: THREE.Vector3[] = [V(), V()];
  /** the model transform (null: the particles are in world space) */
  transform: THREE.Matrix4 | null = null;
  constructor(scene: THREE.Scene, map: THREE.Texture, readonly p: ParParams) {
    this.n = p.count;
    this.pos = new Float32Array(this.n * 3); this.vel = new Float32Array(this.n * 3); this.age = new Float32Array(this.n); this.alive = new Uint8Array(this.n);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.n * 12), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.n * 16), 4).setUsage(THREE.DynamicDrawUsage));
    const uv = new Float32Array(this.n * 8), idx: number[] = [];
    for (let i = 0; i < this.n; i++) { uv.set([0, 1, 1, 1, 1, 0, 0, 0], i * 8); idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3); }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); geo.setIndex(idx);
    this.mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { map: { value: map } },
      vertexShader: 'attribute vec4 color; varying vec4 vC; varying vec2 vUv; void main() { vC = color; vUv = uv; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.); }',
      fragmentShader: 'uniform sampler2D map; varying vec4 vC; varying vec2 vUv; void main() { vec4 t = texture2D(map, vUv); gl_FragColor = vec4(t.rgb * vC.rgb, t.a * vC.a); }',
    }));
    this.mesh.frustumCulled = false; this.mesh.visible = false; scene.add(this.mesh);
  }
  private emit(i: number) {
    const p = this.p, r = this.region, t = Math.random();
    const o = r.length >= 4 ? r[0].clone().lerp(r[1], t).lerp(r[2].clone().lerp(r[3], t), Math.random())
      : r[0].clone().lerp(r[r.length - 1], t);
    let d = p.direction.clone();
    const ang = p.angle * D2R, cos = 1 - Math.random() * (1 - Math.cos(ang)), sin = Math.sqrt(Math.max(0, 1 - cos * cos)), phi = Math.random() * 2 * Math.PI;
    if (d.lengthSq() < 1e-9) d = V(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
    d.normalize();
    const a = Math.abs(d.y) < 0.9 ? V(0, 1, 0) : V(1, 0, 0), u = a.cross(d).normalize(), w = d.clone().cross(u);
    const dir = d.multiplyScalar(cos).addScaledVector(u, sin * Math.cos(phi)).addScaledVector(w, sin * Math.sin(phi));
    dir.multiplyScalar(p.speed[0] + Math.random() * (p.speed[1] - p.speed[0]));
    this.pos.set([o.x, o.y, o.z], i * 3); this.vel.set([dir.x, dir.y, dir.z], i * 3); this.age[i] = 0; this.alive[i] = 1; this.emitted++;
  }
  start() {
    this.paused = false; this.frozen = false; this.mesh.visible = true; this.alive.fill(0); this.streamAcc = 0; this.emitted = 0;
    if (this.p.mode === 'burst') for (let i = 0; i < this.n; i++) this.emit(i);
  }
  stop() { this.paused = true; this.mesh.visible = false; this.alive.fill(0); }
  /** pResPS.paused (the game pause) */
  freeze(on: boolean) { this.frozen = on; }
  step(dt: number) {
    if (this.paused || this.frozen) return;
    const p = this.p;
    // #stream: numParticles spread over one lifetime; with emitter.loop = 0 the stream ends after numParticles
    if (p.mode === 'stream' && (p.loop || this.emitted < this.n)) {
      this.streamAcc += dt * this.n / p.life;
      for (let i = 0; i < this.n && this.streamAcc >= 1 && (p.loop || this.emitted < this.n); i++) if (!this.alive[i]) { this.emit(i); this.streamAcc--; }
      if (this.streamAcc > 1) this.streamAcc = 1;
    }
    for (let i = 0; i < this.n; i++) {
      if (!this.alive[i]) continue;
      if ((this.age[i] += dt) >= p.life) { this.alive[i] = 0; continue; }
      const k = i * 3, v = this.vel;
      v[k] += p.gravity.x * dt; v[k + 1] += p.gravity.y * dt; v[k + 2] += p.gravity.z * dt;
      if (p.drag > 0) { const f = Math.max(0, 1 - p.drag * dt); for (let j = 0; j < 3; j++) v[k + j] = v[k + j] * f + p.wind.getComponent(j) * p.drag * dt; }
      this.pos[k] += v[k] * dt; this.pos[k + 1] += v[k + 1] * dt; this.pos[k + 2] += v[k + 2] * dt;
    }
  }
  /** facecamera billboards */
  render(right: THREE.Vector3, up: THREE.Vector3) {
    if (!this.mesh.visible) return;
    const P = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute, C = this.mesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    const p = this.p, pa = P.array as Float32Array, ca = C.array as Float32Array, m = this.transform?.elements;
    for (let i = 0; i < this.n; i++) {
      if (!this.alive[i]) { pa.fill(0, i * 12, i * 12 + 12); ca.fill(0, i * 16, i * 16 + 16); continue; }
      const t = this.age[i] / p.life, s = (p.size[0] + (p.size[1] - p.size[0]) * t) / 2;
      let x = this.pos[i * 3], y = this.pos[i * 3 + 1], z = this.pos[i * 3 + 2];
      if (m) [x, y, z] = [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
      const rx = right.x * s, ry = right.y * s, rz = right.z * s, ux = up.x * s, uy = up.y * s, uz = up.z * s;
      pa.set([x - rx - ux, y - ry - uy, z - rz - uz, x + rx - ux, y + ry - uy, z + rz - uz, x + rx + ux, y + ry + uy, z + rz + uz, x - rx + ux, y - ry + uy, z - rz + uz], i * 12);
      const c = p.color[0].clone().lerp(p.color[1], t), a = (p.blend[0] + (p.blend[1] - p.blend[0]) * t) / 100;
      for (let j = 0; j < 4; j++) ca.set([c.x, c.y, c.z, a], i * 16 + j * 4);
    }
    P.needsUpdate = true; C.needsUpdate = true;
  }
}

/** effect interface shared by the impact classes (Place / PlayAnim / Step / Expire) */
interface Fx { place(pos: THREE.Vector3, normal: THREE.Vector3): void; play(): void; step(dt: number): boolean; expire(): void; render(cam: THREE.Camera): void }
const camAxes = (cam: THREE.Camera) => ({ right: V(1, 0, 0).applyQuaternion(cam.quaternion), up: V(0, 1, 0).applyQuaternion(cam.quaternion) });

/** cEngine.pParticleFX / pDecalFX (1 low, 2 medium, 3 high): C_Engine.ReadSettings at start-up; the particle systems and
 *  decal rings take their sizes when they are built (F_Build), so a change in the settings counts after a restart */
export const FX_LEVEL = { particle: 2, decal: 2 };
export function setFxLevels(particle: number, decal: number) { FX_LEVEL.particle = particle; FX_LEVEL.decal = decal; }
const byLevel = (l: number, v: [number, number, number]) => v[Math.min(3, Math.max(1, l)) - 1];
/** emitter.numParticles per ParticleFX level */
const BURST_COUNT: Record<string, [number, number, number]> = { B01: [6, 12, 24], B02: [7, 7, 7], B03: [6, 9, 12], B04: [4, 7, 10], B06: [6, 12, 24] };
const BURST: Record<string, Omit<ParParams, 'direction' | 'mode' | 'loop'>> = {
  // C_ParSysBurst01 (count: BURST_COUNT by ParticleFX)
  B01: { color: [rgb(220, 220, 255), rgb(160, 160, 255)], size: [5, 3], blend: [100, 80], angle: 20, drag: 0, gravity: V(0, -8, 0), wind: V(), speed: [80, 180], count: 12, life: 0.6 },
  // C_ParSysBurst02 (numParticles 7 at every ParticleFX level, gravity gvDN * 10)
  B02: { color: [g3(255), rgb(64, 32, 0)], size: [4, 4], blend: [100, 100], angle: 15, drag: 0, gravity: V(0, -10, 0), wind: V(), speed: [60, 200], count: 7, life: 0.4 },
  // C_ParSysBurst03
  B03: { color: [g3(255), g3(255)], size: [20, 40], blend: [40, 0], angle: 40, drag: 5, gravity: V(), wind: V(0, 10, 0), speed: [30, 40], count: 9, life: 1.2 },
  // C_ParSysBurst04
  B04: { color: [g3(255), g3(255)], size: [4, 4], blend: [100, 40], angle: 100, drag: 0, gravity: V(0, -7, 0), wind: V(), speed: [60, 120], count: 7, life: 0.8 },
  // C_ParSysBurst06 (blood spray "blooddecalC_tw128_PS03")
  B06: { color: [rgb(220, 0, 0), rgb(200, 0, 0)], size: [2, 2], blend: [80, 60], angle: 45, drag: 0, gravity: V(0, -5, 0), wind: V(), speed: [25, 65], count: 12, life: 0.8 },
};
/** C_ParSysBurst01/02/03/04/06 */
class ParBurst implements Fx {
  private ps: Particles; private timer = 0; playing = false;
  constructor(scene: THREE.Scene, map: THREE.Texture, kind: keyof typeof BURST) {
    this.ps = new Particles(scene, map, { ...BURST[kind], count: byLevel(FX_LEVEL.particle, BURST_COUNT[kind]), direction: V(), mode: 'burst', loop: false });
  }
  place(pos: THREE.Vector3, normal: THREE.Vector3) {
    this.ps.region = [pos.clone(), pos.clone()];
    // Place() mirrors z unless the normal has no x part and points down; the emitter reads z mirrored again, so
    // the particles leave along the normal except in that case (assumption about the IFX emitter, see weapons notes)
    const nml = normal.clone();
    if (Math.sign(normal.x) !== 0 || Math.sign(normal.y) === 1) nml.z = -nml.z;
    this.ps.p.direction = V(nml.x, nml.y, -nml.z);
  }
  play() { this.ps.start(); this.timer = 0; this.playing = true; }
  step(dt: number) {
    this.ps.step(dt);
    if (this.playing && (this.timer += dt) > this.ps.p.life) { this.expire(); return true; }
    return false;
  }
  expire() { this.ps.stop(); this.playing = false; }
  freeze(on: boolean) { this.ps.freeze(on); }
  render(cam: THREE.Camera) { const a = camAxes(cam); this.ps.render(a.right, a.up); }
}
/** C_ParSysBurst05: the spawn FX of C_Actor (SpawnTex "Flarel~6"), a looping #stream rising from a 60 x 60 square at the
 *  ground position; the owner turns the model 180 deg/s and ends the loop 1 s before the spawn is over */
export class SpawnFx {
  private ps: Particles; private node = new THREE.Object3D(); playing = false;
  constructor(scene: THREE.Scene, map: THREE.Texture) {
    const d = 30;
    this.ps = new Particles(scene, map, {
      color: [g3(255), g3(255)], size: [120, 80], blend: [100, 20], mode: 'stream', loop: true, direction: V(0, 1, 0), angle: 5,
      drag: 0, gravity: V(), wind: V(), speed: [90, 110], count: byLevel(FX_LEVEL.particle, [20, 40, 60]), life: 1.2, // pResPS.lifeTime 1200 ms
    });
    this.ps.region = [V(-d, 0, -d), V(d, 0, -d), V(-d, 0, d), V(d, 0, d)];
    this.ps.transform = this.node.matrix;
  }
  /** Place(aPosition) */
  place(p: THREE.Vector3) { this.node.position.copy(p); this.node.rotation.set(0, 0, 0); this.node.updateMatrix(); }
  /** PlayAnim: emitter.loop = 1 */
  play() { this.ps.p.loop = true; this.ps.start(); this.playing = true; }
  /** pModel.rotate(0, 180 * pFrameTime, 0) */
  rotate(deg: number) { this.node.rotation.y += deg * D2R; this.node.updateMatrix(); }
  /** pResPS.emitter.loop = 0 */
  endLoop() { this.ps.p.loop = false; }
  /** the particle resource animates by itself (nobody calls C_ParSysBurst05.Step: only Expire ends it) */
  step(dt: number) { this.ps.step(dt); }
  expire() { this.ps.stop(); this.playing = false; }
  freeze(on: boolean) { this.ps.freeze(on); }
  render(cam: THREE.Camera) { const a = camAxes(cam); this.ps.render(a.right, a.up); }
}
/** C_ParSysComp01: Burst03 + Burst04 */
class ParComp implements Fx {
  private subs: ParBurst[]; private done = [true, true];
  constructor(scene: THREE.Scene, maps: THREE.Texture[]) { this.subs = [new ParBurst(scene, maps[0], 'B03'), new ParBurst(scene, maps[1], 'B04')]; }
  place(p: THREE.Vector3, n: THREE.Vector3) { for (const s of this.subs) s.place(p, n); }
  play() { this.subs.forEach((s, i) => { s.play(); this.done[i] = false; }); }
  step(dt: number) { this.subs.forEach((s, i) => { if (!this.done[i]) this.done[i] = s.step(dt); }); return this.done.every(Boolean); }
  expire() { for (const s of this.subs) s.expire(); }
  render(cam: THREE.Camera) { for (const s of this.subs) s.render(cam); }
}
/** C_ParSysTrail02 (rocket smoke): a #stream emitter along the segment the rocket moved this frame.
 *  C_ParSysTrail01: the same stream at the missile's position only (emitter.region = [aPos]), 64 particles at every
 *  ParticleFX level, blend 20 -> 0; Step expires it after pMaxLifeSeconds (10 s) of playing */
class ParTrail {
  private ps: Particles; private pos = V(); private prev = V(); private lifeTimer = 0; private playing = false;
  constructor(scene: THREE.Scene, map: THREE.Texture, private kind: 'PS_TRAIL01' | 'PS_TRAIL02' = 'PS_TRAIL02') {
    const t1 = kind === 'PS_TRAIL01';
    this.ps = new Particles(scene, map, {
      color: [g3(255), g3(255)], size: [28, 28], blend: [t1 ? 20 : byLevel(FX_LEVEL.particle, [25, 20, 15]), 0], mode: 'stream', loop: true, direction: V(0, 1, 0), angle: 80,
      drag: 0, gravity: V(), wind: V(), speed: [4, 16], count: t1 ? 64 : byLevel(FX_LEVEL.particle, [64, 128, 256]), life: 0.8,
    });
  }
  place(p: THREE.Vector3) { this.pos.copy(p); this.prev.copy(p); this.ps.region = [p.clone(), p.clone()]; }
  play() { this.ps.start(); this.lifeTimer = 0; this.playing = true; }
  step(dt: number, p: THREE.Vector3) {
    if (this.kind === 'PS_TRAIL01' && this.playing && (this.lifeTimer += dt) > 10) { this.expire(); return; }
    this.prev.copy(this.pos); this.pos.copy(p);
    this.ps.region = this.kind === 'PS_TRAIL01' ? [this.pos.clone(), this.pos.clone()] : [this.pos.clone(), this.prev.clone()];
    this.ps.step(dt);
  }
  expire() { this.ps.stop(); this.playing = false; }
  render(cam: THREE.Camera) { const a = camAxes(cam); this.ps.render(a.right, a.up); }
}

/** C_Object3D with #TEXFRAME animation: a #sprite (billboard) or a #shape, used as #IMPACT or #IMPACTCOMP */
class TexFrameObj {
  readonly obj: THREE.Object3D; private mats: THREE.ShaderMaterial[] = []; private timer = 0; playing = false;
  position = V(); rotation = new THREE.Quaternion(); private billboard: boolean;
  constructor(scene: THREE.Scene, private frames: THREE.Texture[], private rate: number, size: number, parts?: ShapePart[]) {
    this.billboard = !parts;
    if (parts) {
      this.obj = new THREE.Group();
      for (const p of parts) { const m = spriteMaterial(frames[0]); this.mats.push(m); this.obj.add(new THREE.Mesh(p.geometry, m)); }
    } else { const m = spriteMaterial(frames[0]); this.mats.push(m); this.obj = new THREE.Mesh(PLANE, m); }
    this.obj.scale.setScalar(size); this.obj.visible = false; scene.add(this.obj);
  }
  /** Place for #IMPACT: offset by pDecalOffset along the normal, pointAt the normal, random roll */
  placeImpact(pos: THREE.Vector3, normal: THREE.Vector3) {
    this.position = pos.clone().addScaledVector(normal, DECAL_OFFSET);
    this.rotation = qPointAt(this.position, this.position.clone().add(normal)).multiply(qEuler(V(0, 0, -60 + random(120))));
  }
  start() { this.timer = 0; this.playing = true; this.obj.visible = true; this.set(0); }
  private set(i: number) { for (const m of this.mats) m.uniforms.map.value = this.frames[i]; }
  step(dt: number) {
    if (!this.playing) return false;
    this.timer += dt;
    const i = Math.floor(this.timer * (this.frames.length / this.rate));
    if (i >= this.frames.length) { this.expire(); return true; }
    this.set(i); return false;
  }
  expire() { this.playing = false; this.obj.visible = false; }
  render(cam: THREE.Camera) {
    this.obj.position.copy(this.position);
    if (this.billboard) this.obj.quaternion.copy(qPointAt(this.position, cam.position)); // UpdateSprite (pvRotation stays 0 for #IMPACTCOMP)
    else this.obj.quaternion.copy(this.rotation); // UpdatePosRot
  }
}
/** #SHAPE impact (machine gun): bullet_impact_001 Cone01 with Impact_a_s50 frames */
class ShapeImpact implements Fx {
  constructor(private o: TexFrameObj) {}
  place(p: THREE.Vector3, n: THREE.Vector3) { this.o.placeImpact(p, n); }
  play() { this.o.start(); }
  step(dt: number) { return this.o.step(dt); }
  expire() { this.o.expire(); }
  render(cam: THREE.Camera) { this.o.render(cam); }
}
/** C_Object3DComp01 (rocket explosion): sprites started 0.2 s apart, the later ones 13..24 units off in each axis */
class SpriteComp implements Fx {
  private done: boolean[]; private runTimer = 0; private runIdx = 0; private offsets: number[];
  constructor(private subs: TexFrameObj[]) { this.done = subs.map(() => true); this.offsets = [...subs.map((_, i) => i * 0.2), 1000]; }
  place(p: THREE.Vector3) {
    const off = () => (random(2) === 1 ? -1 : 1) * (12 + random(12));
    this.subs.forEach((s, i) => { s.position = i ? p.clone().add(V(off(), off(), off())) : p.clone(); s.rotation.identity(); });
  }
  play() { this.subs[0].start(); this.done = this.subs.map((_, i) => i > 0); this.done[0] = false; this.runTimer = 0; this.runIdx = 0; }
  step(dt: number) {
    this.runTimer += dt;
    if (this.runTimer > this.offsets[this.runIdx + 1]) { this.runIdx++; this.subs[this.runIdx].start(); this.done[this.runIdx] = false; }
    this.subs.forEach((s, i) => { if (!this.done[i]) this.done[i] = s.step(dt); });
    return this.done.every(Boolean);
  }
  expire() { for (const s of this.subs) s.expire(); }
  render(cam: THREE.Camera) { this.subs.forEach((s, i) => { if (!this.done[i]) s.render(cam); }); }
}

// ---------------------------------------------------------------- C_Camera: scope zoom and view shake

export type CamMode = 'PLAYERVIEW' | 'SCOPEZOOMIN' | 'SCOPEHOLD' | 'SCOPEZOOMOUT';
export class CameraFx {
  mode: CamMode = 'PLAYERVIEW'; fov: number; fovMax: number;
  private fovDelta = 0; private fovMin = 0; private damped = new THREE.Quaternion();
  private scope = [-70, 5, 0, 0, 140, 0];
  private shakeState = 0; private shakeTimer = 0; private shakeFactor = 0; private shakeDuration = 0;
  private shakePos = V(); private shakeRot = new THREE.Quaternion(); private shakeTargetPos = V(); private shakeTargetRot = new THREE.Quaternion();
  constructor(readonly fovBase: number) { this.fov = this.fovMax = fovBase; this.scope[5] = fovBase; }
  setFov(f: number) { this.fov = Math.min(180, Math.max(0, f)); }
  cmd(c: CamMode | 'SHAKE', view?: THREE.Quaternion, shake?: [THREE.Vector3, THREE.Vector3, number, number]) {
    switch (c) {
      case 'PLAYERVIEW': this.mode = c; break;
      case 'SCOPEZOOMIN': this.fovDelta = this.scope[0]; this.fovMin = this.scope[1]; this.mode = c; if (view) this.damped.copy(view); break;
      case 'SCOPEHOLD': this.mode = c; break;
      case 'SCOPEZOOMOUT': this.fovDelta = this.scope[4]; this.fovMax = this.scope[5]; this.mode = c; break;
      case 'SHAKE':
        if (this.shakeState !== 0 || !shake) return;
        this.shakeTargetPos.copy(shake[0]); this.shakeTargetRot.copy(qEuler(shake[1]));
        this.shakePos.set(0, 0, 0); this.shakeRot.identity();
        this.shakeFactor = shake[2]; this.shakeDuration = shake[3]; this.shakeState = 1; this.shakeTimer = 0;
    }
  }
  /** C_Camera.Step for the player modes, given the player's view rotation */
  step(dt: number, view: THREE.Quaternion) {
    const lerp = Math.min(95, Math.max(5, 1600 * dt)) / 100;
    if (this.mode === 'SCOPEZOOMIN') { this.setFov(Math.max(this.fovMin, this.fov + this.fovDelta * dt)); }
    if (this.mode === 'SCOPEZOOMOUT') { this.setFov(Math.min(this.fovMax, this.fov + this.fovDelta * dt)); }
    if (this.mode !== 'PLAYERVIEW') this.damped.slerp(view, lerp); else this.damped.copy(view);
    if (this.shakeState) { // ViewShake
      const pct = Math.min(100, this.shakeFactor * dt) / 100;
      this.shakePos.lerp(this.shakeTargetPos, pct); this.shakeRot.slerp(this.shakeTargetRot, pct);
      if ((this.shakeTimer += dt) > this.shakeDuration) {
        if (this.shakeState === 1) { this.shakeTargetPos.set(0, 0, 0); this.shakeTargetRot.identity(); this.shakeTimer = 0; this.shakeState = 2; }
        else this.shakeState = 0;
      }
    }
  }
  /** the camera transform: damped rotation in the scope modes, then preRotate/preTranslate by the shake */
  apply(pos: THREE.Vector3, view: THREE.Quaternion, outPos: THREE.Vector3, outQuat: THREE.Quaternion) {
    outQuat.copy(this.mode === 'PLAYERVIEW' ? view : this.damped);
    outPos.copy(pos);
    if (this.shakeState) { outQuat.multiply(this.shakeRot); outPos.add(this.shakePos.clone().applyQuaternion(outQuat)); }
  }
}

// ---------------------------------------------------------------- C_Overlay: crosshair and scope display

class Overlay {
  private cross: HTMLImageElement; private scope: HTMLDivElement; private urls: Record<string, string> = {};
  constructor() {
    this.cross = Object.assign(document.createElement('img'), { style: 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);image-rendering:pixelated;pointer-events:none' });
    this.scope = Object.assign(document.createElement('div'), { style: 'position:fixed;inset:0;display:none;pointer-events:none;overflow:hidden' });
    document.body.append(this.scope, this.cross);
  }
  async init() {
    for (const n of ['crosshair_none', 'crosshair_pulse', 'crosshair_machine', 'crosshair_rocket', 'crosshair_rifle', 'crosshair_rifle_zoom', 'rcw_reticle_256_002_512x256'])
      this.urls[n] = (await canvasOf(n)).toDataURL();
    // group 2: crosshair_rifle_zoom (256, centred), the reticle mask (512 x 256, #FITHEIGHT, blend 70) and black side bars (blend 70)
    this.scope.innerHTML = `
      <div style="position:absolute;inset:0;display:flex;justify-content:center;opacity:.7">
        <div style="flex:1;background:#000"></div><img src="${this.urls.rcw_reticle_256_002_512x256}" style="height:100%;flex:none"><div style="flex:1;background:#000"></div></div>
      <img class="z" src="${this.urls.crosshair_rifle_zoom}" style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%)">`;
    this.resize(); addEventListener('resize', () => this.resize());
  }
  /** overlays keep their size relative to the original 640 x 480 viewport */
  private resize() {
    const s = innerHeight / 480;
    this.cross.style.width = this.cross.style.height = 32 * s + 'px';
    (this.scope.querySelector('.z') as HTMLImageElement).style.width = 256 * s + 'px';
  }
  private crossName = ''; private saveCrossName = '';
  setCrosshair(name: string) { this.crossName = name; this.cross.src = this.urls[name] ?? ''; }
  /** C_Editor StartEditor / StopEditor: the first crosshair texture (crosshair_none), then the saved one back */
  editorCrosshair(on: boolean) {
    if (on) { this.saveCrossName = this.crossName; this.cross.src = this.urls.crosshair_none ?? ''; }
    else if (this.saveCrossName) { this.cross.src = this.urls[this.saveCrossName] ?? ''; this.saveCrossName = ''; }
  }
  scopeDisplay(on: boolean) { this.scope.style.display = on ? '' : 'none'; }
  show(on: boolean) { this.cross.style.display = on ? '' : 'none'; if (!on) this.scope.style.display = 'none'; }
}

// ---------------------------------------------------------------- C_MissileSys

interface Missile {
  type: number; def: MissileDef; active: 0 | 1 | 2; phys: MissilePhysics; obj: THREE.Object3D | null;
  rot: THREE.Quaternion; impact: Fx; trail: ParTrail | null; sndChannel: number; owner: MissileOwnerEntity | null;
  /** pLight / pImpactLight (plFlagFX[3] / [4]) */
  light: PointLight | null; imLight: PointLight | null;
}
const LIGHT_ATTEN = V(0, 0, 0.00005);
const BLOOD_SPLAT = ['blooddecalA_tw128_00', 'blooddecalB_tw128_00', 'blooddecalC_tw128_00', 'bloodD_tw128_00', 'bloodA_tw256_00', 'bloodF_tw128_00'];
const BLOOD_SPLAT_SIZE = 64, BLOOD_SPLAT_SHIFT = 16;
type MissileOwnerEntity = MissileOwner & HitSource;
interface Decal { mesh: THREE.Mesh; mat: THREE.ShaderMaterial }

export class MissileSys {
  /** cServer.plEntityAllPlayer (for proxy hits and splash damage) */
  entities: Entity[] = [];
  private ms: Missile[][] = []; private decals: Decal[][] = []; private decalIdx: number[] = [];
  /** pDecalFadeShaderCnt: 4 / 6 / 8 by DecalFX */
  private fadeCnt = byLevel(FX_LEVEL.decal, [4, 6, 8]);
  /** plBloodSprayParSys (C_ParSysBurst06: 4 / 6 / 8 by ParticleFX) and plBloodSplat (6 / 12 / 24 by DecalFX) */
  private bloodSpray: ParBurst[] = []; private bloodSprayIdx = 0; private bloodSplat: Decal[] = []; private bloodSplatIdx = 0;
  constructor(private scene: THREE.Scene, private world: TriWorld, private snd: Sound) {}
  async init() {
    for (let t = 2; t < MISSILES.length; t++) {
      const d = MISSILES[t]!, list: Missile[] = [];
      const parts = d.type === 'SHAPE' ? await shape(d.glb) : null;
      for (let j = 0; j < d.count; j++) {
        let obj: THREE.Object3D | null = null;
        if (parts) { // #SHAPE: the member's meshes at scale SIZE; LaserBlue is visibility #both (the GLB is double sided anyway)
          obj = new THREE.Group(); for (const p of parts) obj.add(new THREE.Mesh(p.geometry, shapeMaterial(p)));
          obj.scale.setScalar(d.size); obj.visible = false; this.scene.add(obj);
        } // #SPRITE clear_8x8 (sniper): alpha 1/255, invisible
        list.push({ type: t, def: d, active: 0, phys: new MissilePhysics(this.world, d.speed, d.radius, d.collisionFreq), obj,
          rot: new THREE.Quaternion(), impact: await this.makeImpact(d), trail: d.trail ? new ParTrail(this.scene, await tex(d.trail), d.trType) : null, sndChannel: 0, owner: null,
          light: d.light ? new PointLight(rgb(...d.light), LIGHT_ATTEN.clone()) : null, imLight: d.imLight ? new PointLight(rgb(...d.imLight), LIGHT_ATTEN.clone()) : null });
      }
      this.ms[t] = list;
      const dt = await tex(d.decal);
      this.decals[t] = Array.from({ length: d.decalCnt }, () => {
        const mat = spriteMaterial(dt), mesh = new THREE.Mesh(PLANE, mat);
        mesh.scale.setScalar(d.decalSize); mesh.visible = false; this.scene.add(mesh);
        return { mesh, mat };
      });
      this.decalIdx[t] = 0;
    }
    const spray = await tex('blooddecalC_tw128_PS03');
    this.fadeCnt = byLevel(FX_LEVEL.decal, [4, 6, 8]);
    this.bloodSpray = Array.from({ length: byLevel(FX_LEVEL.particle, [4, 6, 8]) }, () => new ParBurst(this.scene, spray, 'B06'));
    for (let i = 0; i < byLevel(FX_LEVEL.decal, [6, 12, 24]); i++) { // C_Object3D #sprite #DECAL, #UNIQUESHADER: emissive 200, useDiffuseWithTexture
      const mat = litMaterial(await tex(BLOOD_SPLAT[i % BLOOD_SPLAT.length]), { emissive: g3(200), ambient: g3(63), diffuse: g3(255), transparent: true });
      mat.depthWrite = false;
      const mesh = new THREE.Mesh(PLANE, mat); mesh.scale.setScalar(BLOOD_SPLAT_SIZE); mesh.visible = false; this.scene.add(mesh);
      this.bloodSplat.push({ mesh, mat });
    }
  }
  private async makeImpact(d: MissileDef): Promise<Fx> {
    switch (d.impact) {
      case 'PS_BURST01': return new ParBurst(this.scene, await tex(d.imMember), 'B01');
      case 'PS_BURST02': return new ParBurst(this.scene, await tex(d.imMember), 'B02');
      case 'PS_COMP01': return new ParComp(this.scene, await Promise.all(d.imMember.split('|').map(tex)));
      case 'SHAPE': return new ShapeImpact(new TexFrameObj(this.scene, await frames(d.imFrame[0], d.imFrameCnt[0]), d.imRate[0], d.imSize[0], await shape(d.imGlb!)));
      case 'OB_COMP01': return new SpriteComp(await Promise.all(d.imFrame.map(async (f, i) =>
        new TexFrameObj(this.scene, await frames(f, d.imFrameCnt[i]), d.imRate[i], d.imSize[i]))));
    }
  }
  launch(type: number, pos: THREE.Vector3, dirN: THREE.Vector3, owner: MissileOwnerEntity) {
    const m = this.ms[type]?.find(x => x.active === 0);
    if (!m) { console.log('cMissileSys.Launch() out of: ' + MISSILES[type]?.name); return; }
    m.owner = owner;
    m.phys.launch(pos, dirN, owner);
    m.rot = qPointAt(pos, pos.clone().add(dirN)); // C_Object3D.Place #MISSILE: pointAt(pos + velN)
    if (m.obj) m.obj.visible = true;
    m.active = 1;
    if (m.light) { m.light.position.copy(m.phys.position); m.light.addToWorld(); }
    if (m.trail) { m.trail.place(pos); m.trail.play(); }
    m.sndChannel = this.snd.queryMissileSampleExist(type, 'MFLIGHT') ? this.snd.play(owner.playerType, 'WEAPON', type, 'MFLIGHT', m.phys.position) : 0;
  }
  private stopFlight(m: Missile) {
    m.trail?.expire(); if (m.obj) m.obj.visible = false; m.phys.expire(); m.light?.removeFromWorld();
    if (m.sndChannel) this.snd.stop(m.sndChannel);
  }
  /** DecalTestForOverhang: rays from the four corners (scaled) along the decal's z axis must hit within 2 * pDecalOffset */
  private overhang(pos: THREE.Vector3, rot: THREE.Quaternion, scl: number) {
    const z = V(0, 0, 1).applyQuaternion(rot);
    for (const [x, y] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) {
      const h = this.world.ray(pos.clone().add(V(x * scl, y * scl, 0).applyQuaternion(rot)), z, RAY_SKIP);
      if (!h || h.distance > DECAL_OFFSET * 2) return true;
    }
    return false;
  }
  private placeDecal(t: number, hit: MissileHit) {
    const list = this.decals[t], i = this.decalIdx[t], d = list[i];
    const pos = hit.position.clone().addScaledVector(hit.normal, DECAL_OFFSET);
    const rot = qPointAt(pos, pos.clone().add(hit.normal)).multiply(qEuler(V(0, 0, -60 + random(120))));
    d.mesh.position.copy(pos); d.mesh.quaternion.copy(rot); d.mesh.visible = true; d.mat.uniforms.opacity.value = 1;
    if (this.overhang(pos, rot, DECAL_SCALE[t])) d.mesh.visible = false;
    // the next fadeCnt - 1 decals in the ring (the oldest) fade out: blend 100 * k / fadeCnt
    for (let k = 1; k < this.fadeCnt; k++) list[(i + k) % list.length].mat.uniforms.opacity.value = k / this.fadeCnt;
    this.decalIdx[t] = (i + 1) % list.length;
  }
  /** the impact FX and its light (pImpactLight.addToWorld at pvPosRadiusOffset) */
  private playImpact(m: Missile, normal: THREE.Vector3) {
    m.impact.place(m.phys.posRadiusOffset, normal); m.impact.play();
    if (m.imLight) { m.imLight.addToWorld(); m.imLight.position.copy(m.phys.posRadiusOffset); }
  }
  /** a blood splat under an entity that was hit: on its ground (a MAP model), shifted, the newest ones opaque */
  private placeBloodSplat(e: Entity) {
    if (!e.groundModel || !isMapModel(e.groundModel)) return;
    this.bloodSplatIdx = (this.bloodSplatIdx + 1) % this.bloodSplat.length;
    const d = this.bloodSplat[this.bloodSplatIdx], n = e.groundNormal;
    const pos = e.groundPosition.clone().addScaledVector(n, DECAL_OFFSET);
    const rot = qPointAt(pos, pos.clone().add(n)).multiply(qEuler(V(0, 0, -60 + random(120))));
    pos.add(V(random(BLOOD_SPLAT_SHIFT) - BLOOD_SPLAT_SHIFT / 2, random(BLOOD_SPLAT_SHIFT) - BLOOD_SPLAT_SHIFT / 2, 0).applyQuaternion(rot)); // mdl.translate (#self)
    d.mesh.position.copy(pos); d.mesh.quaternion.copy(rot); d.mesh.visible = !this.overhang(pos, rot, BLOOD_SPLAT_SIZE);
    const cnt = this.bloodSplat.length;
    for (let l = 0; l < cnt; l++) {
      const bld = l <= 4 ? Math.round(50 + 50 * (4 - l) / 4) : l >= cnt - this.fadeCnt ? Math.round(50 * (cnt - l) / this.fadeCnt) : 50;
      this.bloodSplat[(this.bloodSplatIdx - l + cnt) % cnt].mat.uniforms.opacity.value = bld / 100;
    }
  }
  step(dt: number) {
    for (let t = 2; t < this.ms.length; t++) for (const m of this.ms[t]) {
      if (m.active === 1) {
        const ret = m.phys.step(dt);
        m.light?.position.copy(m.phys.position);
        m.trail?.step(dt, m.phys.position);
        if (m.sndChannel) this.snd.updatePosition(m.sndChannel, m.phys.position);
        if (ret) {
          const owner = m.owner!, h = applyMissileHit(t, m.def, ret, m.phys.position, owner, this.entities);
          this.stopFlight(m); m.active = 2;
          m.sndChannel = this.snd.queryMissileSampleExist(t, 'MIMPACT') ? this.snd.play(owner.playerType, 'WEAPON', t, 'MIMPACT', m.phys.position) : 0;
          m.owner = null;
          if (h.map) this.placeDecal(t, ret);
          if (h.map || h.misc) this.playImpact(m, ret.normal);
          if (h.actor) {
            if (!h.map && !h.misc) {
              if (m.def.impactPlayer) this.playImpact(m, ret.normal); else m.active = 0;
            }
            if (h.pHit === 1 && (h.inst[0].gameState === 'LIVE' || h.inst[0].fatalHitFlag)) { // the blood spray (only a free one)
              this.bloodSprayIdx = (this.bloodSprayIdx + 1) % this.bloodSpray.length;
              const b = this.bloodSpray[this.bloodSprayIdx];
              if (!b.playing) { b.place(m.phys.posRadiusOffset, ret.normal); b.play(); }
            }
            for (const e of h.inst) if (e.gameState === 'LIVE' || e.fatalHitFlag) { e.fatalHitFlag = false; this.placeBloodSplat(e); }
          }
        } else if (m.phys.travelDistance > m.def.range) { this.stopFlight(m); m.owner = null; m.active = 0; }
      } else if (m.active === 2) {
        const done = m.impact.step(dt);
        if (m.imLight) m.imLight.attenuation.set(0, 0, 0.00005 + random(5) / 100000); // the flicker
        if (done) { if (m.imLight) { m.imLight.attenuation.copy(LIGHT_ATTEN); m.imLight.removeFromWorld(); } m.active = 0; }
      }
    }
    for (const b of this.bloodSpray) b.step(dt);
  }
  /** StepRender */
  render(cam: THREE.Camera) {
    for (let t = 2; t < this.ms.length; t++) for (const m of this.ms[t]) {
      if (m.active === 1 && m.obj) { m.obj.position.copy(m.phys.position); m.obj.quaternion.copy(m.rot); }
      if (m.active === 2) m.impact.render(cam);
      m.trail?.render(cam);
    }
    for (const b of this.bloodSpray) b.render(cam);
  }
}

// ---------------------------------------------------------------- C_Weapon

export interface WeaponInput { fire: boolean; altFire: boolean; next: boolean; prev: boolean; select: number }
type WState = 'READY' | 'SWITCHOUT' | 'SWAP' | 'SWITCHIN' | 'GETREADY';
const SWITCH_OUT = V(0, -35, 0), SWITCH_IN = V(15, 10, 35);

/** DEF.Weapon FIRELIGHT (W_Null: rgb(0, 0, 0)) */
const FIRE_LIGHT: ([number, number, number] | null)[] = [null, null, [64, 64, 224], [224, 128, 64], [250, 64, 64], [224, 224, 224]];
export class Weapon {
  /** plFireLight: a #point light under the weapon model at plFirePos / 2 + vector(0, 12, 0) while the flare is on */
  private fireLights = FIRE_LIGHT.map(c => c ? new PointLight(rgb(...c), V(0, 0, 0.0001)) : null);
  /** cWeapon.pFireState (C_Actor.PlayerPose) */
  get firing() { return this.fireState === 1; }
  /** cPlayer as the missile owner (its proxies are culled while its missiles move) */
  owner!: MissileOwner & HitSource;
  /** cServer.Exec(aCmd, pOwner.pNetID, a1): #FIRESTART / #FIRESTOP / #WEAPON for the network; now(): the milliSeconds */
  exec?: (cmd: 'FIRESTART' | 'FIRESTOP' | 'WEAPON', a1?: unknown) => void; now: () => number = () => performance.now();
  curIdx = 1; nextIdx = 1; prevIdx = 1; state: WState = 'READY';
  ammo = [0, 0, 0, 0, 0, 0]; inv = [0, 1, 0, 0, 0, 0]; scopeOn = false;
  private autoSwitchIdx = 0; private switchTimer = 0; private fireTimer = -1; private fireState = 0; private prevFireState = 0; private prevAltFire = false;
  private pos = WEAPONS.map(w => w.pos.clone()); private rot = WEAPONS.map(w => w.rot.clone());
  private shift = V(); private tilt = V(); private shiftRet = 0; private tiltRet = 0;
  private anim = { state: 0, timer: 0, delay: 0.15, interval: 0.5, rot: 0, max: 90 };
  private flare = { on: false, timer: 0, once: false, rot: 0 };
  /** pvFirePos / pvFireDirN (the SYN sends them) */
  firePos = V(); fireDir = V(0, 0, -1);
  private models: (THREE.Group | null)[] = []; private subs: (THREE.Object3D | null)[] = []; private arm = new THREE.Group();
  private flareObj: THREE.Mesh[] = [];
  private overlay = new Overlay(); private camPos = V(); private camQuat = new THREE.Quaternion();
  private fireSndChannel = 0; private fireSndType: 'none' | 'ONESHOT' | 'LOOPING' = 'none'; private fireSndTimer = 0; private fireSndInterval = 0;
  constructor(private scene: THREE.Scene, private world: TriWorld, readonly cam: CameraFx, readonly missiles: MissileSys, private snd: Sound) {}

  async init() {
    await loadTextureManifest();
    await this.overlay.init();
    await this.missiles.init();
    // C_ActorSys.SetModelShader(PlayerWeapon) / LoadActorProps (PlayerArm), DEF.Shaders of the map
    for (let i = 0; i < WEAPONS.length; i++) {
      const w = WEAPONS[i]; if (i < 2 || !w.glb) { this.models[i] = null; this.subs[i] = null; continue; }
      const parts = await shape(w.glb), g = new THREE.Group();
      let sub: THREE.Object3D | null = null;
      for (const p of parts) {
        const mesh = new THREE.Mesh(p.geometry, litMaterial(p.map, { emissive: g3(64), ambient: g3(0), diffuse: g3(200) }));
        if (p.name === w.sub) { sub = new THREE.Group(); sub.add(mesh); sub.position.set(0, -1, 0); g.add(sub); } // (x, z, y) of its W3D position (0, 0, -1)
        else if (p.name === w.mod) g.add(mesh);
      }
      g.visible = false; this.scene.add(g); this.models[i] = g; this.subs[i] = sub;
      const f = new THREE.Mesh(PLANE, spriteMaterial(await tex(w.flare)));
      f.scale.setScalar(w.flareScale); f.visible = false; this.scene.add(f); this.flareObj[i] = f;
    }
    await this.setArm('maleA', '0332_MA_L_arm_003_NT'); // PlayerClass 1 - MaleA, PlayerSkin 1
    this.reset();
  }
  /** C_ActorSys.GetActorProp(#ARM, idx, cPlayer.pActorClass, cPlayer.pActorSkin): the class's arm model with the skin texture */
  async setArm(actorSkin: string, armGlb: string) {
    const key = actorSkin + '|' + armGlb; if (this.armKey === key) return;
    this.armKey = key;
    const skin = await new THREE.TextureLoader().loadAsync(`/skins/${actorSkin}.jpg`);
    skin.colorSpace = THREE.NoColorSpace; skin.flipY = false; skin.wrapS = skin.wrapT = THREE.RepeatWrapping;
    const parts = await shape(armGlb, 'act_core');
    this.arm.clear();
    for (const p of parts) this.arm.add(new THREE.Mesh(p.geometry, litMaterial(skin, { emissive: g3(64), ambient: g3(0), diffuse: g3(180) })));
  }
  private armKey = '';

  reset() {
    this.ammo = [0, 0, 0, 0, 0, 0]; this.inv = [0, 1, 0, 0, 0, 0];
    this.curIdx = 1; this.autoSwitchIdx = 0;
    this.cam.setFov(this.cam.fovBase); this.scopeMode(false);
    this.shiftRet = WEAPONS[1].ret[0]; this.tiltRet = WEAPONS[1].ret[1];
    this.state = 'READY'; this.fireTimer = -1; this.fireState = 0;
    this.fireSndChannel = 0; this.fireSndType = 'none'; this.fireSndTimer = 0; this.fireSndInterval = 0;
    for (const m of this.models) if (m) m.visible = false;
    this.overlay.setCrosshair(WEAPONS[1].crosshair);
    this.flare.on = false; for (const f of this.flareObj) if (f) f.visible = false;
  }
  /** Pickup [3, idx] (weapon) or [2, idx] (ammo); returns 1 if taken */
  pickup(kind: 2 | 3, idx: number, count: number): boolean {
    if (kind === 3) {
      if (this.inv[idx] === 1 && this.ammo[idx] >= WEAPONS[idx].maxAmmo) return false;
      if (this.inv[idx] === 0) { this.inv[idx] = 1; this.switchTo(idx); }
      return this.pickup(2, idx, count);
    }
    if (this.ammo[idx] >= WEAPONS[idx].maxAmmo) return false;
    this.ammo[idx] = Math.min(WEAPONS[idx].maxAmmo, this.ammo[idx] + count);
    return true;
  }
  /** C_Editor: cOverlay.pgCrosshair */
  editorCrosshair(on: boolean) { this.overlay.editorCrosshair(on); }
  private scopeMode(on: boolean, view?: THREE.Quaternion) {
    this.cam.cmd(on ? 'SCOPEZOOMIN' : 'PLAYERVIEW', view);
    this.overlay.scopeDisplay(on); this.scopeOn = on;
    this.pos[5] = on ? V(0, -4, 20) : WEAPONS[5].pos.clone(); this.rot[5] = on ? V() : WEAPONS[5].rot.clone();
  }
  private getNext(cmd: 'next' | 'previous' | number) {
    const minIdx = 2, cnt = WEAPONS.length - 1;
    let nxt: number;
    if (cmd === 'next' || cmd === 'previous') {
      const startIdx = Math.max(minIdx, this.curIdx), d = cmd === 'next' ? 1 : -1;
      nxt = (cmd === 'next' ? startIdx : this.curIdx) + d;
      const wrap = () => { if (nxt > cnt) nxt = minIdx; if (nxt < minIdx) nxt = cnt; };
      wrap();
      for (;;) {
        if (nxt === startIdx) { nxt = this.curIdx; break; }
        if (this.inv[nxt]) break;
        nxt += d; wrap();
      }
    } else {
      nxt = cmd;
      if (nxt !== 0 && !this.inv[nxt]) nxt = 0;
    }
    return nxt;
  }
  /** Switch(aCmd, aOpt): #NOSOUNDNONETWORK (noSound = true) leaves out the select sound and the network, #NONETWORK the network */
  switchTo(cmd: 'next' | 'previous' | number, noSound: boolean | 'NONETWORK' = false) {
    const nextIdx = this.getNext(cmd);
    if (nextIdx === 0) return;
    let doSwitch = false;
    switch (this.state) {
      case 'READY':
        if (nextIdx !== this.curIdx) {
          if (this.curIdx === 5 && this.scopeOn) { this.autoSwitchIdx = nextIdx; this.cam.cmd('SCOPEZOOMOUT'); this.playSound('SCOPEOUT'); return; }
          doSwitch = true; this.state = 'SWITCHOUT';
        }
        break;
      case 'SWITCHOUT': case 'SWAP': if (nextIdx !== this.nextIdx) { doSwitch = true; this.state = 'SWAP'; } break;
      case 'SWITCHIN': case 'GETREADY': if (nextIdx !== this.curIdx) { doSwitch = true; this.state = 'SWAP'; } break;
    }
    if (!doSwitch) return;
    this.prevIdx = this.curIdx; this.nextIdx = nextIdx; this.switchTimer = 0;
    if (this.fireState) { this.fireState = 0; this.fireStop(); this.exec?.('FIRESTOP'); }
    this.flare.on = false;
    if (noSound === true) return;
    this.playSound('SELECT');
    if (noSound === 'NONETWORK') return;
    this.exec?.('WEAPON', this.nextIdx);
  }

  /** FIRESTART / FIRESTOP: only the fire sound mode (the machine gun sample loops and is restarted after its duration) */
  private fireStart() {
    this.fireSndType = this.curIdx === 3 ? 'LOOPING' : 'ONESHOT';
    if (this.curIdx === 3) { this.fireSndTimer = 0; this.fireSndInterval = this.snd.sampleDuration('WEAPON', 3, 'fire'); }
    this.fireSndChannel = 0;
  }
  private fireStop() { this.playSound('ENDFIRE'); this.fireSndType = 'none'; }
  /** C_Weapon.PlaySound */
  private playSound(c: 'fire' | 'ENDFIRE' | 'WEAPONANIM' | 'OutAmmo' | 'SELECT' | 'SCOPEIN' | 'SCOPEHOLD' | 'SCOPEOUT') {
    const s = this.snd, i = this.curIdx;
    switch (c) {
      case 'fire': if (this.fireSndType !== 'LOOPING' || this.fireSndChannel === 0) this.fireSndChannel = s.play('local', 'WEAPON', i, 'fire', null); break;
      case 'ENDFIRE': if (this.fireSndType === 'LOOPING' && this.fireSndChannel) { s.play('local', 'WEAPON', i, 'ENDFIRE', null, this.fireSndChannel); this.fireSndChannel = 0; } break;
      case 'WEAPONANIM': s.play('local', 'WEAPON', i, 'ENDFIRE', null, s.getChannel('environment')); break;
      case 'SELECT': s.play('local', 'WEAPON', this.nextIdx, 'SELECT', null); break;
      default: s.play('local', 'WEAPON', i, c, null);
    }
  }

  /** the model transform of C_Weapon.Step (plus the state offsets), from a camera transform */
  private modelMatrix(idx: number, camPos: THREE.Vector3, camQuat: THREE.Quaternion, walkBob: THREE.Vector3, out: THREE.Object3D) {
    const w = WEAPONS[idx], s = w.scale;
    const q = camQuat.clone();
    out.position.copy(camPos).addScaledVector(walkBob, w.bobFactor - 1) // - pvWalkBob + pvWalkBob * BOBFACTOR
      .add(this.pos[idx].clone().add(this.shift).multiplyScalar(s).applyQuaternion(q)); // preTranslate(position + shift), scaled
    q.multiply(qEuler(this.rot[idx].clone().add(this.tilt)));                              // preRotate(rotation + tilt)
    let extra: THREE.Vector3 | null = null;
    if (this.state === 'SWITCHOUT') extra = SWITCH_OUT.clone().multiplyScalar(this.switchTimer);
    if (this.state === 'SWITCHIN') extra = SWITCH_IN.clone().multiplyScalar(w.switchTime - this.switchTimer);
    if (extra) out.position.add(extra.multiplyScalar(s).applyQuaternion(q));
    out.quaternion.copy(q); out.scale.setScalar(s); out.updateMatrixWorld(true);
  }
  private aimWorld(idx: number) { return WEAPONS[idx].firePos.clone().applyMatrix4(this.models[idx]!.matrixWorld); }

  private fire() {
    const i = this.curIdx, w = WEAPONS[i];
    this.shift = w.recoil[0].clone(); this.tilt = w.recoil[1].clone();
    this.flare = { on: true, timer: 0, once: false, rot: random(360) };
    // modelsUnderLoc(screen centre): from the camera along its view axis
    const hit = this.world.ray(this.camPos, V(0, 0, -1).applyQuaternion(this.camQuat), RAY_SKIP);
    if (hit) {
      const aim = this.aimWorld(i);
      const err = V(w.aimError / 2 - random(100) / 100 * w.aimError, w.aimError / 2 - random(100) / 100 * w.aimError, 0);
      if (this.scopeOn) err.multiplyScalar(0.5);
      const q = qPointAt(aim, hit.position).multiply(qEuler(err));
      this.firePos = aim; this.fireDir = V(0, 0, -1).applyQuaternion(q);
    } // else: pvFirePos / pvFireDirN keep the values of the previous shot (as in Lingo)
    this.ammo[i]--;
    this.playSound('fire');
    this.missiles.launch(i, this.firePos, this.fireDir, this.owner);
    this.cam.cmd('SHAKE', undefined, w.camShake);
    this.anim.state = 1; this.anim.timer = 0;
  }

  /** C_Weapon.Step. cam = the camera after C_Camera.Step; live = pGameState #LIVE */
  step(dt: number, k: WeaponInput, live: boolean, camPos: THREE.Vector3, camQuat: THREE.Quaternion, walkBob: THREE.Vector3, view: THREE.Quaternion) {
    this.camPos.copy(camPos); this.camQuat.copy(camQuat);
    if (this.fireTimer !== -1 && (this.fireTimer += dt) > WEAPONS[this.curIdx].fire) this.fireTimer = -1;
    const model = this.models[this.curIdx];
    if (model) this.modelMatrix(this.curIdx, camPos, camQuat, walkBob, model);
    this.shift.multiplyScalar(1 - this.shiftRet * dt); this.tilt.multiplyScalar(1 - this.tiltRet * dt);
    switch (this.state) {
      case 'READY': {
        if (live) {
          this.prevFireState = this.fireState;
          if (k.fire && this.ammo[this.curIdx] > 0) {
            if (this.curIdx > 1 && this.fireTimer === -1) {
              if (this.prevFireState === 0) this.fireStart();
              this.fireTimer = 0; this.fireState = 1; this.fire();
              if (this.prevFireState === 0) this.exec?.('FIRESTART', [this.now(), this.firePos.clone(), this.fireDir.clone()]);
            }
          } else if (!k.fire) { this.fireState = 0; if (this.prevFireState === 1) { this.fireStop(); this.exec?.('FIRESTOP'); } }
          else {
            if (this.fireTimer === -1) { this.fireTimer = 0; this.playSound('OutAmmo'); }
            if (this.prevFireState === 1) { this.fireState = 0; this.fireStop(); this.exec?.('FIRESTOP'); }
          }
          if (k.next) this.switchTo('next'); else if (k.prev) this.switchTo('previous');
          if (k.select) this.switchTo(k.select);
        }
        if (this.curIdx === 4 && this.anim.state) { // rocket magazine turns 90 degrees after each shot
          this.anim.timer += dt;
          if (this.anim.timer > this.anim.delay) {
            if (this.anim.state === 1) { this.anim.state = 2; this.playSound('WEAPONANIM'); }
            if (this.anim.timer < this.anim.delay + this.anim.interval) this.anim.rot = this.anim.max * (this.anim.timer - this.anim.delay) / this.anim.interval;
            else { this.anim.state = 0; this.anim.rot = 0; }
            this.subs[4]?.quaternion.copy(qEuler(V(0, 0, this.anim.rot)));
          }
        }
        if (this.curIdx === 5) this.stepScope(k.altFire, live, view);
        break;
      }
      case 'SWITCHOUT':
        if ((this.switchTimer += dt) > WEAPONS[this.curIdx].switchTime / 2) this.state = 'SWAP';
        break;
      case 'SWAP': {
        if (model) model.visible = false;
        this.curIdx = this.nextIdx;
        const m = this.models[this.curIdx];
        this.switchTimer = 0;
        if (m) { m.visible = true; m.add(this.arm); this.arm.position.copy(WEAPONS[this.curIdx].armPos); this.arm.quaternion.copy(qEuler(WEAPONS[this.curIdx].armRot)); }
        this.state = 'SWITCHIN';
        break;
      }
      case 'SWITCHIN':
        if ((this.switchTimer += dt) > WEAPONS[this.curIdx].switchTime) this.state = 'GETREADY';
        break;
      case 'GETREADY':
        this.switchTimer = 0; this.fireTimer = -1; this.state = 'READY';
        this.overlay.setCrosshair(WEAPONS[this.curIdx].crosshair);
        this.shiftRet = WEAPONS[this.curIdx].ret[0]; this.tiltRet = WEAPONS[this.curIdx].ret[1];
        if (this.curIdx === 4) { this.anim = { state: 0, timer: 0, delay: 0.15, interval: 0.5, rot: 0, max: 90 }; }
        break;
    }
    if (this.fireSndType === 'LOOPING' && (this.fireSndTimer += dt) > this.fireSndInterval) {
      this.fireSndTimer = 0; this.fireSndChannel = 0; this.playSound('fire');
    }
    // Step_InScene: the muzzle flare
    if (this.flare.on) {
      this.flare.timer += dt;
      if (this.flare.timer > WEAPONS[this.curIdx].flareDuration && this.flare.once) { this.flare.on = false; }
      this.flare.once = true;
    }
  }
  private stepScope(alt: boolean, live: boolean, view: THREE.Quaternion) {
    const zoomOutDone = () => {
      if (this.cam.mode === 'SCOPEZOOMOUT' && this.cam.fov === this.cam.fovMax) {
        this.scopeMode(false); this.playSound('SCOPEHOLD');
        if (this.autoSwitchIdx) { this.switchTo(this.autoSwitchIdx); this.autoSwitchIdx = 0; }
      }
    };
    if (!live) { zoomOutDone(); return; }
    const pressed = alt && !this.prevAltFire, released = !alt && this.prevAltFire;
    switch (this.cam.mode) {
      case 'PLAYERVIEW': if (pressed) { this.scopeMode(true, view); this.playSound('SCOPEIN'); } break;
      case 'SCOPEZOOMIN': if (released) { this.cam.cmd('SCOPEHOLD'); this.playSound('SCOPEHOLD'); } break;
      case 'SCOPEHOLD': if (pressed) { this.cam.cmd('SCOPEZOOMOUT'); this.playSound('SCOPEOUT'); } break;
      case 'SCOPEZOOMOUT': zoomOutDone(); break;
    }
    this.prevAltFire = alt;
  }

  /** place the visible models for this frame's camera */
  render(cam: THREE.Camera, walkBob: THREE.Vector3, visible: boolean) {
    for (let i = 0; i < this.models.length; i++) {
      const m = this.models[i]; if (!m) continue;
      m.visible = visible && i === this.curIdx && !(i === 5 && this.scopeOn); // ScopeMode #on: visibility #none
      if (m.visible) this.modelMatrix(i, cam.position, cam.quaternion, walkBob, m);
    }
    for (const f of this.flareObj) if (f) f.visible = false;
    const f = this.flareObj[this.curIdx], m = this.models[this.curIdx];
    if (visible && this.flare.on && f && m) {
      m.updateMatrixWorld(true);
      f.position.copy(this.aimWorld(this.curIdx));
      f.quaternion.copy(qPointAt(f.position, cam.position)).multiply(qEuler(V(0, 0, this.flare.rot)));
      f.visible = true;
    }
    this.fireLights.forEach((l, i) => {
      if (!l) return;
      const on = visible && this.flare.on && i === this.curIdx && !!m;
      if (on) { m!.updateMatrixWorld(true); l.position.copy(WEAPONS[i].firePos).multiplyScalar(0.5).add(V(0, 12, 0)).applyMatrix4(m!.matrixWorld); l.addToWorld(); }
      else l.removeFromWorld();
    });
    this.overlay.show(visible);
    if (!visible) this.overlay.scopeDisplay(false); else this.overlay.scopeDisplay(this.scopeOn);
  }
  get name() { return WEAPONS[this.curIdx].name; }
}
