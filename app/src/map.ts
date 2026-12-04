// Map look, following C_Map (LightMapMode: the map's #SHADOWMAP or Video Lightmap), DAT.Light and C_SkyBox.
// Director's fixed-function pipeline blends in gamma space, so textures stay raw here.
import * as THREE from 'three';

const c = (r: number, g: number, b: number) => new THREE.Vector3(r, g, b).divideScalar(255);

// C_Map.SetBaseMapBrightness: scales emissive, ambient and diffuse (console command "brightness", default 100)
const brightness = (Number(new URLSearchParams(location.search).get('brightness')) || 100) / 100;

const mapUniforms = {
  emissive: { value: c(40, 40, 40).multiplyScalar(brightness) },
  ambient: { value: c(160, 160, 160).multiply(c(72, 72, 72)).multiplyScalar(brightness) },
  // Textured Director shaders with useDiffuseWithTexture = FALSE (the default, never changed for the map) are lit as if
  // diffuse were white, so BaseMapDiffuse 160 has no effect. Matches the reference screenshot: sunlit grass ~0.9 x texture.
  diffuse: { value: c(255, 255, 255) },
  sunDir: { value: new THREE.Vector3(-100, 125, -55).normalize() }, sunCol: { value: c(235, 220, 240) },
  keyDir: { value: new THREE.Vector3(100, -25, 75).normalize() }, keyCol: { value: c(105, 110, 120) },
  // the lightmap layers: #SHADOWMAP multiplies the lightmap blended onto white (BLENDWHITE), #LIGHTMAP adds it blended onto
  // black (BLENDBLACK); #SHADOWLIGHTMAP has both (light layer 2, shadow layer 3); #none only the base texture
  shadowBlend: { value: 0.85 }, lightBlend: { value: 0 },
  // console: brightness (C_Map.SetBaseMapBrightness + C_World.SetLightIntensity) and the layers of EnableMapTex
  brightness: { value: 1 }, baseOn: { value: 1 }, shadowOn: { value: 1 }, lightOn: { value: 1 },
};

// Director #point lights (G3D.newLight): C_MissileSys (rocket and impact lights) and C_Weapon (fire light). The IFX
// renderer lights per vertex: diffuse * color * max(0, N.L) / (c + l * d + q * d^2), added to the directional lights.
const MAX_LIGHTS = 25; // 12 rocket lights, 12 impact lights, 1 fire light
const lightUniforms = {
  plPos: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
  plCol: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
  plAtt: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
  plCount: { value: 0 },
};
const LIGHT_GLSL = `
  uniform vec3 plPos[${MAX_LIGHTS}], plCol[${MAX_LIGHTS}], plAtt[${MAX_LIGHTS}]; uniform int plCount;
  vec3 pointLights(vec3 wp, vec3 n) {
    vec3 s = vec3(0.);
    for (int i = 0; i < ${MAX_LIGHTS}; i++) {
      if (i >= plCount) break;
      vec3 L = plPos[i] - wp; float d = max(length(L), .001);
      s += plCol[i] * max(0., dot(n, L / d)) / max(plAtt[i].x + plAtt[i].y * d + plAtt[i].z * d * d, 1e-6);
    }
    return s;
  }`;
const allLights: PointLight[] = [];
/** a Director #point light: addToWorld / removeFromWorld, transform.position, color, attenuation */
export class PointLight {
  readonly position = new THREE.Vector3(); inWorld = false;
  constructor(public color: THREE.Vector3, public attenuation: THREE.Vector3) { allLights.push(this); }
  addToWorld() { this.inWorld = true; }
  removeFromWorld() { this.inWorld = false; }
}
/** before rendering: the lights in the world into the shader uniforms */
export function updatePointLights() {
  let n = 0;
  for (const l of allLights) {
    if (!l.inWorld || n >= MAX_LIGHTS) continue;
    lightUniforms.plPos.value[n].copy(l.position); lightUniforms.plCol.value[n].copy(l.color); lightUniforms.plAtt.value[n].copy(l.attenuation); n++;
  }
  lightUniforms.plCount.value = n;
}

