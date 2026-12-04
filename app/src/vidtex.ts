// Port of the video textures of C_World (InitVidTex, ConfigureVidTex, ChangeVideoChannel, ActivateExec, Step_VidTex)
// with C_Texture3D (#SW3D: a second camera's view, 228 x 128, blitted into a texture 10 times a second) and
// C_TextureVideo (#quickTime: a video file, 128 x 128, copied 10 times a second). A map turns them on with [ENGINE]
// VidTex = 1 (camera) or 2 (video) and names the monitor models VidTexMod01..; dm_acheron_bluffs has VidTex = 0, so in
// the game nothing of this runs (as in the original). The monitors show the shader "displayBlack" while off, the
// video texture with emissive 255 while on and "videostatic" for a channel without an entity.
// The original renders the track camera into an extra 3D sprite right of the viewport (cEngine.SizeStage #VIDTEXSTART)
// and copies the stage image; here it renders into a WebGLRenderTarget, which needs no extra stage area.
import * as THREE from 'three';

export interface VidTexEntity { type: 'PLAYER' | 'BOT' | 'NETPLAYER'; node?: THREE.Object3D }

/** C_Texture3D (#SW3D) */
class Texture3D {
  readonly pType = 'SW3D' as const; readonly pW = 228; readonly pH = 128;
  private target = new THREE.WebGLRenderTarget(this.pW, this.pH, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  readonly pTex = this.target.texture;
  private pEnabled = false; private pTimer = 0; private pUpdateInterval = 1 / 10; private pBlit = false;
  private pmode: 'MODE_PLAYERVIEW' | 'MODE_BOTVIEW' | 'MODE_NETPLAYERVIEW' = 'MODE_PLAYERVIEW';
  private trackCam = new THREE.PerspectiveCamera(60, this.pW / this.pH, 1, 100000);
  private trackNode: THREE.Object3D | null = null; private trackOffset = new THREE.Vector3();
  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private mainCam: () => THREE.PerspectiveCamera) {}
  /** SetFrameRate (0 -> 10, at most 120, at least 0.01) */
  setFrameRate(r: number) { if (r === 0) r = 10; r = Math.min(120, Math.max(0.01, r)); this.pUpdateInterval = 1 / r; }
  cmd(c: string, a1?: THREE.Object3D, a2?: THREE.Vector3) {
    switch (c) {
      case 'ENABLE': this.pEnabled = true; break;
      case 'play': this.pEnabled = true; this.pTimer = 0; this.pBlit = false; break;
      case 'stop': this.pEnabled = false; this.pBlit = false; break;
      case 'MODE_PLAYERVIEW': this.pmode = 'MODE_PLAYERVIEW'; break;
      case 'MODE_BOTVIEW': case 'MODE_NETPLAYERVIEW': this.pmode = c; this.trackNode = a1 ?? null; this.trackOffset.copy(a2 ?? new THREE.Vector3()); break;
      // #pause / #resume / #SetVolume / #GETVOLUME: nothing
    }
  }
  step(dt: number) {
    if (!this.pEnabled) return;
    if ((this.pTimer += dt) > this.pUpdateInterval) { this.pTimer = 0; this.pBlit = true; }
    if (!this.pBlit) return;
    // pBlitState 1 and 2 in one go: the track camera's view (dual camera: sky, then world over it) into the texture
    const cam = this.mainCam(), tc = this.trackCam;
    tc.fov = cam.fov; tc.near = cam.near; tc.far = cam.far; tc.updateProjectionMatrix();
    if (this.pmode === 'MODE_PLAYERVIEW') { tc.position.copy(cam.position); tc.quaternion.copy(cam.quaternion); }
    else if (this.trackNode) {
      this.trackNode.updateWorldMatrix(true, false);
      this.trackNode.matrixWorld.decompose(tc.position, tc.quaternion, new THREE.Vector3());
      tc.translateX(this.trackOffset.x); tc.translateY(this.trackOffset.y); tc.translateZ(this.trackOffset.z);
    }
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.target); this.renderer.render(this.scene, tc); this.renderer.setRenderTarget(prev);
    this.pBlit = false;
  }
}

/** C_TextureVideo (#quickTime) */
class TextureVideo {
  readonly pType = 'quickTime' as const; readonly pW = 128; readonly pH = 128;
  private video = document.createElement('video');
  readonly pTex = new THREE.VideoTexture(this.video);
  private pEnabled = false; private pTimer = 0; private readonly pUpdateInterval = 1 / 10;
  constructor() {
    Object.assign(this.video, { loop: true, muted: false, playsInline: true, crossOrigin: 'anonymous' });
    this.pTex.minFilter = this.pTex.magFilter = THREE.NearestFilter; // nearFiltering 1
    this.pTex.generateMipmaps = false;
  }
  cmd(c: string, a1?: string | number) {
    switch (c) {
      case 'SETURL': this.video.src = String(a1 ?? ''); break;
      case 'ENABLE': this.pEnabled = true; break;
      case 'play': this.pEnabled = true; if (this.video.src) this.video.play().catch(() => {}); break;
      case 'resume': if (this.pEnabled && this.video.src) this.video.play().catch(() => {}); break;
      case 'pause': if (this.pEnabled) this.video.pause(); break;
      case 'stop': this.pEnabled = false; this.video.pause(); this.video.removeAttribute('src'); this.video.load(); break;
      case 'SetVolume': this.video.volume = Math.max(0, Math.min(1, Number(a1) / 255)); break;
      case 'GETVOLUME': return Math.round(this.video.volume * 255);
    }
  }
  /** the texture follows the video only 10 times a second (copyPixels of the stage) */
  step(dt: number) {
    if (!this.pEnabled) return;
    if ((this.pTimer += dt) > this.pUpdateInterval) { this.pTimer = 0; this.pTex.needsUpdate = true; }
  }
}

