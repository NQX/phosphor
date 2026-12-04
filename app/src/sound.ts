// Port of C_SoundSys (sample table from DEF.Sound) and C_SoundInternal (8 Director sound channels with positional
// volume and pan), on Web Audio. Samples: tools/build_sounds.py -> /sounds/<member>.wav + manifest.json + DEF.Sound.txt.
// Director's sound(n).volume (0..255) is taken as linear gain / 255 and pan (-100..100) as StereoPanner / 100.
import * as THREE from 'three';

type Sample = string | null; // member name; null = "UDF" (empty entry: nothing is played)
type SndData = { kind: 'SNG'; s: Sample } | { kind: 'INC'; s: Sample[]; i: number } | { kind: 'RND'; s: Sample[] }
  | { kind: 'POS'; s: Sample; pos: THREE.Vector3 | null; custom: [number, number] | null }; // map zone ambient
export type PlayerType = 'local' | 'BOT' | 'network' | 'world';
export type SndType = 'Surface' | 'WEAPON' | 'actor' | 'world' | 'ANNOUNCER' | 'map';

/** ReadProfileString over an ini text: [SECTION] key = value; lines starting with ':' are comments */
export function parseIni(text: string) {
  const out: Record<string, Record<string, string>> = {}; let sec: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (!l || l.startsWith(':')) continue;
    const m = l.match(/^\[(.+)\]$/); if (m) { out[m[1]] = sec = {}; continue; }
    const e = l.indexOf('='); if (e > 0) sec[l.slice(0, e).trim()] = l.slice(e + 1).trim();
  }
  return out;
}
const pad = (n: number) => String(n).padStart(2, '0');

/** port test switch ?mute=1: the audio context stays suspended (also over a reload) */
function muteURL(ctx: AudioContext) {
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('mute') === '1') { void ctx.suspend(); ctx.resume = () => Promise.resolve(); }
  return ctx;
}
export class Sound {
  readonly ctx = muteURL(new AudioContext());
  private buffers = new Map<string, AudioBuffer>();
  private manifest: Record<string, { loop: boolean; duration: number; loopStart?: number; loopEnd?: number }> = {};
  plSample: Record<SndType, Record<string, SndData>[]> = { Surface: [], WEAPON: [], actor: [], world: [], ANNOUNCER: [], map: [] };
  // C_SoundInternal
  private total = 8;
  private src: (AudioBufferSourceNode | null)[] = [];
  private gain: GainNode[] = []; private pan: StereoPannerNode[] = [];
  private chanAlloc = { actor: [5, 3, 5], environment: [7, 6, 7] }; // MapChannelAllocation (not spectator)
  private position: (THREE.Vector3 | null)[] = [];
  private distMax: number[] = []; private levelLow: number[] = []; private levelRange: number[] = [];
  private volume: number[] = []; private offsetFlag: number[] = [];
  private distMaxDefault = 1200; private levelLowDefault = 64; private levelRangeDefault = 255 - 64;
  private expansion = 1.1; private posTimer = 0; private posInterval = 0.2;
  private masterMult = 127 / 255; private maxVolume = 255;
  private master: GainNode;
  private camPos = new THREE.Vector3(); private camQuat = new THREE.Quaternion();

  constructor() {
    const master = this.master = this.ctx.createGain(); master.connect(this.ctx.destination);
    for (let i = 0; i <= this.total; i++) {
      const g = this.ctx.createGain(), p = this.ctx.createStereoPanner(); g.connect(p).connect(master);
      this.gain[i] = g; this.pan[i] = p; this.src[i] = null; this.position[i] = null;
      this.distMax[i] = this.levelLow[i] = this.levelRange[i] = 0; this.offsetFlag[i] = 1; this.volume[i] = 0;
    }
    // browsers start the context suspended until a user gesture (port-side only)
    const resume = () => { if (this.ctx.state !== 'running' && !this.paused) this.ctx.resume(); };
    addEventListener('mousedown', resume); addEventListener('keydown', resume);
  }

