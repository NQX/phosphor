// Level data for dm_acheron_bluffs: player starts (NAV #PS, facing the first connected node), jump pads (DAT.JumpPad), collision filter.
import { Vector3 } from 'three';
import type { JumpPad, TriWorld } from './physics.ts';
type P3 = [number, number, number];
const STARTS: [P3, P3][] = [
  [[-1186.65, 39.69, -220.87], [-1791.17, 39.69, 33.51]],
  [[2224.14, 39.69, 609.32], [1926.93, 39.69, 506.27]],
  [[2074.39, 39.69, -1351.69], [1739.6, 39.69, -1162.7]],
  [[1219.61, 39.69, -176.35], [1748.07, 39.69, -625.73]],
  [[-380.81, 57.43, -659.05], [-382.9, 39.69, -1194.76]],
  [[356.64, -457.87, -1979.16], [-162.48, -457.86, -1816.99]],
  [[1521.05, -475.56, 525.78], [1048.64, -475.56, 522.99]],
  [[520.82, 231.0, 818.89], [-0.3, 231.0, 819.86]],
  [[-478.79, -56.51, 770.58], [-0.98, -56.51, 795.24]],
  [[-2140.4, 529.0, 690.3], [-2139.83, 529.0, 519.63]],
  [[520.13, 231.0, -219.06], [518.56, 231.0, 297.96]],
];
export const SPAWNS = STARTS.map(([p, t]) => ({ pos: new Vector3(...p), yaw: Math.atan2(-(t[0] - p[0]), -(t[2] - p[2])) * 180 / Math.PI }));
export const PADS: (JumpPad & { pos: Vector3; size: number })[] = [
  { model: 'JumpPad_1', pos: new Vector3(0, -230, 300), size: 140, spring: 1000, accel: new Vector3(335, 0, 0) },
  { model: 'JumpPad_2', pos: new Vector3(-618, 10, 1700), size: 140, spring: 840, accel: new Vector3(900, 0, 0) },
  { model: 'JumpPad_3', pos: new Vector3(1035, 10, 1900), size: 140, spring: 840, accel: new Vector3(-900, 0, 0) },
];
/** C_MapScript puts these under pNodeCollideNever */
export const NO_COLLIDE = /^_(fan_railing|lamp_|lightbox_|water_fall|water_plane|BLACK|DMG)/;

/** Collision geometry that is not in the map models: jump pad planes and the invisible DAT.Sky "Proxy" box (C_SkyBox, 5 sides facing inwards), so rays above the map always hit something. */
export function addExtras(w: TriWorld) {
  const quad = (n: string, a: Vector3, b: Vector3, c: Vector3, d: Vector3) => { w.add(n, a, b, c, true); w.add(n, a, c, d, true); };
  for (const p of PADS) {
    const h = p.size / 2, q = (x: number, z: number) => new Vector3(p.pos.x + x * h, p.pos.y, p.pos.z + z * h);
    quad(p.model, q(-1, -1), q(-1, 1), q(1, 1), q(1, -1));
  }
  const H = 32001 / 2;
  for (let ax = 0; ax < 3; ax++) for (const s of [-H, H]) {
    if (ax === 1 && s < 0) continue; // C_SkyBox default pSides = 5: no bottom
    const q = (u: number, v: number) => { const a = [0, 0, 0]; a[ax] = s; a[(ax + 1) % 3] = u * H; a[(ax + 2) % 3] = v * H; return new Vector3(...a); };
    quad('SkyProxy', q(-1, -1), q(-1, 1), q(1, 1), q(1, -1));
  }
}

/** C_MapScript.SetDamageVolume: bounding box of _DMG_canyon (world units), checked every 0.3333 s; inside = Hit(10, 200) = death */
export const DAMAGE_VOLUMES = [{ minX: -540, maxX: 960, minY: -3020, maxY: -1520, minZ: 950, maxZ: 2450 }];
export const DAMAGE_INTERVAL = 0.3333;
export const inDamageVolume = (p: Vector3) => DAMAGE_VOLUMES.some(v => p.y > v.minY && p.y < v.maxY && p.x >= v.minX && p.x <= v.maxX && p.z >= v.minZ && p.z <= v.maxZ);

/** MAP [SURFACE]: footstep surface per shader name (C_Player.PlaySound: index 1 if none matches; Lingo compares case-insensitively) */
export const SURFACES = [[], ['DEFAULT'], ['vmtl05', 'vmtl25', 'vmtl24'], ['surf_water'], ['vmtl06', 'vmtl12', 'vmtl14', 'vmtl19'], ['si_fi_50', 'vmtl02', 'vmtl09', 'si_fi_36d']];
export const surfaceType = (shader: string | undefined) => {
  const s = (shader ?? '').toLowerCase();
  for (let i = 2; i < SURFACES.length; i++) if (SURFACES[i].includes(s)) return i;
  return 1;
};
