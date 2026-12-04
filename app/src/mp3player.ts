// Port of C_MP3Player: the background track player (Audio EnableMP3, TrackURL1..5, VolumeMP3, BufferMP3). The original
// streams the URL through the Shockwave Audio member "swaBackgroundTrack" on sound channel 8 (the game's sounds then only
// use channels 1..7: cSound.EnableBackgroundTrack); here an HTMLAudioElement plays it. Like channel 8 in the original it
// is outside the master volume, mute and pause of the game sounds.
// Panel (overlay group of 4): mp3player_002_bg (256 x 16) at getPosition(#topRight, 256, 16, 0, 0, 5, 5), the rollover
// mp3player_001_hi at (1 + (button - 1) * 14, 0), the position indicator at (77 + 1.66 * percentPlayed, 13) and the
// track name (txtArialBold10_512, 174 px shown at (77, -4); longer names scroll after 8 s, 20 px/s, back after 2 s).
// Buttons (HSR.MP3Player): 1 stop, 2 play, 3 pause, 4 previous, 5 next, on the mouse press, only while activated.
import { canvasOf } from './weapons';

type ShowState = 'show' | 'SHOWDISABLED' | 'hide';
const FONT = 'bold 10px Arial,Helvetica,sans-serif', BLIT_W = 174, STRING_WIDTH_CORRECTION = 2;

export class MP3Player {
  readonly el = document.createElement('div');
  private hi = document.createElement('img'); private indicator = document.createElement('img');
  private textBox = document.createElement('div'); private textSpan = document.createElement('span');
  private audio = new Audio();
  pbVisible = false; private pbEnabled = false; private showState: ShowState = 'hide';
  private volume = 255; buffer = 10; private trackList: string[] = ['', '', '', '', '', '']; private trackName: string[] = ['', '', '', '', '', ''];
  private readonly maxTracks = 5; private curTrack = 1; private flagResume = false; private flagPlayTrack = false;
  private updateTimer = 0; private readonly updateInterval = 0.5;
  private scrollActive = false; private scrollOffset = 0; private scrollMax = 0; private scrollTimer = 0;
  private scrollState: 'wait' | 'SCROLLLEFT' | 'WAITEND' | 'SCROLLRIGHT' = 'wait';
  private hs: { x0: number; y0: number; x1: number; y1: number }[] = [];
  private rollOver = 0; private prevRollOver = 0; private mouseState = false; private prevMouseState = false;
  /** the SWA member is stopped (stop / url EMPTY) */
  private stopped = true;

