// Port of C_Console and B_ConsoleWindow: the in-game console under the 3D view. F_Main.InitAuxUI configures it with
// Configure(#FITWIDTH, 11, 11, 10, 10, 10): an edit line (font 11, line 11) at the bottom of the stage and 10 history lines
// (font 10, line 10) above it; pHeight = 11 + 1 + 100 + 2 = 114. While it shows, cEngine.ShiftViewport(#CONSOLESHIFTUP)
// lifts the 3D sprite (and with it the overlays) by that height. Lines are #999999, the echoed commands ">cmd" #DDDDDD.
// UP / DOWN walk the 10 last commands (plScrollBack), RETURN executes (cCommand.Exec), the console key types nothing.
// The stage is taken as 600 high (the 800 x 600 viewport of C_Engine): the console scales with the window height.

const STAGE_H = 600, EDIT_LINE = 11, HIST_LINE = 10, HIST_COUNT = 10;
export const CONSOLE_HEIGHT = EDIT_LINE * 1 + 1 + HIST_LINE * HIST_COUNT + 2;
const COLOR_DEF = '#999999', COLOR_USER = '#DDDDDD';

export class Console {
  readonly el = document.createElement('div');
  private hist = document.createElement('div'); readonly edit = document.createElement('input');
  private lines: { text: string; color: string }[] = [];
  private scrollBack: string[] = Array(10).fill(''); private sbIdx = 1; private sbCurIdx = 1; private sbLineCnt = 1;
  pVisible = false;
  /** cCommand.Exec */
  exec: (cmd: string) => void = () => {};
  /** the console key ([Engine] ShowConsole), swallowed by the edit line (B_ConsoleWindow: keyCode 50) */
  consoleKeyCode = 'Backquote';

  constructor() {
    this.el.style.cssText = 'position:fixed;left:0;bottom:0;width:100%;transform-origin:0 100%;display:none;z-index:40;pointer-events:auto;background:#000'; // (the stage colour under the lifted 3D view)
    this.hist.style.cssText = `white-space:pre;overflow:hidden;font:10px/${HIST_LINE}px Verdana,Geneva,sans-serif;height:${HIST_LINE * HIST_COUNT}px;margin-bottom:1px`;
    this.edit.style.cssText = `display:block;width:100%;box-sizing:border-box;border:0;outline:0;padding:0;margin:0 0 2px;background:transparent;color:${COLOR_USER};` +
      `font:11px/${EDIT_LINE}px Verdana,Geneva,sans-serif;height:${EDIT_LINE}px;caret-color:${COLOR_USER}`;
    this.edit.spellcheck = false; this.edit.autocomplete = 'off';
    this.el.append(this.hist, this.edit);
    document.body.append(this.el);
    this.edit.addEventListener('keydown', e => this.keyDown(e));
    this.layout(); addEventListener('resize', () => this.layout());
    this.clear();
  }
  /** the scale of the stage; the width fits the window (#FITWIDTH) */
  get scale() { return innerHeight / STAGE_H; }
  private layout() { const s = this.scale; this.el.style.transform = `scale(${s})`; this.el.style.width = innerWidth / s + 'px'; }

  clear() { this.lines = Array.from({ length: HIST_COUNT }, () => ({ text: '', color: COLOR_DEF })); this.render(); }
  private render() {
    this.hist.replaceChildren(...this.lines.map(l => { const d = document.createElement('div'); d.style.color = l.color; d.style.height = HIST_LINE + 'px'; d.textContent = l.text; return d; }));
  }
  /** print(aText, #CR, aColor): one line per RETURN; the history scrolls up */
  print(text: string, user = false) {
    for (const t of text.split('\n')) { this.lines.shift(); this.lines.push({ text: t, color: user ? COLOR_USER : COLOR_DEF }); }
    this.render();
  }
  /** show(1) / show(0) */
  show(on: boolean) {
    this.pVisible = on; this.el.style.display = on ? '' : 'none';
    if (on) setTimeout(() => this.edit.focus()); else this.edit.blur();
  }
  /** C_Console._KeyDown */
  private keyDown(e: KeyboardEvent) {
    e.stopPropagation(); // (the edit line has the keyboard focus: the game's key handler sees only the console / escape keys)
    if (e.code === this.consoleKeyCode || e.code === 'Escape') { e.preventDefault(); dispatchEvent(new KeyboardEvent('keydown', { code: e.code, key: e.key })); return; }
    switch (e.key) {
      case 'ArrowUp':
        e.preventDefault(); if (--this.sbIdx < 1) this.sbIdx = this.sbLineCnt; this.edit.value = this.scrollBack[this.sbIdx - 1]; break;
      case 'ArrowDown':
        e.preventDefault(); if (++this.sbIdx > this.sbLineCnt) this.sbIdx = 1; this.edit.value = this.scrollBack[this.sbIdx - 1]; break;
      case 'Enter': {
        e.preventDefault();
        const t = this.edit.value;
        this.scrollBack[this.sbCurIdx - 1] = t;
        if (++this.sbCurIdx > this.scrollBack.length) this.sbCurIdx = 1;
        if (++this.sbLineCnt > this.scrollBack.length) this.sbLineCnt = this.scrollBack.length;
        this.sbIdx = this.sbCurIdx;
        this.print('>' + t, true);
        this.edit.value = '';
        this.exec(t);
        break;
      }
    }
  }
}
