// Port of C_Config: the settings data plSettingsData (6 pages, 1-based like Lingo), read from and written to the
// profile text DEF.ConfigFile, and the key code table DOC.Keycodes.
// Plugin run mode (ReadConfigFile / WriteConfigFile): the defaults are DEF.ConfigDefault; the saved prefs file
// "phosphor_beta2.txt" (cFileIO.ReadPref / WritePref, here localStorage) is only used when its [Engine] AutoLoadConfig
// is 1 and its [Application] Build matches.
import { cNetwork } from './net';

const PREF_NAME = 'phosphor_beta.txt'; // pConfigFileName: txtAppName ("PHOSPHOR BETA") lower case, spaces -> "_"

/** ReadProfileString(section, key, member): "" when missing */
export function readProfileString(text: string, section: string, key: string) {
  let sec = '';
  for (const l of text.split(/\r?\n/)) {
    const m = l.match(/^\s*\[(.*)\]/); if (m) { sec = m[1]; continue; }
    if (sec !== section) continue;
    const kv = l.match(/^\s*([^:=;]+?)\s*=\s?(.*)$/);
    if (kv && kv[1] === key) return kv[2].trimEnd();
  }
  return '';
}
/** WriteProfileString(section, key, value, member): replaces the line, or appends it to the section */
export function writeProfileString(text: string, section: string, key: string, value: string) {
  const lines = text.split(/\r?\n/); let sec = '', last = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*\[(.*)\]/); if (m) { sec = m[1]; continue; }
    if (sec !== section) continue;
    if (lines[i].trim()) last = i;
    const kv = lines[i].match(/^\s*([^:=;]+?)\s*=/);
    if (kv && kv[1] === key) { lines[i] = `${key} = ${value}`; return lines.join('\n'); }
  }
  if (last < 0) { lines.push('', `[${section}]`); last = lines.length - 1; }
  lines.splice(last + 1, 0, `${key} = ${value}`);
  return lines.join('\n');
}

/** [section, key] of plSettingsData[page][i] (GetSettings / SaveSettings) */
const KEYS: [string, string][][] = [[],
  [['', ''], ...['MoveForward', 'MoveBackward', 'StrafeLeft', 'StrafeRight', 'Jump', 'Crouch', 'Walk', 'TurnLeft', 'TurnRight', 'LookUp', 'LookDown',
    'Fire', 'AltFire', 'NextWeapon', 'PrevWeapon', 'Weapon1', 'Weapon2', 'Weapon3', 'Weapon4', 'Weapon5', 'Activate', 'UseItem', 'NextItem', 'PrevItem',
    'Talk', 'Taunt', 'MouseSensitivity', 'InvertMouse', 'MouseSmoothing', 'ViewBob'].map(k => ['Controls', k] as [string, string]),
  ['Engine', 'AutoLoadConfig'], ['Engine', 'ShowConsole']],
  [['', ''], ...['Renderer', 'Resolution', 'DisplayMode', 'Depthbuffer', 'TextureQuality', 'ParticleFX', 'DecalFX', 'CoronaFX', 'Lightmap'].map(k => ['Video', k] as [string, string])],
  [['', ''], ...['SoundDevice', 'Volume', 'VolumeMP3', 'Mute', 'PositionalEffects', 'EnableMP3', 'TrackURL1', 'TrackURL2', 'TrackURL3', 'TrackURL4', 'TrackURL5', 'BufferMP3'].map(k => ['Audio', k] as [string, string])],
  [['', ''], ...['PlayerName', 'Spectator', 'PlayerClass', 'PlayerSkin', 'Bots', 'SkillLevel', 'BotClass', 'GameType', 'FragLimit', 'TimeLimit', 'PlayerTags'].map(k => ['Game', k] as [string, string])],
  [['', ''], ...['NetworkMode', 'ServerIP', 'ServerPort', 'UDP', 'Password', 'HostName', 'HostPassword', 'HostPublish'].map(k => ['Network', k] as [string, string]),
  ['', ''], ['', ''], ['', ''], ['Network', 'HostMaxPlayer']], // 9..11: LocalIP, InternetIP, RemoteHostName come from cNetwork
  []];

