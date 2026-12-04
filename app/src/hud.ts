// Port of the game HUD of C_Overlay (armor/health panel, weapon/ammo panel) and C_MsgBox.
// Overlays are drawn at their pixel size in a 640 x 480 viewport, scaled with the window height (like the crosshair).
// Font 2 (C_OverlaySys.DefineFonts): #BITMAPCOMP "weaponpanel_002_numerals_14pt", chars "/0123456789" cut at the red
// marker dots of row 0 into 8 x 16 images, advance 8; any other char maps to the blank texture.
import { canvasOf } from './weapons';
import { MP3Player } from './mp3player';

const H = 480;
const pad3 = (n: number) => String(n).padStart(3, ' '); // StringPadSpace(n, 3)

/** CreateGroupDynamicText: one 8 x 16 cell per char */
class DynText {
  readonly el = document.createElement('div'); private cells: HTMLCanvasElement[] = [];
  constructor(private font: Map<string, HTMLCanvasElement>, len: number) {
    this.el.style.cssText = 'position:absolute;display:flex';
    for (let i = 0; i < len; i++) { const c = document.createElement('canvas'); c.width = 8; c.height = 16; this.cells.push(c); this.el.append(c); }
  }
  /** SetDynamicText: only as many chars as the group was created with */
  set(text: string) {
    this.cells.forEach((c, i) => {
      const g = c.getContext('2d')!; g.clearRect(0, 0, 8, 16);
      const src = this.font.get(text[i]); if (src) g.drawImage(src, 0, 0);
    });
  }
}

const img = async (name: string) => { const i = document.createElement('img'); i.src = (await canvasOf(name)).toDataURL(); i.style.position = 'absolute'; return i; };

/** C_MsgBox: 4 lines of txtArialBold12_512 (360 x 16 visible) on msgboxpanel_003; fade in 0.5 s, on 10 s, fade out 1.5 s.
 * Talk (BEGINTYPE / ENDTYPE): the last line is the input line with a blinking "_", chat_icon_04 at the right edge. */
