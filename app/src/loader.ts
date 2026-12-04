// Port of the loading frames F_Load and F_Build: the progress box of C_Progress / C_ProgressBar (sprites 20..24 of the
// score: backProgress #444444 360 x 60, borderProgress #888888, textProgressText at (15, 8), the bar 330 x 15 at
// (15, 30) in #888888 with the value in #CCCCCC), centred on the stage and lifted by half its height. A click toggles
// the console (txtConsoleHist with its status line "<app> - <version> - NN% complete") over a black mask at blend 50.
// F_Load runs C_Progress.start(0, 108, 0, 35), F_Build start(0, 290, 35, 100); modules tick as components.
// The port has other loading steps (GLB, WAV, JSON) than the original's cast libraries: they print the original's
// lines, in the port's order.

const W = 640, H = 480;

export class LoadScreen {
  private root = document.createElement('div'); private stage = document.createElement('div');
  private mask = document.createElement('div'); private con = document.createElement('div');
  private box = document.createElement('div'); private text = document.createElement('div'); private bar = document.createElement('div');
  private lines: string[] = []; private statusBase = ''; private consoleVisible = false;
  // C_Progress
  private tick_ = 0; private tickPrev = 0; private target = 1; private mode: 'Tick' | 'component' = 'Tick';
  private compStart = 0; private compFinish = 0; private rangeBegin = 0; private rangeEnd = 100; private normalized = 0;

  constructor(appName: string, version: string) {
    this.root.style.cssText = 'position:fixed;inset:0;background:#000;z-index:50;overflow:hidden';
    this.stage.style.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0';
    this.mask.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;background:#000;opacity:.5;display:none';
    this.con.style.cssText = 'position:absolute;left:11px;top:0;right:11px;white-space:pre;color:#fff;font:10px/10px Verdana,Geneva,sans-serif;display:none;overflow:hidden';
    this.box.style.cssText = 'position:absolute;width:360px;height:60px;background:#444;box-shadow:inset 0 0 0 1px #888';
    this.text.style.cssText = 'position:absolute;left:15px;top:8px;width:125px;height:14px;white-space:pre;color:#fff;font:bold 11px/14px Arial,Helvetica,sans-serif';
    const barBg = document.createElement('div'); barBg.style.cssText = 'position:absolute;left:15px;top:30px;width:330px;height:15px;background:#888';
    this.bar.style.cssText = 'position:absolute;left:15px;top:30px;width:0;height:15px;background:#ccc';
    this.box.append(this.text, barBg, this.bar);
    this.stage.append(this.box, this.mask, this.con);
    this.root.append(this.stage);
    this.root.addEventListener('mousedown', () => this.showConsole(!this.consoleVisible)); // F_Load / F_Build mouseDown
    document.body.append(this.root);
    this.layout(); addEventListener('resize', this.layout);
    this.statusBase = `${appName} - ${version} - `;
    this.lines = [this.statusBase, ' '];
    this.cp(`${appName} - ${version}`); this.cp(' ');
  }
  private layout = () => {
    const s = Math.min(innerWidth / W, innerHeight / H), w = Math.floor(innerWidth / s), h = Math.floor(innerHeight / s);
    Object.assign(this.stage.style, { transform: `scale(${s})`, width: w + 'px', height: h + 'px' });
    // C_ProgressBar.RePosition #center: point((w - 360) / 2, (h - 60) / 2) + point(0, -30)
    Object.assign(this.box.style, { left: Math.trunc((w - 360) / 2) + 'px', top: Math.trunc((h - 60) / 2) - 30 + 'px' });
  };
  /** ShowConsole: sprites 11, 12 (the console) and 16 (the mask) */
  showConsole(on: boolean) { this.consoleVisible = on; this.con.style.display = this.mask.style.display = on ? '' : 'none'; }

  /** cp(text, #NOCR / #CAT / #CATCR): a console line; #CAT appends to the last one */
  cp(t: string, mode?: 'NOCR' | 'CAT' | 'CATCR') {
    if (mode === 'CAT' || mode === 'CATCR') this.lines[this.lines.length - 1] += t; else this.lines.push(t);
    this.render();
  }
  private render() { this.con.textContent = this.lines.join('\n'); }
  /** cProgress.pProgressBar.cmd(#SETTEXT) */
  setText(t: string) { this.text.textContent = t; }
  /** C_Progress.start(aInitialTick, aTargetTick, aBarRangeBegin, aBarRangeEnd) */
  start(initial: number, target: number, begin: number, end: number) {
    this.tick_ = this.tickPrev = initial; this.target = target; this.mode = 'Tick';
    this.rangeBegin = begin; this.rangeEnd = end; this.update();
  }
  /** C_Progress.Tick: + 1 (not inside a component), the bar and the status line */
  tick() {
    if (this.mode === 'Tick') this.tick_++;
    if (this.tick_ < this.tickPrev) this.tick_ = this.tickPrev;
    this.tickPrev = this.tick_;
    this.update();
    this.lines[0] = this.statusBase + Math.trunc(this.normalized) + '% complete'; this.render();
  }
  /** gFS.ProgressTick with a "." on the console line (the loaders' progress dots) */
  dot() { this.cp('.', 'CAT'); this.tick(); }
  componentStart(ticks: number) { this.compStart = this.tick_; this.compFinish = this.tick_ + ticks; this.mode = 'component'; }
  componentTick(pct: number) { this.tick_ = this.compStart + Math.trunc(pct / 100 * (this.compFinish - this.compStart)); this.tick(); }
  componentFinish() { this.tick_ = this.compFinish; this.mode = 'Tick'; this.tick(); }
  private update() {
    const pct = Math.max(0, Math.min(100, 100 * this.tick_ / this.target));
    this.normalized = this.rangeBegin + pct / 100 * (this.rangeEnd - this.rangeBegin);
    this.bar.style.width = Math.round(this.normalized / 100 * 330) + 'px';
  }
  /** a frame for the browser to draw (Director: exitFrame / go the frame) */
  frame() { return new Promise<void>(r => requestAnimationFrame(() => r())); }
  /** F_Load.LoadModule: a component of 'ticks' with the message; 'work' reports its percent */
  async module(msg: string, ticks: number, work: (progress: (pct: number) => void) => Promise<unknown>) {
    this.componentStart(ticks); this.cp(msg); await this.frame();
    await work(p => this.componentTick(p));
    this.componentTick(100); this.componentFinish();
  }
  /** a build step: the line, the work, then its progress dots */
  async step(msg: string, dots: number, work?: () => unknown) {
    this.cp(msg, dots ? 'NOCR' : undefined); await this.frame();
    await work?.();
    for (let i = 0; i < dots; i++) { this.cp('.', 'CAT'); this.tick(); }
    if (!dots) this.tick();
  }
  hide() { removeEventListener('resize', this.layout); this.root.remove(); }
}
