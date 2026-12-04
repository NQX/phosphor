// Port of the menu frames of the score: F_Start (frame "Start"), F_Settings (frames "SET1".."SET6") and the pause panel
// (C_Overlay pgPausePanel / pPausePanelHS, F_Main.Step_Menu).
// The frames are rebuilt from the score (tools/build_menu.py -> /menu/menu.json) on a small emulation of Director's stage:
// sprite channels with member, loc, rect and colour, global members (text, hilite, bgColor, editable) and "the rollover"
// (the topmost sprite under the mouse). The stage is the window, scaled so that 640 x 480 fits.
// Port-side: text styles (font, size, alignment) are not decoded from the XMED members and are approximated; editable
// text fields are HTML inputs; palette colours (sprite fore colour without RGB) are taken as black.
import { canvasOf } from './weapons';
import { Config, keyName, viewportSizeString } from './config';
import { NetText, cNetwork } from './net';
import { GlobalHostList, type NetLobby } from './lobby';

export interface SprDef { ch: number; member: string; type: number; x: number; y: number; w: number; h: number; color: string; ink: number; blend: number; rot: number }
export interface MenuData { labels: Record<string, number>; frames: Record<string, SprDef[]>; texts: Record<string, string>; fields: Record<string, string> }
type Pt = [number, number];
const add = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]];

/** rgb("#rrggbb") * f (Lingo color arithmetic, used for the blinking key input box) */
const rgbMul = (c: string, f: number) => '#' + [1, 3, 5].map(i => Math.max(0, Math.min(255, Math.round(parseInt(c.slice(i, i + 2), 16) * f))).toString(16).padStart(2, '0')).join('');
/** string(aFloat).char[1..4] with the default floatPrecision 4 */
const floatStr4 = (v: number) => v.toFixed(4).slice(0, 4);
/** value("2.50") */
const value = (s: string) => { const n = parseFloat(s); return Number.isFinite(n) ? n : 0; };

export class Member {
  text = ''; hilite = false; bgColor = ''; editable = false; maxLength = 0;
  /** member.line[n].color (only set for the global host list) */
  lineColors: string[] | null = null;
  constructor(readonly name: string, readonly type: number) {}
  /** member.line[n] = s (1-based) */
  setLine(n: number, s: string) { const l = this.text.split('\n'); while (l.length < n) l.push(''); l[n - 1] = s; this.text = l.join('\n'); }
}

const CENTER = /^labelBtn|^text(OK|Cancel|Controls|Video|Audio|Game|Network|About|UseDefaults|GlobalHostList(Refresh|Previous|Next)|KeyInput\d\d)$/;
const BOLD = /^labelBtn|^text(Settings|OK|Cancel|Controls|Video|Audio|Game|Network|About|UseDefaults)$/;

export class Sprite {
  locH: number; locV: number; width: number; height: number; color: string; visible = true;
  /** sprite.blend (0..100) when a script sets it */
  blend: number | null = null;
  readonly el: HTMLDivElement; input?: HTMLInputElement;
  constructor(readonly ch: number, readonly def: SprDef, readonly member: Member, bitmap?: string) {
    this.locH = def.x; this.locV = def.y; this.width = def.w; this.height = def.h; this.color = def.color.startsWith('#') ? def.color : '#000000';
    const el = this.el = document.createElement('div');
    el.style.cssText = 'position:absolute;box-sizing:border-box;overflow:hidden';
    if (def.blend && def.blend !== 255) el.style.opacity = String(def.blend / 255);
    const n = member.name;
    if (def.type === 15) {
      el.style.cssText += `;color:#fff;font:${BOLD.test(n) ? 'bold ' : ''}${n === 'txtStartInfoText' ? '11px/11px' : n === 'textSettings' ? '14px/18px' : '12px/14px'} Arial,Helvetica,sans-serif;` +
        `white-space:pre-wrap;tab-size:36px;text-align:${CENTER.test(n) ? 'center' : 'left'}` + (/Group(Main|MP3|Client|Server|Global)$/.test(n) ? ';background:#424242;padding:0 2px' : '');
      if (n === 'textDropdownVal') el.style.lineHeight = '20px';
      if (n === 'textGlobalHostList') el.style.font = '10px/12px "Courier New",Courier,monospace'; // (12 px a line: C_GlobalHostList pSpacing)
      if (/^textKeyInput/.test(n)) el.style.lineHeight = '19px';
      if (member.editable || /Val\d?$/.test(n) && ['textPlayerNameVal', 'textServerIPVal', 'textPortVal', 'textServerPasswordVal', 'textHostServerNameVal',
        'textHostServerPasswordVal', 'textHostMaxPlayerVal', 'textBufferMP3Val'].concat([1, 2, 3, 4, 5].map(i => 'textTrackURLVal' + i)).includes(n)) {
        const i = this.input = document.createElement('input');
        i.style.cssText = 'all:unset;width:100%;font:inherit;color:inherit;white-space:pre';
        i.value = member.text; i.addEventListener('input', () => { member.text = i.value; });
        el.append(i);
      }
    } else if (def.type === 8) {
      if (n === 'borderShape0') el.style.display = 'none'; // line size 0: only the dropdown items' hit areas
    } else if (def.type === 7) {
      el.style.cssText += ';width:12px;height:12px;background:#fff;border:1px solid #000;color:#000;font:bold 11px/10px Arial;text-align:center';
    } else if (def.type === 1 && n === 'bmpRGB') {
      el.style.background = '#fff'; // (the host list's highlight bar)
    } else if (def.type === 1 && bitmap) {
      el.style.backgroundImage = `url(${bitmap})`;
      if (def.rot) el.style.cssText += `;transform:rotate(${def.rot}deg);transform-origin:0 0`; // rotated about the regPoint (0, 0)
    }
  }
  get loc(): Pt { return [this.locH, this.locV]; }
  set loc(p: Pt) { [this.locH, this.locV] = p; }
  /** sprite.rect (left, top, right, bottom) */
  get rect(): [number, number, number, number] {
    const l = this.locH, t = this.locV;
    const w = this.def.type === 7 ? 12 : this.width, h = this.def.type === 7 ? 12 : this.height;
    return [l, t, l + w, t + h];
  }
  set rect(r: [number, number, number, number]) { this.locH = r[0]; this.locV = r[1]; this.width = r[2] - r[0]; this.height = r[3] - r[1]; }
  render() {
    const [l, t, r, b] = this.rect, s = this.el.style, m = this.member;
    s.left = l + 'px'; s.top = t + 'px'; s.width = r - l + 'px'; s.height = b - t + 'px'; s.display = this.visible && m.name !== 'borderShape0' ? '' : 'none';
    if (this.blend !== null) s.opacity = String(this.blend / 100);
    switch (this.def.type) {
      case 8: if (m.name === 'backShape') s.background = this.color; else s.border = `1px solid ${this.color}`; break;
      case 7: this.el.textContent = m.hilite ? '✓' : ''; break;
      case 15:
        s.background = m.bgColor || (/Group(Main|MP3|Client|Server|Global)$/.test(m.name) ? '#424242' : '');
        if (this.input) {
          if (document.activeElement !== this.input && this.input.value !== m.text) this.input.value = m.text;
          this.input.disabled = !m.editable; if (m.maxLength) this.input.maxLength = m.maxLength;
        } else if (m.lineColors) {
          const key = m.text + '|' + m.lineColors.join();
          if (this.el.dataset.key !== key) {
            this.el.dataset.key = key; this.el.replaceChildren();
            m.text.split('\n').forEach((line, i) => { const d = document.createElement('div'); d.textContent = line || ' '; d.style.color = m.lineColors![i] ?? ''; this.el.append(d); });
          }
        } else if (this.el.textContent !== m.text) this.el.textContent = m.text;
        break;
    }
  }
}