class MsgBox {
  readonly el = document.createElement('div'); readonly icon = document.createElement('img');
  private lines: HTMLDivElement[] = [];
  /** plLineText (GetText) and what each line's texture shows */
  private text: string[] = ['', '', '', '']; private shown: string[] = ['', '', '', ''];
  state: 'off' | 'fadeIn' | 'on' | 'fadeOut' | 'type' = 'off'; private timer = 0; private blend = 0; private cur = 1;
  private lineCnt = 4; private readonly lineCntTotal = 4;
  private input = ''; private cursorTimer = 0; private cursorToggle = true; private cursorChar = '';
  async init() {
    const panel = await img('msgboxpanel_003'); panel.style.left = '0px'; panel.style.top = '0px';
    this.el.style.cssText = 'position:absolute;left:5px;top:5px;opacity:0;display:none';
    this.el.append(panel);
    for (let i = 0; i < 4; i++) {
      const l = document.createElement('div');
      l.style.cssText = `position:absolute;left:12px;top:${6 + i * 14}px;width:360px;height:16px;overflow:hidden;white-space:pre;` +
        'font:bold 12px Arial,Helvetica,sans-serif;line-height:16px;color:#fff';
      this.lines.push(l); this.el.append(l);
    }
    this.icon.src = (await canvasOf('chat_icon_04')).toDataURL(); this.icon.style.cssText = 'position:absolute;display:none';
  }
  /** GetText: the four lines */
  getText() { return this.text.join('\n'); }
  private draw(i: number, s: string) { this.shown[i] = s; this.lines[i].textContent = s; }
  /** cmd(#reset) + cmd(#clear) */
  clear() { this.reset(); this.text = ['', '', '', '']; this.cur = 1; for (let i = 0; i < 4; i++) this.draw(i, ''); }
  print(s: string, opt?: 'NOFADEIN') {
    if (this.cur <= this.lineCnt) { this.text[this.cur - 1] = s; this.draw(this.cur - 1, s); }
    else { // the line textures rotate up (only the first pLineCnt: while typing the input line stays)
      for (let i = 0; i < this.lineCnt - 1; i++) { this.text[i] = this.text[i + 1]; this.draw(i, this.shown[i + 1]); }
      this.text[this.lineCnt - 1] = s; this.draw(this.lineCnt - 1, s);
    }
    this.cur = Math.min(this.cur + 1, this.lineCnt + 1);
    if (this.state === 'off' || this.state === 'fadeOut') { this.blend = 0; this.state = 'fadeIn'; }
    if (opt === 'NOFADEIN') this.blend = 100; // (the state stays #fadeIn, so the next step fades in from 0 anyway)
    this.el.style.display = ''; this.timer = 0; this.apply();
  }
  /** cmd(#BEGINTYPE) */
  beginType() {
    this.input = ''; this.cursorTimer = 0; this.cursorToggle = true; this.cursorChar = '_';
    if (this.cur > this.lineCnt) this.print(this.cursorChar); else this.updateTypeLine();
    this.lineCnt = this.lineCntTotal - 1;
    this.blend = 100; this.el.style.display = ''; this.apply(); this.icon.style.display = '';
    this.net?.('TALKSTART');
    this.state = 'type';
  }
  /** cNetwork.cmd(#TALKSTART / #BROADCAST_TALK / #TALKSTOP, ..) (nothing goes out in single player) */
  net?: (cmd: 'TALKSTART' | 'BROADCAST_TALK' | 'TALKSTOP', a1?: string) => void;
  /** cmd(#ENDTYPE): prints "<name>: <input>", the input goes to everybody else (#BROADCAST_TALK) */
  endType(name: string) {
    const chat = name + ': ' + this.input;
    this.net?.('BROADCAST_TALK', this.input);
    this.input = ''; this.cursorChar = ''; this.timer = 0; this.state = 'on'; this.lineCnt = this.lineCntTotal;
    if (this.cur < this.lineCnt) this.updateTypeLine(); else this.cur = this.lineCnt;
    this.print(chat); this.icon.style.display = 'none';
    this.net?.('TALKSTOP');
  }
  private updateTypeLine() { this.draw(this.lineCntTotal - 1, this.input + this.cursorChar); }
  /** TypeInChar(the key): BACKSPACE deletes, chars 32..125 are added */
  typeInChar(ch: string) {
    if (ch === '\b') { this.input = this.input.slice(0, -1); this.updateTypeLine(); return; }
    const n = ch.charCodeAt(0);
    if (ch.length === 1 && n >= 32 && n <= 125) { this.input += ch; this.updateTypeLine(); }
  }
  private reset() { this.el.style.display = 'none'; this.blend = 0; this.timer = 0; this.state = 'off'; this.apply(); }
  private apply() { this.el.style.opacity = String(this.blend / 100); }
  step(dt: number) {
    switch (this.state) {
      case 'fadeIn': this.timer += dt; if (this.timer > 0.5) { this.timer = 0; this.blend = 100; this.state = 'on'; } else this.blend = 100 * this.timer / 0.5; this.apply(); break;
      case 'on': this.timer += dt; if (this.timer > 10) { this.timer = 0; this.state = 'fadeOut'; } break;
      case 'fadeOut': this.timer += dt; if (this.timer > 1.5) this.reset(); else { this.blend = 100 - 100 * this.timer / 1.5; this.apply(); } break;
      case 'type':
        this.cursorTimer += dt;
        if (this.cursorTimer > 0.5) { this.cursorTimer = 0; this.cursorToggle = !this.cursorToggle; this.cursorChar = this.cursorToggle ? '_' : ''; this.updateTypeLine(); }
        break;
    }
  }
}

/** C_Overlay pgSpeaker: speaker_icon_level0..3, speaker_mute and speaker_icon_hi (rollover) at getPosition(#CENTERRIGHT, 32, 32, 0, -3, 5, 5);
 * the hot spot HSR.Speaker */
