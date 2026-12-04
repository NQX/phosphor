// Port of M_Security (MD5, GenerateKey) and F_Security (the "Security" frame between F_PreLoader and "Load").
// F_Security picks its checks by _system.environmentPropList.runMode: "Author" passes at once, "Projector" (the
// stand-alone build) only checks the expiration date, "Plugin" (Shockwave in a web page) also checks that the movie came
// from www.rasterwerks.com / phosphorgame.com and asks <moviePath>security.asp for MD5(sw9 & "r4st3r8urn").
// The port runs as "Projector": as "Plugin" the domain check fails on every other server and the failure handler (Boom)
// erases the cast, so the game could not run anywhere (rasterwerks.com and its security.asp are gone). The plugin steps
// are ported all the same. With pbNeverExpire = 1 the expiration check always passes. Holding SHIFT while it loads
// shows the "SECURITY CHECK" text over the stage and the alert "Security Check passed, press OK to continue".

/** MD5 as M_Security computes it: the standard digest, written by its own hex routine (a word of 0 comes out as
 *  "f" + "ff" + "ff" + "ff", as the Lingo does with bitNot(0) = -1; the other words give the usual hex) */
export function md5(input: string) {
  const bytes = Array.from(input, ch => ch.charCodeAt(0) & 255); // charToNum, bitAnd 255
  const words = md5Words(bytes), hex = '0123456789abcdef';
  let out = '';
  for (let I of words) {
    if (I > 0) {
      for (let n = 1; n <= 4; n++) {
        const j = I % 16; I = Math.trunc(I / 16);
        const k = I % 16; I = Math.trunc(I / 16);
        out += hex.charAt(k) + hex.charAt(j);
      }
      continue;
    }
    I = ~I;
    for (let n = 1; n <= 4; n++) {
      const j = I % 16; I = Math.trunc(I / 16);
      const k = I % 16; I = Math.trunc(I / 16);
      out += hex.charAt(15 - k) + hex.charAt(15 - j); // char (16 - k), char (16 - j): out of range is EMPTY
    }
  }
  return out;
}
/** the four state words (a, b, c, d) as signed 32-bit integers */
function md5Words(bytes: number[]) {
  const len = bytes.length, nBlocks = ((len + 8) >>> 6) + 1, x = new Int32Array(nBlocks * 16);
  for (let i = 0; i < len; i++) x[i >> 2] |= bytes[i] << ((i % 4) * 8);
  x[len >> 2] |= 0x80 << ((len % 4) * 8);
  x[nBlocks * 16 - 2] = len * 8;
  const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);
  let a = 1732584193, b = -271733879, c = -1732584194, d = 271733878;
  for (let blk = 0; blk < x.length; blk += 16) {
    const oa = a, ob = b, oc = c, od = d;
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const s = S[(i >> 4) * 4 + (i % 4)], t = (a + f + K[i] + x[blk + g]) | 0;
      a = d; d = c; c = b; b = (b + ((t << s) | (t >>> (32 - s)))) | 0;
    }
    a = (a + oa) | 0; b = (b + ob) | 0; c = (c + oc) | 0; d = (d + od) | 0;
  }
  return [a, b, c, d];
}

/** GenerateKey: aLength characters from ASCII 33..126, without the double quote (34 -> 33) */
export function generateKey(length: number) {
  let s = '';
  for (let i = 1; i <= length; i++) {
    let n = 32 + 1 + Math.floor(Math.random() * (126 - 32)); // 32 + random(94)
    if (n === 34) n = 33;
    s += String.fromCharCode(n);
  }
  return s;
}

type Step = 'CHECKWINDOWLIST' | 'CHECKEXPIRE' | 'CHECKDOMAIN' | 'INITCHECKSERVER' | 'CHECKSERVER' | 'CHECKPASSED' | 'FAILED';
let shiftDown = false;
addEventListener('keydown', e => { shiftDown = e.shiftKey; });
addEventListener('keyup', e => { shiftDown = e.shiftKey; });