  async init(hsr: string) {
    this.el.style.cssText = 'position:absolute;width:256px;height:16px;display:none';
    const bg = document.createElement('img'); bg.src = (await canvasOf('mp3player_002_bg')).toDataURL();
    this.hi.src = (await canvasOf('mp3player_001_hi')).toDataURL(); this.indicator.src = (await canvasOf('mp3player_001_indicator')).toDataURL();
    for (const i of [bg, this.hi, this.indicator]) i.style.cssText = 'position:absolute;left:0;top:0';
    this.hi.style.left = '-10000px';
    this.textBox.style.cssText = `position:absolute;left:77px;top:-4px;width:${BLIT_W}px;height:16px;overflow:hidden;white-space:pre;color:#fff;font:${FONT};line-height:16px`;
    this.textSpan.style.cssText = 'position:absolute;left:0;top:0';
    this.textBox.append(this.textSpan);
    this.el.append(bg, this.hi, this.indicator, this.textBox);
    for (const l of hsr.split(/\r?\n/)) {
      const m = l.match(/^\s*(\d+)\s*\\\s*rect\(\s*(-?\d+),\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)\)/);
      if (m) this.hs[+m[1]] = { x0: +m[2], y0: +m[3], x1: +m[4], y1: +m[5] };
    }
    this.audio.preload = 'auto';
    this.cmd('reset');
  }

  /** pMemSWA.state: 0 stopped, 1 preloading, 3 playing, 4 paused, 5 done, 9 error */
  private get state() {
    const a = this.audio;
    if (this.stopped || !a.src) return 0;
    if (a.error) return 9;
    if (a.ended) return 5;
    if (!a.paused) return 3;
    return a.readyState < 3 && a.currentTime === 0 ? 1 : 4;
  }
  private swaPlay() { this.stopped = false; this.audio.play().catch(() => {}); }
  /** SafeStop */
  private safeStop() { this.audio.pause(); try { this.audio.currentTime = 0; } catch { /* (no media) */ } this.stopped = true; }
  private setUrl(url: string) { if (url) this.audio.src = url; else { this.audio.removeAttribute('src'); this.audio.load(); } }

  cmd(c: string, a1?: number | string, a2?: string) {
    switch (c) {
      case 'reset':
        this.safeStop(); this.audio.volume = 0; this.setUrl('');
        this.volume = 0; this.curTrack = 1; this.flagResume = false; this.flagPlayTrack = false;
        this.setTrackText(''); this.indicator.style.left = '-10000px';
        break;
      case 'show': this.showState = 'show'; this.el.style.display = ''; this.el.style.opacity = '1'; this.pbVisible = true; break;
      case 'SHOWDISABLED': this.showState = 'SHOWDISABLED'; this.el.style.display = ''; this.el.style.opacity = '0.3'; this.pbVisible = true; break;
      case 'hide': this.showState = 'hide'; this.el.style.display = 'none'; this.pbVisible = false; break;
      case 'Activate': if (this.showState === 'show') this.pbEnabled = true; break;
      case 'Deactivate': this.pbEnabled = false; break;
      case 'SetVolume':
        this.volume = a1 as number;
        this.audio.volume = Math.max(0, Math.min(1, this.volume / 255));
        break;
      case 'SETBUFFER': this.buffer = a1 as number; break; // (preloadTime: the browser buffers by itself)
      case 'SETTRACKURL': {
        let url = (a2 ?? '').trim();
        if (url.startsWith('./') || url.startsWith('.\\')) url = '/' + url.slice(2).replace(/\\/g, '/'); // _movie.moviePath
        this.trackList[a1 as number] = url;
        this.trackName[a1 as number] = stripEscapeCodes(fileFromUrl(url));
        break;
      }
      case 'stop': this.flagResume = false; this.safeStop(); break;
      case 'play':
        if (this.showState === 'show' && this.state !== 3) {
          if (this.flagResume) { this.flagResume = false; this.swaPlay(); } else this.cmd('PLAYTRACK', this.curTrack);
        }
        break;
      case 'RESUMEGAME':
        if (this.showState === 'show') {
          if (this.flagPlayTrack) { this.flagPlayTrack = false; this.cmd('PLAYTRACK', this.curTrack); }
          if (this.flagResume) { this.flagResume = false; this.swaPlay(); }
        }
        break;
      case 'PLAYTRACK':
        this.flagResume = false; this.flagPlayTrack = false; this.curTrack = a1 as number;
        this.safeStop(); this.setUrl(this.trackList[this.curTrack]);
        if (this.trackList[this.curTrack]) this.swaPlay();
        this.setTrackText(this.trackName[this.curTrack]);
        this.indicator.style.left = '77px'; this.indicator.style.top = '13px';
        break;
      case 'pause': if ([1, 2, 3].includes(this.state)) { this.flagResume = true; this.audio.pause(); } break;
      case 'NEXTTRACK': this.curTrack = this.getTrack(1); this.cmd('PLAYTRACK', this.curTrack); break;
      case 'PREVIOUSTRACK': this.curTrack = this.getTrack(-1); this.cmd('PLAYTRACK', this.curTrack); break;
    }
  }
  /** #ENABLE (C_Config.ApplySettings, Audio EnableMP3); returns the flag for cSound.EnableBackgroundTrack */
  enable(on: boolean) {
    if (on) { if (this.showState !== 'show') { this.cmd('reset'); this.flagPlayTrack = true; } this.cmd('show'); }
    else { this.cmd('reset'); this.cmd('SHOWDISABLED'); }
    return on;
  }
  private getTrack(dir: 1 | -1) {
    let trk = this.curTrack;
    for (let cnt = 1; cnt <= this.maxTracks; cnt++) {
      trk += dir; if (trk > this.maxTracks) trk = 1; if (trk < 1) trk = this.maxTracks;
      if (this.trackList[trk] !== '') break;
    }
    return trk;
  }
  /** #SETTRACKTEXT with the scroll set-up (GetTextImageWidth + 2 against the 174 px blit rect) */
  private setTrackText(t: string) {
    this.textSpan.textContent = t;
    const g = document.createElement('canvas').getContext('2d')!; g.font = FONT;
    const w = Math.min(512, Math.ceil(g.measureText(t).width)) + STRING_WIDTH_CORRECTION;
    this.scrollMax = w - BLIT_W; this.scrollActive = this.scrollMax > 0;
    this.scrollOffset = 0; this.scrollState = 'wait'; this.scrollTimer = 0; this.textSpan.style.left = '0px';
  }

  /** Step(aFrameTime); x, y: the mouse in overlay units relative to the panel, down: the button state */
  step(dt: number, x: number, y: number, down: boolean) {
    if (this.showState !== 'show') return;
    if ((this.updateTimer += dt) > this.updateInterval) {
      this.updateTimer = 0;
      const d = this.audio.duration, pct = isFinite(d) && d > 0 ? this.audio.currentTime / d * 100 : 0;
      if (this.indicator.style.left !== '-10000px') this.indicator.style.left = 77 + (243 - 77) / 100 * pct + 'px';
    }
    if (this.scrollActive) {
      this.scrollTimer += dt;
      switch (this.scrollState) {
        case 'wait': if (this.scrollTimer > 8) { this.scrollTimer = 0; this.scrollState = 'SCROLLLEFT'; } break;
        case 'SCROLLLEFT':
          if (this.scrollTimer > 1 / 20) { this.scrollTimer = 0; if (++this.scrollOffset === this.scrollMax) this.scrollState = 'WAITEND'; }
          break;
        case 'WAITEND': if (this.scrollTimer > 2) { this.scrollTimer = 0; this.scrollState = 'SCROLLRIGHT'; } break;
        case 'SCROLLRIGHT':
          if (this.scrollTimer > 1 / 20) { this.scrollTimer = 0; if (--this.scrollOffset === 0) this.scrollState = 'wait'; }
          break;
      }
      this.textSpan.style.left = -this.scrollOffset + 'px';
    }
    if (this.state === 5) this.cmd('NEXTTRACK');
    if (!this.pbEnabled) return;
    this.prevRollOver = this.rollOver;
    this.rollOver = this.hs.findIndex(r => r && x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1); if (this.rollOver < 0) this.rollOver = 0;
    if (this.rollOver) this.hi.style.left = 1 + (this.rollOver - 1) * 14 + 'px';
    else if (this.prevRollOver) this.hi.style.left = '-10000px';
    this.prevMouseState = this.mouseState; this.mouseState = down;
    if (this.mouseState && !this.prevMouseState)
      switch (this.rollOver) {
        case 1: this.cmd('stop'); break; case 2: this.cmd('play'); break; case 3: this.cmd('pause'); break;
        case 4: this.cmd('PREVIOUSTRACK'); break; case 5: this.cmd('NEXTTRACK'); break;
      }
  }
  /** (the rollover goes when the player is deactivated with the mouse over a button) */
  get hovering() { return this.pbEnabled && this.rollOver > 0; }
}

/** GetFileFromURL: the part after the last "/" or "\" (a trailing one is cut first) */
function fileFromUrl(s: string) {
  if (s.endsWith('/') || s.endsWith('\\')) s = s.slice(0, -1);
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return i >= 0 ? s.slice(i + 1) : s;
}
/** StripEscapeCodes: "%xx" becomes a space */
function stripEscapeCodes(s: string) { return s.replace(/%.{0,2}/g, ' '); }