export interface SpeakerSound { masterVolume: number; muteState: boolean; setMasterVolume(v: number): void; mute(on: boolean): void; muteUnMuteUponUnPause: boolean }
class Speaker {
  readonly el = document.createElement('div'); private level = document.createElement('img'); private muteImg = document.createElement('img'); private hi = document.createElement('img');
  private tex: string[] = []; private idx = 4; private hs = { x0: 0, y0: 0, x1: 32, y1: 32 };
  async init(hsr: string) {
    this.el.style.cssText = 'position:absolute;width:32px;height:32px';
    for (let i = 0; i < 4; i++) this.tex[i + 1] = (await canvasOf('speaker_icon_level' + i)).toDataURL();
    this.muteImg.src = (await canvasOf('speaker_mute')).toDataURL(); this.hi.src = (await canvasOf('speaker_icon_hi')).toDataURL();
    for (const i of [this.level, this.muteImg, this.hi]) { i.style.cssText = 'position:absolute;left:0;top:0'; this.el.append(i); }
    this.level.src = this.tex[4]; this.muteImg.style.display = 'none'; this.hi.style.display = 'none';
    const m = hsr.match(/rect\(\s*(-?\d+),\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)\)/);
    if (m) this.hs = { x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4] };
  }
  /** SpeakerIcon(#update) */
  update(snd: SpeakerSound) {
    const v = snd.masterVolume;
    this.idx = v < 64 ? 1 : v < 128 ? 2 : v < 192 ? 3 : 4;
    this.level.src = this.tex[this.idx];
    this.muteImg.style.display = snd.muteState ? '' : 'none'; this.hi.style.display = 'none';
  }
  /** SpeakerIcon(#click): the next volume step, after the loudest: muted at the lowest */
  click(snd: SpeakerSound) {
    const lVol = [0, 64, 128, 192, 256];
    if (++this.idx > 4) this.idx = 0;
    if (this.idx !== 0) {
      snd.setMasterVolume(lVol[this.idx] - 1); snd.muteUnMuteUponUnPause = true;
      this.level.src = this.tex[this.idx]; this.muteImg.style.display = 'none';
      if (this.idx === 1) this.mute(snd, false);
    } else {
      snd.setMasterVolume(lVol[1] - 1); snd.muteUnMuteUponUnPause = false;
      this.level.src = this.tex[1]; this.mute(snd, true);
    }
  }
  /** SpeakerIcon(#Mute, a1): #toggle only with the control key (runMode "Plugin" / "Projector") */
  mute(snd: SpeakerSound, a: boolean | 'toggle', ctrl = false) {
    if (a === 'toggle') { if (!ctrl) return; a = !snd.muteState; }
    snd.mute(a); this.muteImg.style.display = a ? '' : 'none';
  }
  /** pSpeakerHS.Step(mouseLoc) with the rollover layer; x, y in 640 x 480 overlay units relative to the icon */
  hover(x: number, y: number) {
    const on = x >= this.hs.x0 && x < this.hs.x1 && y >= this.hs.y0 && y < this.hs.y1;
    this.hi.style.display = on ? '' : 'none';
    return on;
  }
}