export class Stage {
  readonly root = document.createElement('div');
  private members = new Map<string, Member>();
  private sprites = new Map<number, Sprite>();
  private bitmaps = new Map<string, string>();
  frame = '';
  width = 640; height = 480; private scale = 1;
  mouseH = -1; mouseV = -1; mouseDown = false; rightMouseDown = false; shiftDown = false; controlDown = false; optionDown = false;
  /** the frame script's event handlers */
  handler: { mouseDown?(): void; mouseUp?(): void; keyDown?(e: KeyboardEvent): void; keyUp?(e: KeyboardEvent): void } = {};
  private downSprite = 0;

  constructor(readonly data: MenuData) {
    this.root.style.cssText = 'position:fixed;left:0;top:0;transform-origin:0 0;background:#000;display:none;user-select:none;overflow:hidden';
    document.body.append(this.root);
    const pos = (e: MouseEvent) => { this.mouseH = e.clientX / this.scale; this.mouseV = e.clientY / this.scale; };
    this.root.addEventListener('mousemove', pos);
    this.root.addEventListener('mouseleave', () => { this.mouseH = this.mouseV = -1; });
    this.root.addEventListener('mousedown', e => {
      pos(e); if (e.button === 2) { this.rightMouseDown = true; return; }
      this.mouseDown = true; this.downSprite = this.rollover(); this.handler.mouseDown?.();
    });
    addEventListener('mouseup', e => {
      if (this.root.style.display === 'none') return;
      if (e.button === 2) { this.rightMouseDown = false; return; }
      if (!this.mouseDown) return;
      this.mouseDown = false;
      const r = this.rollover(), s = this.sprites.get(r);
      if (s && s.def.type === 7 && r === this.downSprite) s.member.hilite = !s.member.hilite; // check box members toggle themselves
      this.handler.mouseUp?.();
    });
    this.root.addEventListener('contextmenu', e => e.preventDefault());
    const mods = (e: KeyboardEvent) => { this.shiftDown = e.shiftKey; this.controlDown = e.ctrlKey; this.optionDown = e.altKey; };
    addEventListener('keydown', e => { if (this.root.style.display === 'none') return; mods(e); this.handler.keyDown?.(e); });
    addEventListener('keyup', e => { if (this.root.style.display === 'none') return; mods(e); this.handler.keyUp?.(e); });
    this.layout(); addEventListener('resize', () => this.layout());
  }
  async init() {
    for (const n of ['bmpCorner', 'Settings_Controls_InputBoxBorder4']) this.bitmaps.set(n, (await canvasOf(n)).toDataURL());
  }
  layout() {
    this.scale = Math.min(innerWidth / 640, innerHeight / 480);
    this.width = Math.floor(innerWidth / this.scale); this.height = Math.floor(innerHeight / this.scale);
    Object.assign(this.root.style, { transform: `scale(${this.scale})`, width: this.width + 'px', height: this.height + 'px' });
  }
  show(on: boolean) { this.root.style.display = on ? '' : 'none'; if (!on) this.mouseDown = this.rightMouseDown = false; }
  member(name: string) {
    let m = this.members.get(name);
    if (!m) { m = new Member(name, 0); m.text = this.data.texts[name] ?? ''; this.members.set(name, m); }
    return m;
  }
  field(name: string) { return this.data.fields[name] ?? ''; }
  /** go to a frame: its sprites as the score has them */
  go(label: string) {
    this.frame = label; this.sprites.clear(); this.root.replaceChildren();
    for (const d of this.data.frames[label] ?? []) {
      const m = this.member(d.member);
      const s = new Sprite(d.ch, d, m, this.bitmaps.get(d.member));
      this.sprites.set(d.ch, s); this.root.append(s.el);
    }
  }
  /** sprite(n); an empty channel answers a dummy that is never drawn */
  sprite(n: number) {
    let s = this.sprites.get(n);
    if (!s) { s = new Sprite(n, { ch: n, member: '', type: 0, x: -10000, y: 0, w: 0, h: 0, color: '#000000', ink: 0, blend: 0, rot: 0 }, new Member('', 0)); s.visible = false; this.sprites.set(n, s); }
    return s;
  }
  /** the rollover: the highest channel whose rect contains the mouse, 0 for none */
  rollover() {
    let best = 0;
    for (const [n, s] of this.sprites) {
      if (!s.visible || !s.def.member || n < best) continue;
      const [l, t, r, b] = s.rect;
      if (this.mouseH >= l && this.mouseH < r && this.mouseV >= t && this.mouseV < b) best = n;
    }
    return best;
  }
  render() { for (const s of this.sprites.values()) s.render(); }
}

/** what the menus need from the game */
export interface MenuHooks {
  /** go "Rez" from the start frame: cGame.StartGame, F_Main */
  startGame(): void;
  /** go "Rez" from the settings opened in the pause menu: back to F_Main #Run */
  resumeGame(): void;
  /** cConfig.ApplySettings(alPageFlag), 1-based page flags */
  applySettings(pages: number[]): void;
  /** cOverlay.pMsgBox.GetText() */
  msgBoxText(): string;
  /** getRendererServices().getHardwareInfo() */
  rendererInfo(): { vendor: string; model: string; version: string; depthBufferRange: string; colorBufferRange: string; textureUnits: number; maxTextureSize: string; formats: string };
  /** cActorSys: class names and the skin names per class (1-based lists as arrays) */
  classNames: string[]; skinNames: string[][];
  /** cNetLobby */
  lobby(): NetLobby | undefined;
  /** (cNetwork.pmode = #CLIENT) and (cGame.pState <> #none): the host's game values (cServer.GetBotCount, cGame.pBotSkillString ..) */
  clientGame(): { botCount: number; botSkill: string; gameType: string; fragLimit: number; timeLimit: number } | null;
  /** cNetwork.Settings(#set, #mode, aMode) */
  netSetMode(mode: string): void;
}

const BUTTON_TAB = '#222222', TAB_ACTIVE = '#424242', BUTTON = '#444444', HILITE = '#666666', CLICK = '#AAAAAA', DARKER = '#333333', LIGHTER = '#555555';
type Button = [rollover: number, colorSprite: number, base: string, hilite: string, click: string];
/** F_Start / F_Settings: plButton rollover colours */
function stepButtons(st: Stage, buttons: Button[], from = 0, rollover = st.rollover()) {
  for (let i = from; i < buttons.length; i++) {
    const b = buttons[i];
    st.sprite(b[1]).color = rollover === b[0] ? (st.mouseDown ? b[4] : b[3]) : b[2];
  }
}
/** PositionCornerMarkers: sprites 146..149 on the stage corners */
function positionCornerMarkers(st: Stage) {
  st.sprite(146).loc = [0, 0]; st.sprite(147).loc = [st.width, 0]; st.sprite(148).loc = [0, st.height]; st.sprite(149).loc = [st.width, st.height];
}

