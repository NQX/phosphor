// Port of C_Editor with C_ButtonPanel / C_HotSpot (HSR.EditorPanel) and the editor part of C_NavNet: the navigation
// network editor of F_Main's #editor state ([Engine] ShowEditor, F12). The panel editor_bg_016 (1024 x 115, the rollover
// and toggle states blitted from editor_bg_016_hi) lies at the bottom of the stage, under the 3D view, which is lifted
// by the console height (ShiftViewport #CONSOLESHIFTUP); its five text sprites (txtEditorPoint, txtEditorCamera,
// txtEditorSelect, txtEditorDropHeight, txtEditorNavReach) sit at the offsets of C_Editor.Configure.
// Mouse in the 3D view: a left click selects a model or places a nav node (by the TOOLS / NAVIGATION buttons); dragging
// moves the camera (left: turn + forward/back, right: turn + look up/down, both: move sideways / up/down; SHIFT slower).
// The [Editor] keys Key001..Key010 are NULL in DEF.ConfigDefault and nothing reads them: they are not ported.
// The stage is taken as 600 high, like the console (innerHeight / 600).
import * as THREE from 'three';
import { qPointAt } from './combat';
import { litMaterial, rgb } from './map';
import { canvasOf, shape, spriteMaterial, tex, PLANE } from './weapons';
import { NavNet, llist } from './navnet';
import type { TriWorld } from './physics';
import { ACTOR_PROXY_TRIS } from './proxy';
import { CONSOLE_HEIGHT } from './console';

const STAGE_H = 600, PANEL_W = 1024, PANEL_H = 115;
const BTN = {
  POINT: 1, CAMERA: 2, MODEL: 3, POS: 4, ROT: 5, SCALE: 6, SHADER: 7, TEXTURE: 8, CLIP: 9, MSG: 10, TEXT: 11,
  SELECTMODEL: 12, MOVEMODEL: 13, ROTATEMODEL: 14, PLACESPINUP: 15, PLACESPINDN: 16, REACHSPINUP: 17, REACHSPINDN: 18,
  PATHNODE: 19, PLAYERSTART: 20, JUMPSPOT: 21, LIFTCENTER: 22, TELEPORTER: 23, AMBUSHPOINT: 24, NAVTARGET: 25,
  BLOCKEDPATH: 26, INVENTORYSPOT: 27, ITEMTYPE1: 28, ITEMTYPE2: 29, ITEMTYPE3: 30, ITEMSUBTYPE1: 31, ITEMSUBTYPE9: 39,
  SETCONNECT: 40, SETTARGET: 41, REMOVECONNECT: 42, REMOVETARGET: 43, DELETENAVNODE: 44, BUILDNAVNODES: 45,
  SAVENAVNODES: 46, EDITORTOCAMERA: 47, PLAYERTOEDITOR: 48, EDITORTONEXTPLAYER: 49, TOGGLENOCOLLIDE: 50, TOGGLEBSCUTS: 51,
};
const TXT = { POINT: 0, CAMERA: 1, SELECT: 2, PLACEOFFSET: 3, NAVREACH: 4 };
/** C_NavNet plTex / plSuffix */
const NODE_TEX = ['NP_PathNode', 'NP_PlayerStart', 'NP_JumpSpot', 'NP_LiftCenter', 'NP_Teleporter', 'NP_AmbushPoint', 'NP_NavTarget', 'NP_BlockedPath', 'NP_InventorySpot'];
const NODE_TYPE_IDX: Record<string, number> = { PATHNODE: 1, PLAYERSTART: 2, JUMPSPOT: 3, LIFTCENTER: 4, TELEPORTER: 5, AMBUSHPOINT: 6, NAVTARGET: 7, BLOCKEDPATH: 8, INVENTORYSPOT: 9 };
const NAV_SPR_SIZE = 24;
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const g3 = (v: number) => rgb(v, v, v);
/** Lingo string(vector) at floatPrecision 2 (C_Editor.Step sets it) */
const lv = (v: THREE.Vector3, p = 2) => `vector( ${v.x.toFixed(p)}, ${v.y.toFixed(p)}, ${v.z.toFixed(p)} )`;
/** pvRotation (degrees: x pitch, y yaw) as the camera's quaternion (the port's pvViewRotation convention) */
const camQuat = (r: THREE.Vector3) => new THREE.Quaternion().setFromEuler(new THREE.Euler(r.x * D2R, r.y * D2R, r.z * D2R, 'YXZ'));

export interface EditorEntity { displayName: string; playerType: 'local' | 'BOT' | 'network'; position: THREE.Vector3 }
export interface EditorHost {
  scene: THREE.Scene; camera: THREE.PerspectiveCamera; canvas: HTMLCanvasElement; world: TriWorld;
  nav(): NavNet | undefined;
  /** ReadProfileString(section, key, "DEF.ConfigFile") and the map's [NAV] */
  config(section: string, key: string): string; mapNav: Record<string, string>;
  /** cGame.pbSpectator, cGame.pSpectatorEntity.pvPosition */
  spectator(): boolean; spectatorPosition(): THREE.Vector3;
  /** cPlayer.pvViewPosition / pvViewRotation (degrees), cPlayer.pBaseEyeHeight; PLAYER TO EDITOR */
  playerView(): { position: THREE.Vector3; rotation: THREE.Vector3 }; baseEyeHeight: number;
  setPlayer(position: THREE.Vector3, rotation: THREE.Vector3): void;
  /** cServer.plPlayerStats in order (cGame.pPlayerCnt) and cPlayer */
  playerStats(): EditorEntity[]; localPlayer(): EditorEntity;
  /** the actor proxies (C_Actor.SetProxyVisibility): their current model-to-world matrices */
  proxies(): { matrix: THREE.Matrix4; type: 'local' | 'BOT' | 'network' }[];
  /** the models of pNodeCollideNever (SceneGraph #CULL_COLLIDENEVER / #UNCULL_COLLIDENEVER) */
  collideNever(): THREE.Object3D[];
  /** cOverlay.pgCrosshair: the first crosshair (true) or back to the weapon's (false) */
  editorCrosshair(on: boolean): void;
  /** CalcNavNodes / CalcNavNodesEnd: cull the proxies (and the items) for the reach tests; then the bots' InitNav */
  calcCull(on: boolean): void; botsInitNav(): void;
}