function mapMaterial(base: THREE.Texture, shadow: THREE.Texture) {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: { ...mapUniforms, ...lightUniforms, base: { value: base }, shadow: { value: shadow } },
    vertexShader: `
      attribute vec2 uvShadow; varying vec2 vUv; varying vec2 vUvS; varying vec3 vLight;
      uniform vec3 emissive, ambient, diffuse, sunDir, sunCol, keyDir, keyCol; uniform float brightness;${LIGHT_GLSL}
      void main() {
        vec3 n = normalize(mat3(modelMatrix) * normal), wp = (modelMatrix * vec4(position, 1.)).xyz;
        // brightness: the shader colours and the light colours both scaled
        vLight = min(vec3(1.), (emissive + ambient) * brightness + diffuse * brightness * brightness * (sunCol * max(0., dot(n, sunDir)) + keyCol * max(0., dot(n, keyDir)) + pointLights(wp, n)));
        vUv = uv; vUvS = uvShadow;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      uniform sampler2D base, shadow; uniform float shadowBlend, lightBlend, baseOn, shadowOn, lightOn; varying vec2 vUv; varying vec2 vUvS; varying vec3 vLight;
      void main() {
        vec3 lm = texture2D(shadow, vUvS).rgb;
        vec3 c = vLight * mix(vec3(1.), texture2D(base, vUv).rgb, baseOn) + lm * lightBlend * lightOn;
        gl_FragColor = vec4(min(c, vec3(1.)) * mix(vec3(1.), lm, shadowBlend * shadowOn), 1.);
      }`,
  });
}

/** C_Map.SetBaseMapBrightness / C_World.SetLightIntensity (percent; below 1: the default 100) */
export function setMapBrightness(pct: number) { mapUniforms.brightness.value = (pct < 1 ? 100 : pct) / 100; return mapUniforms.brightness.value * 100; }
/** C_Map.EnableMapTex(#BASEMAP / #SHADOWMAP / #LIGHTMAP / #SHADOWLIGHTMAP, 0 / 1); returns plMapModTexVisibility */
export function enableMapTex(layer: string, on: boolean) {
  const v = on ? 1 : 0;
  if (layer === 'basemap') mapUniforms.baseOn.value = v;
  if (layer === 'shadowmap' || layer === 'shadowlightmap') mapUniforms.shadowOn.value = v;
  if (layer === 'lightmap' || layer === 'shadowlightmap') mapUniforms.lightOn.value = v;
  return mapTexVisibility();
}
export const mapTexVisibility = () => `[#BASEMAP: ${mapUniforms.baseOn.value}, #SHADOWMAP: ${mapUniforms.shadowOn.value}, #LIGHTMAP: ${mapUniforms.lightOn.value}]`;
let lightMapMode = 'SHADOWMAP';
export const getLightMapMode = () => '#' + lightMapMode;

/** C_Map.LoadLevel / GetEngineSettings: Video Lightmap 0 none, 1 "1-pass shadow", 2 "1-pass light", 3 "2-pass", 4 "map default"
 *  (the map's LightMapMode); the blends from LightMapModeShadowBlend / LightBlend / ShadowLightBlend. Read at start-up only. */
export function setLightmapMode(level: number, map: Record<string, string>) {
  const mode = ['none', 'SHADOWMAP', 'LIGHTMAP', 'SHADOWLIGHTMAP'][level] ?? (map.LightMapMode ?? '#SHADOWMAP').replace('#', '').toUpperCase();
  const num = (k: string) => Number(map[k]) / 100, pair = (map.LightMapModeShadowLightBlend ?? '[80, 20]').match(/-?[\d.]+/g)!.map(Number);
  const [sb, lb] = mode === 'SHADOWMAP' ? [num('LightMapModeShadowBlend'), 0] : mode === 'LIGHTMAP' ? [0, num('LightMapModeLightBlend')]
    : mode === 'SHADOWLIGHTMAP' ? [pair[0] / 100, pair[1] / 100] : [0, 0];
  mapUniforms.shadowBlend.value = sb; mapUniforms.lightBlend.value = lb; lightMapMode = mode;
  return mode;
}

const texLoader = new THREE.TextureLoader();
const rawTexture = async (url: string) => {
  const t = await texLoader.loadAsync(url);
  t.colorSpace = THREE.NoColorSpace;
  return t;
};