type FadeState = 'off' | 'fadeIn' | 'on' | 'fadeOut';
/** copyPixels of a text member image into the overlay texture: a clipped text box (font members txtArialBold<size>_<width>[_CENTER]) */
function blit(parent: HTMLElement, text: string, x: number, y: number, w: number, h: number, size: number, center: boolean) {
  const d = document.createElement('div');
  d.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;overflow:hidden;white-space:pre;color:#fff;` +
    `font:bold ${size}px/${h}px Arial,Helvetica,sans-serif;text-align:${center ? 'center' : 'left'}`;
  d.textContent = text; parent.append(d);
}
/** the fade cycle shared by C_ScoreBoard and C_MsgStatus: fade in 0.5 s, on for pShowInterval, fade out 0.75 s */
class FadePanel {
  readonly el = document.createElement('div'); protected text = document.createElement('div');
  state: FadeState = 'off'; protected timer = 0; protected blend = 0; protected showInterval = 10; private paused = false;
  constructor(protected w: number, protected h: number) {
    this.el.style.cssText = `position:absolute;width:${w}px;height:${h}px;display:none`;
    this.text.style.cssText = 'position:absolute;inset:0';
  }
  async init(panel: string) { const i = await img(panel); i.style.left = i.style.top = '0px'; this.el.append(i, this.text); }
  protected apply() { this.el.style.opacity = String((this.paused ? 30 : this.blend) / 100); }
  reset() { this.el.style.display = 'none'; this.blend = 0; this.timer = 0; this.state = 'off'; this.apply(); }
  /** #pause / #UnPause: blend 30 while the game is paused */
  pause(on: boolean) { this.paused = on && this.state !== 'off'; this.apply(); }
  remove() { this.timer = 0; this.state = 'fadeOut'; }
  protected showUp(interval?: number) {
    this.showInterval = interval ?? 10;
    if (this.state === 'off' || this.state === 'fadeOut') { this.blend = 0; this.state = 'fadeIn'; }
    this.el.style.display = ''; this.timer = 0; this.apply();
  }
  step(dt: number) {
    switch (this.state) {
      case 'fadeIn': this.timer += dt; if (this.timer > 0.5) { this.timer = 0; this.blend = 100; this.state = 'on'; } else this.blend = 100 * this.timer / 0.5; this.apply(); break;
      case 'on': this.timer += dt; if (this.timer > this.showInterval) this.remove(); break;
      case 'fadeOut': this.timer += dt; if (this.timer > 0.75) this.reset(); else { this.blend = 100 - 100 * this.timer / 0.75; this.apply(); } break;
    }
  }
}
export interface PlayerStat { name: string; frags: number; deaths: number; wins: number }
/** what C_ScoreBoard reads from cGame, cMap and cServer */
/** C_ScoreBoard #PRINTGREETING: the line on the server by cNetwork.pmode and pHostType */
function greetingServerLine(n: ReturnType<NonNullable<ScoreSource['net']>> | undefined) {
  if (!n || n.mode === 'none') return 'Server: Single-Player';
  if (n.mode === 'CLIENT') {
    let ip = '(' + n.serverIP + ')'; if (n.remoteHostName !== '') ip = ' ' + ip;
    return n.hostType === 1 ? 'Connected to Internet Server: ' + n.remoteHostName + ip : n.hostType === 2 ? 'Connected to LAN Server: ' + n.remoteHostName + ip : '';
  }
  let ip = n.hostPublish ? '(' + n.internetIP + ')' : ''; if (n.hostName !== '') ip = ' ' + ip;
  return n.hostType === 1 ? 'Starting Internet Server: ' + n.hostName + ip : n.hostType === 2 ? 'Starting LAN Server: ' + n.hostName + ip : '';
}
export interface ScoreSource { gameType: string; fragLimit: number; timeLimit: number; mapName: string; authorName: string; sorted(): PlayerStat[];
  /** the cNetwork values of the greeting's server line */
  net?(): { mode: 'none' | 'CLIENT' | 'SERVER'; hostType: number; serverIP: string; remoteHostName: string; hostName: string; hostPublish: boolean; internetIP: string } }
/** C_ScoreBoard: scoreboardpanel_001 and a 512 x 256 text image, centred */
export class ScoreBoard extends FadePanel {
  mode: 'clear' | 'score' | 'GREETING' = 'clear'; source!: ScoreSource; private local = '';
  private rows = document.createElement('div');
  constructor() { super(512, 256); }
  private clear() { this.text.replaceChildren(); this.rows = document.createElement('div'); this.text.append(this.rows); }
  private blitHeader() {
    const s = this.source;
    blit(this.text, s.gameType, 128, 8, 256, 30, 30, true);
    blit(this.text, 'Frag Limit: ' + s.fragLimit, 128, 38, 256, 24, 24, true);
    blit(this.text, 'Player Name', 10, 66, 128, 18, 18, false);
    blit(this.text, 'Frags', 300, 66, 128, 18, 18, false);
    blit(this.text, 'Deaths', 380, 66, 128, 18, 18, false);
    blit(this.text, 'Wins', 460, 66, 128, 18, 18, false);
  }
  /** cmd(#print / #show, aInterval) */
  print(interval?: number, show = false) {
    if (this.mode !== 'score') { this.clear(); this.blitHeader(); show = false; this.mode = 'score'; }
    const st = this.source.sorted(), key = st.map(p => [p.name, p.frags, p.deaths, p.wins].join("\t")).join("\n");
    if (!show || key !== this.local) {
      this.rows.replaceChildren();
      const n = st.length;
      for (let i = 1; i <= n; i++) {
        const p = st[n - i], y = 92 + (i - 1) * 20;
        blit(this.rows, p.name, 10, y, 256, 18, 18, false);
        blit(this.rows, String(p.frags), 300, y, 80, 18, 18, false);
        blit(this.rows, String(p.deaths), 380, y, 80, 18, 18, false);
        blit(this.rows, String(p.wins), 460, y, 80, 18, 18, false);
      }
      this.local = key;
    }
    this.showUp(interval);
  }
  /** cmd(#toggle) */
  toggle() { if (this.state === 'off' || this.state === 'fadeOut') this.print(3600, true); else this.remove(); }
  /** cmd(#UPDATEIFVISIBLE) */
  updateIfVisible() {
    if (this.state === 'off') return;
    const [st, t, iv] = [this.state, this.timer, this.showInterval];
    this.print(); this.state = st; this.timer = t; this.showInterval = iv;
  }
  /** cmd(#PRINTGREETING, aInterval) */
  printGreeting(interval?: number) {
    const s = this.source;
    if (this.mode !== 'GREETING') { this.clear(); this.mode = 'GREETING'; }
    this.text.replaceChildren();
    let y = 15;
    blit(this.text, s.gameType, 128, y, 256, 30, 30, true); y += 40;
    blit(this.text, `Frag Limit: ${s.fragLimit}   Time Limit: ${s.timeLimit}`, 0, y, 512, 24, 24, true); y += 60;
    blit(this.text, 'GET READY!', 128, y, 256, 30, 30, true); y += 65;
    blit(this.text, 'Map: ' + s.mapName, 0, y, 512, 18, 18, true); y += 20;
    blit(this.text, 'Author: ' + s.authorName, 0, y, 512, 18, 18, true); y += 25;
    blit(this.text, greetingServerLine(s.net?.()), 0, y, 512, 14, 14, true);
    this.showUp(interval);
  }
  hardReset() { this.reset(); }
}
/** C_MsgStatus: msgstatus_001 with one line (txtArialBold18_512_CENTER), bottom centre 64 px up */
export class MsgStatus extends FadePanel {
  constructor() { super(512, 32); }
  print(s: string, interval?: number) { this.text.replaceChildren(); blit(this.text, s, 0, 8, 512, 18, 18, true); this.showUp(interval); }
}

