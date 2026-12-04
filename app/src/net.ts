// cNetwork as the older single player parts read it (main.ts points it at network.ts, the port of C_Network) and
// C_NetText (getNetText with a 20 s time-out; the task #GetWANIP asks the "Internet IP" from a script of [Network]
// ScriptPath in base.ini). C_Network.pLocalIP is "192.168.1.1" (getNetAddressCookie: a browser cannot tell its LAN IP).
// The WAN IP scripts of the original lived on www.rasterwerks.com, which is gone; the multiuser relay serves the same
// scripts, and ScriptPath points there. A browser could not read another site's reply anyway (CORS): C_NetText only
// downloads from this site's own origin; any other URL ends in #error at once, without a request.

/** cNetwork: pmode (Network Mode), pLocalIP, pInternetIP */
export const cNetwork = { pmode: 'none', pLocalIP: '192.168.1.1', pInternetIP: '0.0.0.0' };

/** base.ini [Network] ScriptPath: "http://www.rasterwerks.com/script/" in the original; that server is gone, so it
 *  points to the same scripts on the multiuser relay (server/mu-server.mjs serves sv_remote_addr*.asp) */
export const SCRIPT_PATH = '/script/';

export class NetText {
  pState: 'idle' | 'DOWNLOADING' | 'READY' | 'error' | 'timeout' = 'idle';
  pTask: 'none' | 'GetWANIP' = 'none';
  pResultText = ''; pWANIP = ''; pURL = '';
  private timeOutTimer = 0; private readonly timeOutInterval = 20; private stamp = 0;
  private done = false; private result = '';
  private wanType = 1; private startKey = ''; private startKeyOffset = 0; private endKey = '';
  constructor(private scriptPath = SCRIPT_PATH) {}
  download(url: string) {
    this.stamp = performance.now(); this.timeOutTimer = 0; this.pURL = url; this.pState = 'DOWNLOADING';
    this.done = false; this.result = '';
    let sameOrigin = false;
    try { sameOrigin = new URL(url, location.href).origin === location.origin; } catch { /* (a bad URL) */ }
    if (!sameOrigin) { this.done = true; return; } // (netTextResult EMPTY)
    fetch(url).then(r => r.ok ? r.text() : '').catch(() => '').then(t => { this.result = t; this.done = true; });
  }
  step() {
    if (this.pState !== 'DOWNLOADING') return;
    const now = performance.now();
    this.timeOutTimer += (now - this.stamp) / 1000; this.stamp = now;
    if (this.timeOutTimer > this.timeOutInterval) { console.log('C_NetText.pState = #TIMEOUT, pURL=' + this.pURL); this.pState = 'timeout'; return; }
    if (!this.done) return;
    this.pResultText = this.result;
    if (this.pResultText === '') { console.log('C_NetText.pState = #ERROR, pURL=' + this.pURL); this.pState = 'error'; return; }
    if (this.pTask === 'GetWANIP') { this.parseWANIP(); this.pTask = 'none'; }
    this.pState = 'READY';
  }
  /** GetWANIP(aIdx): 1 and 2 are the scripts of ScriptPath, 3 and 4 public pages (all of them gone) */
  getWANIP(idx = 1) {
    this.wanType = idx;
    let url = '';
    switch (idx) {
      case 1: url = this.scriptPath + 'sv_remote_addr_text.asp'; this.startKey = 'REMOTE_ADDR:'; break;
      case 2: url = this.scriptPath + 'sv_remote_addr.asp'; break;
      case 3: url = 'http://www.broadbandreports.com/whois'; this.startKey = 'The IP that just fetched this page is<br>'; this.startKeyOffset = 0; this.endKey = '<br>'; break;
      case 4: url = 'http://www.mywanip.com/'; this.startKey = 'ipaddress'; this.startKeyOffset = 2; this.endKey = '</p>'; break;
    }
    this.pTask = 'GetWANIP';
    this.download(url);
  }
  private parseWANIP() {
    const t = this.pResultText;
    switch (this.wanType) {
      case 1: this.pWANIP = t.slice(this.startKey.length); break;
      case 2: this.pWANIP = t; break;
      default: {
        this.pWANIP = '';
        const s = t.indexOf(this.startKey);
        if (s >= 0) {
          const ip = t.slice(s + this.startKey.length + this.startKeyOffset).slice(0, 31), e = ip.indexOf(this.endKey);
          if (e >= 0) this.pWANIP = ip.slice(0, e);
        }
      }
    }
  }
}