/** DOC.Keycodes: Director key names and their Mac key codes (SHIFT .. MOUSE2 are the C_Input pseudo codes 1001..1005) */
export const KEY_CODES: [string, number][] = [];
/** browser KeyboardEvent.code -> Director key name (port-side: Director used Mac key codes) */
const CODE_NAME: Record<string, string> = {
  Backquote: '`', Minus: '-', Equal: 'EQUAL', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: 'COMMA', Period: '.', Slash: '/',
  Backslash: '\\', Space: 'SPACE', Tab: 'TAB', Enter: 'ENTER', Backspace: 'BACKSPACE', ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT',
  Insert: 'INSERT', Home: 'HOME', PageUp: 'PAGEUP', Delete: 'DELETE', End: 'END', PageDown: 'PAGEDOWN', Escape: 'ESC',
  NumpadDivide: 'NUM/', NumpadMultiply: 'NUM*', NumpadSubtract: 'NUM-', NumpadAdd: 'NUM+', NumpadDecimal: 'NUM.', NumpadEnter: 'ENTER',
  ShiftLeft: 'SHIFT', ShiftRight: 'SHIFT', ControlLeft: 'CTRL', ControlRight: 'CTRL', AltLeft: 'ALT', AltRight: 'ALT',
};
/** the Director key name of a key event ("" when the key has none) */
/** the key names of DOC.KeyCodes (item 1 of each line) */
export const keyCodeNames = () => KEY_CODES.map(k => k[0]);
export function keyName(code: string) {
  let m;
  if ((m = code.match(/^Key([A-Z])$/))) return m[1];
  if ((m = code.match(/^Digit(\d)$/))) return m[1];
  if ((m = code.match(/^Numpad(\d)$/))) return 'NUM' + m[1];
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  return CODE_NAME[code] ?? '';
}

export class Config {
  /** member("DEF.ConfigFile").text */
  configFile = '';
  pbAutoLoadConfig = false;
  plSettingsData: string[][] = [];
  private pbSettingsApplied = false;

  constructor(private configDefault: string, keyCodes: string) {
    for (const l of keyCodes.split(/\r?\n/)) {
      const i = l.lastIndexOf(','); if (i < 0) continue;
      KEY_CODES.push([l.slice(0, i), Number(l.slice(i + 1))]);
    }
  }
  /** ReadConfigFile (plugin run mode) */
  readConfigFile() {
    this.pbAutoLoadConfig = false;
    this.configFile = this.configDefault;
    const t = localStorage.getItem(PREF_NAME);
    if (t !== null) {
      this.pbAutoLoadConfig = Number(readProfileString(t, 'Engine', 'AutoLoadConfig')) === 1;
      const build = readProfileString(t, 'Application', 'Build');
      if (this.pbAutoLoadConfig && build === readProfileString(this.configDefault, 'Application', 'Build')) this.configFile = t;
    }
  }
  /** member("DEF.ConfigFile").text = member("DEF.ConfigDefault").text */
  resetDefault() { this.configFile = this.configDefault; }
  writeConfigFile() { localStorage.setItem(PREF_NAME, this.configFile); return PREF_NAME; }
  /** ApplyConfigurationSettings: once, at the first F_Start */
  applyConfigurationSettings(apply: (pages: number[]) => void) {
    if (this.pbSettingsApplied) return;
    this.pbSettingsApplied = true;
    this.getSettings();
    apply([0, 1, 1, 1, 1, 1, 1]);
  }
  /** GetSettings */
  getSettings() {
    this.plSettingsData = KEYS.map(p => p.map(([s, k]) => s ? readProfileString(this.configFile, s, k) : ''));
    const d = this.plSettingsData;
    d[5][9] = cNetwork.pLocalIP; d[5][10] = cNetwork.pInternetIP; d[5][11] = ''; // cNetwork #LOCALIP, #INTERNETIP, #REMOTEHOSTNAME
    if (/Mac/.test(navigator.platform) && d[2][1].startsWith('directX')) d[2][1] = 'openGL';
    d[2][2] = viewportSizeString(); // cEngine.GetViewportSizeString()
    if (d[5][2] === 'default') d[5][2] = '0.0.0.0';
    if (d[5][3] === 'default') d[5][3] = '1626';
    if (d[5][4] === 'default') d[5][4] = '0';
  }
  /** IsMultiplayerGame */
  isMultiplayerGame() { return ['Client', 'Server', 'LAN Client', 'LAN Server'].includes(this.plSettingsData[5]?.[1]); }
  /** NeedToGetInternetIP */
  needToGetInternetIP() { return cNetwork.pInternetIP === '0.0.0.0' && this.isMultiplayerGame(); }
  /** SetInternetIP */
  setInternetIP(ip: string) { this.plSettingsData[5][10] = ip; cNetwork.pInternetIP = ip; }
  /** SaveSettings: plSettingsData into DEF.ConfigFile, then WriteConfigFile */
  saveSettings() {
    let t = this.configFile;
    KEYS.forEach((p, page) => p.forEach(([s, k], i) => { if (s) t = writeProfileString(t, s, k, this.plSettingsData[page][i] ?? ''); }));
    this.configFile = t;
    return this.writeConfigFile();
  }
  /** KeyCodeToString: the first name of the code; " " reads "SPACE" */
  static keyCodeToString(code: number) {
    const k = KEY_CODES.find(e => e[1] === code)?.[0] ?? '';
    return k === ' ' ? 'SPACE' : k;
  }
  /** FilterDisplayString: at most aMaxLen chars, RETURN and TAB become spaces */
  static filterDisplayString(s: string, maxLen: number) { return s.slice(0, maxLen).replace(/[\r\n\t]/g, ' '); }
}

/** cEngine.GetViewportSizeString: the 3D viewport, here the window */
export const viewportSizeString = () => `${innerWidth}x${innerHeight}`;
