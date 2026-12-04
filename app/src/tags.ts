// Port of C_Tag and C_Overlay.Step_Tags: the name and "(health + armor)" of every other player (cServer.plEntityAllPlayerXSelf)
// as an overlay next to it. Name: txtArialBold12_256 in a 256 x 16 texture; health: txtArialBold12_32 in 32 x 16, placed
// 6 px after the name (GetTextImageWidth). The position is worldSpaceToSpriteSpace(pvPosition + vector(18, 22, 0) turned
// with the camera), vector(18, -22, 0) while dead. Every 0.5 s a ray from the camera decides whether the tag shows:
// the first model hit must be no nearer than the player minus 40; the blend falls from 100 at 600 to 0 at 2400 units.
import * as THREE from 'three';
import type { TriWorld } from './physics';

export interface TagOwner { displayName: string; gameState: string; position: THREE.Vector3; health: number[] }

const OFFSET = new THREE.Vector3(18, 22, 0), OFFSET_DEAD = new THREE.Vector3(18, -22, 0);
const LOS_INTERVAL = 0.5, LOS_PAD = 40, BLEND_NEAR = 600, BLEND_FAR = 2400, HEALTH_LAYER_OFFSET = 6;
/** the ray ignores the barriers, the sky proxy and the local player's proxies (culled by cPlayer.CullProxy before Step_Tags) */
const LOS_SKIP = /^(_BAR_|PAX_01|SkyProxy$)/;
const FONT = 'bold 12px Arial,Helvetica,sans-serif';
let measure: CanvasRenderingContext2D | null = null;

class Tag {
  readonly el = document.createElement('div'); private name = document.createElement('div'); private hp = document.createElement('div');
  private healthValue = -1; private losTimer = 0; private status: 'OFFCAMERA' | 'INFRUSTUM' | 'INLINEOFSIGHT' = 'OFFCAMERA';
  constructor(readonly owner: TagOwner) {
    this.el.style.cssText = 'position:absolute;left:0;top:-10000px;transform-origin:0 0';
    this.name.style.cssText = `position:absolute;left:0;top:0;width:256px;height:16px;overflow:hidden;white-space:pre;color:#fff;font:${FONT};line-height:16px`;
    this.hp.style.cssText = `position:absolute;top:0;width:32px;height:16px;overflow:hidden;white-space:pre;color:#fff;font:${FONT};line-height:16px`;
    this.el.append(this.name, this.hp);
    // Attach: SetName, SetHealth(#auto), SetVisible(0)
    this.setName(owner.displayName); this.setHealth();
  }
  /** SetName: an empty or all-space name puts the health at x = 0 */
  setName(n: string) {
    this.name.textContent = n;
    measure ??= document.createElement('canvas').getContext('2d')!;
    measure.font = FONT;
    let w = Math.min(255, Math.round(measure.measureText(n).width));
    if (n.trim() === '') w = -HEALTH_LAYER_OFFSET;
    this.hp.style.left = w + HEALTH_LAYER_OFFSET + 'px';
  }
  /** SetHealth(#auto): plHealth[1] + plHealth[2] (the port polls it every step) */
  setHealth() {
    const v = this.owner.health[1] + this.owner.health[2];
    if (v === this.healthValue) return;
    this.healthValue = v; this.hp.textContent = `(${v})`;
  }
  hide() { this.el.style.top = '-10000px'; }
  step(dt: number, cam: THREE.Camera, world: TriWorld, scale: number) {
    this.setHealth();
    const off = (this.owner.gameState === 'DEAD' ? OFFSET_DEAD : OFFSET).clone().applyQuaternion(cam.quaternion);
    const v = this.owner.position.clone().add(off).project(cam);
    const inView = !(v.z < -1 || v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1);
    if (inView) {
      this.losTimer += dt;
      if (this.losTimer > LOS_INTERVAL) {
        this.losTimer = 0;
        const ray = this.owner.position.clone().sub(cam.position), len = ray.length();
        const h = world.ray(cam.position, ray.normalize(), LOS_SKIP);
        if (h) {
          if (h.distance > len - LOS_PAD) {
            this.status = 'INLINEOFSIGHT';
            const blend = h.distance < BLEND_NEAR ? 100 : Math.max(0, 100 - 100 * (h.distance - BLEND_NEAR) / (BLEND_FAR - BLEND_NEAR));
            this.el.style.opacity = String(blend / 100);
          } else this.status = 'INFRUSTUM';
        } else this.status = 'INLINEOFSIGHT';
      }
    } else this.status = 'OFFCAMERA';
    if (this.status === 'INLINEOFSIGHT') {
      this.el.style.left = (v.x + 1) / 2 * innerWidth + 'px'; this.el.style.top = (1 - v.y) / 2 * innerHeight + 'px';
      this.el.style.transform = `scale(${scale})`;
    } else this.hide();
  }
}

export class Tags {
  readonly layer = document.createElement('div');
  private tags: Tag[] = [];
  /** cGame.pbPlayerTags */
  enabled = true;
  constructor(private world: TriWorld) { this.layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden'; }
  /** cServer.StartGame: a tag per bot, attached (hidden) */
  attach(owners: TagOwner[]) {
    this.layer.replaceChildren(); this.tags = [];
    if (!this.enabled) return; // (SetName / SetHealth exit, the tags stay invisible)
    for (const o of owners) { const t = new Tag(o); this.tags.push(t); this.layer.append(t.el); }
  }
  /** C_Overlay.Step_Tags */
  step(dt: number, cam: THREE.Camera) {
    if (!this.enabled) return;
    const s = innerHeight / 480; // (the port scales the overlays with the window height)
    for (const t of this.tags) t.step(dt, cam, this.world, s);
  }
  /** C_Overlay.HideTags */
  hide() { for (const t of this.tags) t.hide(); }
  show(on: boolean) { this.layer.style.display = on ? '' : 'none'; }
}