/** F_Start */
class FStart {
  private buttons: Button[] = [[23, 21, '#424242', HILITE, CLICK], [26, 24, '#424242', HILITE, CLICK], [30, 28, '#424242', HILITE, CLICK]];
  private plSprUIPos: [number, Pt][] = [[11, [0, 0]], [13, [0, 0]], [14, [0, 0]], [16, [12, 20]], [18, [10, 304]], [19, [0, 299]], [21, [280, 20]], [22, [290, 27]],
    [23, [280, 20]], [24, [280, 60]], [25, [290, 67]], [26, [280, 60]], [28, [280, 250]], [29, [290, 257]], [30, [280, 250]]];
  private rollOver = 0; private pDoOnce = true; private pbReadyToGo = true; private pGetInternetIP = new NetText();
  constructor(private m: Menu) {
    m.config.applyConfigurationSettings(p => m.hooks.applySettings(p));
    this.rePosition();
    m.stage.member('txtStartMenuMsgBox').text = m.hooks.msgBoxText();
  }
  /** ShowMultiplayerInfo */
  private showMultiplayerInfo() {
    this.m.stage.member('txtStartMenuMsgBox').text = `Multiplayer Mode: ${this.m.config.plSettingsData[5][1]}\nLocal IP: ${cNetwork.pLocalIP}\nInternet IP: ${cNetwork.pInternetIP}\n `;
  }
  rePosition() {
    const st = this.m.stage; positionCornerMarkers(st);
    const shift: Pt = [Math.trunc((st.width - 400) / 2), Math.trunc((st.height - 350) / 2)];
    for (const [n, p] of this.plSprUIPos) st.sprite(n).loc = add(p, shift);
  }
  mouseUp() {
    const m = this.m;
    switch (this.rollOver) {
      case 23: m.gReturnFrame = 'Start'; m.gGoFrame = 'Rez'; break;
      case 26: m.gReturnFrame = 'Start'; m.gGoFrame = 'SET1'; break;
      case 30: // CloseGameWindow / quit
        window.close();
        m.stage.member('txtStartMenuMsgBox').text = 'Quit: close the browser tab to end the game.';
        break;
    }
  }
  exitFrame() {
    const cfg = this.m.config;
    if (this.pDoOnce) { // a multiplayer mode in the settings: the IPs in the message box (the Internet IP asked once)
      this.pDoOnce = false;
      if (cfg.isMultiplayerGame()) {
        if (cfg.needToGetInternetIP()) { this.pGetInternetIP.getWANIP(); this.pbReadyToGo = false; } else this.showMultiplayerInfo();
      }
    }
    this.rollOver = this.m.stage.rollover(); stepButtons(this.m.stage, this.buttons, 0, this.rollOver);
    const g = this.pGetInternetIP; g.step();
    if (g.pState === 'READY') { cfg.setInternetIP(g.pWANIP); g.pState = 'idle'; this.pbReadyToGo = true; this.showMultiplayerInfo(); }
    else if (g.pState === 'error' || g.pState === 'timeout') { g.pState = 'idle'; this.pbReadyToGo = true; this.showMultiplayerInfo(); }
  }
}

type SetState = 'click' | 'DropDown' | 'DRAGSLIDER' | 'GETNEWINPUT';
type Slider = [knob: number, min: Pt, max: Pt, minVal: number, maxVal: number, factor: number, val: number, text: number];

/** F_Settings */
class FSettings {
  private pState: SetState = 'click'; private pDoOnce = false; private pSetUpDoOnce = false;
  private pTabPage = 0; private pFrameTime = 0; private pTimeStamp = performance.now(); private pMouseDownUpFlag = false;
  private plButton: Button[] = []; private pRollOver = 0; private pActiveSlider = 0; private pDragOffset: Pt = [0, 0];
  private pActiveInputBox = 0; private pActiveInputBoxTimer = 0; private pActiveInputBoxFadeD = 1;
  private plSlider: Slider[] = []; private plInputBox: number[][] = []; private plSprUIPos: [number, Pt][] = []; private pViewportShift: Pt = [0, 0];
  private plPageTouched = [0, 0, 0, 0, 0, 0, 0]; private plData: string[][]; private plDataDefault: string[][] = []; private plDataIncoming: string[][];
  private plEditableFields: string[][]; private plDropDownItems: string[] = []; private pDropDownTargetSprite = 0; private pDropDownItemMax = 10;
  private pDropDownSprLo = 120; private pDropDownSprHi = 131; private plPageDisabled: number[]; private pViewportSizeString: string;
  private plPlayerClasses: string[]; private pllPlayerSkins: string[][]; private pPlayerClassSelected: number; private pPlayerSkinSelected: number;
  private readonly plDropDownPos: [number, Pt][] = [[120, [0, 0]], [121, [1, 1]], [122, [1, 20]], [123, [1, 40]], [124, [1, 60]], [125, [1, 80]], [126, [1, 100]],
    [127, [1, 120]], [128, [1, 140]], [129, [1, 160]], [130, [1, 180]], [131, [11, 1 - 4]], [132, [0, 0]], [133, [0, 20]], [134, [0, 40]], [135, [0, 60]],
    [136, [0, 80]], [137, [0, 100]], [138, [0, 120]], [139, [0, 140]], [140, [0, 160]], [141, [0, 180]]];
  private readonly pDropDownOffset: Pt = [0, 27];
  private readonly pMaxLenMP3TrackURL = 255; private readonly pMaxLenMP3Buffer = 2; private readonly pMaxLenPlayerName = 25;
  private readonly pMaxLenHostName = 25; private readonly pMaxLenPassword = 15;
  private pGlobalHostList: GlobalHostList | null = null; private pNetworkProgressState: 'off' | 'GetIP' | 'RefreshList' = 'off'; private pGetInternetIP = new NetText();

  constructor(private m: Menu) {
    const st = m.stage, h = m.hooks;
    this.plPlayerClasses = h.classNames.map((c, i) => `${i + 1} - ${c}`);
    this.pllPlayerSkins = h.skinNames.map(l => l.map((s, j) => `${j + 1} - ${s}`));
    this.pViewportShift = this.getViewportShift();
    this.pViewportSizeString = viewportSizeString();
    this.plEditableFields = [[], [], [], ['textTrackURLVal1', 'textTrackURLVal2', 'textTrackURLVal3', 'textTrackURLVal4', 'textTrackURLVal5', 'textBufferMP3Val'],
      ['textPlayerNameVal'], ['textServerIPVal', 'textPortVal', 'textServerPasswordVal', 'textHostServerNameVal', 'textHostServerPasswordVal', 'textHostMaxPlayerVal'], []];
    if (m.gReturnFrame === 'Start') { this.plPageDisabled = [0, 0, 0, 0, 0, 0, 0]; st.member('textSettings').text = 'Settings'; }
    else { this.plPageDisabled = [0, 0, 0, 0, 1, 1, 0]; st.member('textSettings').text = 'Settings - Game In Progress (Game, Network panels disabled)'; }
    this.getDefaultSettings();
    this.plData = m.config.plSettingsData; this.plDataIncoming = this.plData.map(p => [...p]); // GetCurrentSettings
    this.pPlayerClassSelected = value(this.plData[4][3].charAt(0)); this.pPlayerSkinSelected = value(this.plData[4][4].charAt(0));
    // C_GlobalHostList.new(97, 98, 10, 12, "textGlobalHostList", "textNetworkGroupGlobal"), SetTargetTextMembers, cNetLobby.StartSession(#none)
    const lobby = h.lobby();
    if (lobby) {
      const hl = this.pGlobalHostList = new GlobalHostList({
        sprText: { get locV() { return st.sprite(97).locV; }, spriteNum: 97 },
        sprHilite: { get locV() { return st.sprite(98).locV; }, set locV(v) { st.sprite(98).locV = v; }, get blend() { return st.sprite(98).blend ?? 90; }, set blend(v) { st.sprite(98).blend = v; }, spriteNum: 98 },
        mouseV: () => st.mouseV,
        setList: (text, colors) => { const mm = st.member('textGlobalHostList'); mm.text = text; mm.lineColors = colors; },
        setStatus: text => { st.member('textNetworkGroupGlobal').text = text; },
        setTarget: (ip, off, port, udp, name) => {
          st.member('textServerIPVal').text = ip; if (off !== null) st.member('textServerIPVal_Offscreen').text = off;
          st.member('textPortVal').text = port; st.member('checkBoxUDP').hilite = udp; st.member('textServerNameVal').text = name;
        },
      }, lobby);
      lobby.onDataReceived = () => hl.updateReceived();
      lobby.startSession('none');
    }
    st.member('textAboutText').setLine(23, 'public build: ' + st.field('txtVersion'));
    this.showNetworkProgress('off');
    this.switchPage(1);
    this.pDoOnce = true;
  }
  private spr(n: number) { return this.m.stage.sprite(n); }
  private mem(n: string) { return this.m.stage.member(n); }

