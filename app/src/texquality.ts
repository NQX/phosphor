// Port of C_Engine.SetTextureQuality (Video TextureQuality "1 - low" .. "5"): for every 3D texture except the overlays
//   1: quality #low (no mipmaps), nearFiltering 0, 16 bit,    scaleDown 1 (half size)
//   2: quality #medium,           nearFiltering 1, 16 bit,    half size
//   3: quality #medium,           nearFiltering 1, default,   half size
//   4: quality #high,             nearFiltering 1, default,   full size     (the default)
//   5: quality #high,             nearFiltering 1, 32 bit,    full size
// #medium = bilinear mipmapping, #high = trilinear; nearFiltering = bilinear magnification. 16 bit: rgba5650 for
// textures without alpha, rgba4444 with alpha (the colours are quantized here). The overlays are DOM in the port, so
// every texture in the scene counts. The original images are kept, so a higher level restores them.
import * as THREE from 'three';

interface Orig { image: TexImageSource; min: THREE.MinificationTextureFilter; mag: THREE.MagnificationTextureFilter; mip: boolean }
const orig = new Map<THREE.Texture, Orig>();
const LEVELS = [null,
  { mip: 'none', near: false, bit16: true, half: true }, { mip: 'bilinear', near: true, bit16: true, half: true },
  { mip: 'bilinear', near: true, bit16: false, half: true }, { mip: 'trilinear', near: true, bit16: false, half: false },
  { mip: 'trilinear', near: true, bit16: false, half: false }] as const;
let current = 4;

function texturesOf(root: THREE.Object3D) {
  const out = new Set<THREE.Texture>();
  const add = (v: unknown) => { if (v instanceof THREE.Texture && !(v instanceof THREE.DataTexture)) out.add(v); else if (Array.isArray(v)) v.forEach(add); };
  root.traverse(o => {
    const m = (o as THREE.Mesh).material; if (!m) return;
    for (const mat of Array.isArray(m) ? m : [m]) {
      if ((mat as THREE.ShaderMaterial).uniforms) for (const u of Object.values((mat as THREE.ShaderMaterial).uniforms)) add(u.value);
      for (const v of Object.values(mat)) add(v);
    }
  });
  return out;
}
function process(src: TexImageSource & { width: number; height: number }, half: boolean, bit16: boolean) {
  const w = half ? Math.max(1, src.width >> 1) : src.width, h = half ? Math.max(1, src.height >> 1) : src.height;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d', { willReadFrequently: true })!; g.drawImage(src as CanvasImageSource, 0, 0, w, h);
  if (bit16) {
    const d = g.getImageData(0, 0, w, h), p = d.data;
    let alpha = false; for (let i = 3; i < p.length; i += 4) if (p[i] < 255) { alpha = true; break; }
    const q = (v: number, bits: number) => { const m = (1 << bits) - 1; return Math.round(Math.round(v * m / 255) * 255 / m); };
    for (let i = 0; i < p.length; i += 4) {
      if (alpha) { p[i] = q(p[i], 4); p[i + 1] = q(p[i + 1], 4); p[i + 2] = q(p[i + 2], 4); p[i + 3] = q(p[i + 3], 4); } // rgba4444
      else { p[i] = q(p[i], 5); p[i + 1] = q(p[i + 1], 6); p[i + 2] = q(p[i + 2], 5); } // rgba5650
    }
    g.putImageData(d, 0, 0);
  }
  return cv;
}
/** SetTextureQuality(aQuality) on all textures in the scene; 'force' re-applies the current level (new textures) */
export function setTextureQuality(root: THREE.Object3D, level: number, force = false) {
  if (level < 1 || level > 5 || (level === current && !force)) return;
  current = level;
  const L = LEVELS[level]!;
  for (const t of texturesOf(root)) {
    const img = t.image as (TexImageSource & { width: number; height: number }) | undefined;
    if (!img || !img.width) continue;
    let o = orig.get(t);
    if (!o) { o = { image: img, min: t.minFilter, mag: t.magFilter, mip: t.generateMipmaps }; orig.set(t, o); }
    const src = o.image as TexImageSource & { width: number; height: number };
    const image = L.half || L.bit16 ? process(src, L.half, L.bit16) : src;
    const mag = L.near ? THREE.LinearFilter : THREE.NearestFilter, mip = L.mip !== 'none';
    const min = L.mip === 'none' ? mag : L.mip === 'bilinear' ? THREE.LinearMipmapNearestFilter : THREE.LinearMipmapLinearFilter;
    if (image === t.image && mag === t.magFilter && min === t.minFilter && mip === t.generateMipmaps) continue; // (nothing to upload)
    t.image = image; t.magFilter = mag; t.minFilter = min; t.generateMipmaps = mip; t.needsUpdate = true;
  }
}
export const textureQuality = () => current;