/** C_ButtonPanel: the panel image with the rollover / toggle states, over the C_HotSpot rects */
class ButtonPanel {
  readonly canvas = document.createElement('canvas'); private g = this.canvas.getContext('2d')!;
  private rects: [number, number, number, number][] = [null as never]; private toggle: number[] = [0]; private mask: number[] = [0];
  private state: number[] = [0]; private rollOver = 0; private prevRollOver = 0;
  constructor(private base: HTMLCanvasElement, private hi: HTMLCanvasElement, hsr: string) {
    this.canvas.width = base.width; this.canvas.height = base.height;
    for (const l of hsr.split(/\r?\n/)) {
      const m = l.match(/^\s*(\d+)\s*\\\s*rect\(([^)]*)\)\s*\\\s*(\d+)/); if (!m) continue;
      const i = +m[1]; this.rects[i] = m[2].split(',').map(Number) as [number, number, number, number]; this.toggle[i] = +m[3]; this.mask[i] = 1; this.state[i] = 0;
    }
  }
  private blit(img: HTMLCanvasElement, i: number) { const [l, t, r, b] = this.rects[i]; this.g.clearRect(l, t, r - l, b - t); this.g.drawImage(img, l, t, r - l, b - t, l, t, r - l, b - t); }
  /** SetDisplayImage: the base image */
  reset() { this.g.clearRect(0, 0, this.canvas.width, this.canvas.height); this.g.drawImage(this.base, 0, 0); }
  setToggleBtnOn(i: number) { this.state[i] = 1; this.blit(this.hi, i); }
  /** BPmouseUp: a toggle button switches its group */
  mouseUp() {
    const i = this.rollOver; if (!i || !this.toggle[i]) return;
    let other = false;
    for (let k = 1; k < this.rects.length; k++) {
      if (this.toggle[k] !== this.toggle[i] || k === i) continue;
      if (this.state[k] === 1) this.blit(this.base, k);
      this.state[k] = 0; other = true;
    }
    this.state[i] = other ? 1 : this.state[i] ? 0 : 1;
  }
  /** SetMask: the buttons from start on, enabled or not (their image goes back to the base) */
  setMask(start: number, m: number[]) { m.forEach((v, k) => { this.blit(this.base, start + k); this.mask[start + k] = v; }); }
  /** Step(aMouseLoc), panel coordinates: the rollover button (0 none) */
  step(x: number, y: number) {
    this.prevRollOver = this.rollOver; this.rollOver = 0;
    for (let i = 1; i < this.rects.length; i++) { const [l, t, r, b] = this.rects[i]; if (this.mask[i] && x >= l && x < r && y >= t && y < b) this.rollOver = i; }
    if (this.prevRollOver !== this.rollOver) {
      if (this.rollOver) this.blit(this.hi, this.rollOver);
      if (this.prevRollOver && !this.state[this.prevRollOver]) this.blit(this.base, this.prevRollOver);
    }
    return this.rollOver;
  }
}

type CommandState = 'SELECT' | 'move' | 'rotate' | 'PLACEPATHNODE' | 'PLACEPLAYERSTART' | 'PLACEJUMPSPOT' | 'PLACELIFTCENTER' | 'PLACETELEPORTER'
  | 'PLACEAMBUSHPOINT' | 'PLACENAVTARGET' | 'PLACEBLOCKEDPATH' | 'PLACEINVENTORYSPOT';
const PLACE: Partial<Record<CommandState, string>> = { PLACEPLAYERSTART: 'PS', PLACEPATHNODE: 'PN', PLACEAMBUSHPOINT: 'AP', PLACEJUMPSPOT: 'js', PLACELIFTCENTER: 'LC', PLACENAVTARGET: 'NT', PLACETELEPORTER: 'TP', PLACEBLOCKEDPATH: 'BP' };
interface RayHit { model: THREE.Object3D; position: THREE.Vector3; normal: THREE.Vector3 }

export class Editor {
  readonly el = document.createElement('div'); readonly message = document.createElement('div');
  private panel!: ButtonPanel; private texts: HTMLDivElement[] = [];
  pVisible = false; private state: 'edit' | 'CalcNavNodes' | 'none' = 'none';
  // camera
  private pvPosition = V(); private pvRotation = V(); private posRotAcquired = false; private saveCamPos = V(); private saveCamRot = V();
  private dragFactor: number[][] = []; private readonly dragSlow = 0.05; private readonly rotSlow = 0.25;
  // mouse
  private mouse = { x: 0, y: 0, left: false, right: false, dx: 0, dy: 0, shift: false };
  private mouseState: 'none' | 'left' | 'right' | 'both' = 'none'; private prevMouseState: typeof this.mouseState = 'none';
  private dragMode: 'none' | 'left' | 'right' | 'both' = 'none'; private downLoc = { x: 0, y: 0 }; private insideViewport = false;
  private mouseRay: RayHit | null = null; private selectPos3D = V(); private rollOverId = 0;
  // selection
  private selModel: THREE.Object3D | null = null; private selModelPrev: THREE.Object3D | null = null;
  private selMats = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>(); private selTimer = 0; private selHilite = false;
  private hiliteMat!: THREE.Material; private selLoc: { x: number; y: number } | null = null; private selRay: RayHit | null = null;
  // commands
  private commandState: CommandState = 'SELECT'; private outputMode: 'Msg' | 'CLIP' | 'TEXTMEM' = 'Msg'; private output = '';
  private placementOffset = 0; navReach = 0; private itemType = 1; private itemSubType = 1;
  private printBuffer: string[] = []; private printLine = 1;
  // 3D
  private axes = new THREE.Group(); private readonly axesCamOffset = V(-1.6, -1.3, -2);
  private nodeMats: THREE.Material[] = []; private nodeModels: THREE.Mesh[] = [null as never];
  private lineConnect: THREE.Object3D[] = []; private lineTarget: THREE.Object3D[] = []; private linePath: THREE.Object3D[] = [];
  private selectNavNode = 0; pathOwner = '';
  private bsCuts: THREE.Mesh[] = []; private bsMats: THREE.Material[] = []; private bsVisible = false;
  private noCollideVisible = true; private proxyMeshes: THREE.Mesh[] = []; private proxyGeo: THREE.BufferGeometry[] = [];
  private saveBg: THREE.Color | THREE.Texture | null = null;
  /** member("txtEditorOutput") */
  outputText = '';