  mouseDown() {
    const st = this.m.stage;
    this.pRollOver = st.rollover();
    if (this.pState === 'GETNEWINPUT' && this.pRollOver !== this.plInputBox[this.pActiveInputBox - 1][0]) this.commitInputBoxChange();
    this.plInputBox.forEach((b, i) => {
      if (this.pRollOver === b[0] && st.mouseDown && this.pActiveInputBox !== i + 1) {
        this.pActiveInputBox = i + 1; this.pActiveInputBoxTimer = 0; this.pActiveInputBoxFadeD = 1; this.pState = 'GETNEWINPUT'; this.pMouseDownUpFlag = true;
      }
    });
    if (this.pTabPage === 5) this.pGlobalHostList?.mouseDown(this.pRollOver);
  }
  mouseUp() {
    const m = this.m;
    this.pRollOver = m.stage.rollover();
    this.pMouseDownUpFlag = false;
    if (this.pState === 'DropDown') {
      const i = this.pRollOver - this.pDropDownSprHi, idx = i >= 1 && i <= 10 ? i : -1;
      this.dropDown('click', idx);
      this.pRollOver = 10000 + this.pDropDownTargetSprite * 10 + idx;
    }
    switch (this.pRollOver) {
      case 7:
        this.savePageSettings(this.pTabPage);
        m.hooks.applySettings(this.plPageTouched); // ApplySettings
        m.config.saveSettings();
        m.gGoFrame = m.gReturnFrame; // (pReLoadMap is never set)
        return;
      case 8:
        this.plData = this.plDataIncoming; m.config.plSettingsData = this.plDataIncoming;
        m.gGoFrame = m.gReturnFrame;
        return;
      case 27: case 28: case 29: case 30: case 31: case 32: this.switchPage(this.pRollOver - 26); return;
    }
    const r = this.pRollOver, dd = (items: string[], n: number) => { this.dropDown('SETITEMS', items); this.dropDown('Place', add(this.spr(n).loc, this.pDropDownOffset), n - 1); };
    switch (this.pTabPage) {
      case 1: if (r === 112) this.updatePage('default'); break;
      case 2:
        switch (r) {
          case 56: dd(['openGL', 'directX9', 'directX7_0', 'software'], 56); break; // getRendererServices().rendererDeviceList (port: no effect)
          case 61: dd([this.pViewportSizeString], 61); break;
          case 66: dd(['windowed'], 66); break;
          case 71: dd(['16-bit', '24-bit'], 71); break;
          case 76: dd(['1 - lowest', '2 - low', '3 - medium', '4 - high', '5 - highest'], 76); break;
          case 93: dd(['low', 'medium', 'high'], 93); break;
          case 98: dd(['low', 'medium', 'high'], 98); break;
          case 103: dd(['on', 'off'], 103); break;
          case 81: dd(['none', '1-pass shadow', '1-pass light', '2-pass', 'map default'], 81); break;
          case 112: this.updatePage('default'); break;
        }
        break;
      case 3:
        if (r === 53) dd(['DirectSound'], 53); // cSound.GetAvailableDevices()
        if (r === 112) this.updatePage('default');
        break;
      case 4:
        switch (r) {
          case 54: dd(this.plPlayerClasses, 54); break;
          case 59: dd(this.pllPlayerSkins[this.pPlayerClassSelected - 1], 59); break;
          case 65: dd(['0', '1', '2', '3', '4', '5', '6', '7'], 65); break;
          case 70: dd(['1 - Recruit', '2 - Soldier', '3 - Mercenary', '4 - Warrior', '5 - Champion'], 70); break; // cGame.plEnumBotSkillString
          case 92: dd(this.plPlayerClasses, 92); break;
          case 76: dd(['Deathmatch'], 76); break; // cGame.plEnumGameTypeString
          case 81: dd(['5', '10', '15', '20', '25', '30'], 81); break;
          case 86: dd([' 5 min', '10 min', '15 min', '20 min', '25 min', '30 min'], 86); break;
          case 10531: case 10532: case 10533:
            this.pPlayerClassSelected = r - 10530;
            if (this.pPlayerSkinSelected > this.pllPlayerSkins[this.pPlayerClassSelected - 1].length) this.pPlayerSkinSelected = 1;
            this.mem('textPlayerSkinVal').text = this.pllPlayerSkins[this.pPlayerClassSelected - 1][this.pPlayerSkinSelected - 1];
            break;
          case 10581: case 10582: case 10583: this.pPlayerSkinSelected = r - 10580; break;
        }
        break;
      case 5: {
        const modes = ['None', 'Client', 'Server', 'LAN Client', 'LAN Server'];
        switch (r) {
          case 43: dd(modes, 43); break;
          case 51: this.updateInternetIP('force'); break;
          case 91: if (this.mem('checkBoxHostPublish').hilite) this.updateInternetIP(); break;
          case 102: this.pGlobalHostList?.refresh(); this.showNetworkProgress('RefreshList'); break;
          case 105: this.pGlobalHostList?.previousPage(); break;
          case 108: this.pGlobalHostList?.nextPage(); break;
          case 10421: case 10422: case 10423: case 10424: case 10425:
            m.hooks.netSetMode(modes[r - 10421]);
            if (r >= 10424) this.updateInternetIP();
            break;
        }
        this.pGlobalHostList?.mouseUp(r);
        break;
      }
      case 6:
        if (r === 63) open('http://www.rasterwerks.com', '_blank');
        if (r === 67) open('http://www.asorsonstudios.com/', '_blank');
        if (r === 71) open('http://www.director-xtras.com', '_blank');
        break;
    }
  }
  keyDown(e: KeyboardEvent) {
    if (e.ctrlKey && e.code === 'KeyM') { const c = this.mem('checkMute'); c.hilite = !c.hilite; }
  }
  keyUp(e: KeyboardEvent) {
    if (this.pState !== 'GETNEWINPUT') return;
    const keyStr = keyName(e.code);
    if (keyStr === '' || keyStr === 'P') return;
    this.spr(this.plInputBox[this.pActiveInputBox - 1][0]).member.text = keyStr;
    this.commitInputBoxChange();
  }
  private commitInputBoxChange() {
    const active = this.spr(this.plInputBox[this.pActiveInputBox - 1][0]).member, v = active.text;
    this.plInputBox.forEach((b, i) => { const mm = this.spr(b[0]).member; if (v === mm.text && i + 1 !== this.pActiveInputBox) mm.text = 'NULL'; });
    active.bgColor = BUTTON;
    this.pActiveInputBox = 0; this.pState = 'click';
  }
  prepareFrame() {
    if (!this.pDoOnce) return;
    this.pDoOnce = false;
    this.positionUI('show'); positionCornerMarkers(this.m.stage); this.updatePage(); this.dropDown('Remove'); this.initTextInput();
  }
  exitFrame() {
    const st = this.m.stage, now = performance.now();
    this.pFrameTime = (now - this.pTimeStamp) / 1000; this.pTimeStamp = now;
    this.pRollOver = st.rollover();
    switch (this.pState) {
      case 'click':
        stepButtons(st, this.plButton, 0, this.pRollOver);
        this.plSlider.forEach((s, i) => {
          if (this.pRollOver === s[0] && st.mouseDown) {
            this.pActiveSlider = i + 1; const l = this.spr(s[0]).loc; this.pDragOffset = [l[0] - st.mouseH, l[1] - st.mouseV]; this.pState = 'DRAGSLIDER';
          }
        });
        break;
      case 'DropDown': stepButtons(st, this.plButton, this.plButton.length - this.pDropDownItemMax - 1, this.pRollOver); break;
      case 'DRAGSLIDER':
        this.updateSlider(st.mouseH + this.pDragOffset[0]);
        if (!st.mouseDown) this.pState = 'click';
        break;
      case 'GETNEWINPUT': {
        this.pActiveInputBoxTimer += this.pFrameTime;
        const tPeriod = 0.5, box = this.spr(this.plInputBox[this.pActiveInputBox - 1][0]).member;
        if (this.pActiveInputBoxTimer > tPeriod) { this.pActiveInputBoxTimer = 0; this.pActiveInputBoxFadeD = -this.pActiveInputBoxFadeD; }
        box.bgColor = rgbMul(HILITE, this.pActiveInputBoxFadeD === 1 ? this.pActiveInputBoxTimer / tPeriod : (tPeriod - this.pActiveInputBoxTimer) / tPeriod);
        const set = (code: number) => { const k = Config.keyCodeToString(code); if (k) box.text = k; };
        if (st.shiftDown) set(1001);
        if (st.controlDown) set(1002);
        if (st.optionDown) set(1003);
        if (st.mouseDown && !this.pMouseDownUpFlag) set(1004);
        if (st.rightMouseDown) set(1005);
        break;
      }
    }
    if (this.pTabPage === 5) {
      this.pGlobalHostList?.step(this.pRollOver);
      if (this.pNetworkProgressState === 'RefreshList' && this.m.hooks.lobby()?.pStatus === 'idle') this.showNetworkProgress('off');
    }
    if (this.pSetUpDoOnce) { this.pSetUpDoOnce = false; this.pDoOnce = true; }
    const g = this.pGetInternetIP; g.step();
    if (g.pState === 'READY') { this.mem('textInternetIPVal').text = g.pWANIP; cNetwork.pInternetIP = g.pWANIP; g.pState = 'idle'; this.showNetworkProgress('off'); }
    else if (g.pState === 'error' || g.pState === 'timeout') { g.pState = 'idle'; this.showNetworkProgress('off'); }
    this.m.hooks.lobby()?.step(this.pFrameTime);
  }
  /** GetDefaultSettings */
  private getDefaultSettings() {
    const d = this.plDataDefault = [[],
      ['', 'W', 'S', 'A', 'D', 'SPACE', 'C', 'SHIFT', 'LEFT', 'RIGHT', 'UP', 'DOWN', 'MOUSE1', 'MOUSE2', 'F', 'G', '1', '2', '3', '4', '5', 'E', 'U', 'I', 'O', 'ENTER', 'T', '2.50', '0', '1.00', '5.00', '0', '`'],
      ['', 'directX9', this.pViewportSizeString, 'windowed', '24-bit', '4 - high', 'medium', 'medium', 'on', 'map default'],
      ['', 'DirectSound', '8.0', '8.0', '0', '1', '0'], [], [], []];
    if (/Mac/.test(navigator.platform)) d[2][1] = 'openGL';
  }
  /** SavePageSettings */
  private savePageSettings(page: number) {
    const d = this.plData, t = (n: string) => this.mem(n).text, h = (n: string) => this.mem(n).hilite ? '1' : '0';
    if (page !== 0) d[1][31] = h('checkAutoLoadConfig');
    switch (page) {
      case 1:
        for (let i = 1; i <= 26; i++) d[1][i] = t('textKeyInput' + String(i).padStart(2, '0'));
        d[1][27] = t('textMouseSensVal'); d[1][29] = t('textMouseSmoothingVal'); d[1][30] = t('textViewBobVal');
        d[1][28] = h('checkBoxMouseInv'); d[1][32] = t('textKeyInput27');
        break;
      case 2: ['textRendererVal', 'textResolutionVal', 'textDisplayVal', 'textDepthbufferVal', 'textTextureQualityVal', 'textParticleVal', 'textDecalVal',
        'textCoronaVal', 'textLightmapVal'].forEach((n, i) => { d[2][i + 1] = t(n); }); break;
      case 3:
        d[3][1] = t('textSoundDeviceVal'); d[3][2] = t('textVolumeVal'); d[3][3] = t('textVolumeMP3Val');
        d[3][4] = h('checkMute'); d[3][5] = h('checkPositionalEffects'); d[3][6] = h('checkEnableMP3');
        for (let i = 1; i <= 5; i++) d[3][6 + i] = t('textTrackURLVal' + i);
        d[3][12] = t('textBufferMP3Val');
        break;
      case 4:
        d[4][1] = Config.filterDisplayString(t('textPlayerNameVal'), this.pMaxLenPlayerName);
        d[4][2] = h('checkSpectator'); d[4][3] = t('textPlayerClassVal'); d[4][4] = t('textPlayerSkinVal'); d[4][7] = t('textBotClassVal');
        // a client in a game shows the host's values and keeps its own
        if (!this.m.hooks.clientGame()) { d[4][5] = t('textBotCountVal'); d[4][6] = t('textBotSkillVal'); d[4][8] = t('textGameTypeVal'); d[4][9] = t('textFragLimitVal'); d[4][10] = t('textTimeLimitVal'); }
        d[4][11] = h('checkPlayerTags');
        break;
      case 5:
        d[5][1] = t('textNetworkModeVal');
        d[5][2] = t('textServerIPVal') === 'Encrypted IP' ? t('textServerIPVal_Offscreen') : t('textServerIPVal');
        d[5][3] = t('textPortVal'); d[5][4] = h('checkBoxUDP');
        d[5][5] = Config.filterDisplayString(t('textServerPasswordVal'), this.pMaxLenPassword);
        d[5][6] = Config.filterDisplayString(t('textHostServerNameVal'), this.pMaxLenHostName);
        d[5][7] = Config.filterDisplayString(t('textHostServerPasswordVal'), this.pMaxLenPassword);
        d[5][8] = h('checkBoxHostPublish'); d[5][12] = t('textHostMaxPlayerVal');
        d[5][9] = t('textLocalIPVal'); d[5][10] = t('textInternetIPVal'); d[5][11] = t('textServerNameVal');
        break;
    }
  }
  private setSliderPos(idx: number, val: number) {
    const s = this.plSlider[idx - 1]; s[6] = val;
    this.spr(s[0]).loc = [s[6] / s[5] + s[1][0], s[1][1]];
    this.spr(s[7]).member.text = floatStr4(s[6]);
  }
  private updateSlider(newX: number) {
    const s = this.plSlider[this.pActiveSlider - 1];
    newX = Math.min(s[2][0], Math.max(s[1][0], newX));
    this.spr(s[0]).loc = [newX, s[1][1]];
    s[6] = (this.spr(s[0]).locH - s[1][0]) * s[5];
    this.spr(s[7]).member.text = floatStr4(s[6]);
  }
  private dropDown(cmd: 'init' | 'Remove' | 'SETITEMS' | 'Place' | 'click', a1?: any, a2?: number) {
    const lo = this.pDropDownSprLo, hi = this.pDropDownSprHi, max = this.pDropDownItemMax;
    switch (cmd) {
      case 'init': for (let i = 1; i <= max; i++) this.plButton.push([i + hi, i + lo, DARKER, HILITE, CLICK]); break;
      case 'Remove': for (const [n] of this.plDropDownPos) this.spr(n).locH = -10000; break;
      case 'SETITEMS':
        this.plDropDownItems = a1;
        this.spr(hi).member.text = this.plDropDownItems.join('\n');
        this.spr(lo).height = 20 * this.plDropDownItems.length + 1; this.spr(hi).height = 20 * this.plDropDownItems.length;
        break;
      case 'Place':
        for (const [n, p] of this.plDropDownPos) this.spr(n).loc = add(a1, p);
        for (let i = this.plDropDownItems.length + 1; i <= max; i++) { this.spr(i + lo).locH = -10000; this.spr(i + hi).locH = -10000; }
        this.pDropDownTargetSprite = a2!; this.pState = 'DropDown'; this.setEditableFields(false);
        break;
      case 'click':
        this.dropDown('Remove');
        if (a1 !== -1) this.spr(this.pDropDownTargetSprite).member.text = this.spr(hi).member.text.split('\n')[a1 - 1];
        this.pState = 'click'; this.setEditableFields(true);
        break;
    }
  }
  private positionUI(cmd: 'SETUP' | 'show') {
    if (cmd === 'SETUP') {
      this.plSprUIPos = this.m.stage.field('datSetPos' + this.pTabPage).split('\n').filter(l => l.trim())
        .map(l => { const [n, x, y] = l.split(',').map(Number); return [n, [x, y]] as [number, Pt]; });
      return;
    }
    for (const [n, p] of this.plSprUIPos) this.spr(n).loc = add(p, this.pViewportShift);
    const dis = this.spr(118);
    if (this.plPageDisabled[this.pTabPage]) { const r = this.spr(35).rect; dis.rect = [r[0] + 1, r[1] + 1, r[2] - 1, r[3] - 1]; this.setEditableFields(false); }
    else { dis.rect = [-1000, -1000, -980, -980]; this.setEditableFields(true); }
  }
  private setEditableFields(on: boolean) { for (const n of this.plEditableFields[this.pTabPage]) this.mem(n).editable = on; }
  private updatePage(opt?: 'default') {
    const data = opt === 'default' ? this.plDataDefault[this.pTabPage] : this.plData[this.pTabPage], mem = (n: string) => this.mem(n);
    switch (this.pTabPage) {
      case 1:
        for (let i = 1; i <= 26; i++) { const mm = this.spr(i + 60).member; mm.text = data[i]; mm.bgColor = BUTTON; }
        { const mm = this.spr(87).member; mm.text = data[32]; mm.bgColor = BUTTON; }
        this.setSliderPos(1, value(data[27])); this.setSliderPos(2, value(data[29])); this.setSliderPos(3, value(data[30]));
        mem('checkBoxMouseInv').hilite = value(data[28]) !== 0;
        if (opt !== 'default') mem('checkAutoLoadConfig').hilite = value(data[31]) !== 0;
        break;
      case 2: {
        const rs = this.m.hooks.rendererInfo(), T = (n: number) => '\t'.repeat(n);
        mem('textGraphics').text = `Driver: ${rs.vendor} ${rs.model}  ${rs.version}\n` +
          `Display: ${screen.width} x ${screen.height} ${screen.colorDepth} bit color${T(2)}Viewport: ${this.pViewportSizeString}\n` +
          `Depthbuffer: ${rs.depthBufferRange}${T(4)}Colorbuffer: ${rs.colorBufferRange}\n` +
          `Texture Units: ${rs.textureUnits}${T(6)}Max Texture Size: ${rs.maxTextureSize}\nTexture Formats: ${rs.formats}\n`;
        ['textRendererVal', 'textResolutionVal', 'textDisplayVal', 'textDepthbufferVal', 'textTextureQualityVal', 'textParticleVal', 'textDecalVal',
          'textCoronaVal', 'textLightmapVal'].forEach((n, i) => { mem(n).text = data[i + 1]; });
        break;
      }
      case 3:
        mem('textSoundDeviceVal').text = data[1];
        this.setSliderPos(1, value(data[2])); this.setSliderPos(2, value(data[3]));
        if (opt !== 'default') { for (let i = 1; i <= 5; i++) mem('textTrackURLVal' + i).text = data[6 + i]; mem('textBufferMP3Val').text = data[12]; }
        mem('checkMute').hilite = value(data[4]) !== 0; mem('checkPositionalEffects').hilite = value(data[5]) !== 0; mem('checkEnableMP3').hilite = value(data[6]) !== 0;
        break;
      case 4:
        mem('textPlayerNameVal').text = data[1]; mem('textPlayerClassVal').text = data[3]; mem('textPlayerSkinVal').text = data[4];
        mem('textBotCountVal').text = data[5]; mem('textBotSkillVal').text = data[6]; mem('textBotClassVal').text = data[7];
        mem('textGameTypeVal').text = data[8]; mem('textFragLimitVal').text = data[9]; mem('textTimeLimitVal').text = data[10];
        { const c = this.m.hooks.clientGame(); if (c) {
          mem('textBotCountVal').text = String(c.botCount); mem('textBotSkillVal').text = c.botSkill; mem('textGameTypeVal').text = c.gameType;
          mem('textFragLimitVal').text = String(c.fragLimit); mem('textTimeLimitVal').text = c.timeLimit + ' min';
        } }
        mem('checkSpectator').hilite = value(data[2]) !== 0; mem('checkPlayerTags').hilite = value(data[11]) !== 0;
        break;
      case 5:
        mem('textNetworkModeVal').text = data[1];
        if (data[2].startsWith('MacromediaSecret')) { mem('textServerIPVal').text = 'Encrypted IP'; mem('textServerIPVal_Offscreen').text = data[2]; }
        else mem('textServerIPVal').text = data[2];
        mem('textPortVal').text = data[3]; mem('textServerPasswordVal').text = data[5]; mem('textHostServerNameVal').text = data[6];
        mem('textHostServerPasswordVal').text = data[7]; mem('textHostMaxPlayerVal').text = data[12]; mem('textLocalIPVal').text = data[9];
        mem('textInternetIPVal').text = data[10]; mem('textServerNameVal').text = data[11];
        mem('checkBoxUDP').hilite = value(data[4]) !== 0; mem('checkBoxHostPublish').hilite = value(data[8]) !== 0;
        break;
    }
  }
  private switchPage(page: number) {
    const prev = this.pTabPage;
    this.pTabPage = page; this.plPageTouched[page] = 1;
    this.savePageSettings(prev);
    this.initButtons(); this.initInputBoxes(); this.initSliders();
    this.m.gGoFrame = 'SET' + page;
    this.positionUI('SETUP');
    this.dropDown('init');
    this.pSetUpDoOnce = true; this.pState = 'click';
  }
  private initButtons() {
    const b: Button[] = this.plButton = [], L = (r: number, c: number) => b.push([r, c, LIGHTER, HILITE, CLICK]);
    switch (this.pTabPage) {
      case 1: b.push([112, 110, DARKER, HILITE, CLICK]); break;
      case 2: [[56, 54], [61, 59], [66, 64], [71, 69], [76, 74], [93, 91], [98, 96], [103, 101], [81, 79]].forEach(([r, c]) => L(r, c)); b.push([112, 110, DARKER, HILITE, CLICK]); break;
      case 3: L(53, 51); b.push([112, 110, DARKER, HILITE, CLICK]); break;
      case 4: [[54, 52], [59, 57], [65, 63], [70, 68], [92, 90], [76, 74], [81, 79], [86, 84]].forEach(([r, c]) => L(r, c)); break;
      case 5: [[43, 41], [51, 50], [102, 100], [105, 103], [108, 106]].forEach(([r, c]) => L(r, c)); break;
      case 6: [[63, 61], [67, 65], [71, 69]].forEach(([r, c]) => b.push([r, c, BUTTON, HILITE, CLICK])); break;
    }
    for (let i = 0; i <= 1; i++) b.push([i + 7, i + 3, BUTTON, HILITE, CLICK]);
    for (let i = 0; i <= 5; i++) b.push([i + 27, i + 11, BUTTON_TAB, HILITE, CLICK]);
    b[b.length - 6 + this.pTabPage - 1][2] = TAB_ACTIVE;
  }
  private initInputBoxes() { this.plInputBox = this.pTabPage === 1 ? Array.from({ length: 27 }, (_, i) => [i + 61]) : []; }
  private initSliders() {
    const mk = (knob: number, y: number, text: number): Slider => {
      const s: Slider = [knob, [150 + 2, y], [290 - 2, y], 0, 10, 0, 0, text];
      s[5] = (s[4] - s[3]) / (s[2][0] - s[1][0]);
      s[6] = (this.spr(knob).locH - s[1][0]) * s[5];
      return s;
    };
    this.plSlider = this.pTabPage === 1 ? [mk(92, 315, 93), mk(101, 335, 102), mk(106, 355, 107)] : this.pTabPage === 3 ? [mk(58, 147, 59), mk(64, 237, 65)] : [];
    for (const s of this.plSlider) { s[1] = add(s[1], this.pViewportShift); s[2] = add(s[2], this.pViewportShift); }
  }
  private initTextInput() {
    const max = (n: number, l: number) => { this.spr(n).member.maxLength = l; };
    if (this.pTabPage === 3) { [84, 89, 94, 99, 104].forEach(n => max(n, this.pMaxLenMP3TrackURL)); max(109, this.pMaxLenMP3Buffer); }
    if (this.pTabPage === 4) max(45, this.pMaxLenPlayerName);
    if (this.pTabPage === 5) { max(60, 15); max(64, 5); max(71, this.pMaxLenPassword); max(80, this.pMaxLenHostName); max(84, this.pMaxLenPassword); max(88, 1); }
  }
  /** ShowNetworkProgress: "retrieving data..." while the Internet IP or the host list is asked */
  private showNetworkProgress(cmd: 'off' | 'GetIP' | 'RefreshList') {
    this.spr(99).loc = cmd === 'off' ? [-1000, 243] : add([270, 243], this.pViewportShift);
    this.pNetworkProgressState = cmd;
  }
  /** UpdateInternetIP(aOpt): C_NetText.GetWANIP when it is not known yet (or #force) */
  private updateInternetIP(opt?: 'force') {
    if (cNetwork.pInternetIP === '0.0.0.0' || opt === 'force') { this.pGetInternetIP.getWANIP(); this.showNetworkProgress('GetIP'); }
  }
  private getViewportShift(): Pt { const st = this.m.stage; return [Math.trunc((st.width - 640) / 2), Math.trunc((st.height - 480) / 2)]; }
  /** RePosition (stage resized) */
  rePosition() {
    this.pViewportShift = this.getViewportShift(); this.pViewportSizeString = viewportSizeString();
    const vals = this.plSlider.map(s => value(this.spr(s[7]).member.text));
    this.initSliders(); this.positionUI('show'); positionCornerMarkers(this.m.stage);
    vals.forEach((v, i) => this.setSliderPos(i + 1, v));
    if (this.pTabPage === 2) this.mem('textResolutionVal').text = this.pViewportSizeString;
    this.plDataDefault[2][2] = this.pViewportSizeString; this.plDataIncoming[2][2] = this.pViewportSizeString;
  }
}