/** F_Security: resolves when the frame goes on to "Load" (a failed check never does) */
export function fSecurity(fields: { txtVersion: string; txtURL?: string; txtBuildLifeSpan: string }, runMode: 'Author' | 'Projector' | 'Plugin' = 'Projector', moviePath = location.href.replace(/[^/]*$/, '')) {
  return new Promise<void>(resolve => {
    const pbReleaseBuild = true, pbNeverExpire = true;
    let pbCheckExpireOnly = false, step: Step = 'CHECKPASSED';
    switch (runMode) {
      case 'Author': step = 'CHECKPASSED'; break;
      case 'Projector': if (pbReleaseBuild) { step = 'CHECKEXPIRE'; pbCheckExpireOnly = true; } else step = 'CHECKPASSED'; break;
      case 'Plugin': step = pbReleaseBuild ? 'CHECKEXPIRE' : 'CHECKPASSED'; break;
    }
    let netTry = 0, param = '', net: { done: boolean; ok: boolean; text: string } | null = null, pass = false;
    // sprite(12): the status text, full stage while SHIFT was down
    const out = document.createElement('div');
    out.style.cssText = 'position:fixed;inset:0;z-index:100;color:#fff;font:12px/14px Arial,Helvetica,sans-serif;white-space:pre;padding:2px;pointer-events:none';
    out.textContent = 'SECURITY CHECK\n\n';
    const show = shiftDown;
    if (show) document.body.append(out);
    const print = (type: Step | 'CHECKSERVERNORESPONSE', ok?: boolean, info = '') => {
      const t: Record<string, string> = {
        CHECKWINDOWLIST: `WindowList check ${ok ? 'passed' : 'failed'}`, CHECKEXPIRE: `Expiration check ${ok ? 'passed' : 'failed'}`,
        CHECKDOMAIN: `Domain check ${ok ? 'passed' : 'failed'}`, INITCHECKSERVER: 'Initiating server check: ' + info,
        CHECKSERVER: `Server check ${ok ? 'passed' : 'failed'}: ${info}`, CHECKSERVERNORESPONSE: 'Server check failed: no response from server',
      };
      out.textContent += (t[type] ?? '') + '\n';
    };
    const checkForExpiration = (lifeSpan: number) => {
      const s = fields.txtVersion, p1 = s.indexOf('/') + 1, p2 = s.indexOf('/', p1) + 1; // ExtractDateFromString (1-based positions)
      const i = p1 - 2 < 1 ? 1 : p1 - 2, num = (a: number, b: number) => parseInt(s.slice(a - 1, b)) || 0;
      const build = new Date(num(p2 + 1, p2 + 4), num(i, p1 - 1) - 1, num(p1 + 1, p2 - 1)), now = new Date(new Date().toDateString());
      const elapsed = Math.round((now.getTime() - build.getTime()) / 86400000);
      return pbNeverExpire ? true : elapsed <= lifeSpan;
    };
    const checkPath = () => {
      const d = '.', c = ':';
      const urls = ['//www.rasterwerks.com/', '//www1.rasterwerks.com/', '//www2.rasterwerks.com/', '//rasterwerks.com/', '//www.phosphorgame.com/',
        '//phosphorgame.com/', '//24' + d + '126' + d + '198' + d + '11' + c + '49152/', '//169' + d + '53' + d + '25' + d + '150/'];
      if (moviePath.slice(0, 5).toUpperCase() !== 'HTTP:') return false;
      return urls.some(u => moviePath.slice(5, 5 + u.length).toLowerCase() === u);
    };
    const fail = (type: Step | 'CHECKSERVERNORESPONSE') => {
      let s = (fields.txtURL ?? '') + '\n' + fields.txtVersion + '\n\n';
      switch (type) {
        case 'CHECKWINDOWLIST': step = 'FAILED'; return; // Boom, _movie.halt()
        case 'CHECKEXPIRE': s += 'This beta build has expired.\n'; break; // (msgId 3)
        case 'CHECKDOMAIN': s = 'This version must be launched from a licensed server.\n'; break;
        case 'CHECKSERVER': s += 'Unable to validate server. Try reloading page in web browser.\n'; break;
        case 'CHECKSERVERNORESPONSE': s += 'No response from server.\n'; break;
      }
      s += '\nPlease check http://www.rasterwerks.com for latest version.';
      step = 'FAILED'; // Boom: the casts are erased, nothing can go on
      alert(s);
    };
    let timer = 0, prev = performance.now();
    const exitFrame = () => {
      const now = performance.now(); timer += (now - prev) / 1000; prev = now;
      if (timer > 0.25) { // pStepInterval
        timer = 0;
        switch (step) {
          case 'CHECKWINDOWLIST': print('CHECKWINDOWLIST', true); step = 'CHECKEXPIRE'; break; // (the windowList is [])
          case 'CHECKEXPIRE':
            if (checkForExpiration(parseFloat(fields.txtBuildLifeSpan) || 0)) { print('CHECKEXPIRE', true); step = pbCheckExpireOnly ? 'CHECKPASSED' : 'CHECKDOMAIN'; }
            else { print('CHECKEXPIRE', false); fail('CHECKEXPIRE'); }
            break;
          case 'CHECKDOMAIN':
            if (checkPath()) { print('CHECKDOMAIN', true); step = 'INITCHECKSERVER'; } else { print('CHECKDOMAIN', false); fail('CHECKDOMAIN'); }
            break;
          case 'INITCHECKSERVER': {
            netTry++;
            param = new URLSearchParams(location.search).get('sw9') ?? ''; // externalParamValue("sw9")
            const n: { done: boolean; ok: boolean; text: string } = { done: false, ok: false, text: '' }; net = n;
            fetch(moviePath + 'security.asp', { method: 'POST', body: new URLSearchParams({ code: param }) }) // postNetText
              .then(r => r.text().then(t => { n.ok = r.ok; n.text = t; })).catch(() => {}).finally(() => { n.done = true; });
            print('INITCHECKSERVER', true, param); step = 'CHECKSERVER';
            break;
          }
          case 'CHECKSERVER':
            if (!net?.done) break;
            if (net.ok) {
              if (net.text === md5(param + 'r4st3r8urn')) { print('CHECKSERVER', true, net.text); step = 'CHECKPASSED'; }
              else { print('CHECKSERVER', false, net.text); fail('CHECKSERVER'); }
            } else if (netTry < 10) step = 'INITCHECKSERVER';
            else { print('CHECKSERVERNORESPONSE'); fail('CHECKSERVERNORESPONSE'); }
            break;
          case 'CHECKPASSED':
            pass = true;
            if (show) alert('Security Check passed, press OK to continue');
            break;
        }
      }
      if (pass) { out.remove(); resolve(); return; } // go("Load")
      setTimeout(exitFrame, 1000 / 60); // go(the frame)
    };
    exitFrame();
  });
}
