// Port of C_Command: the console commands. Exec reads the words of the line like Lingo (cmd.word[n]); commands that
// only make sense in Director (msgwin, idlehandlerperiod, _player, drawrect, setaa, vidtex) answer like the plug-in
// would or say what the browser has instead. cGame.EnforceNetworkGame sets pbLocked in a network game (and "reset"
// calls it with #CLIENT): the cheats go and the player physics are restored.

/** what the commands reach of the game (main.ts) */
export interface CommandHost {
  print(t: string): void;
  appName: string; version: string;
  fps(): number; frameTime(): number;
  graphics(): string; systemReport(): string;
  switchState(s: 'editor' | 'Run' | 'pause' | 'settings' | 'menu'): void;
  fov: number;
  brightness: number;
  lightMap(layer: string, on?: boolean): string;
  renderStyle(wire: boolean): void;
  barrier(mapModel: boolean): void; volumes(show: boolean): void;
  timeDilation: number; maxFps: number;
  spectate(): void;
  cheat(c: 'GOD' | 'BUDDHA' | 'ghost', on: boolean): void;
  masterVolume: number; positional: boolean; mute(on: boolean): void;
  physics: { ground: { speed: number; accel: number; friction: number }; air: { speed: number; accel: number; friction: number };
    water: { speed: number; accel: number; friction: number }; gravity: number; jumpVelocity: number };
  setJump(gravity: number, jumpVelocity: number): void;
  /** cNetwork (the server commands) */
  readonly network?: { pmode: string; getPlayerList(): string; kickPlayer(i: number): void; banPlayer(i: number): void; banIP(ip: string): void; plBannedIP: string[] };
  /** cMap.ScaleMap(aScale) */
  scaleMap(sc: number): void;
  /** cInput.TemporarilyDisableKey(cInput.KEY_TALK) */
  disableTalkKey(): void;
  /** cGame.EnforceNetworkGame(aNetworkMode) */
  enforceNetworkGame(mode: 'none' | 'CLIENT' | 'SERVER'): void;
  lookSpeed: { yaw: number; pitch: number };
  position(): string;
  weaponCount(): number; weaponGet(idx: number, max: number): void;
  pickupRadius: number;
  config: { save(): string; autoload(v: string): void; reset(): void; preset(p: string): void; bind(cmd: string, key: string): void; keyNames(): string[] };
  bots(): { setSkill(v: number): void; attackInterval: number; switchWeapon(v: number): void; skin(v?: number): void; cls(v?: number): void; proxy(on: boolean): void; cmd(c: string): void; debug(v: number): void }[];
  restartLevel(): void;
  lifespan: string;
}

const PLAYER_INPUT = ['MoveForward', 'MoveBackward', 'StrafeLeft', 'StrafeRight', 'Jump', 'Crouch', 'Walk', 'TurnLeft', 'TurnRight', 'LookUp', 'LookDown', 'Fire', 'AltFire',
  'NextWeapon', 'PrevWeapon', 'Weapon1', 'Weapon2', 'Weapon3', 'Weapon4', 'Weapon5', 'Activate', 'UseItem', 'NextItem', 'PrevItem', 'Talk'];
const LOCKED = ['groundspeed', 'groundaccel', 'groundfriction', 'airspeed', 'airaccel', 'airfriction', 'waterspeed', 'wateraccel', 'waterfriction', 'jumpvelocity',
  'gravity', 'fov', 'wire', 'time', 'god', 'buddha', 'ghost', 'msgwin', 'editor', 'settings', 'pause', 'bot', 'weapon'];

/** Lingo value() of a word: a number, or VOID */
const value = (w: string) => { if (w === '') return undefined; const n = Number(w); return Number.isFinite(n) ? n : undefined; };
/** Lingo string(float): 4 decimals */
const fl = (n: number) => Number.isInteger(n) ? String(n) : n.toFixed(4);

export class Command {
  pbAdminMode = false; pbLocked = false; private welcome = 0;
  constructor(readonly h: CommandHost) {}
  /** PrintMsg(#WELCOME): once */
  printWelcome() { if (++this.welcome === 1) { this.h.print(''); this.h.print(`Welcome to ${this.h.appName}, type help or ? for list of commands.`); } }