/** F_HWCheck (frame "HWCheck"): the active 3D renderer and the video hardware, with "Click To Continue". No script of
 *  the original goes to this frame (it stays out of the run between "Security" and "Load"), and without a software
 *  renderer or SHIFT held it does not loop: the playback head leaves it after one frame. Here go('HWCheck') reaches it
 *  (window.phosphor.hwCheck()); leaving it goes to "Start". The active renderer is [Video] Renderer of the settings. */
class FHWCheck {
  private pMsgMem: Member; private readonly pTextBoxHeight = 12 * 22; private pLoop = false; private pDoOnce = true;
  private readonly plRenderers = ['openGL', 'directX7_0', 'directX5_2', 'software'];
  private pPollTime = performance.now(); private readonly pPollRate = 500;
  constructor(private m: Menu) {
    const st = m.stage;
    for (const n of [1, 2, 6, 7, 8, 9]) st.sprite(n).locH = -2000;
    st.sprite(1).member.bgColor = '#808080';
    this.pMsgMem = st.member('txtHWCheckMsg01');
  }
  /** RendererCheck: txtHWCheckMsg01 (hardware) or txtHWCheckMsg02 (software: the frame loops) with the renderer lines */
  private rendererCheck() {
    const st = this.m.stage, rs = this.m.hooks.rendererInfo();
    const r = this.m.config.plSettingsData[2]?.[1] || 'openGL';
    const msg = st.member(r === 'software' ? 'txtHWCheckMsg02' : 'txtHWCheckMsg01');
    if (r === 'software') this.pLoop = true;
    const shown = st.sprite(2).member; // sprite(2).member = pMsgMem
    if (msg !== shown) shown.text = msg.text;
    this.pMsgMem = shown;
    if (st.shiftDown) this.pLoop = true;
    const i = this.plRenderers.indexOf(r);
    this.pMsgMem.setLine(1, 'ACTIVE 3D RENDERER: ' + r + (i >= 0 && i < 3 ? ' (hardware)' : ''));
    this.pMsgMem.setLine(4, 'Vendor:  ' + rs.vendor); this.pMsgMem.setLine(5, 'Model:   ' + rs.model); this.pMsgMem.setLine(6, 'Version: ' + rs.version);
  }
  rePosition() { this.pDoOnce = true; }
  exitFrame() {
    const st = this.m.stage;
    if (this.pDoOnce) {
      this.rendererCheck();
      const s1 = st.sprite(1), s2 = st.sprite(2);
      s1.locH = Math.trunc((st.width - s1.width) / 2); s2.locH = Math.trunc((st.width - s2.width) / 2);
      const h = s1.height + this.pTextBoxHeight + 40, top = Math.trunc((st.height - h) / 2);
      s2.locV = top; s1.locV = top + h - s1.height;
      const w = st.sprite(6).width / 2; // (the corner markers' member is not in the exported cast: they stay hidden)
      st.sprite(6).loc = [w, w]; st.sprite(7).loc = [st.width - w, w]; st.sprite(8).loc = [st.width - w, st.height - w]; st.sprite(9).loc = [w, st.height - w];
      this.pDoOnce = false;
    }
    if (performance.now() - this.pPollTime > this.pPollRate) { this.pPollTime = performance.now(); this.rendererCheck(); }
    if (!this.pLoop) this.m.gGoFrame = 'Start'; // (the playback head moves on)
  }
  private hilite(on: boolean) { this.m.stage.sprite(1).member.bgColor = on ? '#e0e0e0' : '#808080'; }
  mouseDown() { if (this.m.stage.rollover() === 1) this.hilite(true); }
  mouseUp() { if (this.m.stage.rollover() === 1) { this.hilite(false); this.pLoop = false; } else this.hilite(false); }
  keyDown(e: KeyboardEvent) { if (e.key === 'Enter') this.hilite(true); }
  keyUp(e: KeyboardEvent) { if (e.key === 'Enter') { this.hilite(false); this.pLoop = false; } }
}

