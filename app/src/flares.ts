// Port of the corona and lens flare part of C_Overlay (CreateCoronas, CreateFlares, Step): overlay sprites at the
// screen position of 3D points (DAT.Corona: the lamps of the map; DAT.Flare: the sun with its sub-flares). A ray from
// the camera to the point decides whether it is visible (one corona per 1/60 s, the sun every 1/30 s); the blend
// follows in BlendTime. The overlays are scaled with the viewport height (cOverlaySys.GetScale: scale * pViewportScale).
import * as THREE from 'three';
import type { TriWorld } from './physics';
import { canvasOf } from './weapons';

/** C_DataParser: the "\"-separated items of the lines up to END, without comments and empty lines */
function dataRows(text: string) {
  const rows: string[][] = [];
  for (const l of text.split(/\r?\n/)) {
    const t = l.trim();
    if (t === 'END') break;
    if (!t || t.startsWith('//')) continue;
    rows.push(t.split('\\').map(x => x.trim()));
  }
  return rows;
}
/** value("vector( x, y, z )") */
const vec = (s: string) => { const n = s.match(/-?[\d.]+(e-?\d+)?/gi)!.map(Number); return new THREE.Vector3(n[0], n[1], n[2]); };

interface Sprite { el: HTMLImageElement; w: number; scale: number }
interface Corona extends Sprite { pos: THREE.Vector3; losVis: boolean; viewVis: boolean; maxBlend: number; curBlend: number; blendTime: number }
interface SubFlare extends Sprite { maxBlend: number; curBlend: number; offset: number }

/** rays to a light ignore the barriers, the local player's proxies and the sky collision proxy */
const LOS_SKIP = /^(_BAR_|PAX_|SkyProxy$)/;

export class CoronaFx {
  readonly layer = document.createElement('div');
  /** pCoronaFxEnabled (Video CoronaFX on / off) */
  private enabled = true;
  private coronas: Corona[] = []; private coronaIdx = 0; private coronaTimer = 0;
  private flare = { pos: new THREE.Vector3(), losVis: false, viewVis: false, blendFactor: 0, blendTime: 1, lengthFactor: 0 };
  private subs: SubFlare[] = []; private flareTimer = 0;

  constructor(private world: TriWorld) {
    this.layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden';
  }
  private async sprite(tex: string, scale: number): Promise<Sprite> {
    const cv = await canvasOf(tex), el = document.createElement('img');
    el.src = cv.toDataURL(); el.style.cssText = 'position:absolute;left:-10000px;top:0;opacity:0';
    this.layer.append(el);
    return { el, w: cv.width, scale };
  }
  async init(coronaText: string, flareText: string) {
    for (const [tex, scl, bln, pos] of dataRows(coronaText)) {
      const s = await this.sprite(tex, Number(scl));
      this.coronas.push({ ...s, pos: vec(pos), losVis: false, viewVis: false, maxBlend: Number(bln), curBlend: 0, blendTime: 0.15 });
    }
    this.coronaIdx = this.coronas.length - 1;
    const rows = dataRows(flareText), [pos, factor, time, length] = rows[0];
    Object.assign(this.flare, { pos: vec(pos), blendFactor: Number(factor), blendTime: Number(time), lengthFactor: Number(length) });
    for (const [tex, scl, bln, dst] of rows.slice(1)) {
      const s = await this.sprite(tex, Number(scl));
      this.subs.push({ ...s, maxBlend: Number(bln), curBlend: Number(bln), offset: Number(dst) });
    }
  }
  /** EnableCoronaFX: off moves the overlays out of the view */
  enable(on: boolean) { this.enabled = on; if (!on) for (const s of [...this.coronas, ...this.subs]) this.setPos(s, null); }
  show(on: boolean) { this.layer.style.display = on ? '' : 'none'; }

  /** SetPos with the reg point in the centre (GetScale #center), size = width * scale * pViewportScale */
  private setPos(s: Sprite, p: { x: number; y: number } | null) {
    if (!p) { s.el.style.left = '-10000px'; return; }
    const size = s.w * s.scale * innerHeight / 480;
    s.el.style.width = s.el.style.height = size + 'px';
    s.el.style.left = p.x - size / 2 + 'px'; s.el.style.top = p.y - size / 2 + 'px';
  }
  private static setBlend(s: Sprite, b: number) { s.el.style.opacity = String(b / 100); }
  /** worldSpaceToSpriteSpace: VOID when the point is not in the view */
  private static toScreen(p: THREE.Vector3, cam: THREE.Camera) {
    const v = p.clone().project(cam);
    if (v.z < -1 || v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) return null;
    return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight };
  }
  /** G3D.modelsUnderRay(camera, LOS, 1): something nearer than the light */
  private losVisible(cam: THREE.Vector3, target: THREE.Vector3) {
    const d = target.clone().sub(cam), len = d.length();
    const h = this.world.ray(cam, d.normalize(), LOS_SKIP, len);
    return !(h && h.distance < len);
  }

  step(dt: number, cam: THREE.Camera) {
    if (!this.enabled) return;
    const now = performance.now(), camPos = cam.position;
    if (this.coronas.length && now - this.coronaTimer > 1000 / 60) {
      this.coronaTimer = now;
      this.coronaIdx = (this.coronaIdx + 1) % this.coronas.length;
      const c = this.coronas[this.coronaIdx];
      c.losVis = this.losVisible(camPos, c.pos);
    }
    for (const c of this.coronas) {
      const p = CoronaFx.toScreen(c.pos, cam);
      c.viewVis = !!p;
      if (!c.losVis || !p) {
        c.curBlend = Math.max(0, c.curBlend - dt * c.maxBlend / c.blendTime);
        CoronaFx.setBlend(c, c.curBlend);
        if (c.curBlend === 0) this.setPos(c, null);
        continue;
      }
      c.curBlend = Math.min(c.maxBlend, c.curBlend + dt * c.maxBlend / c.blendTime);
      CoronaFx.setBlend(c, c.curBlend); this.setPos(c, p);
    }
    const f = this.flare;
    if (now - this.flareTimer > 1000 / 30) { this.flareTimer = now; f.losVis = this.losVisible(camPos, f.pos); }
    const p = CoronaFx.toScreen(f.pos, cam), cx = innerWidth / 2, cy = innerHeight / 2, scaleY = innerHeight / 480;
    let dx = 0, dy = 0, dist = 0;
    f.viewVis = !!p;
    if (p) {
      dx = cx - p.x; dy = cy - p.y; dist = Math.hypot(dx, dy) || 0.0001;
      dx /= dist; dy /= dist;
    }
    for (const s of this.subs) {
      if (p) this.setPos(s, { x: p.x + dx * s.offset * dist * f.lengthFactor, y: p.y + dy * s.offset * dist * f.lengthFactor });
      let target = Math.max(0, Math.min(s.maxBlend, (cy - dist) / scaleY * f.blendFactor * s.maxBlend));
      if (!f.losVis || !f.viewVis) {
        target = 0;
        s.curBlend = Math.max(0, s.curBlend - dt * (s.curBlend - target) / f.blendTime);
        CoronaFx.setBlend(s, s.curBlend);
        if (s.curBlend === 0) this.setPos(s, null);
        continue;
      }
      s.curBlend = Math.min(target, s.curBlend + dt * target / f.blendTime);
      CoronaFx.setBlend(s, s.curBlend);
    }
  }
}
