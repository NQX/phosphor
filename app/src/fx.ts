// Port of C_MapScript.Step (dm_acheron_bluffs) and the visible part of the C_World movers and jump pads.
// Textures come from tools/build_fx.py (assets/glb/fx). Director maps texture coordinates through the inverse of
// textureTransform: uv' = (uv - position) / scale (scale 0.5 tiles twice), in Director's v (bottom up), v_director = 1 - v_gltf.
// Checks: the waterfall's position.y = 4 only matters this way, and its water then flows down instead of up.
import * as THREE from 'three';
import type { TriWorld } from './physics';
import { PADS } from './level';
import { MOVERS, Mover } from './world';

const loader = new THREE.TextureLoader();
async function tex(name: string, repeat = true) {
  const t = await loader.loadAsync(`/fx/${name}`);
  t.colorSpace = THREE.NoColorSpace; t.flipY = false; // same convention as the GLB textures
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

const Y = new THREE.Vector3(0, 1, 0);

/** Drives one map node (a direct child of SceneRoot) and its collision from a world-space rigid transform. */
class Driven {
  readonly node: THREE.Object3D; readonly rest = new THREE.Vector3();
  private restLocal: THREE.Matrix4; private parentInv: THREE.Matrix4;
  constructor(node: THREE.Object3D) {
    this.node = node;
    node.updateWorldMatrix(true, false);
    this.rest.setFromMatrixPosition(node.matrixWorld);
    this.restLocal = node.matrix.clone();
    this.parentInv = node.parent!.matrixWorld.clone().invert();
  }
  /** delta: world-space transform applied on top of the rest pose */
  set(delta: THREE.Matrix4, tw?: TriWorld) {
    // local = parent^-1 * delta * parent * restLocal
    const m = this.parentInv.clone().multiply(delta).multiply(this.node.parent!.matrixWorld).multiply(this.restLocal);
    m.decompose(this.node.position, this.node.quaternion, this.node.scale);
    tw?.setTransform(this.node.name, delta);
  }
  /** rotation about the world Y axis through the model's own origin (rest rotation is identity in world space) */
  spinY(deg: number, tw?: TriWorld) {
    const p = this.rest, d = new THREE.Matrix4().makeTranslation(p.x, p.y, p.z)
      .multiply(new THREE.Matrix4().makeRotationAxis(Y, THREE.MathUtils.degToRad(deg)))
      .multiply(new THREE.Matrix4().makeTranslation(-p.x, -p.y, -p.z));
    this.set(d, tw);
  }
}

const meshesOf = (o: THREE.Object3D) => { const r: THREE.Mesh[] = []; o.traverse(x => { if ((x as THREE.Mesh).isMesh) r.push(x as THREE.Mesh); }); return r; };

export interface MapFx { step(dt: number): void; touch(groundModel: string): void; movers: Mover[] }

export async function setupMapFx(world: THREE.Object3D, objects: THREE.Object3D, tw: TriWorld): Promise<MapFx> {
  const node = (name: string) => objects.getObjectByName(name) ?? world.getObjectByName(name);
  const fan = new Driven(node('_fan_assembly')!), radar = new Driven(node('_bunker_radar')!);
  const waterPlane = new Driven(node('_water_plane')!), waterfall = new Driven(node('_water_fall')!);
  let fanRot = 0, radarRot = 0, waterTheta = 0, waterTimer = 0, waterIdx = 0, fallScroll = 0, glowScroll = 0;

  // water00..31, 24 fps, on the water plane (blend 45, diffuse 140/180/220 is set by applyObjectLighting)
  const waterTex = await Promise.all(Array.from({ length: 32 }, (_, i) => tex(`water${String(i).padStart(2, '0')}.jpg`)));
  const planeMats = meshesOf(waterPlane.node).map(m => m.material as THREE.ShaderMaterial);
  const setWater = (t: THREE.Texture) => { for (const m of planeMats) m.uniforms.base.value = t; fall.uniforms.water.value = t; };

  // waterfall: layer 1 = waterfall_mask2 (alpha), scale.y 24, position.y 4; layer 2 = water (multiply), scale.y 2, scrolling -0.75/s
  const [maskRgb, maskA] = await Promise.all([tex('waterfall_mask2.jpg'), tex('waterfall_mask2_alpha.png')]);
  const fallMesh = meshesOf(waterfall.node)[0], fallOld = fallMesh.material as THREE.ShaderMaterial;
  const fall = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { ...fallOld.uniforms, mask: { value: maskRgb }, maskA: { value: maskA }, water: { value: waterTex[0] }, scroll: { value: 0 } },
    vertexShader: fallOld.vertexShader,
    fragmentShader: `
      uniform sampler2D mask, maskA, water; uniform float scroll; varying vec2 vUv; varying vec3 vLight;
      void main() {
        float vd = 1. - vUv.y;
        vec2 uvMask = vec2(vUv.x, 1. - (vd - 4.) / 24.), uvWater = vec2(vUv.x, 1. - (vd - scroll) / 2.);
        vec3 c = vLight * texture2D(mask, uvMask).rgb * texture2D(water, uvWater).rgb;
        gl_FragColor = vec4(c, texture2D(maskA, uvMask).r);
      }`,
  });
  fallMesh.material = fall;

  // fan room wall: 12 lightmap frames that follow the fan angle (72 deg per blade)
  const fanWall = world.getObjectByName('fan_room_wall_R-FACES01') as THREE.Mesh | undefined;
  const fanWallTex = await Promise.all(Array.from({ length: 12 }, (_, i) => tex(`fan_room_wall_R-FACES01LightingMap${String(i).padStart(2, '0')}.jpg`, false)));
  let fanWallIdx = -1;

  // jump pads: layer 1 = si_fi_36C_redglow scrolling 1.5/s in u, layer 2 = the original texture blended by its alpha
  const glow = await tex('si_fi_36C_redglow.jpg');
  const padMats: THREE.ShaderMaterial[] = [];
  for (const m of meshesOf(node('_jumppads')!)) {
    const old = m.material as THREE.ShaderMaterial;
    m.material = new THREE.ShaderMaterial({
      side: old.side, uniforms: { ...old.uniforms, glow: { value: glow }, scroll: { value: 0 } }, vertexShader: old.vertexShader,
      fragmentShader: `
        uniform sampler2D base, glow; uniform float scroll; varying vec2 vUv; varying vec3 vLight;
        void main() {
          vec4 t = texture2D(base, vUv);
          gl_FragColor = vec4(mix(vLight * texture2D(glow, vec2(vUv.x - scroll, vUv.y)).rgb, t.rgb, t.a), 1.);
        }`,
    });
    padMats.push(m.material as THREE.ShaderMaterial);
  }
  // C_World.LoadJumpPads: sprite planes (si_fi_13C, emissive white, unlit), size 140, facing up
  const grate = await tex('si_fi_13C.jpg', false);
  const spriteMat = new THREE.ShaderMaterial({
    uniforms: { map: { value: grate } }, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.); }',
  });
  for (const p of PADS) {
    const s = new THREE.Mesh(new THREE.PlaneGeometry(p.size, p.size).rotateX(-Math.PI / 2), spriteMat);
    s.position.copy(p.pos); s.name = p.model; world.parent!.add(s);
  }

  // movers
  const movers = MOVERS.map(d => new Mover(d));
  const moverNodes = movers.map(m => new Driven(node(m.def.name)!));
  const tmp = new THREE.Matrix4();

  return {
    movers,
    touch(groundModel) { for (const m of movers) m.touch(groundModel); },
    step(dt) {
      // C_World.Step: movers
      movers.forEach((m, i) => { m.step(dt); const o = m.offset(moverNodes[i].rest); moverNodes[i].set(tmp.makeTranslation(o.x, o.y, o.z), tw); });
      // C_MapScript.Step
      fanRot += -120 * dt; if (fanRot < -360) fanRot += 360;
      fan.spinY(fanRot, tw);
      const idx = Math.min(12, Math.max(1, Math.round((Math.round(Math.abs(fanRot)) % 72) / 6 - 0.5) + 1)) - 1;
      if (fanWall && idx !== fanWallIdx) { fanWallIdx = idx; (fanWall.material as THREE.ShaderMaterial).uniforms.shadow.value = fanWallTex[idx]; }
      radarRot += 90 * dt; radar.spinY(radarRot, tw);
      waterTheta += dt * 0.75;
      const dy = -4 + Math.sin(waterTheta) * 4;
      waterPlane.set(tmp.makeTranslation(0, dy, 0)); waterfall.set(tmp.makeTranslation(0, dy, 0));
      fall.uniforms.scroll.value = fallScroll += -0.75 * dt;
      if ((waterTimer += dt) > 1 / 24) { waterTimer = 0; waterIdx = (waterIdx + 1) % 32; setWater(waterTex[waterIdx]); }
      glowScroll += 1.5 * dt; for (const m of padMats) m.uniforms.scroll.value = glowScroll;
    },
  };
}