/** the C_World part */
export class WorldVidTex {
  pUseVidTex = 0; pVidTex: Texture3D | TextureVideo | null = null;
  private models: THREE.Mesh[] = []; private shaderBlack = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  private onMat: THREE.MeshBasicMaterial | null = null; private staticMat: THREE.Material | null = null;
  pVideoSwitchState = 0; pVideoMonitorChannel = 0;
  constructor(private session: () => VidTexEntity[]) {}
  /** InitVidTex: [ENGINE] VidTex, VidTexModCount, VidTexMod01.. */
  init(engine: Record<string, string>, scene: THREE.Scene, renderer: THREE.WebGLRenderer, mainCam: () => THREE.PerspectiveCamera) {
    this.pUseVidTex = parseInt(engine.VidTex ?? '0') || 0;
    if (this.pUseVidTex === 0) return;
    const n = parseInt(engine.VidTexModCount ?? '0') || 0;
    for (let i = 1; i <= n; i++) {
      const o = scene.getObjectByName((engine['VidTexMod' + String(i).padStart(2, '0')] ?? '').trim());
      o?.traverse(m => { if ((m as THREE.Mesh).isMesh) { this.models.push(m as THREE.Mesh); this.shaderBlack.set(m as THREE.Mesh, (m as THREE.Mesh).material); } });
    }
    scene.traverse(o => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (!this.staticMat && m && !Array.isArray(m) && m.name === 'videostatic') this.staticMat = m; });
    this.pVidTex = this.pUseVidTex === 1 ? new Texture3D(renderer, scene, mainCam) : this.pUseVidTex === 2 ? new TextureVideo() : null;
    if (this.pVidTex) this.onMat = new THREE.MeshBasicMaterial({ map: this.pVidTex.pTex }); // emissive rgb(255, 255, 255)
  }
  /** ConfigureVidTex (F_Main #Run init) */
  configure() { if (this.pUseVidTex && this.pVideoSwitchState) this.pVidTex?.cmd('play'); }
  /** ActivateExec: the monitor and channel switches of a map ("N_Monitor_Switch", "S_Monitor_Switch", "N_Channel_Switch") */
  activateExec(objName: string, c: 'on' | 'off') {
    if (objName === 'N_Monitor_Switch' || objName === 'S_Monitor_Switch') {
      this.pVideoSwitchState = c === 'on' ? 1 : 0;
      if (this.pUseVidTex && this.pVidTex?.pType === 'SW3D') this.changeVideoChannel('update');
    } else if (objName === 'N_Channel_Switch') this.changeVideoChannel('next');
  }
  /** ChangeVideoChannel(#next / #update / n): 0 is off, 1.. the entities of cNetwork.plSession_Info */
  changeVideoChannel(ch: 'next' | 'update' | number) {
    if (!this.pUseVidTex || !this.pVidTex) return;
    if (ch === 'next') { if (++this.pVideoMonitorChannel > 7) this.pVideoMonitorChannel = 0; }
    else if (ch !== 'update') this.pVideoMonitorChannel = ch;
    const vt = this.pVidTex;
    if (!this.pVideoSwitchState || this.pVideoMonitorChannel === 0) {
      vt.cmd('stop');
      for (const m of this.models) m.material = this.shaderBlack.get(m)!;
      return;
    }
    let bStatic = false;
    const s = this.session();
    if (this.pVideoMonitorChannel <= s.length) {
      const e = s[this.pVideoMonitorChannel - 1];
      if (vt instanceof Texture3D) {
        if (e.type === 'PLAYER') vt.cmd('MODE_PLAYERVIEW');
        else vt.cmd(e.type === 'BOT' ? 'MODE_BOTVIEW' : 'MODE_NETPLAYERVIEW', e.node, new THREE.Vector3(0, 31, 108));
      }
      vt.cmd('play');
    } else { vt.cmd('stop'); bStatic = true; }
    for (const m of this.models) m.material = bStatic ? (this.staticMat ?? this.shaderBlack.get(m)!) : this.onMat!;
  }
  /** Step_VidTex */
  step(dt: number) { if (this.pUseVidTex) this.pVidTex?.step(dt); }
  /** F_Main SwitchState: pVidTex #pause / #resume */
  pause(on: boolean) { if (this.pUseVidTex) this.pVidTex?.cmd(on ? 'pause' : 'resume'); }
}