/** the score frames Start and SET1..SET6, driven like Director's playback head: prepareFrame, draw, exitFrame, go(gGoFrame) */
export class Menu {
  readonly stage: Stage;
  gReturnFrame = ''; gGoFrame = '';
  private behavior: FStart | FSettings | FHWCheck | null = null;
  private raf = 0;
  constructor(data: MenuData, readonly config: Config, readonly hooks: MenuHooks) {
    this.stage = new Stage(data);
    addEventListener('resize', () => { if (this.behavior) this.behavior.rePosition(); });
  }
  get active() { return this.behavior !== null; }
  /** go(label) from outside the menu: "Start" (ReturnToStart / first start) or "SET1" (pause menu) */
  go(label: string) { this.gGoFrame = label; this.enter(label); if (!this.raf) this.raf = requestAnimationFrame(this.tick); }
  private enter(label: string) {
    const st = this.stage, wasSettings = this.behavior instanceof FSettings;
    st.go(label); st.show(true);
    if (label === 'Start') this.behavior = new FStart(this);
    else if (label === 'HWCheck') this.behavior = new FHWCheck(this);
    else if (!wasSettings) this.behavior = new FSettings(this);
    const b = this.behavior!;
    st.handler = { mouseDown: 'mouseDown' in b ? () => b.mouseDown() : undefined, mouseUp: () => b.mouseUp(), keyDown: 'keyDown' in b ? e => b.keyDown(e) : undefined, keyUp: 'keyUp' in b ? e => b.keyUp(e) : undefined };
  }
  private tick = () => {
    this.raf = 0;
    const b = this.behavior; if (!b) return;
    if (b instanceof FSettings) b.prepareFrame();
    this.stage.render();
    b.exitFrame();
    const go = this.gGoFrame;
    if (go !== this.stage.frame) {
      if (go === 'Rez') { // F_Rez -> F_Main
        this.behavior = null; this.stage.show(false); this.stage.handler = {};
        if (this.gReturnFrame === 'Start') this.hooks.startGame(); else this.hooks.resumeGame();
        return;
      }
      this.enter(go);
    }
    this.raf = requestAnimationFrame(this.tick);
  };
}