  async init(progress?: (pct: number) => void) {
    this.manifest = await (await fetch('/sounds/manifest.json')).json();
    const names = Object.keys(this.manifest); let done = 0;
    await Promise.all(names.map(async n => {
      const data = await (await fetch(`/sounds/${n}.wav`)).arrayBuffer();
      this.buffers.set(n, await this.ctx.decodeAudioData(data));
      progress?.(100 * ++done / names.length);
    }));
    this.readDefinition(parseIni(await (await fetch('/sounds/DEF.Sound.txt')).text()));
  }
  /** C_SoundSys.ReadSoundDefinition_Map: positional defaults and one ambient per camera zone */
  readMapDefinition(map: Record<string, Record<string, string>>) {
    const s = map.SOUND, vec = (t: string) => { const m = t.match(/vector\(([^)]*)\)/)!; const [x, y, z] = m[1].split(',').map(Number); return new THREE.Vector3(x, y, z); };
    this.distMaxDefault = Number(s.PositionalDistanceMax); this.levelLowDefault = Number(s.PositionalLevelLow); this.levelRangeDefault = 255 - this.levelLowDefault;
    for (let i = 1; i <= Number(s.ZoneCount); i++) {
      const v = s['ZonePos' + pad(i)] ?? '0', list = v.trim().startsWith('[');
      const nums = list ? v.replace(/vector\([^)]*\)/, '').match(/-?[\d.]+/g)!.map(Number) : [];
      this.plSample.map[i] = { ambient: { kind: 'POS', s: this.sample(s['ZoneAmb' + pad(i)]), pos: list ? vec(v) : null, custom: list ? [nums[0], nums[1]] : null } };
    }
  }

  /** GetSample: empty -> UDF, missing member -> Silence */
  private sample(name: string | undefined): Sample {
    if (!name) return null;
    if (!this.manifest[name]) { console.log(`C_SoundSys.GetSample(${name}), member does not exist`); return 'Silence'; }
    return name;
  }
  private readDefinition(d: Record<string, Record<string, string>>) {
    const g = d.SOUND_GENERAL, num = (s: string | undefined) => Number(s ?? 0);
    const list = (sec: Record<string, string>, key: string) =>
      Array.from({ length: num(sec[key + 'Count']) }, (_, j) => this.sample(sec[key + pad(j + 1)]));
    for (let i = 1; i <= num(g.SurfaceCount); i++) {
      const s = d['SURFACE_' + pad(i)];
      this.plSample.Surface[i] = { Step: { kind: 'INC', s: list(s, 'Step'), i: 0 }, Land: { kind: 'RND', s: list(s, 'Land') }, COLLAPSE: { kind: 'RND', s: list(s, 'Collapse') } };
    }
    for (let i = 1; i <= num(g.WeaponCount); i++) {
      const s = d['WEAPON_' + pad(i)], w: Record<string, SndData> = {};
      for (const [k, key] of [['fire', 'Fire'], ['ENDFIRE', 'EndFire'], ['OutAmmo', 'OutAmmo'], ['SELECT', 'Select'], ['SCOPEIN', 'ScopeIn'],
        ['SCOPEOUT', 'ScopeOut'], ['SCOPEHOLD', 'ScopeHold'], ['MFLIGHT', 'MFlight'], ['MIMPACT', 'MImpact']]) w[k] = { kind: 'SNG', s: this.sample(s[key]) };
      this.plSample.WEAPON[i] = w;
    }
    for (let i = 1; i <= num(g.ActorCount); i++) {
      const s = d['ACTOR_' + pad(i)];
      this.plSample.actor[i] = { Spawn: { kind: 'SNG', s: this.sample(s.Spawn) }, jump: { kind: 'RND', s: list(s, 'Jump') }, GRUNT: { kind: 'RND', s: list(s, 'Grunt') },
        DEATH: { kind: 'RND', s: list(s, 'Death') }, TAUNT: { kind: 'INC', s: list(s, 'Taunt'), i: 0 } };
    }
    for (let i = 1; i <= num(g.WorldCount); i++) {
      const s = d['WORLD_' + pad(i)], w: Record<string, SndData> = {};
      for (const [k, key] of [['ambient', 'Ambient'], ['music', 'Music'], ['jumppad', 'JumpPad'], ['LIFTSTART', 'LiftStart'], ['LIFTLOOP', 'LiftLoop'], ['LIFTEND', 'LiftEnd']])
        w[k] = { kind: 'SNG', s: this.sample(s[key]) };
      this.plSample.world[i] = w;
    }
    for (let i = 1; i <= num(g.AnnouncerCount); i++) {
      const s = d['ANNOUNCER_' + pad(i)];
      this.plSample.ANNOUNCER[i] = { HEADSHOT: { kind: 'SNG', s: this.sample(s.Headshot) }, StartMatch: { kind: 'SNG', s: this.sample(s.StartMatch) }, EndMatch: { kind: 'SNG', s: this.sample(s.EndMatch) } };
    }
  }
  queryMissileSampleExist(type: number, snd: string) { const d = this.plSample.WEAPON[type][snd]; return d.kind === 'SNG' && d.s !== null; }
  sampleDuration(type: SndType, idx: number, snd: string) {
    const d = this.plSample[type][idx][snd], s = d.kind === 'SNG' || d.kind === 'POS' ? d.s : d.s[0];
    return s ? this.manifest[s].duration : this.manifest.Silence.duration;
  }

  getChannel(t: 'actor' | 'environment') {
    const a = this.chanAlloc[t];
    if (++a[0] > a[2]) a[0] = a[1];
    return a[0];
  }
  private setVolume(ch: number, v: number) { this.volume[ch] = v; this.gain[ch].gain.value = v * this.masterMult / 255; }

  /** C_SoundInternal.play; returns the channel or 0 */
  play(player: PlayerType, type: SndType, idx: number, snd: string, position: THREE.Vector3 | null, channel?: number) {
    let ch = 0;
    if (player === 'local') ch = type === 'WEAPON' ? (snd === 'MFLIGHT' || snd === 'MIMPACT' ? this.getChannel('environment') : 2) : 1;
    else if (player === 'world') ch = type === 'map' || (type === 'world' && (snd === 'ambient' || snd === 'music')) ? 8 : this.getChannel('environment');
    else ch = type === 'WEAPON' && (snd === 'MFLIGHT' || snd === 'MIMPACT') ? this.getChannel('environment') : this.getChannel('actor');
    if (channel !== undefined) ch = channel;
    if (!ch || (this.backgroundTrack && ch === 8)) return 0; // (channel 8 belongs to the MP3 player)
    const d = this.plSample[type]?.[idx]?.[snd]; if (!d) return 0;
    let s: Sample, custom: [number, number] | null = null;
    if (d.kind === 'SNG') s = d.s;
    else if (d.kind === 'POS') { s = d.s; position = d.pos; custom = d.custom; }
    else if (d.kind === 'INC') { if (++d.i > d.s.length) d.i = 1; s = d.s[d.i - 1]; }
    else s = d.s[Math.floor(Math.random() * d.s.length)];
    if (s === null) return 0;
    this.position[ch] = position?.clone() ?? null;
    this.setVolume(ch, this.maxVolume);
    this.start(ch, s);
    if (custom) { this.distMax[ch] = custom[0]; this.levelLow[ch] = custom[1]; this.levelRange[ch] = 255 - custom[1]; }
    else { this.distMax[ch] = this.distMaxDefault; this.levelLow[ch] = this.levelLowDefault; this.levelRange[ch] = this.levelRangeDefault; }
    if (this.positionalEffects) { this.posTimer = 0; this.pan[ch].pan.value = 0; this.positionPan(); }
    return ch;
  }
  /** C_SoundInternal.PlaySample: a member on the next environment channel, positional with the map defaults */
  playSample(name: Sample, position: THREE.Vector3) {
    if (name === null) return 0;
    const ch = this.getChannel('environment');
    this.position[ch] = position.clone();
    this.setVolume(ch, this.maxVolume);
    this.start(ch, name);
    this.distMax[ch] = this.distMaxDefault; this.levelLow[ch] = this.levelLowDefault; this.levelRange[ch] = this.levelRangeDefault;
    if (this.positionalEffects) { this.posTimer = 0; this.pan[ch].pan.value = 0; this.positionPan(); }
    return ch;
  }
  /** sound(ch).play(member): replaces whatever the channel was playing */
  private start(ch: number, name: string) {
    this.src[ch]?.stop(); this.src[ch] = null;
    const buf = this.buffers.get(name); if (!buf) return;
    const src = this.ctx.createBufferSource(); src.buffer = buf;
    const m = this.manifest[name];
    if (m.loop) { src.loop = true; src.loopStart = m.loopStart ?? 0; src.loopEnd = m.loopEnd ?? buf.duration; }
    src.playbackRate.value = this.rate; // pRateShift: 12 * log2(gTimeDilation) semitones
    src.connect(this.gain[ch]); src.start(); (src as any).name = name;
    src.onended = () => { if (this.src[ch] === src) this.src[ch] = null; };
    this.src[ch] = src;
  }
  /** C_SoundInternal.SetVolume(0, aVolume): the master volume 0..255 */
  /** pbPositionalEffects (SetEffect #POSITIONAL, Audio PositionalEffects): off = every sample at full volume, the pan stays as it was */
  positionalEffects = true;
  /** gTimeDilation as the playback rate of new samples */
  rate = 1;
  /** pbBackgroundTrack (EnableBackgroundTrack): the MP3 player owns channel 8; the game sounds use 1..7 */
  backgroundTrack = false;
  enableBackgroundTrack(on: boolean) { this.backgroundTrack = on; this.total = on ? 7 : 8; if (on) this.stop(8); }
  /** pMasterVolume (0..255; the speaker icon shows it) */
  masterVolume = 127;
  /** pbMuteUnMuteUponUnPause: set by a click on the speaker icon */
  muteUnMuteUponUnPause = false;
  setMasterVolume(v: number) {
    this.masterVolume = v; this.masterMult = v / this.maxVolume;
    if (!this.muteState) for (let i = 1; i <= this.total; i++) this.gain[i].gain.value = this.volume[i] * this.masterMult / 255;
  }
  muteState = false;
  /** Mute: stops every channel; UnMute restarts the looping samples (port: the master gain is 0 while muted) */
  mute(on: boolean) {
    if (on === this.muteState) return;
    this.muteState = on; this.master.gain.value = on ? 0 : 1;
    for (let i = 1; i <= this.total; i++) {
      const src = this.src[i]; if (!src) continue;
      if (on) { (this.loopSample[i] = src.loop ? (src as any).name : null); src.stop(); this.src[i] = null; }
    }
    if (!on) for (let i = 1; i <= this.total; i++) { const n = this.loopSample[i]; if (n) this.start(i, n); this.loopSample[i] = null; }
  }
  private loopSample: (string | null)[] = [];
  /** silence: stop all channels */
  silence() { for (let i = 1; i <= this.total; i++) this.stop(i); }
  /** pause / UnPause (F_Main #pause / #Run) */
  paused = false;
  pause(on: boolean) {
    this.paused = on; if (on) { this.ctx.suspend(); return; }
    this.ctx.resume();
    if (this.muteUnMuteUponUnPause) { this.mute(true); this.mute(false); this.muteUnMuteUponUnPause = false; }
  }
  /** debug: what each channel is playing */
  playing() { return this.src.map((x, i) => x ? `${i}:${(x as any).name}` : '').filter(Boolean).join('  '); }
  stop(ch: number) { this.src[ch]?.stop(); this.src[ch] = null; }
  updatePosition(ch: number, p: THREE.Vector3) { this.position[ch] = p.clone(); }

  /** C_SoundInternal.Step: positional update every 0.2 s, from the camera */
  step(dt: number, camPos: THREE.Vector3, camQuat: THREE.Quaternion) {
    this.camPos.copy(camPos); this.camQuat.copy(camQuat);
    if (this.positionalEffects && (this.posTimer += dt) > this.posInterval) { this.posTimer = 0; this.positionPan(); }
  }
  private positionPan() {
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camQuat), xAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camQuat);
    fwd.y = 0;
    for (let i = 1; i <= this.total; i++) {
      const p = this.position[i]; if (!p) continue;
      const dist = Math.min(this.distMax[i], p.distanceTo(this.camPos));
      this.offsetFlag[i] = 1 - this.offsetFlag[i];
      const vol = Math.round(this.levelLow[i] + this.levelRange[i] * (this.distMax[i] - dist) / this.distMax[i]);
      this.volume[i] = vol;
      this.gain[i].gain.value = (vol * this.masterMult + this.offsetFlag[i]) / 255;
      const src = p.clone().sub(this.camPos); src.y = 0;
      let ang = fwd.lengthSq() && src.lengthSq() ? THREE.MathUtils.radToDeg(fwd.angleTo(src)) : 0;
      if (ang > 90) ang = 180 - ang;
      if (xAxis.dot(src) < 0) ang = -ang;
      this.pan[i].pan.value = Math.max(-1, Math.min(1, this.expansion * ang * 1.1111 / 100));
    }
  }
}