/** C_MsgStatic: the msgstatus panel with one line, without fading, 104 px above the bottom (F_Main: "Connecting to ..") */
export class MsgStatic {
  readonly el = document.createElement('div'); private text = document.createElement('div');
  state: 'off' | 'on' = 'off';
  constructor() { this.el.style.cssText = 'position:absolute;width:512px;height:32px;display:none'; this.text.style.cssText = 'position:absolute;inset:0'; }
  async init(panel: string) { const i = await img(panel); i.style.left = i.style.top = '0px'; this.el.append(i, this.text); }
  reset() { this.el.style.display = 'none'; this.state = 'off'; }
  print(s = '') { this.text.replaceChildren(); blit(this.text, s, 0, 8, 512, 18, 18, true); this.el.style.display = ''; this.state = 'on'; }
  show() { this.el.style.display = ''; this.state = 'on'; }
}

/** C_Overlay #SHOWSYSINFO / #HIDESYSINFO (in the pause and the console): pgVersion and pgURL (static text, txtLucidaConsole10, 6 x 10
 *  per char) and pgFPS / pgMAX / pgMIN / pgNetStat (dynamic text, font 1 txtLucidaConsole12, 7 x 8 per char) at the top right,
 *  getPosition(#topRight, w, v, 0, row, 5, mv): x = width - w - 5, y = mv + row * (v + mv) */