  constructor(private h: EditorHost) {}

  /** new + InitPref + InitMouse, Init3D, Configure */
  async init(hsr: string) {
    const h = this.h, cfg = (k: string) => parseFloat(h.config('Editor', k)) || 0;
    this.placementOffset = cfg('PlacementOffset'); this.navReach = cfg('NavigationReach');
    const mp = parseFloat(h.mapNav.PlacementOffset ?? ''), mr = parseFloat(h.mapNav.NavigationReach ?? '');
    if (mp) this.placementOffset = mp; if (mr) this.navReach = mr;
    this.dragFactor = [[cfg('CamSpeedRotX'), cfg('CamSpeedMovZ')], [cfg('CamSpeedRotX'), cfg('CamSpeedRotY')], [cfg('CamSpeedMovX'), cfg('CamSpeedMovY')]];
    // the panel and its text sprites (Configure(20, 5): lUL offsets)
    this.panel = new ButtonPanel(await canvasOf('editor_bg_016'), await canvasOf('editor_bg_016_hi'), hsr);
    this.el.style.cssText = `position:fixed;left:0;bottom:0;width:${PANEL_W}px;height:${PANEL_H}px;transform-origin:0 100%;display:none;z-index:40;background:#000;user-select:none`;
    this.panel.canvas.style.cssText = 'position:absolute;left:0;top:0';
    this.el.append(this.panel.canvas);
    const lUL: [number, number, number, number][] = [[39, 14, 400, 10], [39, 27, 400, 10], [39, 40, 400, 60], [485, 70, 20, 10], [480, 85, 20, 10]];
    for (const [x, y, w, hh] of lUL) {
      const d = document.createElement('div');
      d.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${hh}px;overflow:hidden;white-space:pre;color:#fff;font:9px/10px Verdana,Geneva,sans-serif;pointer-events:none`;
      this.texts.push(d); this.el.append(d);
    }
    document.body.append(this.el);
    this.message.textContent = 'EDIT MODE - press ESC to resume'; // pgEditorMessage at getPosition(#topLeft, .., 5, 115)
    this.message.style.cssText = 'position:fixed;left:0;top:0;display:none;color:#fff;font:bold 10px/16px Arial,Helvetica,sans-serif;white-space:pre;transform-origin:0 0;pointer-events:none;z-index:31';
    document.body.append(this.message);
    const layout = () => {
      const s = innerHeight / STAGE_H; this.el.style.transform = `scale(${s})`;
      const o = innerHeight / 480; Object.assign(this.message.style, { left: 5 * o + 'px', top: 115 * o + 'px', transform: `scale(${o})` });
    };
    layout(); addEventListener('resize', layout);
    // mouse
    addEventListener('mousemove', e => {
      this.mouse.shift = e.shiftKey;
      this.mouse.dx += e.movementX; this.mouse.dy += e.movementY; // (also without the pointer lock, if the browser refuses it)
      if (document.pointerLockElement !== this.el) { this.mouse.x = e.clientX; this.mouse.y = e.clientY; }
    });
    addEventListener('mousedown', e => { if (!this.pVisible) return; if (e.button === 0) this.mouse.left = true; if (e.button === 2) this.mouse.right = true; this.mouse.shift = e.shiftKey; });
    addEventListener('mouseup', e => { if (e.button === 0) this.mouse.left = false; if (e.button === 2) this.mouse.right = false; });
    addEventListener('contextmenu', e => { if (this.pVisible) e.preventDefault(); });
    addEventListener('keydown', e => { this.mouse.shift = e.shiftKey; }); addEventListener('keyup', e => { this.mouse.shift = e.shiftKey; });
    // Init3D: the axes, the selection shader, the node, line and bin space cut models
    for (const p of await shape('63155_EditorAxes002')) {
      const c = p.material.charAt(0), col = (v: number) => rgb(c === '1' ? v : 0, c === '2' ? v : 0, c === '3' ? v : 0);
      this.axes.add(new THREE.Mesh(p.geometry, litMaterial(null, { emissive: col(64), ambient: col(128), diffuse: col(255) })));
    }
    this.axes.scale.setScalar(0.01); this.axes.name = 'EDT_Axes';
    // EDT_SelHilite: emissive 128, the yellow 8 x 8 texture, blend 30
    this.hiliteMat = litMaterial(await tex('bmp8x8_YELLOW'), { emissive: g3(128), ambient: g3(0), diffuse: g3(0), opacity: 0.3 });
    for (const n of NODE_TEX) this.nodeMats.push(spriteMaterial(await tex(n), 0.6));
    const line = (await shape('63158_EditorLine_001'))[0];
    const mk = (name: string, mat: THREE.Material) => { const m = new THREE.Mesh(line.geometry, mat); m.name = name; m.scale.set(3, 3, 1); return m; };
    const lc = litMaterial(null, { emissive: g3(0), ambient: g3(0), diffuse: g3(0), opacity: 0.5 });
    const lt = litMaterial(null, { emissive: rgb(255, 144, 32), ambient: g3(0), diffuse: g3(0), opacity: 0.5 });
    const lp = litMaterial(null, { emissive: rgb(32, 255, 96), ambient: g3(0), diffuse: g3(0), opacity: 0.5 });
    for (let i = 1; i <= 10; i++) this.lineConnect.push(mk('EDT_LineC_' + String(i).padStart(2, '0'), lc));
    for (let i = 1; i <= 4; i++) this.lineTarget.push(mk('EDT_LineT_' + String(i).padStart(2, '0'), lt));
    for (let i = 1; i <= 10; i++) this.linePath.push(mk('EDT_LineP_' + String(i).padStart(2, '0'), lp));
    for (const c of ['#F26521', '#00AEEF', '#EC008C']) {
      const m = litMaterial(null, { emissive: rgb(parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)), ambient: g3(0), diffuse: g3(0), opacity: 0.25 }); this.bsMats.push(m);
    }
    this.proxyGeo = ACTOR_PROXY_TRIS.map(t => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(t, 3)); g.computeVertexNormals(); return g; });
    this.rebuildNodeModels(); this.showNodes(false);
  }

  // ------------------------------------------------------------------------------------------------ show / hide
  /** show(#show / #hide) */
  show(on: boolean) {
    if (on === this.pVisible && !on) return;
    this.el.style.display = this.message.style.display = on ? '' : 'none';
    this.pVisible = on;
    if (on) this.startEditor(); else this.stopEditor();
  }
  private startEditor() {
    const h = this.h;
    if (!h.spectator()) {
      const v = h.playerView();
      if (!this.posRotAcquired) { this.pvPosition = v.position.clone(); this.pvRotation = v.rotation.clone(); this.posRotAcquired = true; }
      this.saveCamPos = v.position.clone(); this.saveCamRot = v.rotation.clone();
    } else {
      const p = h.spectatorPosition().clone().add(V(0, 12, 108)); // + cGame.pvDefaultSpectatorOffset, pvDefaultSpectatorOrientation (-4, 0, 0)
      if (!this.posRotAcquired) { this.pvPosition = p.clone(); this.pvRotation = V(-4, 0, 0); this.posRotAcquired = true; }
      this.saveCamPos = p; this.saveCamRot = V(-4, 0, 0);
    }
    this.playerFocusIdx = 1;
    // cCamera.SetFOG(#off) (the port has no fog); cWorld.SetWorldColor(rgb(160, 160, 160))
    this.saveBg = h.scene.background as THREE.Color | null; h.scene.background = new THREE.Color(160 / 255, 160 / 255, 160 / 255);
    h.editorCrosshair(true);
    this.showProxies(true);
    this.noCollideVisible = true;
    this.rotateCam(0, 0); this.translateCam(0, 0, 0);
    h.scene.add(this.axes);
    this.panel.reset();
    this.commandState = 'SELECT'; this.panel.setToggleBtnOn(BTN.SELECTMODEL);
    this.itemType = 1; this.panel.setToggleBtnOn(BTN.ITEMTYPE1);
    this.panel.setMask(BTN.ITEMSUBTYPE1, [1, 1, 0, 0, 0, 0, 0, 0, 0]);
    this.itemSubType = 1; this.panel.setToggleBtnOn(BTN.ITEMSUBTYPE1);
    this.outputMode = 'Msg'; this.panel.setToggleBtnOn(BTN.MSG);
    this.showNodes(true);
    this.deSelectNavNode();
    this.texts[TXT.PLACEOFFSET].textContent = String(this.placementOffset);
    this.texts[TXT.NAVREACH].textContent = String(this.navReach);
    this.print('#CLEAR');
    this.state = 'edit';
  }
  private stopEditor() {
    const h = this.h;
    if (this.selModel) { this.restoreSelMats(); this.selModel = null; }
    this.deSelectNavNode();
    if (this.saveBg !== undefined) h.scene.background = this.saveBg; // SetWorldColor(#restore)
    h.editorCrosshair(false);
    this.showProxies(false);
    if (!this.noCollideVisible) { this.noCollideVisible = true; for (const o of h.collideNever()) o.visible = true; }
    if (this.state !== 'none' && document.pointerLockElement === this.el) document.exitPointerLock();
    h.scene.remove(this.axes);
    this.showNodes(false);
    this.state = 'none';
    // (the bin space cuts stay in the world: SetBinSpaceCutSceneGraph(pNodeCollideNever))
  }
  /** cPlayer / clBot[i].pActor.SetProxyVisibility(#visible / #INVISIBLE) */
  private showProxies(on: boolean) {
    for (const m of this.proxyMeshes) this.h.scene.remove(m);
    this.proxyMeshes = [];
    if (!on) return;
    // C_ActorSys plActorProxyShader: emissive by player type (PlayerProxy, BotProxy, NetPlayerProxy), blend 15; visibility #front
    const col = { local: rgb(0, 255, 255), BOT: rgb(255, 0, 0), network: rgb(0, 255, 0) };
    const mats = Object.fromEntries(Object.entries(col).map(([k, c]) => [k, litMaterial(null, { emissive: c, ambient: g3(0), diffuse: g3(0), opacity: 0.15, side: THREE.FrontSide })]));
    for (const p of this.h.proxies()) for (const g of this.proxyGeo) {
      const m = new THREE.Mesh(g, mats[p.type]); m.matrixAutoUpdate = false; m.matrix.copy(p.matrix); m.name = 'proxy'; this.h.scene.add(m); this.proxyMeshes.push(m);
    }
  }

  // ------------------------------------------------------------------------------------------------ nav nodes
  /** RebuildAllNodeModels / GetNodeModel: one sprite per node, NN_001 .. */
  private rebuildNodeModels() {
    for (const m of this.nodeModels.slice(1)) m?.removeFromParent();
    this.nodeModels = [null as never];
    const nav = this.h.nav(); if (!nav) return;
    for (let i = 1; i < nav.nodes.length; i++) this.nodeModels.push(this.nodeModel(i));
  }
  private nodeModel(i: number) {
    const nd = this.h.nav()!.nodes[i], m = new THREE.Mesh(PLANE, this.nodeMats[(NODE_TYPE_IDX[nd.type] ?? 1) - 1]);
    m.name = 'NN_' + String(i).padStart(3, '0'); m.scale.setScalar(NAV_SPR_SIZE); m.position.copy(nd.position); m.renderOrder = 2;
    this.h.scene.add(m); return m;
  }
  /** cNavNet.ShowNodes(0 / 1) */
  private showNodes(on: boolean) { for (const m of this.nodeModels.slice(1)) m.visible = on; }
  /** cNavNet.AddNode with the node's sprite */
  private addNode(typeComp: string, pos: THREE.Vector3) {
    const nav = this.h.nav(); if (!nav) return;
    const i = nav.addNode(typeComp, pos); this.nodeModels[i] = this.nodeModel(i);
  }
  /** cNavNet.DeleteNode(aModel) */
  private deleteNode(model: THREE.Object3D) {
    const nav = this.h.nav(); if (!nav || !model.name.startsWith('NN_')) return;
    const deselect = !!this.selModel && model.name === this.selModel.name;
    const idx = nav.findNode(model.position);
    if (!idx) return;
    this.print(`C_NavNet.DeleteNode() plNavNode[${idx}] ${model.name}`, true);
    if (deselect) this.deSelectModel();
    this.deSelectNavNode();
    nav.deleteNode(idx);
    this.rebuildNodeModels(); this.showNodes(this.state === 'edit');
  }
  /** SelectionCheck: [previously selected node, currently selected node] or 0 */
  private selectionCheck(model: THREE.Object3D | null): [number, number] | 0 {
    const nav = this.h.nav()!;
    const prev = this.selModelPrev ? nav.findNode(this.selModelPrev.position) : 0;
    if (!prev || !this.nodeModels[prev]?.name.startsWith('NN_')) { this.print('C_NavNet.SelectionCheck(): no previously selected NavNode', true); return 0; }
    const cur = model ? nav.findNode(model.position) : 0;
    if (!cur || !this.nodeModels[cur]?.name.startsWith('NN_')) { this.print('C_NavNet.SelectionCheck(): no currently selected NavNode', true); return 0; }
    return [prev, cur];
  }
  private linkOp(op: 'setConnect' | 'removeConnect' | 'setTarget' | 'removeTarget') {
    const nav = this.h.nav(); if (!nav) return;
    const c = this.selectionCheck(this.selModel); if (!c) return;
    if (nav[op](c[0], c[1])) {
      const nd = nav.nodes[c[0]], list = op.endsWith('Connect') ? 'plConnect' : 'plTarget';
      const name = { setConnect: 'SetConnect', removeConnect: 'RemoveConnect', setTarget: 'SetTarget', removeTarget: 'RemoveTarget' }[op];
      this.print(`C_NavNet.${name}(): plNavNode[${c[0]}].${list} = ${llist(list === 'plConnect' ? nd.connect : nd.target)}`, true);
    }
  }
  /** cNavNet.SaveNavNodes (floatPrecision 2 inside the editor's Step, 4 after CalcNavNodes) */
  private saveNavNodes(prec: number) {
    this.print('C_NavNet.SaveNavNodes() saving...', true);
    this.h.nav()?.saveNavNodes(prec);
    this.print('C_NavNet.SaveNavNodes() DONE!', true);
  }

  // ------------------------------------------------------------------------------------------------ Step
  private playerFocusIdx = 1;
  step(dt: number) {
    const h = this.h;
    if (this.state === 'CalcNavNodes') {
      const nav = h.nav()!, pr = (t: string, e: boolean, cat?: boolean) => this.print(t, e, cat);
      if (nav.calcNavNodesLoop(pr) === -1) {
        h.calcCull(false); this.showNodes(true); nav.calcNavNodesEnd(pr); h.botsInitNav();
        this.saveNavNodes(4); this.state = 'edit';
      }
      return;
    }
    if (this.state !== 'edit') return;
    const cam = h.camera;
    for (const m of this.nodeModels.slice(1)) m.quaternion.copy(qPointAt(cam.position, m.position)); // StepSprite (the plane's front toward the camera)
    if (this.selModel) {
      if ((this.selTimer += dt) > 0.5) { this.selHilite = !this.selHilite; this.applySelMats(this.selHilite); this.selTimer = 0; } // pSelFlashRate
    }
    const locked = document.pointerLockElement === this.el, s = innerHeight / STAGE_H;
    const pr = this.el.getBoundingClientRect();
    const mx = locked ? innerWidth / 2 : this.mouse.x, my = locked ? (pr.top) / 2 : this.mouse.y;
    this.rollOverId = this.panel.step((mx - pr.left) / s, (my - pr.top) / s);
    const cr = h.canvas.getBoundingClientRect();
    if (this.dragMode !== 'none' || (mx >= cr.left && mx < cr.right && my >= cr.top && my < Math.min(cr.bottom, pr.top))) { // (CaptureMouse keeps a drag in the view)
      this.insideViewport = true;
      this.mouseRay = this.locModel(mx, my);
      if (this.dragMode === 'none') this.texts[TXT.POINT].textContent = this.mouseRay ? `${lv(this.mouseRay.position)}, ${lv(this.mouseRay.normal)}` : '(off world)';
      else this.texts[TXT.POINT].textContent = { left: '(camera: turn left/right + move forward/back)', right: '(camera: turn left/right + look up/down)', both: '(camera: move left/right + move up/down)', none: '' }[this.mouseState];
    } else this.insideViewport = false;
    this.prevMouseState = this.mouseState;
    const { left, right } = this.mouse;
    this.mouseState = left && right ? 'both' : left ? 'left' : right ? 'right' : 'none';
    if (this.mouseState !== this.prevMouseState) {
      if (this.mouseState === 'none') {
        if (this.dragMode === 'none' && this.prevMouseState === 'left') this.execMouseUp();
        else if (this.insideViewport) { this.dragMode = 'none'; if (locked) document.exitPointerLock(); } // CaptureMouse(#RELEASE), SetMouse(pMouseDownLoc)
      } else if (this.insideViewport) this.downLoc = { x: mx, y: my };
    } else if (this.mouseState !== 'none') {
      if (this.dragMode === 'none') {
        if (this.insideViewport && (Math.abs(mx - this.downLoc.x) / s > 2 || Math.abs(my - this.downLoc.y) / s > 2)) { // pMouseDragThreshold
          this.dragMode = this.mouseState; this.mouse.dx = this.mouse.dy = 0;
          this.el.requestPointerLock()?.catch?.(() => {}); // CaptureMouse(#middleCenter)
        }
      } else if (this.mouse.dx || this.mouse.dy) {
        const dx = this.mouse.dx, dy = this.mouse.dy, f = this.dragFactor; this.mouse.dx = this.mouse.dy = 0;
        switch (this.mouseState) {
          case 'left': this.rotateCam(-dx * f[0][0], 0); this.translateCam(0, 0, dy * f[0][1]); break;
          case 'right': this.rotateCam(-dx * f[1][0], -dy * f[1][1]); break;
          case 'both': this.translateCam(dx * f[2][0], -dy * f[2][1], 0); break;
        }
        this.texts[TXT.CAMERA].textContent = `${lv(this.pvPosition)}, ${lv(this.pvRotation)}`;
      }
    }
    // the axes: at the camera, offset in its space, world aligned
    this.axes.position.copy(this.pvPosition).add(this.axesCamOffset.clone().applyQuaternion(camQuat(this.pvRotation)));
    cam.position.copy(this.pvPosition); cam.quaternion.copy(camQuat(this.pvRotation));
  }
  /** RotateCam(aRotX, aRotY): yaw and pitch (SHIFT: a quarter) */
  private rotateCam(rx: number, ry: number) {
    if (this.mouse.shift) { rx *= this.rotSlow; ry *= this.rotSlow; }
    const r = this.pvRotation; r.y += rx; r.x += ry;
    if (r.y > 180) r.y -= 360; if (r.y < -179.9999) r.y += 360;
    r.x = Math.max(-90, Math.min(90, r.x));
    this.h.camera.quaternion.copy(camQuat(r));
  }
  /** TranslateCam(x, y, z): in the camera's yaw (SHIFT: 1/20) */
  private translateCam(x: number, y: number, z: number) {
    if (this.mouse.shift) { x *= this.dragSlow; y *= this.dragSlow; z *= this.dragSlow; }
    this.pvPosition.add(V(x, y, z).applyAxisAngle(V(0, 1, 0), this.pvRotation.y * D2R));
    this.h.camera.position.copy(this.pvPosition);
  }
  /** LocModel: the model under a screen point, with the hit position and normal (G3D.modelUnderLoc #detailed) */
  private locModel(x: number, y: number): RayHit | null {
    const cr = this.h.canvas.getBoundingClientRect(), rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2((x - cr.left) / cr.width * 2 - 1, -((y - cr.top) / cr.height) * 2 + 1), this.h.camera);
    for (const it of rc.intersectObjects(this.h.scene.children, true)) {
      let o: THREE.Object3D | null = it.object, vis = true;
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) vis = false;
      if (!vis || !(it.object as THREE.Mesh).isMesh) continue;
      while (o.parent && o.parent !== this.h.scene && o.parent.name !== 'SceneRoot' && o.parent.type !== 'Scene') o = o.parent;
      const n = it.face ? it.face.normal.clone().transformDirection(it.object.matrixWorld) : V(0, 1, 0);
      return { model: o, position: it.point.clone(), normal: n };
    }
    return null;
  }

  // ------------------------------------------------------------------------------------------------ selection
  private meshesOf(o: THREE.Object3D) { const l: THREE.Mesh[] = []; o.traverse(m => { if ((m as THREE.Mesh).isMesh) l.push(m as THREE.Mesh); }); return l; }
  private applySelMats(hilite: boolean) { for (const [m, mat] of this.selMats) m.material = hilite ? this.hiliteMat : mat; }
  private restoreSelMats() { this.applySelMats(false); this.selMats.clear(); }
  /** SelectNodeByIndex */
  selectNodeByIndex(i: number) {
    const nav = this.h.nav();
    if (!nav || i < 1 || i >= nav.nodes.length) { console.log('C_Editor.SelectNodeByIndex(), index out of range, aNavNodeIndex = ' + i); return; }
    this.selRay = { model: this.nodeModels[i], position: V(), normal: V() }; this.selLoc = { x: 0, y: 0 }; this.selectModel(true);
    this.pvPosition = nav.nodes[i].position.clone().add(V(0, 0, 120)); this.pvRotation = V();
    this.h.camera.position.copy(this.pvPosition); this.h.camera.quaternion.copy(camQuat(this.pvRotation));
  }
  /** SelectModel: the model under pSelLoc (or the given one); the same again de-selects */
  private selectModel(given = false) {
    this.selModelPrev = this.selModel;
    if (this.selModelPrev) this.restoreSelMats();
    if (!given && this.selLoc) this.selRay = this.locModel(this.selLoc.x, this.selLoc.y);
    if (!this.selRay) { this.selModel = null; return; }
    this.selModel = this.selRay.model;
    if (this.selModel === this.selModelPrev) {
      if (this.selectNavNode) this.deSelectNavNode();
      this.deSelectModel(true); return;
    }
    for (const m of this.meshesOf(this.selModel)) this.selMats.set(m, m.material);
    this.applySelMats(true); this.selHilite = true; this.selTimer = 0;
    const o = this.selModel, p = V(), q = new THREE.Quaternion(), sc = V();
    o.updateWorldMatrix(true, false); o.matrixWorld.decompose(p, q, sc);
    const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
    const mats = [...this.selMats.values()].flat() as THREE.Material[];
    const texName = (m: THREE.Material) => { const t = ((m as THREE.ShaderMaterial).uniforms?.base?.value ?? (m as THREE.ShaderMaterial).uniforms?.map?.value ?? (m as THREE.MeshBasicMaterial).map) as THREE.Texture | null; return t ? `texture("${t.name || 'DefaultTexture'}")` : '<Void>'; };
    this.texts[TXT.SELECT].textContent = [`model("${o.name}")`, lv(p), lv(V(e.x * R2D, e.y * R2D, e.z * R2D)), lv(sc),
      mats.map(m => `shader("${m.name || 'DefaultShader'}")`).join(', '), mats.map(texName).join(', ')].join('\n');
    if (o.name.startsWith('NN_')) this.selectNavNodeLines(); else this.deSelectNavNode();
  }
  /** DeSelectModel */
  private deSelectModel(already = false) {
    if (!already) this.restoreSelMats(); else this.selMats.clear();
    this.selHilite = false; this.selModel = null; this.selModelPrev = null;
    const t = this.texts[TXT.SELECT], l = (t.textContent ?? '').split('\n'); l[0] += ' (de-selected)'; t.textContent = l.join('\n');
  }
  /** SelectNavNode: the connection lines (black) and target lines (orange) of the node */
  private selectNavNodeLines() {
    this.deSelectNavNode();
    const nav = this.h.nav()!, idx = parseInt(this.selModel!.name.slice(3, 6));
    if (!idx || !nav.nodes[idx]) { console.log('C_Editor.SelectNavNode() error: ' + this.selModel!.name); return; }
    this.selectNavNode = idx;
    const nd = nav.nodes[idx];
    const lines = (list: number[], models: THREE.Object3D[], what: string) => {
      if (list.length > models.length) console.log(`C_Editor: out of ${what}, need ${list.length}`);
      list.slice(0, models.length).forEach((t, i) => {
        const m = models[i], end = nav.nodes[t].position;
        m.position.copy(nd.position); m.quaternion.copy(qPointAt(nd.position, end)); m.scale.z = nd.position.distanceTo(end); this.h.scene.add(m);
      });
    };
    lines(nd.connect, this.lineConnect, 'plNodeLineConnect'); lines(nd.target, this.lineTarget, 'plNodeLineTarget');
  }
  /** DeSelectNavNode */
  private deSelectNavNode() { for (const m of [...this.lineConnect, ...this.lineTarget]) m.removeFromParent(); this.selectNavNode = 0; }
  /** ShowPath(aPath, aOwner) (C_BotAI with pDebug): green lines along the path, 4 units up; they stay outside the editor */
  showPath(path: number[], owner?: string) {
    if (owner !== undefined) this.pathOwner = owner;
    this.hidePath();
    const nav = this.h.nav(); if (!nav) return;
    let last = path.length - 1;
    if (path.length > this.linePath.length + 1) { console.log(`C_Editor: out of plNodeLinePath, need ${path.length + 1}`); last = this.linePath.length; }
    for (let i = 0; i < last; i++) {
      const m = this.linePath[i], a = nav.nodes[path[i]].position.clone().add(V(0, 4, 0)), b = nav.nodes[path[i + 1]].position.clone().add(V(0, 4, 0));
      m.position.copy(a); m.quaternion.copy(qPointAt(a, b)); m.scale.z = a.distanceTo(b); this.h.scene.add(m);
    }
  }
  /** HidePath */
  hidePath() { for (const m of this.linePath) m.removeFromParent(); }

  // ------------------------------------------------------------------------------------------------ output
  /** print(aText, aEcho, aOption): the last 6 lines in txtEditorSelect; #CAT stays on the line */
  print(text: string, echo = false, cat = false) {
    if (text === '#CLEAR') { this.printBuffer = []; this.printLine = 1; this.texts[TXT.SELECT].textContent = ''; return; }
    this.printBuffer[this.printLine - 1] = text;
    this.texts[TXT.SELECT].textContent = this.printBuffer.join('\n');
    if (echo) console.log(text);
    if (!cat && ++this.printLine > 6) { this.printLine = 6; this.printBuffer.shift(); }
  }

  // ------------------------------------------------------------------------------------------------ ExecMouseUp
  private execMouseUp() {
    const h = this.h, nav = h.nav();
    if (this.insideViewport) {
      if (this.mouseRay) this.selectPos3D = this.mouseRay.position.clone();
      const place = this.selectPos3D.clone().add(V(0, this.placementOffset, 0));
      if (this.commandState === 'SELECT') { this.selLoc = { ...this.downLoc }; this.selectModel(); }
      else if (PLACE[this.commandState]) this.addNode(PLACE[this.commandState]!, place);
      else if (this.commandState === 'PLACEINVENTORYSPOT') this.addNode(`IS_${String(this.itemType).padStart(2, '0')}_${String(this.itemSubType).padStart(2, '0')}`, place);
      return;
    }
    this.panel.mouseUp();
    this.output = '';
    const sel = (n: number) => (this.texts[TXT.SELECT].textContent ?? '').split('\n')[n] ?? '';
    const id = this.rollOverId;
    switch (id) {
      case BTN.POINT: this.output = lv(this.selectPos3D); break;
      case BTN.CAMERA: this.output = this.texts[TXT.CAMERA].textContent ?? ''; break;
      case BTN.MODEL: case BTN.POS: case BTN.ROT: case BTN.SCALE: case BTN.SHADER: case BTN.TEXTURE: this.output = sel(id - BTN.MODEL); break;
      case BTN.CLIP: this.outputMode = 'CLIP'; break;
      case BTN.MSG: this.outputMode = 'Msg'; break;
      case BTN.TEXT: this.outputMode = 'TEXTMEM'; break;
      case BTN.SELECTMODEL: this.commandState = 'SELECT'; break;
      case BTN.MOVEMODEL: this.commandState = 'move'; break; // (#move / #rotate: nothing uses them)
      case BTN.ROTATEMODEL: this.commandState = 'rotate'; break;
      case BTN.PLACESPINUP: case BTN.PLACESPINDN: this.placementOffset += id === BTN.PLACESPINUP ? 1 : -1; this.texts[TXT.PLACEOFFSET].textContent = String(this.placementOffset); break;
      case BTN.REACHSPINUP: case BTN.REACHSPINDN: this.navReach += id === BTN.REACHSPINUP ? 100 : -100; this.texts[TXT.NAVREACH].textContent = String(this.navReach); break;
      case BTN.PATHNODE: this.commandState = 'PLACEPATHNODE'; if (this.selModel) { this.selLoc = { ...this.downLoc }; this.selectModel(); } break;
      case BTN.PLAYERSTART: this.commandState = 'PLACEPLAYERSTART'; break;
      case BTN.JUMPSPOT: this.commandState = 'PLACEJUMPSPOT'; break;
      case BTN.LIFTCENTER: this.commandState = 'PLACELIFTCENTER'; break;
      case BTN.TELEPORTER: this.commandState = 'PLACETELEPORTER'; break;
      case BTN.AMBUSHPOINT: this.commandState = 'PLACEAMBUSHPOINT'; break;
      case BTN.NAVTARGET: this.commandState = 'PLACENAVTARGET'; break;
      case BTN.BLOCKEDPATH: this.commandState = 'PLACEBLOCKEDPATH'; break;
      case BTN.INVENTORYSPOT: this.commandState = 'PLACEINVENTORYSPOT'; break;
      case BTN.ITEMTYPE1: case BTN.ITEMTYPE2: case BTN.ITEMTYPE3:
        this.itemType = id - BTN.ITEMTYPE1 + 1;
        this.panel.setMask(BTN.ITEMSUBTYPE1, id === BTN.ITEMTYPE1 ? [1, 1, 0, 0, 0, 0, 0, 0, 0] : [0, 1, 1, 1, 1, 0, 0, 0, 0]);
        break;
      case BTN.BUILDNAVNODES:
        if (!nav) break;
        nav.calcNavNodes(h.world, this.navReach, i => this.deleteNode(this.nodeModels[i]));
        h.calcCull(true); this.showNodes(false); this.deSelectNavNode();
        this.state = 'CalcNavNodes';
        break;
      case BTN.SAVENAVNODES: this.saveNavNodes(2); break;
      case BTN.SETCONNECT: this.linkOp('setConnect'); break;
      case BTN.SETTARGET: this.linkOp('setTarget'); break;
      case BTN.REMOVECONNECT: this.linkOp('removeConnect'); break;
      case BTN.REMOVETARGET: this.linkOp('removeTarget'); break;
      case BTN.DELETENAVNODE: if (this.selModel) this.deleteNode(this.selModel); break;
      case BTN.TOGGLEBSCUTS: if (this.bsVisible) this.hideBinSpaceCuts(); else this.showBinSpaceCuts(); break;
      case BTN.TOGGLENOCOLLIDE:
        this.noCollideVisible = !this.noCollideVisible;
        for (const o of h.collideNever()) o.visible = this.noCollideVisible;
        break;
      case BTN.EDITORTOCAMERA:
        this.pvPosition = this.saveCamPos.clone(); this.pvRotation = this.saveCamRot.clone();
        break;
      case BTN.EDITORTONEXTPLAYER: {
        const stats = h.playerStats();
        if (++this.playerFocusIdx > stats.length) this.playerFocusIdx = 1;
        const e = stats.length < 1 ? h.localPlayer() : stats[this.playerFocusIdx - 1];
        this.pvPosition = e.position.clone().add(V(0, 12, 108)); this.pvRotation = V(-4, 0, 0);
        let t = '';
        if (e.playerType === 'local') { if (this.mouse.shift) { const v = h.playerView(); this.pvPosition = v.position.clone(); this.pvRotation = v.rotation.clone(); } t = ' (local)'; }
        else t = e.playerType === 'BOT' ? ' (bot)' : ' (network)';
        this.print(`Camera focus: "${e.displayName}"${t}`);
        break;
      }
      case BTN.PLAYERTOEDITOR: h.setPlayer(this.pvPosition.clone().sub(V(0, h.baseEyeHeight, 0)), this.pvRotation.clone()); break;
    }
    if (id >= BTN.ITEMSUBTYPE1 && id <= BTN.ITEMSUBTYPE9) this.itemSubType = id - BTN.ITEMSUBTYPE1 + 1;
    if (this.output !== '') {
      switch (this.outputMode) {
        case 'CLIP': navigator.clipboard?.writeText(this.output).catch(() => {}); break;
        case 'Msg': console.log(this.output); break;
        case 'TEXTMEM': this.outputText += '\n' + this.output; break;
      }
    }
  }

  // ------------------------------------------------------------------------------------------------ bin space cuts
  /** ShowBinSpaceCuts: a plane at every bin border in x and z, over the height of the bin space, in three colours */
  private showBinSpaceCuts() {
    const nav = this.h.nav(); if (!nav) return;
    const b = nav.binInfo, height = Math.abs(b.nw.y - b.se.y), y = (b.nw.y + b.se.y) / 2;
    let si = 0;
    const add = (name: string, pos: THREE.Vector3, rotY: number, w: number) => {
      const m = new THREE.Mesh(PLANE, this.bsMats[si]); si = (si + 1) % this.bsMats.length;
      m.name = name; m.position.copy(pos); m.rotation.set(0, rotY * D2R, 0); m.scale.set(w, height, 1); this.h.scene.add(m); this.bsCuts.push(m);
    };
    for (let x = 1; x <= b.dimX + 1; x++) add('EDT_BSCutX_' + String(x).padStart(2, '0'), V(b.nw.x + (x - 1) * b.x, y, 0), -90, b.totalZ);
    for (let z = 1; z <= b.dimZ + 1; z++) add('EDT_BSCutZ_' + String(z).padStart(2, '0'), V(0, y, b.nw.z + (z - 1) * b.z), 180, b.totalX);
    this.bsVisible = true;
  }
  private hideBinSpaceCuts() {
    if (!this.bsVisible) return;
    if (this.selModel?.name.startsWith('EDT_BSC')) this.deSelectModel();
    for (const m of this.bsCuts) m.removeFromParent();
    this.bsCuts = []; this.bsVisible = false;
  }
  /** the editor's own models, which the game's camera / mouse code leaves alone */
  get consoleHeight() { return CONSOLE_HEIGHT; }
}