/** C_NavNet bin space + zone graph (ZON.*), and C_Camera's zone switch: returns the new zone when the camera enters one */
export class CameraZones {
  private nw: THREE.Vector3; private se: THREE.Vector3; private dim: [number, number, number]; private bin: [number, number, number];
  private graph: number[][][] = []; private cur = 0;
  constructor(map: Record<string, Record<string, string>>, zon: string) {
    const n = map.NAV, vec = (t: string) => new THREE.Vector3(...t.match(/vector\(([^)]*)\)/)![1].split(',').map(Number) as [number, number, number]);
    this.nw = vec(n.BinSpacePosNW); this.se = vec(n.BinSpacePosSE);
    this.dim = [Number(n.BinSpaceResX), Number(n.BinSpaceResY), Number(n.BinSpaceResZ)];
    const tot = [Math.abs(this.se.x - this.nw.x), Math.abs(this.se.y - this.nw.y), Math.abs(this.se.z - this.nw.z)];
    this.bin = [Math.round(tot[0] / this.dim[0]), Math.round(tot[1] / this.dim[1]), Math.round(tot[2] / this.dim[2])];
    // ReadZoneDef: per y layer dimZ lines of dimX words, then a blank line
    const lines = zon.split('\n'); let l = 0;
    for (let y = 0; y < this.dim[1]; y++) {
      this.graph[y] = [];
      for (let z = 0; z < this.dim[2]; z++) this.graph[y][z] = (lines[l++] ?? '').trim().split(/\s+/).map(Number);
      l++;
    }
  }
  /** SetBinSpaceXYZ (Lingo integer() rounds) */
  zoneAt(p: THREE.Vector3) {
    const c = (v: number, d: number) => Math.min(d, Math.max(1, Math.round(v - 0.5) + 1)) - 1;
    const x = c((p.x - this.nw.x) / this.bin[0], this.dim[0]), y = c((p.y - this.se.y) / this.bin[1], this.dim[1]), z = c((p.z - this.nw.z) / this.bin[2], this.dim[2]);
    return this.graph[y]?.[z]?.[x] ?? 0;
  }
  step(camPos: THREE.Vector3) {
    const prev = this.cur; this.cur = this.zoneAt(camPos);
    return this.cur !== prev && this.cur > 0 ? this.cur : 0; // CameraZoneSwitch plays only for zones > 0
  }
}