class SysInfo {
  readonly el = document.createElement('div');
  private rows: { d: HTMLDivElement; w: number }[] = [];
  readonly version: HTMLDivElement; readonly url: HTMLDivElement; readonly fps: HTMLDivElement; readonly max: HTMLDivElement; readonly min: HTMLDivElement; readonly netStat: HTMLDivElement;
  constructor() {
    this.el.style.cssText = 'position:absolute;left:0;top:0;display:none;pointer-events:none';
    const add = (text: string, cw: number, v: number, row: number, mv: number, size: number) => {
      const d = document.createElement('div'); d.textContent = text;
      d.style.cssText = `position:absolute;white-space:pre;color:#fff;font:${size}px/${v}px "Lucida Console",Monaco,monospace;top:${mv + row * (v + mv)}px`;
      this.rows.push({ d, w: text.length * cw }); this.el.append(d); return d;
    };
    this.version = add('', 6, 10, 1.3, 4, 10); this.url = add('', 6, 10, 2, 4, 10);
    this.fps = add('fps=00.00', 7, 8, 3.5, 5, 12); this.max = add('max=00.00', 7, 8, 4.5, 5, 12); this.min = add('min=00.00', 7, 8, 5.5, 5, 12);
    this.netStat = add('Q:1 P:0000', 7, 8, 6.5, 5, 12);
  }
  /** the static texts: their width counts for the position */
  setStatic(version: string, url: string) {
    this.version.textContent = version; this.url.textContent = url; this.rows[0].w = version.length * 6; this.rows[1].w = url.length * 6;
    this.layout(this.width);
  }
  private width = 640;
  layout(w: number) { this.width = w; for (const r of this.rows) r.d.style.left = Math.trunc(w - r.w - 5) + 'px'; }
  show(on: boolean) { this.el.style.display = on ? '' : 'none'; }
  /** UpdateSystemInfo: "FPS=" gfps, "MAX=" gMAX, "MIN=" gMIN */
  update(fps: number, max: number, min: number) {
    // (SetDynamicText shows only as many chars as the group has: 9, so "MAX=100.00" reads "MAX=100.0"; Lingo floats print with 4 places)
    const t = (s: string) => s.slice(0, 9);
    this.fps.textContent = t('FPS=' + fps.toFixed(4)); this.max.textContent = t('MAX=' + max.toFixed(4)); this.min.textContent = t('MIN=' + min.toFixed(4));
  }
  /** pgNetStat.SetDynamicText (10 chars) */
  setNetStat(s: string) { this.netStat.textContent = s.slice(0, 10); }
}