export async function applyLightmaps(root: THREE.Object3D): Promise<{ lit: number; missing: string[] }> {
  const uvs: Record<string, number[]> = await (await fetch('/lightmaps/uv.json')).json();
  const meshes: THREE.Mesh[] = [];
  root.traverse(o => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
  let lit = 0; const missing: string[] = [];
  await Promise.all(meshes.map(async m => {
    const uv = uvs[m.name], old = m.material as THREE.MeshStandardMaterial;
    if (!uv || !old.map || uv.length !== m.geometry.attributes.position.count * 2) { missing.push(m.name); return; }
    // The decoded normals are unreliable here (ground normals come out almost horizontal, see tools/check_normals.py).
    // Every triangle has its own vertices, so this yields face normals, which agree with the lightmaps.
    m.geometry.computeVertexNormals();
    m.geometry.setAttribute('uvShadow', new THREE.Float32BufferAttribute(uv, 2));
    old.map.colorSpace = THREE.NoColorSpace; old.map.needsUpdate = true;
    m.material = mapMaterial(old.map, await rawTexture(`/lightmaps/${m.name}LightingMap.jpg`));
    lit++;
  }));
  return { lit, missing };
}

// C_SkyBox: 5 sides (U N E S W), unit cube scaled by 32000, centred on the camera
export async function createSky(): Promise<THREE.Group> {
  const v = [[-.5, .5, -.5], [.5, .5, -.5], [.5, .5, .5], [-.5, .5, .5], [-.5, -.5, -.5], [.5, -.5, -.5], [.5, -.5, .5], [-.5, -.5, .5]];
  const sides: [string, number[]][] = [
    ['U', [3, 4, 1, 1, 2, 3]], ['N', [2, 1, 5, 5, 6, 2]], ['E', [3, 2, 6, 6, 7, 3]],
    ['S', [4, 3, 7, 7, 8, 4]], ['W', [1, 4, 8, 8, 5, 1]],
  ];
  const n = 0.002, uv = [[1 - n, 1 - n], [n, 1 - n], [n, n], [1 - n, n]], uvIdx = [1, 2, 3, 3, 4, 1];
  const group = new THREE.Group();
  for (const [s, idx] of sides) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(idx.flatMap(i => v[i - 1]), 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvIdx.flatMap(i => uv[i - 1]), 2));
    const map = await texLoader.loadAsync(`/lightmaps/atmSunset_v_12c_${s}.jpg`);
    map.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide, depthWrite: false }));
    mesh.renderOrder = -1; mesh.frustumCulled = false;
    group.add(mesh);
  }
  group.scale.setScalar(32000);
  return group;
}

// C_MapScript.Tweak: light cones, blend in percent, visible from both sides, texture not repeated
const LIGHTBOX_BLEND: Record<string, number> = {
  _lightbox_lamp_bent: 30, _lightbox_tube: 20, _lightbox_ramp: 25, _lightbox_fan_room: 15, _lightbox_passage_lrg: 20,
};

export function applyLightboxes(root: THREE.Object3D): string[] {
  const done: string[] = [];
  for (const [name, blend] of Object.entries(LIGHTBOX_BLEND)) {
    const node = root.getObjectByName(name);
    if (!node) continue;
    node.traverse(o => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const map = (m.material as THREE.MeshStandardMaterial).map;
      if (map) { map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping; map.needsUpdate = true; }
      // the cones glow by themselves, so no scene lighting; no depth write, or they would cut holes into each other
      m.material = new THREE.MeshBasicMaterial({ map, transparent: true, opacity: blend / 100, side: THREE.DoubleSide, depthWrite: false });
    });
    done.push(name);
  }
  return done;
}

// Objects (map_dm_cliffs_153_mo): original material colours (IFX 0x10 blocks) under the same DAT.Light lights.
// Not affected by "brightness", which only touches the base map shaders.
type Mat = { ambient: THREE.Vector3; diffuse: THREE.Vector3; emissive: THREE.Vector3; opacity?: number; side?: THREE.Side };
const g = (v: number) => c(v, v, v);

function objectMaterial(name: string, hasMap: boolean): Mat {
  const m: Mat = { ambient: g(150), diffuse: hasMap ? g(255) : g(150), emissive: g(0) };
  if (name === 'white') return { ambient: g(60), diffuse: g(160), emissive: g(230), opacity: 0.7 };       // lamp glass
  if (name === 'BLACKBOX') return { ambient: g(0), diffuse: g(0), emissive: g(32), side: THREE.BackSide }; // visibility #back
  if (/^si_fi_28_30C_/.test(name)) m.ambient = g(0);
  if (/si_fi_37|si_fi_28_30/.test(name)) m.emissive = g(255);                                             // C_MapScript.Tweak
  if (name === 'waterframe00') { m.diffuse = c(140, 180, 220); m.opacity = 0.45; }                        // useDiffuseWithTexture = 1, blend 45
  return m;
}