/** C_Overlay pgPausePanel (menu_composite_02_normal / _multiplayer, btn_128x32_002_hi) with pPausePanelHS (HSR.PausePanel),
 *  at getPosition(#center, 128, 140) of the 640 x 480 overlay space scaled with the window height (like the HUD) */
export class PausePanel {
  private root = document.createElement('div'); private hi = document.createElement('img');
  /** layer 1 menu_composite_02_normal (#pause), layer 2 menu_composite_02_multiplayer (#PAUSE_MULTIPLAYER) */
  private bg = document.createElement('img'); private bgMulti = document.createElement('img'); private multi = false;
  private rects: [number, number, number, number][] = [];
  private pos: Pt = [0, 0]; private scale = 1;
  rollover = 0;
  constructor(hsr: string) {
    for (const l of hsr.split('\n')) { const m = l.match(/rect\(([^)]*)\)/); if (m) this.rects.push(m[1].split(',').map(Number) as [number, number, number, number]); }
  }
  async init() {
    const bg = this.bg; bg.src = (await canvasOf('menu_composite_02_normal')).toDataURL();
    this.bgMulti.src = (await canvasOf('menu_composite_02_multiplayer')).toDataURL();
    this.hi.src = (await canvasOf('btn_128x32_002_hi')).toDataURL();
    bg.style.cssText = this.bgMulti.style.cssText = this.hi.style.cssText = 'position:absolute;left:0;top:0';
    this.root.style.cssText = 'position:fixed;left:0;top:0;width:128px;height:140px;overflow:hidden;transform-origin:0 0;display:none;cursor:default';
    this.root.append(bg, this.bgMulti, this.hi);
    document.body.append(this.root);
    this.layout(); addEventListener('resize', () => this.layout());
    addEventListener('mousemove', e => this.step(e.clientX / this.scale, e.clientY / this.scale));
  }
  private layout() {
    this.scale = innerHeight / 480; const w = innerWidth / this.scale;
    this.pos = [Math.trunc((w - 128) / 2), Math.trunc((480 - 140) / 2)];
    this.root.style.transform = `scale(${this.scale}) translate(${this.pos[0]}px, ${this.pos[1]}px)`;
  }
  /** C_Overlay.SwitchState(#pause / #PAUSE_MULTIPLAYER): the multiplayer panel masks hot spot 3 (SetMask(3, [0])) */
  show(on: boolean, multi = false) {
    this.root.style.display = on ? '' : 'none'; this.rollover = 0; this.hi.style.display = 'none';
    this.multi = multi; this.bg.style.display = multi ? 'none' : ''; this.bgMulti.style.display = multi ? '' : 'none';
  }
  /** C_Overlay.Step_Pause: the hot spot under the mouse, the highlight at (0, n * 36) */
  private step(x: number, y: number) {
    if (this.root.style.display === 'none') return;
    x -= this.pos[0]; y -= this.pos[1];
    this.rollover = this.rects.findIndex(r => x >= r[0] && x < r[2] && y >= r[1] && y < r[3]) + 1;
    if (this.multi && this.rollover === 3) this.rollover = 0;
    this.hi.style.display = this.rollover ? '' : 'none'; this.hi.style.top = this.rollover * (32 + 4) + 'px';
  }
}