export class Hud {
  readonly scoreBoard = new ScoreBoard(); readonly msgStatus = new MsgStatus(); readonly msgStatic = new MsgStatic(); readonly sysInfo = new SysInfo();
  readonly msgBox = new MsgBox(); readonly speaker = new Speaker(); readonly mp3 = new MP3Player();
  private root = document.createElement('div'); private left = document.createElement('div'); private right = document.createElement('div');
  private armor!: DynText; private health!: DynText; private ammo!: DynText; private ammoMax!: DynText;
  private names: string[] = []; private name = document.createElement('img');
  async init(speakerHsr: string, mp3Hsr: string) {
    // font 2
    const src = await canvasOf('weaponpanel_002_numerals_14pt'), g = src.getContext('2d')!, row = g.getImageData(0, 0, src.width, 1).data;
    const xs: number[] = [];
    for (let x = 0; x < src.width; x++) if (row[x * 4] === 255 && row[x * 4 + 1] === 0 && row[x * 4 + 2] === 0) xs.push(x);
    const chars = '/0123456789'; if (xs.length === chars.length) xs.push(xs[xs.length - 1] + 8);
    const font = new Map<string, HTMLCanvasElement>();
    [...chars].forEach((ch, i) => {
      const c = document.createElement('canvas'); c.width = 8; c.height = 16;
      const cg = c.getContext('2d')!, w = xs[i + 1] - xs[i];
      cg.drawImage(src, xs[i], 0, w, 16, 0, 0, w, 16); cg.clearRect(0, 0, 1, 1); // setPixel(0, 0) transparent: the marker
      font.set(ch, c);
    });
    this.root.style.cssText = 'position:fixed;left:0;top:0;transform-origin:0 0;pointer-events:none;image-rendering:pixelated';
    // armor/health panel: getPosition(#bottomLeft, 120, 48, 0, 0, 5, 5), texts at (80, 8) and (80, 28)
    this.left.style.cssText = 'position:absolute;left:5px;width:128px;height:64px';
    this.left.append(await img('armorpanel_003_50'));
    this.armor = new DynText(font, 3); this.health = new DynText(font, 3);
    Object.assign(this.armor.el.style, { left: '80px', top: '8px' }); Object.assign(this.health.el.style, { left: '80px', top: '28px' });
    this.left.append(this.armor.el, this.health.el);
    // weapon/ammo panel: getPosition(#bottomRight, 240, 48, 0, 0, 5, 5), name at (0, 6), "000" at (88, 28), " / 000" after it
    this.right.style.cssText = 'position:absolute;width:256px;height:64px';
    this.right.append(await img('weaponpanel_003_50'));
    for (let i = 1; i <= 5; i++) this.names[i] = (await canvasOf('weaponpanel_002_names_' + String(i).padStart(2, '0'))).toDataURL();
    this.name.style.cssText = 'position:absolute;left:0;top:6px';
    this.ammo = new DynText(font, 3); this.ammoMax = new DynText(font, 6);
    Object.assign(this.ammo.el.style, { left: '88px', top: '28px' }); Object.assign(this.ammoMax.el.style, { left: '112px', top: '28px' });
    this.right.append(this.name, this.ammo.el, this.ammoMax.el);
    await this.msgBox.init();
    await this.scoreBoard.init('scoreboardpanel_001'); await this.msgStatus.init('msgstatus_001'); await this.msgStatic.init('msgstatus_001');
    await this.speaker.init(speakerHsr); await this.mp3.init(mp3Hsr);
    this.root.append(this.sysInfo.el, this.mp3.el, this.left, this.right, this.msgBox.el, this.scoreBoard.el, this.msgStatus.el, this.msgStatic.el, this.msgBox.icon, this.speaker.el);
    document.body.insertBefore(this.root, document.getElementById('hud'));
    this.layout(); addEventListener('resize', () => this.layout());
  }
  private layout() {
    const s = innerHeight / H, w = innerWidth / s;
    this.root.style.transform = `scale(${s})`; this.root.style.width = w + 'px'; this.root.style.height = H + 'px';
    this.sysInfo.layout(w);
    this.left.style.top = H - 53 + 'px';
    this.right.style.left = w - 245 + 'px'; this.right.style.top = H - 53 + 'px';
    Object.assign(this.scoreBoard.el.style, { left: Math.trunc((w - 512) / 2) + 'px', top: (H - 256) / 2 + 'px' });
    Object.assign(this.msgStatus.el.style, { left: Math.trunc((w - 512) / 2) + 'px', top: H - 32 - 64 + 'px' });
    Object.assign(this.msgStatic.el.style, { left: Math.trunc((w - 512) / 2) + 'px', top: H - 32 - 104 + 'px' });
    // getPosition(#CENTERRIGHT, 32, 32, 0, -3 / -2, 5, 5)
    Object.assign(this.speaker.el.style, { left: Math.trunc(w - 37) + 'px', top: (H - 32) / 2 - 3 * 37 + 'px' });
    // C_MP3Player: getPosition(#topRight, 256, 16, 0, 0, 5, 5)
    Object.assign(this.mp3.el.style, { left: Math.trunc(w - 261) + 'px', top: '5px' });
    Object.assign(this.msgBox.icon.style, { left: Math.trunc(w - 37) + 'px', top: (H - 32) / 2 - 2 * 37 + 'px' });
  }
  /** the mouse over the speaker hot spot (screen pixels) */
  speakerHover(sx: number, sy: number) {
    const s = innerHeight / H, x = sx / s, y = sy / s;
    return this.speaker.hover(x - Math.trunc(innerWidth / s - 37), y - ((H - 32) / 2 - 3 * 37));
  }
  /** C_MP3Player.Step with the mouse (screen pixels) */
  mp3Step(dt: number, sx: number, sy: number, down: boolean) {
    const s = innerHeight / H;
    this.mp3.step(dt, sx / s - Math.trunc(innerWidth / s - 261), sy / s - 5, down);
  }
  show(on: boolean) { this.root.style.display = on ? '' : 'none'; }
  /** ShowPanels: the armor / health and weapon / ammo panels */
  showPanels(on: boolean) { this.left.style.display = this.right.style.display = on ? '' : 'none'; }
  /** UpdateGameHUD(#all) */
  update(health: number, armor: number, weaponIdx: number, ammo: number, ammoMax: number) {
    const set = (t: DynText, s: string) => { if ((t as any).last !== s) { (t as any).last = s; t.set(s); } };
    set(this.health, pad3(health)); set(this.armor, pad3(armor));
    set(this.ammo, pad3(ammo)); set(this.ammoMax, ' / ' + pad3(ammoMax));
    if (this.name.src !== this.names[weaponIdx]) this.name.src = this.names[weaponIdx];
  }
  step(dt: number) { this.msgBox.step(dt); this.scoreBoard.step(dt); this.msgStatus.step(dt); }
  /** C_Overlay.SwitchState #pause / #Run: the score board and status line dim to 30 */
  pause(on: boolean) { this.scoreBoard.pause(on); this.msgStatus.pause(on); }
}