  exec(cmd: string) {
    const h = this.h, p = (t: string) => h.print(t), words = cmd.trim().split(/\s+/).filter(Boolean), w = (i: number) => words[i - 1] ?? '';
    const bNull = w(2) === '', bNull2 = w(3) === '', v2 = value(w(2)) ?? 0;
    if (w(1) === 'login') this.pbAdminMode = w(2) === 'cathoderay'; // (prints "ok" below)
    if (w(1) === 'login' && this.pbAdminMode) p('ok');
    if (this.pbLocked && !this.pbAdminMode && LOCKED.includes(w(1))) { p('command disabled during multiplayer game'); return; }
    const num = (get: () => number, set: (v: number) => void, name: string) => { if (bNull) p(`${name} = ${fl(get())}`); else set(v2); };
    switch (w(1)) {
      case 'help': case '?': {
        const t: string[] = [];
        if (w(2) === '') t.push('PHOSPHOR CONSOLE COMMANDS (GENERAL):', '  version  stats  graphics  cpu  os  sysreport  msgwin', '  editor  settings  menu  run  pause  reset  quit',
          '  usage: command <value>', '         - commands that take a parameter denoted by [default]', '         - issuing command with no parameter returns current value',
          '  for help on additional commands: help [engine/player/bot/weapon/item/config/server]', '');
        else switch (w(2)) {
          case 'engine': t.push('ENGINE COMMANDS:', '  fov [68]  brightness [100]  basemap/shadowmap/lightmap [1]  setaa [0]  solid  wire', '  god  nogod  buddha  nobuddha  ghost  noghost  fly  nofly',
            '  time [1.0]  maxfps [120]  benchmark [demo]  spectate', '  volume [255]  positional [1]  mute  unmute', '  vidtex [play/stop/rate] [value]'); break;
          case 'player': t.push('PLAYER COMMANDS:', '  gravity [950]  jumpvelocity [360]', '  groundspeed [400]  groundaccel [50]  groundfriction [5]', '  airspeed [400]     airaccel [5]      airfriction [0]',
            '  waterspeed [200]   wateraccel [50]   waterfriction [10]', '  lookspeedyaw [0.15]  lookspeedpitch [0.15]  position'); break;
          case 'bot': t.push('BOT COMMANDS:', 'syntax: bot [index/all] [command] [value]):', '  timer  weapon  skin'); break;
          case 'weapon': t.push('WEAPON COMMANDS:', 'syntax: weapon [index/all] [command] [value]):', '  get'); break;
          case 'item': t.push('ITEM COMMANDS:', '  not implemented (DEBUG ONLY)'); break;
          case 'config': t.push('CONFIG COMMANDS:', '  not implemented (use Settings instead)'); break;
          case 'server': t.push('SERVER COMMANDS:', '  showplayers  showbanned  clearbanned', '  kick [index]  ban [index]'); break;
        }
        p(t.join('\n')); break;
      }
      case 'version': p(`${h.appName} build: ${h.version}`); break;
      case 'stats': p(`frames/sec: ${Math.round(h.fps())}  frametime: ${fl(h.frameTime())}`); break;
      case 'graphics': p(h.graphics()); break;
      case 'cpu': {
        p('CPU benchmark not available'); // (no Buddy API Xtra)
        const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
        p(`${mem ? mem * 1024 : 'unknown'} MB system memory`); break;
      }
      case 'os': p(`OS: ${navigator.platform} ${navigator.userAgent}`); break;
      case 'sysreport': navigator.clipboard?.writeText(h.systemReport()).catch(() => {}); p('System Information report copied into clipboard'); break;
      case 'msgwin': if (bNull) p('_player.debugPlaybackEnabled = 0'); break; // (no message window in the browser)
      case 'editor': h.switchState('editor'); break;
      case 'settings': h.switchState('settings'); break;
      case 'menu': h.switchState('menu'); break;
      case 'run': h.disableTalkKey(); h.switchState('Run'); break;
      case 'pause': h.switchState('pause'); break;
      case 'reset': h.enforceNetworkGame('CLIENT'); break;
      case 'quit': window.close(); break; // (Plugin: CloseGameWindow() of the page)
      case 'moviepath': p(`"${location.origin}/"`); break;
      case 'moviename': p(`"${location.pathname}"`); break;
      case 'fov': num(() => h.fov, v => { h.fov = Math.max(0, Math.min(180, v)); }, 'fov'); break;
      case 'brightness': if (bNull) p(`base texture brightness = ${Math.round(h.brightness)}`); else h.brightness = v2; break;
      case 'basemap': case 'shadowmap': case 'lightmap': case 'shadowlightmap':
        if (bNull) p(h.lightMap(''));
        else if (v2 === 0 || v2 === 1) p(h.lightMap(w(1), v2 === 1));
        break;
      case 'setaa': if (bNull) p('0 #none'); break; // (WebGL: antialiasing is chosen when the context is made)
      case 'rezswitchinfo': p(`cEngine.pDisplayMode=#${document.fullscreenElement ? 'fullscreen' : 'windowed'}`); break;
      case 'solid': h.renderStyle(false); break;
      case 'wire': h.renderStyle(true); break;
      case 'bar': if (w(2) === 'normal') h.barrier(false); else if (w(2) === 'mapmodel') h.barrier(true); break;
      case 'vol': if (w(2) === 'show') h.volumes(true); else if (w(2) === 'hide') h.volumes(false); break;
      case 'time': if (bNull) p(`time dilation = ${fl(h.timeDilation)}`); else h.timeDilation = Math.max(0.01, v2); break;
      case 'maxfps': if (bNull) p(`max fps = ${h.maxFps}`); else if (v2 > 0) h.maxFps = v2; break;
      case 'autofps': if (bNull) p('auto fps is not enabled'); break;
      case 'networktweak': break;
      case 'idlehandlerperiod': if (bNull) p('the idleHandlerPeriod = 0'); else if (v2 < 0) p('value must be greater or equal to zero'); break;
      case 'vidtex': p('video texture not allowed in this build'); break;
      case 'spectate': h.spectate(); break;
      case 'god': h.cheat('GOD', true); break; case 'nogod': h.cheat('GOD', false); break;
      case 'buddha': h.cheat('BUDDHA', true); break; case 'nobuddha': h.cheat('BUDDHA', false); break;
      case 'ghost': h.cheat('ghost', true); break; case 'noghost': h.cheat('ghost', false); break;
      case 'fly': case 'nofly': p('not implemented'); break;
      case 'volume': if (bNull) p(`master volume = ${h.masterVolume}`); else h.masterVolume = v2; break;
      case 'positional': if (bNull) p(`positional audio = ${h.positional ? 1 : 0}`); else h.positional = v2 !== 0; break;
      case 'mute': h.mute(true); break; case 'unmute': h.mute(false); break;
      case 'gravity': num(() => h.physics.gravity, v => h.setJump(v, h.physics.jumpVelocity), 'gravity'); break;
      case 'jumpvelocity': num(() => h.physics.jumpVelocity, v => h.setJump(h.physics.gravity, v), 'jumpvelocity'); break;
      case 'groundspeed': num(() => h.physics.ground.speed, v => { h.physics.ground.speed = v; }, 'groundspeed'); break;
      case 'groundaccel': num(() => h.physics.ground.accel, v => { h.physics.ground.accel = v; }, 'groundaccel'); break;
      case 'groundfriction': num(() => h.physics.ground.friction, v => { h.physics.ground.friction = v; }, 'groundfriction'); break;
      case 'airspeed': num(() => h.physics.air.speed, v => { h.physics.air.speed = v; }, 'airspeed'); break;
      case 'airaccel': num(() => h.physics.air.accel, v => { h.physics.air.accel = v; }, 'airaccel'); break;
      case 'airfriction': num(() => h.physics.air.friction, v => { h.physics.air.friction = v; }, 'airfriction'); break;
      case 'waterspeed': num(() => h.physics.water.speed, v => { h.physics.water.speed = v; }, 'waterspeed'); break;
      case 'wateraccel': num(() => h.physics.water.accel, v => { h.physics.water.accel = v; }, 'wateraccel'); break;
      case 'waterfriction': num(() => h.physics.water.friction, v => { h.physics.water.friction = v; }, 'waterfriction'); break;
      case 'lookspeedyaw': num(() => h.lookSpeed.yaw, v => { h.lookSpeed.yaw = v; }, 'lookspeedyaw'); break;
      case 'lookspeedpitch': num(() => h.lookSpeed.pitch, v => { h.lookSpeed.pitch = v; }, 'lookspeedpitch'); break;
      case 'position': p(`player position/rotation: ${h.position()}`); break;
      case 'weapon': {
        const n = h.weaponCount(), [b, e] = w(2) === 'all' ? [1, n] : [value(w(2)) ?? 0, value(w(2)) ?? 0];
        for (let i = b; i <= e; i++) if (i > 0 && i <= n && w(3) === 'get') h.weaponGet(i, value(w(4)) ?? 0);
        break;
      }
      case 'item':
        if (w(2) === 'radius') {
          if (bNull2) p(`pickup radius = ${h.pickupRadius}`);
          else { const r = value(w(3)) ?? 0; if (r <= 120) h.pickupRadius = r; else p('max radius = 120'); }
        }
        break;
      case 'config':
        switch (w(2)) {
          case 'help': case '?':
            p(['CONFIGURATION COMMANDS:', '  config default', '  config loadpreset {WASD/CURSOR/WALKTHROUGH}', '  config autoload [0]', '  config save',
              '  config emulatemouselook [0]', '  config bind {showcommands/showkeys}', '  config bind {command} {key}'].join('\n')); break;
          case 'save': p(`config saved as: ${h.config.save()}`); p('  typically in: the browser\'s local storage of this site'); break;
          case 'autoload': h.config.autoload(w(3)); break;
          case 'default': h.config.reset(); break;
          case 'loadpreset': if (['WASD', 'CURSOR', 'WALKTHROUGH'].includes(w(3))) h.config.preset(w(3)); break;
          case 'bind': {
            if (w(3) === 'showcommands') {
              let t = ''; for (const c of PLAYER_INPUT) { t += c + ' '; if (['Walk', 'AltFire', 'Weapon5'].includes(c)) t += '\n'; } p(t);
            } else if (w(3) === 'showkeys') {
              let t = ''; for (const k of h.config.keyNames()) { t += k + ' '; if ([']', 'ENTER', 'ESC'].includes(k)) t += '\n'; } p(t);
            }
            if (words.length === 4) { const id = PLAYER_INPUT.indexOf(w(3)); if (id >= 0) h.config.bind(PLAYER_INPUT[id], w(4)); }
            break;
          }
        }
        break;
      case 'bot': {
        const bots = h.bots(), [b, e] = w(2) === 'all' ? [1, bots.length] : [value(w(2)) ?? 0, value(w(2)) ?? 0];
        for (let i = b; i <= e; i++) {
          if (i < 1 || i > bots.length) continue;
          const bot = bots[i - 1], val = value(w(4)) ?? 0;
          switch (w(3)) {
            case 'ai': bot.setSkill(Math.max(1, Math.min(5, val))); break;
            case 'timer': bot.attackInterval = Math.max(0.1, val); break;
            case 'weapon': bot.switchWeapon(Math.max(2, Math.min(5, val))); break;
            case 'skin': bot.skin(w(4) === '' ? undefined : val); break;
            case 'class': bot.cls(w(4) === '' ? undefined : val); break;
            case 'proxy': if (val === 0 || val === 1) bot.proxy(val === 1); break;
            case 'debug': bot.debug(val); break; // M_UtilBot.SetBotDebug(value(word 4), botIdx, botIdx)
            case 'idle': bot.cmd('idle'); break; case 'stand': bot.cmd('STAND'); break; case 'run': bot.cmd('RUNNAVNETWORK'); break;
          }
        }
        break;
      }
      case 'benchmark': p('not implemented'); break;
      case 'server': { // cNetwork (only the host)
        const n = h.network;
        if (n?.pmode !== 'SERVER') { p('server commands restricted to Host (Network Mode = Server or LAN Server)'); break; }
        const idx = value(w(3)) ?? 0; // value(cmd.word[3])
        switch (w(2)) {
          case 'showplayers': p(n.getPlayerList()); break;
          case 'kick': n.kickPlayer(idx); break;
          case 'ban': n.banPlayer(idx); break;
          case 'clearbanned': n.banIP('CLEAR'); break;
          case 'showbanned': for (const ip of n.plBannedIP) p(ip); break;
        }
        break;
      }
      case 'dir': p("this isn't DOS!"); break;
      case 'loadmap': h.restartLevel(); break; // (one map: cGame.SetLevel(n, #RELOAD) reloads it)
      case 'scalemap': { // cMap.ScaleMap; pMapBaseScale is never set in the original (VOID): the port restores scale 1
        const sc = value(w(2)) ?? 0;
        if (sc > 0) h.scaleMap(sc); else { h.scaleMap(1); p('map restored to base scale = <Void>'); }
        break;
      }
      case 'lifespan': p(`build lifespan = ${h.lifespan} days`); break;
    }
  }
}