// The decoder gets some normals wrong; recompute them where they disagree with the faces.
function fixNormals(geo: THREE.BufferGeometry): boolean {
  const p = geo.attributes.position, n = geo.attributes.normal, ix = geo.index;
  if (!n) { geo.computeVertexNormals(); return true; }
  const a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3(), s = new THREE.Vector3(), t = new THREE.Vector3();
  const count = ix ? ix.count : p.count; let sum = 0, tris = 0;
  for (let i = 0; i + 2 < count; i += 3) {
    const [x, y, z] = [0, 1, 2].map(k => ix ? ix.getX(i + k) : i + k);
    a.fromBufferAttribute(p, x); b.fromBufferAttribute(p, y).sub(a); d.fromBufferAttribute(p, z).sub(a); b.cross(d);
    if (b.lengthSq() < 1e-9) continue;
    s.set(0, 0, 0); for (const k of [x, y, z]) s.add(t.fromBufferAttribute(n, k));
    sum += b.normalize().dot(s.normalize()); tris++;
  }
  if (!tris || sum / tris > 0.6) return false;
  geo.computeVertexNormals();
  return true;
}

export function applyObjectLighting(root: THREE.Object3D): { lit: number; fixedNormals: string[] } {
  const fixedNormals: string[] = []; let lit = 0;
  root.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !(mesh.material as THREE.MeshStandardMaterial).isMeshStandardMaterial) return;
    const old = mesh.material as THREE.MeshStandardMaterial, map = old.map;
    if (fixNormals(mesh.geometry)) fixedNormals.push(mesh.name);
    if (map) { map.colorSpace = THREE.NoColorSpace; map.needsUpdate = true; }
    const { ambient, diffuse, emissive, opacity = old.opacity, side = THREE.DoubleSide } = objectMaterial(old.name, !!map);
    mesh.material = litMaterial(map, { ambient, diffuse, emissive, opacity, side, transparent: old.transparent });
    lit++;
  });
  return { lit, fixedNormals };
}

/** Director #standard shader under the DAT.Light lights: texture * min(1, emissive + ambient * ambientLight + diffuse * lights).
 *  Colours are 0..1 vectors; for useDiffuseWithTexture = 0 pass a white diffuse. */
export function litMaterial(map: THREE.Texture | null | undefined, m: Mat & { transparent?: boolean; skinned?: boolean }) {
  const opacity = m.opacity ?? 1;
  // skinned: the same lighting on a SkinnedMesh (C_Actor models); three sets USE_SKINNING for skinned meshes
  const head = m.skinned ? '#include <common>\n#include <skinning_pars_vertex>\n' : '';
  const body = m.skinned
    ? '#include <beginnormal_vertex>\n#include <skinbase_vertex>\n#include <skinnormal_vertex>\n#include <begin_vertex>\n#include <skinning_vertex>\n'
    : 'vec3 objectNormal = normal; vec3 transformed = position;\n';
  return new THREE.ShaderMaterial({
    side: m.side ?? THREE.DoubleSide, transparent: !!m.transparent || opacity < 1, depthWrite: opacity >= 1 && !m.transparent,
    uniforms: {
      emissive: { value: m.emissive }, ambient: { value: m.ambient.clone().multiply(c(72, 72, 72)) }, diffuse: { value: m.diffuse },
      sunDir: mapUniforms.sunDir, sunCol: mapUniforms.sunCol, keyDir: mapUniforms.keyDir, keyCol: mapUniforms.keyCol,
      base: { value: map ?? null }, hasMap: { value: !!map }, opacity: { value: opacity }, ...lightUniforms,
    },
    vertexShader: `${head}
      varying vec2 vUv; varying vec3 vLight;
      uniform vec3 emissive, ambient, diffuse, sunDir, sunCol, keyDir, keyCol;${LIGHT_GLSL}
      void main() {
        ${body}
        vec3 n = normalize(mat3(modelMatrix) * objectNormal), wp = (modelMatrix * vec4(transformed, 1.)).xyz;
        vLight = min(vec3(1.), emissive + ambient + diffuse * (sunCol * max(0., dot(n, sunDir)) + keyCol * max(0., dot(n, keyDir)) + pointLights(wp, n)));
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.);
      }`,
    fragmentShader: `
      uniform sampler2D base; uniform bool hasMap; uniform float opacity; varying vec2 vUv; varying vec3 vLight;
      void main() {
        vec4 t = hasMap ? texture2D(base, vUv) : vec4(1.);
        if (t.a * opacity < .01) discard;
        gl_FragColor = vec4(vLight * t.rgb, t.a * opacity);
      }`,
  });
}
/** rgb(r, g, b) as a 0..1 vector */
export const rgb = c;
