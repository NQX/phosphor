// ?view=map (default): player mode, ported C_Player (WASD, mouse, space, C, Shift, arrows; V free flight, R next spawn) | ?view=models
import { cNetwork } from './net';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { applyLightboxes, applyLightmaps, applyObjectLighting, createSky, enableMapTex, getLightMapMode, mapTexVisibility, setLightmapMode, setMapBrightness, updatePointLights } from './map';
import { setTextureQuality, textureQuality } from './texquality';
import { StatsPerf } from './stats';
import { Demo } from './demo';
import { WorldVidTex } from './vidtex';
import { LoadScreen } from './loader';
import { CONSOLE_HEIGHT, Console } from './console';
import { Command } from './command';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { CFG, Player, TriWorld } from './physics';
import { setupMapFx, type MapFx } from './fx';
import { DAMAGE_INTERVAL, NO_COLLIDE, PADS, SPAWNS, addExtras, inDamageVolume, surfaceType } from './level';
import { CameraZones, Sound, parseIni } from './sound';
import { HITHER, WEAPONS, setDecalOffset, WORLD_SOURCE, isMapModel, qEuler, random, randomWeapon, type Entity, type HitSource } from './combat';
import { CameraFx, MissileSys, SpawnFx, Weapon, loadTextureManifest, setFxLevels, tex } from './weapons';
import { ItemSys, type ItemOwner } from './items';
import { Hud, type PlayerStat } from './hud';
import { CoronaFx } from './flares';
import { Tags, type TagOwner } from './tags';
import { NavNet, binSpaceDef } from './navnet';
import { ActorProxy, Bot, type BotGame } from './bot';
import { ACTOR_CLASS, Actor, preloadActorClasses } from './actor';
import { Config, keyCodeNames, keyName, readProfileString, writeProfileString } from './config';
import { Menu, PausePanel, type MenuData } from './menu';
import { lingoInt } from './navnet';
import { Editor } from './editor';
import { fSecurity } from './security';
import { Network, ET, type NetGame } from './network';
import { NetLobby } from './lobby';
import { Server, type ServerEntity } from './server';
import { NetPlayer } from './netplayer';

const hud = document.getElementById('hud')!;
const view = new URLSearchParams(location.search).get('view') ?? 'map';
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8899aa);
scene.add(new THREE.AmbientLight(0xffffff, 2.5));
const sun = new THREE.DirectionalLight(0xffffff, 1.5);
sun.position.set(1, 2, 1.5); scene.add(sun);
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, HITHER, 60000); // C_Engine.SetDecalOffset: hither 1.0
const loader = new GLTFLoader();
const mixers: THREE.AnimationMixer[] = [];
let sky: THREE.Group | undefined;
let player: Player | undefined;
let fx: MapFx | undefined;
let weapon: Weapon | undefined, camFx: CameraFx | undefined, missiles: MissileSys | undefined, sound: Sound | undefined, zones: CameraZones | undefined;
/** model name -> shader name (for the footstep surface) */
const modelShader = new Map<string, string>();
let moverSndChannel = 0;
let items: ItemSys | undefined, gameHud: Hud | undefined;
// C_Player plHealth / plHealthMax: [1] health, [2] armor
const health = [0, 100, 0], healthMax = [0, 100, 100];
// cGame / cPlayer settings, set by C_Config.ApplySettings (the settings menu); with ?debug=1, ?bots=0..7 and ?skill=1..5 override them (port, for tests)
const qs = new URLSearchParams(location.search);
/** ?debug=1: the port's own development aids (debug HUD, keys V fly / R next spawn / H HUD, ?bots ?skill ?weapon ?spawn); off by default (not in the original) */
const DEBUG = qs.get('debug') === '1';
const cGame = { botCount: 3, botSkill: 5, botClass: 1, fragLimit: 10, timeLimit: 15, playerTags: true, spectator: false, multiplayer: false };
/** F_Main.pMultiPlayerPauseFlag: the pause of a network game, where the game goes on (#Run / #EndMatch) and only the own input stops */
let mpPause = false;
const BOT_SKILL_STRING = ['1 - Recruit', '2 - Soldier', '3 - Mercenary', '4 - Warrior', '5 - Champion']; // cGame.plEnumBotSkillString
let playerName = 'Default Player', playerClass = 1, playerSkin = 1;
let nav: NavNet | undefined, playerProxy: ActorProxy | undefined, botGame: BotGame | undefined;
/** clBot (all allocated bots, gBotPlayerAlloc) and the ones in the current game */
const botPool: Bot[] = [], bots: Bot[] = [], actors: Actor[] = [], entities: Entity[] = [];
/** clNetPlayer (gNetPlayerAlloc of them) and glNetPlayerID (1-based, [0] unused); the port builds the 7 a session can
 *  need while loading (C_Actor needs the class models, which load asynchronously), C_Game.AllocNetPlayers takes them */
const netPlayerPool: NetPlayer[] = [], netPlayers: NetPlayer[] = [], netPlayerIDs: string[] = [''], netActors: Actor[] = [];
let server: Server | undefined, network: Network | undefined;
/** DEF.Base (base.ini) and cOverlay.pgNetStat's text */
let baseIniText = '', netStatText = '';
let lobby: NetLobby | undefined;
/** C_Map.ScaleMap(aScale): transform.scale and .position of every map model times aScale */
let scaleMap: ((sc: number) => void) | null = null;
/** cServer.plPlayerStats (in session order) */
const playerStats = () => server?.plPlayerStats ?? [];
let fragSource: HitSource = WORLD_SOURCE, gameMs = 0;
let showStatsKey = 'BACKSPACE';
let playerSpawnFx: SpawnFx | undefined, coronas: CoronaFx | undefined, tags: Tags | undefined;
/** C_Player pTalkFlag / pWeaponPreTalkIdx, pTauntTimeStamp (pTauntInterval 2000 ms) */
/** cInput.TemporarilyDisableKey(KEY_TALK) (console "run"): the talk key counts as held until released */
let talkKeyDisabled = false;
let talkFlag = false, weaponPreTalkIdx = 0, tauntTime = 0;
let muteKey = 'M';
/** cEngine.pDisplayModeSettings (Video DisplayMode): fullscreen is switched to when the game starts (F_Rez) */
let displayModeSettings = 'windowed';
/** cConsole / cCommand (created with the game), cGame.plCheats with cPlayer.pDamageMultiplier, gTimeDilation, pRunTempo */
let gameConsole: Console | undefined, command: Command | undefined, consoleKey = '`';
const cheats = { GOD: false, BUDDHA: false, ghost: false };
let damageMultiplier = 1, timeDilation = 1, maxFps = 120, lastFrameT = 0, fpsValue = 0, frameTimeValue = 0;
/** F_Main #Run: pFPSCnt / pFPSTime (pFPSDelay 507 ms), g3dSessionTimer, gfps, gMAX, gMIN -> cOverlay.UpdateSystemInfo */
let fpsCnt = 0, fpsTime = 0, sessionTimer = 0, gfps = 60, gMax = -9999, gMin = 99999;
/** F_Load / F_Build */
let loadScreen: LoadScreen | undefined;
/** cStatsPerf (M_System.prepareMovie starts #EventInit), cDemo (F_Build) */
const statsPerf = new StatsPerf(); statsPerf.start('EventInit');
let demo: Demo | undefined;
/** cWorld's video textures (InitVidTex .. Step_VidTex); off on dm_acheron_bluffs ([ENGINE] VidTex = 0) */
// C_World.ChangeVideoChannel: the channels are the entries of cNetwork.plSession_Info (SS_ETYPE, SS_EINDEX into clBot / clNetPlayer)
const vidTex = new WorldVidTex(() => network ? [...network.plSession_Info.values()].map(s => {
  const t = s[2], i = s[3];
  if (t === ET.BOT) { const b = botPool[i - 1]; return { type: 'BOT' as const, node: actors.find(a => a.bot === b)?.node }; }
  if (t === ET.NETPLAYER) return { type: 'NETPLAYER' as const, node: (netPlayers[i - 1]?.actor as unknown as Actor | undefined)?.node };
  return { type: 'PLAYER' as const };
}) : []);
(window as any).phosphor = { statsPerf, vidTex, get statsEntity() { return player?.stats; }, get demo() { return demo; } };
let botInit: { tw: TriWorld; mapDef: Record<string, Record<string, string>>; M: string } | undefined;

async function load(path: string, progress?: (pct: number) => void) {
  const g = await loader.loadAsync(path, e => { if (progress && e.total) progress(100 * e.loaded / e.total); });
  scene.add(g.scene);
  return g;
}

if (view === 'models') {
  const H = '/phosphor_beta2_043/';
  const guns = ['63685_gun_pulse_final_005', '63687_gun_machine_final_003', '63689_gun_rocket_final_004', '63691_gun_sniper_final_006'];
  for (const [i, n] of guns.entries()) {
    const g = await load(H + n + '.glb');
    g.scene.position.set(-75 + i * 50, 95, 0); g.scene.rotation.y = Math.PI / 2;
  }
  const clips: string[] = [];
  // like C_Actor.SetSkin: the base models only carry a grey placeholder texture. ?skin=0..2
  const skins: Record<string, string[]> = {
    MA: ['maleA', 'maleA_blonde', 'maleA_brown'],
    MB: ['maleB', 'maleB_african', 'maleB_white'],
    FA: ['femaleA', 'femaleA_asian', 'femaleA_blonde'],
  };
  const skinIdx = Math.min(2, Math.max(0, Number(new URLSearchParams(location.search).get('skin')) || 0));
  for (const [i, n] of ['MA', 'MB', 'FA'].entries()) {
    const g = await load(`/characters/${n}.glb`);
    const tex = await new THREE.TextureLoader().loadAsync(`/skins/${skins[n][skinIdx]}.jpg`);
    tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    g.scene.traverse(o => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (m?.map) { m.map = tex; m.needsUpdate = true; }
    });
    g.scene.position.set(-80 + i * 80, 0, 0);
    const clip = g.animations.find(a => /RunF_0/i.test(a.name)) ?? g.animations[1];
    clips.push(`${n}: ${g.animations.length} Clips, spielt ${clip?.name}`);
    if (clip) { const m = new THREE.AnimationMixer(g.scene); m.clipAction(clip).play(); mixers.push(m); }
  }
  camera.position.set(0, 35, 190); camera.lookAt(0, 30, 0);
  hud.textContent = clips.join('\n');
} else {
  const M = '/map_dm_acheron_bluffs/';
  // F_Load: the engine, base.ini and the three modules (sound, actors, map) as components of C_Progress (0..35 %)
  const md0: MenuData = await (await fetch('/menu/menu.json')).json();
  baseIniText = md0.fields['DEF.Base'] ?? '';
  // F_PreLoader (the cast is loaded with the page) and F_Security (runMode "Projector": see security.ts)
  statsPerf.start('EventPreLoad'); statsPerf.stop('EventPreLoad');
  statsPerf.start('EventSecurity');
  await fSecurity({ txtVersion: md0.fields.txtVersion, txtURL: md0.fields.txtURL, txtBuildLifeSpan: md0.fields.txtBuildLifeSpan });
  statsPerf.stop('EventSecurity');
  const ls = loadScreen = new LoadScreen(md0.fields.txtAppName.trim(), md0.fields.txtVersion.trim());
  statsPerf.start('EventLoad');
  ls.setText('Loading engine...'); ls.start(0, 108, 0, 35);
  await ls.module('Loading engine', 30, async () => {});
  await ls.module('loading file: base.ini', 2, async () => {}); // (DEF.Base: the menu data above)
  sound = new Sound(); if (import.meta.env.DEV) (window as any).__snd = sound;
  await ls.module('loading module: snd_core.cst', 14, p => sound!.init(p));
  await ls.module('loading module: act_core.cst', 18, p => preloadActorClasses(p));
  let world!: Awaited<ReturnType<typeof load>>, objects!: Awaited<ReturnType<typeof load>>;
  await ls.module('loading module: map_dm_acheron_bluffs.cst', 37, async p => {
    world = await load(M + '1212_map_dm_cliffs_150_wrl.glb', x => p(x * 0.7));
    objects = await load(M + '1214_map_dm_cliffs_153_mo.glb', x => p(70 + x * 0.3));
  });
  // F_Build (35..100 %): the port builds the map first, the systems that need its collision world after it
  statsPerf.stop('EventLoad'); statsPerf.start('EventBuild'); statsPerf.start('EventBuildCore');
  ls.start(0, 290, 35, 100);
  ls.cp(' '); ls.cp('Initializing engine:'); ls.setText('Initializing engine...');
  for (const n of ['dataparser', 'fileio', 'config', 'system info', 'input', 'game', 'server', 'command', 'physics', 'sound', 'engine', 'map', 'world', 'navigation', 'editor', 'camera', 'overlay', 'weapons'])
    await ls.step(n, 0);
  statsPerf.stop('EventBuildCore'); statsPerf.start('EventBuild3D'); statsPerf.start('EventBuild3DCore');
  await ls.step('missiles', 5);
  for (const n of ['player', 'items', 'network', 'demo', 'physics']) await ls.step(n, 0, n === 'demo' ? () => { demo = new Demo(() => player!); } : undefined);
  statsPerf.stop('EventBuild3DCore'); statsPerf.start('EventBuild3DScene');
  ls.cp(' ');
  for (const n of ['initializing scene', 'initializing editor', 'initializing camera']) await ls.step(n, 0);
  gameHud = new Hud();
  await ls.step('initializing overlay', 2, async () => {
    const f = md0.fields; await loadTextureManifest(); await gameHud!.init(f['HSR.Speaker'], f['HSR.MP3Player']);
    gameHud!.sysInfo.setStatic((f.txtVersion ?? '').trim(), (f.txtURL ?? '').trim()); // pgVersion, pgURL
  });
  statsPerf.stop('EventBuild3DScene'); statsPerf.start('EventBuild3DMap'); // (the port loads the map before items .. bots: they count to the map here)
  ls.cp(' '); ls.cp('Loading map:'); ls.setText('Loading map...');
  ls.cp('name: DM Acheron Bluffs');
  const shaderNames = (root: THREE.Object3D) => root.traverse(o => {
    const m = o as THREE.Mesh; if (!m.isMesh) return;
    let n: THREE.Object3D = o; while (n.parent && n.parent.name !== 'SceneRoot' && n.parent !== root) n = n.parent;
    if (!modelShader.has(n.name)) modelShader.set(n.name, (Array.isArray(m.material) ? m.material[0] : m.material).name);
  });
  shaderNames(world.scene);
  let lm!: Awaited<ReturnType<typeof applyLightmaps>>;
  await ls.step('loading lightmaps', 25, async () => { lm = await applyLightmaps(world.scene); });
  await ls.step('loading level map', 25);
  shaderNames(objects.scene);
  // player barriers, water trigger and damage volume: collision/trigger only, hidden by C_Map.SetBarrierState / C_MapScript
  const hidden: string[] = [];
  objects.scene.traverse(o => { if (/^_(BAR|WTR|DMG)_/.test(o.name)) { o.visible = false; hidden.push(o.name); } });
  console.log('hidden volumes', hidden);
  console.log('light cones', applyLightboxes(objects.scene)); // before the object lighting, which skips them
  console.log('objects', applyObjectLighting(objects.scene));
  const box = new THREE.Box3().setFromObject(scene);
  const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
  camera.position.set(c.x + s.x * 0.45, box.max.y + s.y * 0.6, c.z + s.z * 0.8); camera.lookAt(c);
  sky = await createSky(); scene.add(sky);
  ls.cp('building world', 'NOCR'); await ls.frame();
  // collision world = everything under pNodeWorld incl. invisible barriers, minus pNodeCollideNever
  scene.updateMatrixWorld(true);
  const tw = new TriWorld(), ta = new THREE.Vector3(), tb = new THREE.Vector3(), tc = new THREE.Vector3();
  for (const root of [world.scene, objects.scene]) root.traverse(o => {
    const mesh = o as THREE.Mesh; if (!mesh.isMesh) return;
    // the model is the node directly under SceneRoot (multi-material models are groups of meshes)
    let n: THREE.Object3D = o;
    while (n.parent && n.parent.name !== 'SceneRoot' && n.parent !== root) n = n.parent;
    const name = n.name;
    if (NO_COLLIDE.test(name)) return;
    const dy = name === '_BAR_sloped_ceilings' ? -16 : 0; // C_MapScript moves it to vector(0,-16,0)
    const pos = mesh.geometry.getAttribute('position'), idx = mesh.geometry.index;
    const v = (i: number, t: THREE.Vector3) => t.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).setY(t.y + dy);
    const tri = idx ? idx.count : pos.count;
    for (let i = 0; i + 2 < tri; i += 3) {
      const [i0, i1, i2] = idx ? [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)] : [i, i + 1, i + 2];
      tw.add(name, v(i0, ta), v(i1, tb), v(i2, tc));
    }
  });
  addExtras(tw);
  player = new Player(tw, PADS);
  fx = await setupMapFx(world.scene, objects.scene, tw);
  { // C_Map.plMapMod (the models of the map member) with plMapModDefaultTransform, for ScaleMap
    let root: THREE.Object3D = world.scene; world.scene.traverse(o => { if (o.name === 'SceneRoot') root = o; });
    const mods = root.children.map(n => ({ n, pos: n.position.clone(), scale: n.scale.clone() }));
    scaleMap = sc => {
      for (const m of mods) { m.n.scale.copy(m.scale).multiplyScalar(sc); m.n.position.copy(m.pos).multiplyScalar(sc); }
      // (the collision triangles were taken at the default transform: scale about the origin)
      for (const m of mods) tw.setTransform(m.n.name, sc === 1 ? null : new THREE.Matrix4().makeScale(sc, sc, sc));
    };
  }
  const mapDef = parseIni(await (await fetch('/sounds/MAP.dm_acheron_bluffs.txt')).text());
  vidTex.init(mapDef.ENGINE ?? {}, scene, renderer, () => camera); // C_World.Init3D: InitVidTex
  sound.readMapDefinition(mapDef); // F_Build: cSoundSys.ReadSoundDefinition_Map()
  zones = new CameraZones(mapDef, await (await fetch('/sounds/ZON.dm_acheron_bluffs.txt')).text());
  for (let i = 0; i < 44; i++) ls.dot();
  { // C_Engine.ReadSettings: ParticleFX / DecalFX of the config in effect at start-up (anything else keeps medium)
    const md: MenuData = await (await fetch('/menu/menu.json')).json(), cfg = new Config(md.fields['DEF.ConfigDefault'], md.fields['DOC.KeyCodes']);
    cfg.readConfigFile();
    const lvl = (v: string) => ({ low: 1, medium: 2, high: 3 } as Record<string, number>)[v] ?? 2;
    setFxLevels(lvl(readProfileString(cfg.configFile, 'Video', 'ParticleFX')), lvl(readProfileString(cfg.configFile, 'Video', 'DecalFX')));
    // Lightmap: C_Map.GetEngineSettings when the map is loaded (anything unknown keeps the map default)
    const lm = ({ none: 0, '1-pass shadow': 1, '1-pass light': 2, '2-pass': 3, 'map default': 4 } as Record<string, number>)[readProfileString(cfg.configFile, 'Video', 'Lightmap')] ?? 4;
    console.log('lightmap mode', setLightmapMode(lm, mapDef.MAP ?? {}));
  }
  await ls.step('loading items', 0, async () => { items = new ItemSys(scene, sound!); await items.init(); });
  camFx = new CameraFx(CFG.fov);
  await ls.step('loading missiles', 62, () => { missiles = new MissileSys(scene, tw, sound!); });
  await ls.step('loading weapons', 5, async () => { weapon = new Weapon(scene, tw, camFx!, missiles!, sound!); await weapon.init(); }); // PlayerClass 1 - MaleA, PlayerSkin 1
  await ls.step('initializing actor manager', 33);
  await ls.step('initializing player', 0, async () => { playerSpawnFx = new SpawnFx(scene, await tex('Flarel~6')); }); // cPlayer.pActor.pSpawnParSys
  await ls.step('loading bots', 0); await ls.step('loading netplayers', 0);
  const gameHud_ = gameHud!;
  gameHud_.scoreBoard.source = { // cGame.pGameTypeString, pFragLimit, pTimeLimit, cMap.pDisplayName / pAuthorName, cServer.plPlayerStatsSorted
    gameType: 'Deathmatch', get fragLimit() { return cGame.fragLimit; }, get timeLimit() { return cGame.timeLimit; },
    mapName: mapDef.MAP?.DisplayName ?? '', authorName: mapDef.MAP?.AuthorName ?? '', sorted: () => sortedStats(),
    net: () => ({ mode: network?.pmode ?? 'none', hostType: network?.pHostType ?? 1, serverIP: String(network?.get('SERVERIP') ?? ''), remoteHostName: network?.pRemoteHostName ?? '',
      hostName: network?.pHostName ?? '', hostPublish: !!network?.pbHostPublish, internetIP: network?.pInternetIP ?? '' }),
  };
  botInit = { tw, mapDef, M };
  coronas = new CoronaFx(tw); // C_Overlay CreateCoronas / CreateFlares
  await coronas.init(await (await fetch(M + 'DAT.Corona.txt')).text(), await (await fetch(M + 'DAT.Flare.txt')).text());
  document.body.insertBefore(coronas.layer, hud); // under the faders (inserted before hud later)
  tags = new Tags(tw); document.body.insertBefore(tags.layer, hud); // C_Overlay.AllocateTags
  console.log('collision triangles', tw.count);
  hud.textContent = `Acheron Bluffs\nLightmaps: ${lm.lit}${lm.missing.length ? ' fehlend: ' + lm.missing.join(', ') : ''}`;
}

let menu: Menu | undefined, pausePanel: PausePanel | undefined, config: Config | undefined;
const controls = new PointerLockControls(camera, renderer.domElement);
renderer.domElement.addEventListener('click', () => { if (mainState === 'Run' && !mpPause && !cGame.spectator) controls.lock(); });
// F_Main states: 'none' while the score is on Start / SET1..6, #Run, #pause (the pause panel)
let editor: Editor | undefined, editorKey = 'F12';
let mainState: 'none' | 'Run' | 'pause' | 'EndMatch' | 'CONSOLE' | 'editor' = view === 'map' ? 'none' : 'Run', prePauseState: 'Run' | 'EndMatch' = 'Run';
const keys = new Set<string>(); // KeyboardEvent.code (the port's debug keys)
/** C_Input: the Director names of the keys that are down, and cInput.plKeyCode[1..26] (the bound key names) */
const keysDown = new Set<string>();
let keyBind = ['', 'W', 'S', 'A', 'D', 'SPACE', 'C', 'SHIFT', 'LEFT', 'RIGHT', 'UP', 'DOWN', 'MOUSE1', 'MOUSE2', 'F', 'G', '1', '2', '3', '4', '5', 'E', 'U', 'I', 'O', 'ENTER', 'T'];
const KEY = { forward: 1, back: 2, left: 3, right: 4, jump: 5, crouch: 6, walk: 7, turnL: 8, turnR: 9, lookUp: 10, lookDown: 11, fire: 12, altFire: 13, next: 14, prev: 15, weapon1: 16 };
const down = (k: number) => { const b = keyBind[k]; return b === 'MOUSE1' ? mouseBtn[0] : b === 'MOUSE2' ? mouseBtn[2] : keysDown.has(b); };
addEventListener('keydown', e => {
  if (menu?.active) return;
  const n = keyName(e.code); if (n) keysDown.add(n);
  const inGame = mainState === 'Run' || mainState === 'EndMatch';
  // B_Main3D.keyDown: while talking every key goes to the message box (BACKSPACE deletes)
  if (talkFlag && inGame) { gameHud?.msgBox.typeInChar(e.key === 'Backspace' ? '\b' : e.key); if (e.key === 'Backspace' || e.key === ' ' || e.key === "'" || e.key === '/') e.preventDefault(); }
  if (e.repeat) return;
  keys.add(e.code);
  // KEY_SHOWMENU (P, not while talking) / KEY_ESCAPE: pause; in the pause menu P switches back (Step_PauseSysInput)
  // the multiplayer pause stays in #Run: Step_RunSysInput goes to Step_PauseSysInput (P not while talking, nor with the console open)
  if (n === 'P' && player) {
    if (mpPause) { if (!talkFlag && !gameConsole?.pVisible) switchState(prePauseState); }
    else if (inGame && !talkFlag) switchState('pause'); else if (mainState === 'pause') switchState(prePauseState);
  }
  // KEY_SHOWCONSOLE ([Engine] ShowConsole): Step_RunSysInput / Step_PauseSysInput / #CONSOLE; ESC (released) leaves the console
  if (gameConsole && n && n === consoleKey && !talkFlag) {
    e.preventDefault();
    if (mainState === 'CONSOLE' || gameConsole.pVisible) switchState(prePauseState); else if (inGame || mainState === 'pause' || mainState === 'editor') switchState('CONSOLE');
    return;
  }
  if (e.code === 'Escape' && (mainState === 'CONSOLE' || mpPause)) { switchState(prePauseState); return; }
  if (gameConsole?.pVisible) return; // (the console has the keyboard focus)
  // KEY_SHOWEDITOR ([Engine] ShowEditor): Step_RunSysInput / Step_PauseSysInput (not locked, or admin) and #editor (back)
  if (editor && n && n === editorKey && !talkFlag) {
    e.preventDefault();
    if (mainState === 'editor') switchState(prePauseState);
    else if ((inGame || mainState === 'pause') && (!command?.pbLocked || command.pbAdminMode)) switchState('editor');
    return;
  }
  // F_Main.Step_HideHUD (#pause): Option + M hides the pause panel, + S resets the score board, + F hides the system info (C_Overlay #HIDEMENU / #HIDESCOREBOARD / #HIDEFPS)
  if (mainState === 'pause' && e.altKey) {
    if (e.code === 'KeyM') pausePanel?.show(false); else if (e.code === 'KeyS') gameHud?.scoreBoard.reset(); else if (e.code === 'KeyF') gameHud?.sysInfo.show(false);
  }
  if (e.code === 'Escape' && inGame && !controls.isLocked) switchState('pause'); // (with the pointer lock the browser takes ESC: see 'unlock')
  // F_Main.Step_RunSysInput: KEY_MUTE ([Engine] Mute) toggles the mute state, only with the control key (runMode "Plugin" / "Projector")
  if (n && n === muteKey && inGame && !mpPause && sound) gameHud?.speaker.mute(sound, 'toggle', e.ctrlKey);
  if (!inGame || !player) return;
  const spectating = gameState === 'SPECTATOR';
  // C_Player.Step: KEY_TALK starts / ends talking (#LIVE etc.: cInput.pbInputFocus; #SPECTATOR)
  if (n && n === keyBind[25]) { if (talkKeyDisabled) return; if (!talkFlag) beginTalk(); else endTalk(); return; }
  // KEY_SHOWSTATS ([Engine] ShowStats) toggles the score board (in #SPECTATOR also while talking)
  if (n && n === showStatsKey && (spectating || !talkFlag)) gameHud?.scoreBoard.toggle();
  // #SPECTATOR: SPACE views the next player (not while the message box takes input)
  if (spectating && e.code === 'Space' && gameHud?.msgBox.state !== 'type') spectateNext();
  // #LIVE on the ground, standing: KEY_TAUNT plays the taunt sound (at most every 2 s)
  if (n && n === keyBind[26] && !talkFlag && !mpPause && gameState === 'LIVE' && player.state === 'GROUND' && player.speed2D === 0 && gameMs - tauntTime > 2000) {
    network?.cmd('TAUNT', playerEnt.netID); sound?.play('local', 'actor', playerClass, 'TAUNT', null); tauntTime = gameMs;
  }
  if (mainState !== 'Run' || talkFlag || mpPause || !DEBUG) return;
  if (e.code === 'KeyV' && player) { fly = !fly; if (!fly) spawnAt(camera.position, playerCamRot()); }
  if (e.code === 'KeyH') debugHud = !debugHud;
  if (e.code === 'KeyR' && player) { spawnIdx = (spawnIdx + 1) % SPAWNS.length; spawnAt(SPAWNS[spawnIdx].pos, SPAWNS[spawnIdx].yaw); }
});
addEventListener('keyup', e => {
  if (e.code === 'Escape' && mainState === 'editor') switchState(prePauseState); // #editor: KEY_ESCAPE released
  keys.delete(e.code); const n = keyName(e.code); if (n) keysDown.delete(n);
  if (n && n === keyBind[25]) talkKeyDisabled = false; // (plKeyState -1 ends when the key is released)
});
addEventListener('blur', () => { keys.clear(); keysDown.clear(); });
// MOUSE1 = Fire, MOUSE2 = AltFire (C_Input: mouseDown / rightMouseDown)
const mouseBtn = [false, false, false];
/** C_Input plMouseState[3] (mouseDown) and the mouse position, without the pointer lock (spectator mode, the pause panel) */
let mouseDownFree = false, mouseLoc = { x: -1, y: -1 }, mouseDragX = 0, mouseDragY = 0;
addEventListener('mousedown', e => { if (controls.isLocked) mouseBtn[e.button] = true; if (e.button === 0) mouseDownFree = true; });
addEventListener('mousemove', e => { mouseLoc = { x: e.clientX, y: e.clientY }; if (!controls.isLocked) { mouseDragX += e.movementX; mouseDragY += e.movementY; } });
addEventListener('mouseup', e => {
  mouseBtn[e.button] = false; if (e.button === 0) mouseDownFree = false;
  if (e.button !== 0) return;
  // F_Main #Run with cGame.pbSpectator (Step_Spectator) and Step_Menu: rollover 4 = the speaker icon
  if ((mainState === 'pause' || mpPause || (mainState === 'Run' && cGame.spectator)) && sound && gameHud?.speakerHover(e.clientX, e.clientY)) { gameHud.speaker.click(sound); return; }
  // F_Main.Step_Menu: a click on the pause panel (multiplayer: 1 back to the game, 2 leave it)
  if (mpPause && pausePanel && !gameConsole?.pVisible) {
    if (pausePanel.rollover === 1) switchState(prePauseState); else if (pausePanel.rollover === 2) { gameHud?.mp3.cmd('stop'); returnToStart(); }
    return;
  }
  if (mainState !== 'pause' || !pausePanel) return;
  switch (pausePanel.rollover) {
    case 1: switchState(prePauseState); break;
    case 2: gameHud?.mp3.cmd('pause'); switchState('none'); menu!.gReturnFrame = 'Rez'; menu!.go('SET1'); break; // gPreSettingsState = #Run
    case 3: returnToStart(); break;
  }
});
addEventListener('contextmenu', e => e.preventDefault());
const sizeViewport = () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); };
// C_StageMonitor, frame "Main": a stage resize pauses the game (pbForcePause, from #Run/#EndMatch/#CONSOLE/#editor: SwitchState(#pause, 1)),
// suspends and hides the 3D sprite and shows the size at (10,10) (F_Main.ResolutionInfo, sprite 50; updated every 200 ms);
// EndReSize when the size has not changed for 1000 ms: hide the info, cEngine.SizeViewport(#FITSTAGE), unpause, back to pPrePauseState.
// (the other frames just reposition)
const resInfo = document.createElement('div');
resInfo.style.cssText = 'position:absolute;left:-10000px;top:10px;z-index:30;color:#fff;font:10px/10px "Lucida Console",Monaco,monospace;white-space:pre;pointer-events:none';
document.body.append(resInfo);
let resizeState: 'static' | 'ReSizing' = 'static', resizeStamp = 0, resizeForcePause = false, resizePrePause: 'none' | 'Run' | 'pause' | 'EndMatch' | 'CONSOLE' | 'editor' = 'Run', resizeTimer = 0;
addEventListener('resize', () => {
  if (menu?.active || mainState === 'none') { sizeViewport(); return; }
  resizeStamp = performance.now(); resInfo.textContent = `${innerWidth} x ${innerHeight}`;
  if (resizeState === 'static') {
    resizeState = 'ReSizing'; renderer.domElement.style.visibility = 'hidden';
    resizeForcePause = ['Run', 'EndMatch', 'CONSOLE', 'editor'].includes(mainState) && !mpPause;
    if (resizeForcePause) { resizePrePause = mainState; switchState('pause', 1); }
    resInfo.style.left = '10px';
    resizeTimer = window.setInterval(() => {
      if (performance.now() - resizeStamp <= 1000) return;
      clearInterval(resizeTimer); resizeState = 'static'; resInfo.style.left = '-10000px';
      sizeViewport(); renderer.domElement.style.visibility = '';
      if (resizeForcePause) switchState(resizePrePause);
    }, 200);
  }
});

// player mode: C_Input mouse deltas, scaled like C_Config (MouseSensitivity 2.50 * 0.04 deg per pixel)
const STEP = 1 / 60, prevView = new THREE.Vector3(); let acc = 0;
let fly = !player, spawnIdx = 0, mouseX = 0, mouseY = 0, dmgTimer = 0, debugHud = DEBUG;
// C_Player game state: #Spawn for plGameStateInterval[#Spawn] = 2 s, then #LIVE and the spawn weapon (C_Game.GetRandomWeapon, ?weapon=2..5)
let gameState: 'INACTIVE' | 'SPAWN' | 'LIVE' | 'DEAD' | 'SPECTATOR' = 'SPAWN', spawnTimer = 0, spawnWeapon = 2;
// C_Player.Hit / #DEAD: pbHitDisabled, the view collapse, cGame.plGameStateInterval[#deathTotal] = 2 + 1 + 2 s
const DEATH_DURATION = 5, COLLAPSE_POS_DD = new THREE.Vector3(0, -180, 0), COLLAPSE_ROT_DD = 120;
const KILL_VERBS = ['kills', 'slays', 'dispatches', 'lays the smackdown on', 'obliterates', 'demolishes', 'pulverizes', 'crushes', 'destroys',
  'annihilates', 'does away with', 'routs', 'nullifies', 'vanquishes', 'slaughters']; // C_Game.plStrKillVerb
const FATAL_FALL_HEIGHT = 10000; // MAP [GAME] FatalFallHeight
let hitDisabled = true, hitTilt = false, gruntTime = -1e9, deathTimer = 0, collapseHitGround = false, collapseRoll = 0, collapseRollD = 0;
const collapsePos = new THREE.Vector3(), collapsePosD = new THREE.Vector3();
// C_Overlay faders: pgFadeBlack (bmpBlack16x12) and pgPlayerHit (bmpRed16x12), blend 0..100 over the whole viewport
const fadeDiv = document.createElement('div'), hitDiv = document.createElement('div');
for (const [d, c] of [[fadeDiv, '#000'], [hitDiv, '#f00']] as const) { d.style.cssText = `position:fixed;inset:0;pointer-events:none;opacity:0;background:${c}`; document.body.insertBefore(d, hud); }
let fadeState: 'none' | 'TOBLACK' | 'FROMBLACK' | 'hold' = 'none', fadeTime = 0, fadeStart = 0, fadeFactor = 0;
let hitOn = false, hitTimer = 0, hitDuration = 0, hitMaxBlend = 0;
function fadeCommand(c: typeof fadeState, duration: number) {
  fadeTime = 0; fadeState = c; duration = Math.max(duration, 0.0001);
  if (c === 'TOBLACK') { fadeFactor = 100 / duration; fadeStart = 0; }
  else if (c === 'FROMBLACK') { fadeFactor = -100 / duration; fadeStart = 100; }
  else if (c === 'hold') { fadeFactor = 0; fadeStart = 100; }
  else fadeStart = 0;
  fadeDiv.style.opacity = String(fadeStart / 100);
}
function overlayHit(duration: number, maxBlend: number) { hitOn = true; hitDuration = duration; hitMaxBlend = maxBlend; hitTimer = 0; hitDiv.style.opacity = String(maxBlend / 100); }
function overlayStep(dt: number) { // C_Overlay.Step
  if (fadeState !== 'none') {
    fadeTime += dt; let b = fadeStart + fadeFactor * fadeTime;
    if (b < 0) { b = 0; fadeCommand('none', 0); }
    if (b > 100) { b = 100; fadeCommand('hold', 0); }
    fadeDiv.style.opacity = String(b / 100);
  }
  if (hitOn) {
    hitTimer += dt;
    if (hitTimer > hitDuration) { hitOn = false; hitDiv.style.opacity = '0'; }
    else hitDiv.style.opacity = String((hitMaxBlend - hitTimer / hitDuration * hitMaxBlend) / 100);
  }
}
/** C_Player.Hit(aWeaponIdx, aDamage, aProxyIdx, aPushVector, aSource) */
function playerHit(weaponIdx: number, damage: number, proxy: number, push: THREE.Vector3 | null, source: HitSource) {
  if (hitDisabled || gameState !== 'LIVE' || !player) return;
  let special = 0; // nSpecialHit
  if (weaponIdx === 4) player.speed2D /= 2; // (case 1: 2: 3: are empty)
  else if (weaponIdx === 5) {
    if (proxy === 5) { proxy = random(4); damage = 100; special = 1; gameHud?.msgBox.print('HEADSHOT!'); sound?.play('world', 'ANNOUNCER', 1, 'HEADSHOT', null); }
    player.speed2D /= 2;
  }
  if (health[2] > 0) {
    health[2] = Math.round(health[2] - damage * damageMultiplier);
    if (health[2] < 0) { health[1] = Math.max(0, health[1] + health[2]); health[2] = 0; }
  } else health[1] = Math.max(0, Math.round(health[1] - damage * damageMultiplier));
  if (health[1] <= 0) {
    health[1] = 0; gameState = 'DEAD'; hitDisabled = true; deathTimer = 0; playerEnt.fatalHitFlag = true; fragSource = source;
    collapsePos.set(0, 0, 0); collapsePosD.set(0, 0, 0); collapseRoll = 0; collapseRollD = 0; collapseHitGround = false;
    if (talkFlag) endTalk();
    weapon?.switchTo(1, 'NONETWORK');
    overlayHit(6.0, 65.0);
    sound?.play('local', 'actor', playerClass, 'DEATH', null);
    const verbIdx = random(KILL_VERBS.length); // cGame.GetKillVerbIdx
    gameHud?.msgBox.print(`${source.displayName} ${KILL_VERBS[verbIdx - 1]} ${playerName}!`);
    server?.exec('FRAGGED', playerEnt.netID, source.netID, [proxy, verbIdx, special]);
  } else {
    overlayHit(damage / 35.0, 65.0);
    if (performance.now() - gruntTime > 500) { sound?.play('local', 'actor', playerClass, 'GRUNT', null); gruntTime = performance.now(); } // pGruntSndInterval
  }
  if (push) {
    const p = push.clone(); p.y = 0; p.normalize();
    if (player.state === 'GROUND') player.hitLaunch(p.multiplyScalar(damage * 12.0)); // pHitPushVectorFactor
  }
  if (health[1] > 0) {
    hitTilt = !hitTilt;
    camFx?.cmd('SHAKE', viewQuat, [new THREE.Vector3(), new THREE.Vector3(0, 0, 0.2 * (hitTilt ? 1 : -1) * damage), 600, 0.35]);
  }
}
/** C_Player.Step #DEAD: the view sinks to half eye height above the feet and rolls; then fade out and respawn */
function stepDead(dt: number) {
  const p = player!;
  collapsePosD.addScaledVector(COLLAPSE_POS_DD, dt); collapsePos.addScaledVector(collapsePosD, dt);
  p.viewPosition.add(collapsePos);
  const floor = p.position.y - CFG.collisionHeight + CFG.baseEyeHeight / 2;
  if (p.viewPosition.y < floor) {
    p.viewPosition.y = floor;
    if (!collapseHitGround) {
      collapseHitGround = true;
      sound?.play('local', 'Surface', surfaceType(modelShader.get(p.groundModel)), 'COLLAPSE', null);
      server?.updatePlayerStats('FRAG', fragSource.netID, playerEnt.netID); gameHud?.scoreBoard.print(3.2); fragSource.enemyKilled?.(playerEnt); // cServer.UpdatePlayerStats(#FRAG), pScoreBoard #print 3.2, EnemyKilled
      // DropItem(#CURRENTWEAPON): cItemSys.Index2Symbol(3, cWeapon.pPrevIdx)
      const w = weapon!.prevIdx;
      if (w >= 2 && w <= 5) items?.placeAux(w, p.position, weapon!.ammo[w]);
    }
  } else { collapseRollD += COLLAPSE_ROT_DD * dt; collapseRoll += collapseRollD * dt; }
  deathTimer += dt;
  if (deathTimer > DEATH_DURATION - 2 && fadeState === 'none') fadeCommand('TOBLACK', 2);
  if (deathTimer > DEATH_DURATION) { if (server) server.exec('respawn', playerEnt.netID); else spawnAtPlayerStart(); return gameState !== 'DEAD'; } // cServer.Exec(#respawn) (a client waits for the host's RSP)
  return false;
}
/** C_Player.Spawn(aSpawnNode, aSpawnWeapon): at the node, facing as in level.ts (the nearest of SPAWNS) */
function spawnAtNode(node: number, weaponIdx?: number) {
  if (!nav || !node) { spawnIdx = random(SPAWNS.length) - 1; spawnAt(SPAWNS[spawnIdx].pos, SPAWNS[spawnIdx].yaw, weaponIdx); return; }
  const pos = nav.nodes[node].position;
  let best = 0; SPAWNS.forEach((s, i) => { if (s.pos.distanceTo(pos) < SPAWNS[best].pos.distanceTo(pos)) best = i; });
  spawnIdx = best; spawnAt(pos.clone(), SPAWNS[best].yaw, weaponIdx); playerSpawnNode = node;
}
/** a free player start (C_NavNet.GetPlayerStart) */
function spawnAtPlayerStart() { spawnAtNode(nav ? nav.getPlayerStart(entities) : 0); }
/** cServer.UpdatePlayerStats(#FRAG, aSourceID, aTargetID): no frag for a suicide or the world (C_Bot / C_NetPlayer: then #UPDATEIFVISIBLE) */
function fragStat(src: string, dst: string) {
  server?.updatePlayerStats('FRAG', src, dst);
  gameHud?.scoreBoard.updateIfVisible();
}
/** cServer.plPlayerStatsSorted */
function sortedStats() { return server?.plPlayerStatsSorted ?? []; }

// ------------------------------------------------ C_Game match: pState #MATCH / #EXEC_ENDMATCH / #EndMatch
let matchState: 'none' | 'MATCH' | 'EXEC_ENDMATCH' | 'EndMatch' = 'none', matchTimer = 0, matchInterval = 0;
let playerActor: Actor | undefined;
/** C_Game.FragCheck */
function fragCheck(count: number) { if (count >= cGame.fragLimit) matchState = 'EXEC_ENDMATCH'; }
/** C_Game.StartMatchPostSpawn (SwitchToPlay: cPlayer.SPECTATE(0), cCamera #PLAYERVIEW) */
function startMatchPostSpawn() {
  playerActor?.deactivate();
  if (cGame.spectator) switchToSpectate(); else { orbit = null; specEntity = null; } // SwitchToPlay
  gameHud?.mp3.cmd('play');
  matchInterval = cGame.timeLimit * 60; matchTimer = 0; matchState = 'MATCH';
}
/** C_Game.SwitchToSpectate: cPlayer.SPECTATE(1) (proxy out of the world, the spawn effect expires, cWeapon.reset), the first other player */
function switchToSpectate() {
  if (talkFlag) endTalk();
  gameState = 'SPECTATOR'; health[1] = 0; playerEnt.cullProxy(); playerSpawnFx?.expire(); weapon?.reset();
  specIdx = 1; spectateNext(true);
}
/** C_Game.SpectateNext: the next entry of cServer.plPlayerStats, camera #SPECTATE #MOUSE, the status line */
let specIdx = 0, specEntity: Entity | null = null, specPrevState = '';
function spectateNext(reset = false) {
  const list = playerStats();
  if (++specIdx > list.length) specIdx = 1;
  specEntity = list.length < 1 ? playerEnt : list[specIdx - 1].entity;
  specPrevState = specEntity.gameState;
  orbitCmd(specEntity, 'MOUSE', reset);
  gameHud?.msgStatus.print(`Spectator: viewing "${specEntity.displayName}"${specEntity === playerEnt ? ' (self)' : ''}`, 3600);
}
/** C_Player.BeginTalk / EndTalk: the weapon goes away while typing (not in spectator mode) */
function beginTalk() {
  if (!cGame.spectator && weapon) {
    weaponPreTalkIdx = weapon.state === 'READY' ? weapon.curIdx : weapon.state === 'SWITCHOUT' || weapon.state === 'SWAP' ? weapon.nextIdx : weapon.curIdx;
    weapon.switchTo(1, 'NONETWORK');
  }
  gameHud?.msgBox.beginType(); talkFlag = true;
}
function endTalk() {
  if (!cGame.spectator && weaponPreTalkIdx && weapon) { weapon.switchTo(weaponPreTalkIdx, true); weaponPreTalkIdx = 0; }
  gameHud?.msgBox.endType(playerName); talkFlag = false;
}
/** C_Player.Step #SPECTATOR: the arrow keys (KEYCODE_UP / DOWN / LEFT / RIGHT) move the camera */
function spectatorKeys(dt: number) {
  if (!orbit) return;
  if (keysDown.has('UP')) orbit.dist = Math.max(TRACK_DISTANCE_MIN, orbit.dist - 72 * dt); // TrackDolly
  if (keysDown.has('DOWN')) orbit.dist = Math.max(TRACK_DISTANCE_MIN, orbit.dist + 72 * dt);
  if (keysDown.has('LEFT')) orbit.offY = Math.max(TRACK_OFFSET_MIN_Y, orbit.offY - 60 * dt); // TrackShiftY
  if (keysDown.has('RIGHT')) orbit.offY = Math.max(TRACK_OFFSET_MIN_Y, orbit.offY + 60 * dt);
}
/** C_Game.Step */
function matchStep(dt: number) {
  matchTimer += dt;
  if (cGame.spectator && specEntity?.gameState === 'INACTIVE') spectateNext();
  switch (matchState) {
    case 'MATCH': if (network?.pmode !== 'CLIENT' && matchTimer > matchInterval) matchState = 'EXEC_ENDMATCH'; break;
    case 'EXEC_ENDMATCH': endMatch(); break;
    case 'EndMatch':
      if (matchTimer > matchInterval - 2 && fadeState === 'none') fadeCommand('TOBLACK', 2);
      if (matchTimer > matchInterval && network?.pmode !== 'CLIENT') newMatch();
      break;
  }
}
/** C_Game.EndMatch: the leader wins (a client: the host's EMT names him), the camera orbits him, "X wins the match!"
 *  and the score board, 12 s */
function endMatch(winner?: Entity) {
  let win: { entity: Entity };
  if (network?.pmode === 'CLIENT') win = { entity: winner ?? playerEnt };
  else {
    const sorted = sortedStats(); win = sorted[sorted.length - 1] ?? { entity: playerEnt }; // plPlayerStatsSorted[pPlayerCnt]
    server?.exec('EndMatch', win.entity.netID);
  }
  server?.updatePlayerStats('MATCHWIN', win.entity.netID);
  if (!cGame.spectator && playerActor && player) { // cPlayer.pActor.PlayerPose()
    const a = playerActor;
    a.bot.weaponCurIdx = weapon?.curIdx ?? 1; a.spawn(player.position, player.position, player.yaw); a.setBlend(100); a.switchWeapon(a.bot.weaponCurIdx);
    let m = weapon?.firing ? ['RunF_Fire', 'RunB_Fire', 'RunL_Fire', 'RunR_Fire'][random(4) - 1] : ['RunF', 'RunB', 'RunL', 'RunR'][random(4) - 1];
    if (player.speed2D < 10) m = 'Idle_Ready';
    if (gameState === 'DEAD') m = ['DeathF', 'DeathB', 'DeathL', 'DeathR'][random(4) - 1];
    a.poseMotion(m, gameState === 'DEAD' ? 'end' : 'random');
  }
  sound?.silence();
  if (talkFlag) endTalk();
  gameState = 'SPECTATOR'; playerEnt.cullProxy(); weapon?.reset(); playerSpawnFx?.expire(); // cPlayer.SPECTATE(1)
  specEntity = win.entity; orbitCmd(win.entity, 'ORBIT', true);
  gameHud?.msgStatus.print(`"${win.entity.displayName}" wins the match!`, 3600);
  gameHud?.scoreBoard.print(6.0);
  fadeCommand('none', 0); overlayHit(0.01, 0); // cOverlay.ResetFaders
  matchInterval = 12 * timeDilation; matchTimer = 0; // 12 * gTimeDilation
  switchState('EndMatch');
  matchState = 'EndMatch';
}
/** C_Game.Step #EndMatch over (host / single player): SetLevel(1), StartMatch, cServer.Exec(#NEWMATCH), StartMatchPostSpawn, #Run */
function newMatch() {
  setLevel(1); startMatch();
  server?.exec('NEWMATCH');
  startMatchPostSpawn();
  switchState('Run');
}
/** C_Game.SetLevel(1) / StartMatch: the player starts free, everybody off the world, the greeting for a new level */
let level = 1, prevLevel = 0; // (C_Game.init: SetLevel(1))
function setLevel(l: number) { prevLevel = level; level = l; }
function startMatch() {
  nav?.releasePlayerStart();
  server?.prepForNewMatch();
  if (level !== prevLevel) gameHud?.scoreBoard.printGreeting(5);
  gameHud?.msgStatus.reset();
}
// C_Camera #SPECTATE around a player's control node: offset vector(0, 12, 108), orientation vector(-4, 0, 0) (on #reset);
// #ORBIT turns vector(0, 90, 0) per second (the match winner), #MOUSE turns while the mouse button is down (spectator mode)
let orbit: { rot: THREE.Vector3; dist: number; offY: number; pos: THREE.Vector3; quat: THREE.Quaternion; mode: 'MOUSE' | 'ORBIT' } | null = null;
let orbitTarget: Entity | null = null;
const ORBIT_OFFSET = new THREE.Vector3(0, 12, 108), ORBIT_SPEED = 0.5, COLLISION_BACKOFF = 10, TRACK_DISTANCE_MIN = 12, TRACK_OFFSET_MIN_Y = -32;
const entPos = (e: Entity) => e === playerEnt ? player!.position : e.position;
function orbitPre(origin: THREE.Vector3) { // pvTrackPos / pvTrackRot and C_Camera.TrackCollision
  const o = orbit!, q = qEuler(o.rot), org = origin.clone(); org.y += o.offY;
  const pos = org.clone().addScaledVector(new THREE.Vector3(0, 0, 1).applyQuaternion(q), o.dist);
  const dir = pos.clone().sub(origin), h = botInit?.tw.ray(origin, dir.clone().normalize());
  if (h && h.distance < dir.length() + COLLISION_BACKOFF && isMapModel(h.model)) pos.copy(h.position).addScaledVector(dir.normalize(), -COLLISION_BACKOFF);
  return { pos, q };
}
/** cCamera.cmd(#SPECTATE, node, offset, orientation, mode, autoOrbit, reset): without #reset the offset, distance and angles stay; the view jumps there */
function orbitCmd(target: Entity, mode: 'MOUSE' | 'ORBIT', reset: boolean) {
  if (!orbit || reset) orbit = { rot: new THREE.Vector3(-4, 0, 0), dist: ORBIT_OFFSET.length(), offY: ORBIT_OFFSET.y, pos: new THREE.Vector3(), quat: new THREE.Quaternion(), mode };
  orbit.mode = mode; orbitTarget = target;
  const { pos, q } = orbitPre(entPos(target)); orbit.pos.copy(pos); orbit.quat.copy(q);
}
/** C_Camera.TrackOrbit: angles in -180..180 */
function trackOrbit(dx: number, dy: number) {
  const r = orbit!.rot, wrap = (a: number) => a < -180 ? 360 + a : a > 180 ? -(360 - a) : a;
  r.y = wrap(r.y - dx * ORBIT_SPEED); r.x = wrap(r.x - dy * ORBIT_SPEED);
}
function orbitStep(dt: number) {
  const o = orbit!; if (!orbitTarget) return;
  if (o.mode === 'ORBIT') trackOrbit(90 * dt, 0); // TrackOrbit(pvAutoOrbitDelta.y * pFrameTime, pvAutoOrbitDelta.x * pFrameTime)
  else if (mouseDownFree && !controls.isLocked) trackOrbit(mouseDragX, mouseDragY); // cInput.plMouseState[3], plMouseDelta
  mouseDragX = mouseDragY = 0;
  const { pos, q } = orbitPre(entPos(orbitTarget)), lerp = Math.min(95, Math.max(5, 2400 * dt)) / 100; // ptTransPostDamping.interpolateTo(pre, pDampingLerp)
  o.pos.lerp(pos, lerp); o.quat.slerp(q, lerp);
  camera.position.copy(o.pos); camera.quaternion.copy(o.quat);
}
/** cPlayer as an entity of cServer.plEntityAllPlayer */
const playerEnt: ServerEntity & { center: null } = {
  playerType: 'local', index: 1, netID: '', proxyName: 'PAX_01', displayName: playerName, collisionRadius: CFG.collisionRadius, fatalHitFlag: false,
  get position() { return player?.position ?? new THREE.Vector3(0, -100000, 0); },
  get gameState() { return gameState; },
  get groundModel() { return player?.groundModel ?? ''; },
  get groundPosition() { return (player?.position ?? new THREE.Vector3()).clone().setY((player?.position.y ?? 0) - CFG.collisionHeight); },
  groundNormal: new THREE.Vector3(0, 1, 0), center: null,
  hit: (w, d, pr, push, src) => playerHit(w, d, pr, push, src),
  enemyKilled() {},
  cullProxy() { playerProxy?.set(false); },
  unCullProxy() { if (gameState !== 'DEAD' && gameState !== 'SPECTATOR' && gameState !== 'INACTIVE') playerProxy?.set(true); },
  /** C_Player.Activate(aID, aSpawnNode, aSpawnWeapon) (?spawn=x,y,z,yaw puts the first spawn there) */
  activate(id, node, w) {
    playerEnt.netID = id;
    const sp = urlSpawnPending ? spawnUrl() : null; urlSpawnPending = false;
    if (sp) spawnAt(new THREE.Vector3(sp[0], sp[1], sp[2]), sp[3] ?? 0, w); else spawnAtNode(node ?? (nav ? nav.getPlayerStart(entities) : 0), w);
  },
  spawn(node, w) { spawnAtNode(node ?? (nav ? nav.getPlayerStart(entities) : 0), w); },
  /** C_Player.Deactivate: #INACTIVE, off the world, cWeapon.reset */
  deactivate() {
    gameState = 'INACTIVE'; playerEnt.netID = ''; playerProxy?.set(false);
    weapon?.reset(); playerSpawnFx?.expire();
  },
  setPosOffWorld() { player?.position.set(0, -100000, 0); },
};
let urlSpawnPending = false, playerSpawnNode = 0;
/** C_NavNet, the local player's hit proxies ("PAX_01_01".."05") and the game interface of the bots (after the declarations below) */
async function initNav() {
  if (!botInit || !missiles || !weapon || !items || !fx || !sound) return;
  const { tw, mapDef, M } = botInit;
  nav = new NavNet(await (await fetch(M + 'NAV.dm_acheron_bluffs.txt')).text(), binSpaceDef(mapDef.NAV));
  nav.initSpecialNodes(tw, PADS.map(p => p.model));
  playerProxy = new ActorProxy(tw, 'PAX_01');
  missiles.entities = entities; weapon.owner = playerEnt;
  const itemNodes = items.itemNodes(nav.nodes);
  botGame = {
    world: tw, nav, pads: PADS, movers: fx.movers, now: () => gameMs, fps: 60, entities, itemNodes, fatalFallHeight: FATAL_FALL_HEIGHT,
    getPlayerStart: () => nav!.getPlayerStart(entities),
    launch: (type, pos, dir, owner) => missiles!.launch(type, pos, dir, owner),
    placeAux: (sub, pos, value) => { if (sub >= 2 && sub <= 5) items!.placeAux(sub, pos, value); },
    print: msg => gameHud!.msgBox.print(msg),
    frag: (src, dst) => fragStat(src, dst),
    killVerb: idx => KILL_VERBS[(idx ?? random(KILL_VERBS.length)) - 1], killVerbIdx: () => random(KILL_VERBS.length),
    showPath: (path, owner) => editor?.showPath(path, owner.displayName), hidePath: () => editor?.hidePath(), // cEditor.ShowPath / HidePath
    exec: (c, id, a1, a2) => server?.exec(c, id, a1, a2),
  };
  // clNetPlayer: C_NetPlayer.new(i, 1) with its C_Actor (the port builds the 7 here: see netPlayerPool)
  const npGame = {
    world: tw, nav: { nodes: nav.nodes, binSpaceXYZ: (p: THREE.Vector3) => nav!.binSpaceXYZ(p) }, ms: () => performance.now(), syncInterval: 0.15,
    getRandomWeapon: randomWeapon,
    launch: (type: number, pos: THREE.Vector3, dir: THREE.Vector3, owner: NetPlayer) => missiles!.launch(type, pos, dir, owner),
    serverExec: (c: 'ENDSPAWN' | 'respawn', id: string, a1?: unknown) => server?.exec(c, id, a1),
    frag: (src: string, dst: string) => fragStat(src, dst),
    print: (msg: string) => gameHud!.msgBox.print(msg),
    killVerb: (idx: number) => KILL_VERBS[(idx || random(KILL_VERBS.length)) - 1],
    spectated: (np: NetPlayer) => cGame.spectator && specEntity === np,
  };
  for (let i = 1; i <= 7; i++) {
    const a = new Actor(scene, sound, 1, 1, () => gameMs); await a.init();
    netActors.push(a); netPlayerPool.push(new NetPlayer(npGame, i, 1, a));
  }
  initNetwork();
}
/** cServer and cNetwork (F_Build), with what they reach of the game */
function initNetwork() {
  if (!nav || !items || !missiles) return;
  server = new Server({
    player: playerEnt, bots: () => botPool, netPlayers: () => netPlayers,
    nav: { getPlayerStart: () => nav!.getPlayerStart(entities), releasePlayerStart: n => nav!.releasePlayerStart(n) },
    game: {
      getRandomWeapon: randomWeapon, fragCheck, startMatchPostSpawn, endMatch: e => { matchState = 'none'; endMatch(e); },
      setLevel, startMatch, switchStateRun: () => switchState('Run'), playerCnt: 0,
    },
    items: { resetAll: opt => items!.resetAll(opt) },
    missiles: { updateHitModelList: list => { missiles!.entities = list; } },
    scoreBoard: { greeting: () => gameHud?.scoreBoard.mode === 'GREETING', updateIfVisible: () => gameHud?.scoreBoard.updateIfVisible() },
    attachTags: list => tags?.attach(list as unknown as TagOwner[]),
  }, entities);
  const base = (k: string) => readProfileString(baseIniText, 'Network', k);
  const g: NetGame = {
    now: () => gameMs,
    player: {
      get displayName() { return playerName; }, get actorClass() { return playerClass; }, get actorSkin() { return playerSkin; },
      get gameState() { return gameState; }, get position() { return player?.position ?? new THREE.Vector3(); },
      get rotation() { return new THREE.Vector3(player?.pitch ?? 0, player?.yaw ?? 0, 0); },
      get inventory() { return [health.slice(1), (weapon?.ammo ?? []).slice(1, 6), (weapon?.inv ?? []).slice(1, 6)]; },
    },
    weapon: { get firePos() { return weapon?.firePos ?? new THREE.Vector3(); }, get fireDirN() { return weapon?.fireDir ?? new THREE.Vector3(); } },
    bots: () => botPool, netPlayers: () => netPlayers, netPlayerIDs,
    game: {
      get spectator() { return cGame.spectator; }, gameType: 1, get fragLimit() { return cGame.fragLimit; }, set fragLimit(v) { cGame.fragLimit = v; },
      get timeLimit() { return cGame.timeLimit; }, set timeLimit(v) { cGame.timeLimit = v; }, get botSkill() { return cGame.botSkill; },
      setEnumProperty: (p, v) => { if (p === 'BOTSKILL') cGame.botSkill = v; },
      checkNetPlayerAlloc: n => { // C_Game.CheckNetPlayerAlloc / AllocNetPlayers
        while (netPlayers.length < n && netPlayers.length < netPlayerPool.length) { netPlayers.push(netPlayerPool[netPlayers.length]); netPlayerIDs.push(''); }
        if (netPlayers.length < n) console.log('C_Game.AllocNetPlayers: the port has ' + netPlayerPool.length + ' net players, ' + n + ' wanted');
      },
      getRandomWeapon: randomWeapon, startMatchNewNetPlayer() {},
    },
    server,
    getPlayerStart: () => nav!.getPlayerStart(entities),
    items: { netPickup: (np, a) => items!.netPickup(netPlayerOwner(np as NetPlayer), Number(a)), placeAuxItem: (t, sub, pos, value) => items!.placeAuxNet(t, sub, pos as THREE.Vector3, Number(value)) },
    // cWorld: StartMover(aMoverIdx, #NETMSG); ActivateCmd of plDynamic (DAT.MapObject of this map has no #switch before its END: none)
    world: { entity: WORLD_SOURCE, activateCmd() {}, startMover: i => fx?.movers[Number(i) - 1]?.start('NETMSG') },
    playerEntity: playerEnt, botEntity: i => botPool[i - 1], netPlayerEntity: i => netPlayers[i - 1],
    print: msg => gameHud?.msgBox.print(msg), netStat: t => { netStatText = t; gameHud?.sysInfo.setNetStat(t); }, // cOverlay.pgNetStat
    returnToStart: () => returnToStart(), clientConnectSuccess: () => gameHud?.msgStatic.reset(), // F_Main.ClientConnectSuccess
    lobby: { setLocalHostList: () => lobby?.setLocalHostList(), startSession: m => lobby?.startSession(m), step: dt => lobby?.step(dt) },
  };
  network = new Network(g, { ServerIP: base('ServerIP'), ServerPort: base('ServerPort'), UDP: base('UDP') });
  server.setNetwork(network);
  // cNetLobby (F_Build): [Network] LobbyIP / LobbyPort of DEF.Base
  const srv = server;
  lobby = new NetLobby(network, { gameType: 1, get fragLimit() { return cGame.fragLimit; }, get timeLimit() { return cGame.timeLimit; },
    playerCnt: () => srv.plPlayerStats.length, get botCount() { return cGame.botCount; }, get botSkill() { return cGame.botSkill; } }, base('LobbyIP'), base('LobbyPort'));
  // C_Weapon: cServer.Exec(#FIRESTART / #FIRESTOP / #WEAPON, pOwner.pNetID, ..); C_MsgBox: cNetwork #TALKSTART / #BROADCAST_TALK / #TALKSTOP
  items.exec = (c, id, a1) => server?.exec(c, id, a1);
  fx?.movers.forEach((m, i) => { m.onStart = () => server?.exec('WORLDSTARTMOVER', '', i + 1); });
  if (weapon) { weapon.exec = (c, a1) => server?.exec(c, playerEnt.netID, a1); weapon.now = () => gameMs; }
  if (gameHud) gameHud.msgBox.net = (c, a1) => { network?.cmd(c, c === 'BROADCAST_TALK' ? a1 : playerEnt.netID); };
  // cNetwork for the parts that read it (C_Config, F_Start)
  Object.defineProperties(cNetwork, {
    pmode: { get: () => network!.pmode, configurable: true },
    pLocalIP: { get: () => network!.pLocalIP, configurable: true },
    pInternetIP: { get: () => network!.pInternetIP, set: v => { network!.pInternetIP = v; }, configurable: true },
  });
}

/** C_Game.GetBotClass: (BotClass - 1 + i) mod class count, 0 -> class count */
const getBotClass = (i: number) => (cGame.botClass - 1 + i) % 3 || 3;
/** C_Game.StartGame: CheckBotPlayerAlloc (#AVAIL), EnumerateSkins(#BOT, #random), cServer.StartGame, cNetwork.StartGame
 *  (the session; everybody #INACTIVE until cNetwork.Step activates the session's entities: Exec(#ACTIVATENEW)),
 *  EnforceNetworkGame, StartMatch */
async function startGame() {
  if (!botGame || !sound || !server || !network) return;
  const count = Number((DEBUG && qs.get('bots')) || cGame.botCount), skill = Number((DEBUG && qs.get('skill')) || cGame.botSkill);
  for (const a of actors) a.dispose();
  actors.length = 0; bots.length = 0;
  playerEnt.displayName = playerName;
  // the local player's C_Actor (only seen when the match ends: PlayerPose)
  playerActor?.dispose();
  const pa = new Actor(scene, sound, playerClass, playerSkin, () => gameMs); await pa.init();
  pa.bot = { gameState: 'LIVE', weaponCurIdx: 1, get position() { return player!.position; },
    get groundPosition() { return playerEnt.groundPosition; }, groundNormal: playerEnt.groundNormal } as unknown as Bot;
  playerActor = pa;
  // EnumerateSkins: per class a counter plus a random offset
  const counter = [0, 0, 0, 0], offset = [0, random(3), random(3), random(3)];
  for (let i = 1; i <= Math.max(0, Math.min(7, count)); i++) {
    const cls = getBotClass(i), skinCnt = ACTOR_CLASS[cls]!.skins.length;
    counter[cls]++; const skin = (counter[cls] + offset[cls]) % skinCnt || skinCnt;
    const actor = new Actor(scene, sound, cls, skin, () => gameMs); await actor.init();
    let bot = botPool[i - 1];
    if (bot) { bot.actor = actor; bot.actorClass = cls; } // pActor.SetClass
    else { bot = new Bot(botGame, i, cls, actor); botPool.push(bot); }
    actor.bot = bot; bot.ai.setSkill(Math.max(1, Math.min(5, skill)));
    bots.push(bot); actors.push(actor);
    bot.actorSkin = skin; bot.gameState = 'AVAIL';
  }
  for (const b of botPool.slice(bots.length)) b.deactivate(); // #INACTIVE
  setTextureQuality(scene, textureQuality(), true); // (the port builds the actors here, the original in F_Build before F_Start applies the quality)
  const pc = ACTOR_CLASS[playerClass] ?? ACTOR_CLASS[1]!;
  await weapon?.setArm(pc.skins[playerSkin - 1] ?? pc.skins[0], pc.arm); // the first-person arm: GetActorProp(#ARM, .., pActorClass, pActorSkin)
  if (tags) tags.enabled = cGame.playerTags;
  server.startGame();
  network.startGame();
  enforceNetworkGame();
  cGame.multiplayer = network.pmode !== 'none'; // (gF_Main.SetAutoTempo(60 / 0): the port keeps its frame rate)
  urlSpawnPending = true;
  // StartMatch with pPrevLevel = 0: the greeting
  gameHud?.scoreBoard.reset(); prevLevel = 0;
  startMatch();
  vidTex.configure(); // F_Main #Run init: cWorld.ConfigureVidTex(42)
  if (import.meta.env.DEV) (window as any).__bots = bots;
}
/** C_Game.EnforceNetworkGame: a network game locks the console and turns the cheats and the time dilation off */
/** C_Game.EnforceNetworkGame(aNetworkMode): a network game locks the console and sets the standard physics, view and render style */
function enforceNetworkGame(mode = network?.pmode ?? 'none') {
  if (!command) return;
  if (mode === 'none') { command.pbLocked = false; return; }
  command.pbLocked = true;
  const h = command.h;
  h.cheat('GOD', false); h.cheat('BUDDHA', false); h.cheat('ghost', false);
  // (CollisionHeight, CollisionRadius, BaseEyeHeight, MaxStepHeight, ViewBobRate, ActivateReach, MouseKeyTurnFactor are only locals there)
  h.fov = 68.9975; h.renderStyle(false); h.timeDilation = 1; // cCamera.SetFOV, SetRenderStyle(1), cWorld.SetWorldColor(#restore), gTimeDilation
  if (!player) return;
  Object.assign(player.cfg.ground, { speed: 400, accel: 2000, friction: 800 }); Object.assign(player.cfg.air, { speed: 400, accel: 200, friction: 0 });
  Object.assign(player.cfg.water, { speed: 200, accel: 2000, friction: 1600 }); player.setJump(950, 360);
}
const urlWeapon = DEBUG ? Number(qs.get('weapon')) : 0;
const stepCamPos = new THREE.Vector3(), stepCamQuat = new THREE.Quaternion(), viewQuat = new THREE.Quaternion();
const playerView = () => viewQuat.setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(player!.pitch), THREE.MathUtils.degToRad(player!.yaw),
  THREE.MathUtils.degToRad(gameState === 'DEAD' ? collapseRoll : 0), 'YXZ')); // pvViewRotation = pvRotation (+ pvViewCollapseRot)
// C_Config.ApplySettings: pMouseLookSpeedYaw / Pitch = MouseSensitivity * 0.04 (pitch negative for InvertMouse), SetMouseSmoothing
let mouseYaw = 2.5 * 0.04, mousePitch = 2.5 * 0.04, smooth: number[][] = [[0, 0], [0, 0]], smoothIdx = 0;
const KEYTURN = 700;
await loadScreen?.step('initializing navigation ai', 21, initNav);
if (player) {
  controls.pointerSpeed = 0; // the port handles the mouse itself
  document.addEventListener('mousemove', e => { if (controls.isLocked) { mouseX += e.movementX; mouseY += e.movementY; } });
  camera.fov = CFG.fov; camera.updateProjectionMatrix();
  // ?spawn=x,y,z,yaw  (yaw in degrees, 180 = looking towards +z), e.g. the waterfall: ?spawn=278,-440,1150,180
  const sp = DEBUG ? qs.get('spawn')?.split(',').map(Number) : undefined;
  if (sp && sp.length >= 3 && sp.every(Number.isFinite)) spawnAt(new THREE.Vector3(sp[0], sp[1], sp[2]), sp[3] ?? 0);
  else spawnAtPlayerStart();
}
const spawnUrl = () => { const sp = DEBUG ? qs.get('spawn')?.split(',').map(Number) : undefined; return sp && sp.length >= 3 && sp.every(Number.isFinite) ? sp : null; };
/** C_Bot.Pickup */
const botOwner = (b: Bot): ItemOwner => ({ get live() { return b.gameState === 'LIVE'; }, get position() { return b.position; }, get netID() { return b.netID; }, pickup: (type, sub, value) => b.pickup(type, sub, value) });
/** C_NetPlayer.Pickup (cItemSys.NetPickup) */
const netPlayerOwner = (p: NetPlayer): ItemOwner => ({ get live() { return p.gameState === 'LIVE'; }, get position() { return p.position; }, get netID() { return p.netID; }, pickup: (type, sub, value) => p.pickup(type, sub, value) });
/** C_Player.Pickup */
const itemOwner: ItemOwner = {
  get live() { return gameState === 'LIVE'; },
  get position() { return player!.position; },
  get netID() { return playerEnt.netID; },
  pickup(type, sub, value, displayName) {
    if (type === 1) {
      if (health[sub] >= healthMax[sub]) return false;
      health[sub] = Math.min(healthMax[sub], health[sub] + value);
    } else if (sub >= 2 && sub <= 5 && !weapon!.pickup(type as 2 | 3, sub, value)) return false;
    gameHud?.msgBox.print('You picked up ' + displayName); // cOverlay.pMsgBox
    return true;
  },
};
/** F_Main after the player: clBot[i].Step, cMissileSys.Step, cItemSys.Step; cGame.Step releases the player starts */
function stepWorld() {
  for (const b of bots) b.step(STEP);
  for (const p of netPlayers) p.step(STEP); // clNetPlayer[i].Step
  missiles?.step(STEP);
  items?.step(STEP, [itemOwner, ...bots.map(botOwner)]);
  nav?.releasePlayerStart(); // (pDaemonInterval_ReleasePlayerStart is never set: every frame)
}
function playerCamRot() { return THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ').y); }
function spawnAt(pos: THREE.Vector3, yaw: number, weaponIdx?: number) {
  playerSpawnNode = 0;
  player!.spawn(pos, yaw); prevView.copy(player!.viewPosition); acc = 0;
  talkFlag = false; weaponPreTalkIdx = 0; health[2] = 0; hitDisabled = true; damageMultiplier = 1; weapon?.reset(); // (C_Player: pDamageMultiplier = 1.0)
  if (cGame.spectator) { health[1] = 0; fadeCommand('FROMBLACK', 1.0); gameState = 'SPECTATOR'; playerEnt.cullProxy(); return; } // (cPlayer.SPECTATE(1) follows in StartMatchPostSpawn)
  sound?.play('local', 'actor', playerClass, 'Spawn', null); // C_Player PlaySound(#Spawn)
  health[1] = healthMax[1];
  fadeCommand('FROMBLACK', 2.0);
  playerSpawnFx?.expire(); playerSpawnFx?.place(playerEnt.groundPosition); playerSpawnFx?.play(); // C_Actor.PlayerSpawn
  gameState = 'SPAWN'; spawnTimer = 0; spawnWeapon = urlWeapon >= 2 && urlWeapon <= 5 ? urlWeapon : weaponIdx ?? randomWeapon();
}

/** F_Main.SwitchState: #Run (capture the mouse, unpause) / #pause (release it, the pause panel) / 'none' (the score left F_Main) */
function switchState(st: typeof mainState, a1?: 1) {
  // F_Main.SwitchState(#CONSOLE): #pause first (without the panel), the console under the lifted 3D view; in a network game
  // that is the multiplayer pause and the game stays in #Run
  if (st === 'CONSOLE') {
    switchState('pause'); pausePanel?.show(false); if (!cGame.multiplayer) mainState = 'CONSOLE';
    gameConsole?.show(true); shiftViewport(true); return;
  }
  // F_Main.SwitchState(#editor): #pause (aOpt 1: also in a network game), C_Overlay #editor (no pause panel, no HUD panels, "EDIT MODE"), HideTags, the editor under the lifted view
  if (st === 'editor') {
    switchState('pause', 1); pausePanel?.show(false); gameHud?.sysInfo.show(false); gameHud?.showPanels(false); tags?.hide(); mainState = 'editor';
    shiftViewport(true); editor?.show(true); return;
  }
  const wasAux = !!(gameConsole?.pVisible || editor?.pVisible);
  if (gameConsole?.pVisible) gameConsole.show(false); // RefreshAuxUI, ShiftViewport(#restore)
  if (editor?.pVisible) editor.show(false);
  if (wasAux) shiftViewport(false);
  // SwitchState(#pause) in a network game: pMultiPlayerPauseFlag, #Run goes on, the mouse is released, C_Overlay #PAUSE_MULTIPLAYER
  if (st === 'pause' && cGame.multiplayer && a1 === undefined) {
    if (mainState === 'Run' || mainState === 'EndMatch') prePauseState = mainState;
    mpPause = true; mainState = prePauseState;
    pausePanel?.show(true, true); gameHud?.pause(true); gameHud?.mp3.cmd('Activate');
    mouseBtn.fill(false); keysDown.clear(); keys.clear();
    if (controls.isLocked) controls.unlock();
    return;
  }
  mpPause = false;
  gameHud?.sysInfo.show(st !== 'none'); // C_Overlay #Run / #pause / #CONSOLE: #SHOWSYSINFO (#editor hides it)
  if (st === 'Run' || st === 'EndMatch') gameHud?.showPanels(true); // C_Overlay.SwitchState(#Run): ShowPanels(1)
  if (st === 'pause' && mainState !== 'pause' && mainState !== 'CONSOLE' && mainState !== 'editor') prePauseState = mainState === 'EndMatch' ? 'EndMatch' : 'Run';
  mainState = st;
  pausePanel?.show(st === 'pause');
  gameHud?.pause(st === 'pause'); // C_Overlay.SwitchState(#pause): the score board and status line at blend 30
  const frozen = st === 'pause' || st === 'EndMatch'; // SwitchState(#pause): cPlayer.pause, clBot[i].pause -> pSpawnParSys.pause
  playerSpawnFx?.freeze(frozen); for (const a of actors) a.pause(frozen);
  // F_Main.SwitchState: the MP3 player's buttons work in the pause and while spectating
  if (st === 'pause' || (st === 'Run' && cGame.spectator)) gameHud?.mp3.cmd('Activate'); else if (st === 'Run') gameHud?.mp3.cmd('Deactivate');
  vidTex.pause(frozen); // pVidTex #pause / #resume
  if (st === 'Run') { sound?.pause(false); if (!cGame.spectator) controls.lock(); return; } // (spectator: keyboardFocusSprite, no CaptureMouse)
  mouseBtn.fill(false); keysDown.clear(); keys.clear();
  // #EndMatch: SwitchState(#pause, 1) without the panel (cSound.pause); the port keeps the pointer lock (re-locking needs a click)
  if (st === 'EndMatch') { sound?.pause(true); if (!cGame.spectator) controls.lock(); return; }
  if (controls.isLocked) controls.unlock();
  if (st === 'pause') sound?.pause(true);
}
/** cEngine.ShiftViewport(#CONSOLESHIFTUP / #restore): the 3D view and its overlays move up by the console height */
function shiftViewport(up: boolean) {
  const y = up ? -CONSOLE_HEIGHT * innerHeight / 600 : 0; // (the stage is taken as 600 high)
  for (const el of document.body.children) if (el !== gameConsole?.el && el !== editor?.el) (el as HTMLElement).style.translate = y ? `0 ${y}px` : '';
}
// ESC releases the pointer lock in the browser: that is the pause key here
controls.addEventListener('unlock', () => { if ((mainState === 'Run' || mainState === 'EndMatch') && !mpPause) switchState('pause'); });
/** F_Main.ReturnToStart: cGame.EndGame, go "Start" (F_Start: cSound.silence) */
function returnToStart() {
  network?.endGame(); // cGame.EndGame: cNetwork.EndGame
  for (const b of bots) b.deactivate();
  matchState = 'none'; orbit = null; specEntity = null; playerActor?.deactivate(); if (talkFlag) endTalk(); gameHud?.scoreBoard.reset(); gameHud?.msgStatus.reset(); // cGame.EndGame
  gameHud?.mp3.cmd('stop');
  switchState('none'); sound?.silence(); sound?.pause(false);
  menu!.gReturnFrame = ''; menu!.go('Start');
}
/** F_Rez / cEngine.UpdateResolution: windowed -> fullscreen (the browser's fullscreen; the original only switches on Windows) */
function enterDisplayMode() {
  if (displayModeSettings === 'fullscreen' && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
}
// C_Input.StepEscapeCheck: ESC in fullscreen goes back to windowed (pDisplayModeSettings = #WINDOWED)
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) displayModeSettings = 'windowed'; });
/** C_Config.ApplySettings(alPageFlag) */
function applySettings(pages: number[]) {
  const d = config!.plSettingsData, v = (x: string) => parseFloat(x) || 0, word1 = (x: string) => parseInt(x) || 0;
  if (pages[1]) {
    keyBind = ['', ...d[1].slice(1, 27)];
    const ms = v(d[1][27]) * 0.04; mouseYaw = ms; mousePitch = v(d[1][28]) ? -ms : ms;
    const sm = Math.max(0, Math.min(10, lingoInt(v(d[1][29]) - 0.5))); // cPlayer.SetMouseSmoothing
    smooth = Array.from({ length: sm > 0 ? sm + 1 : 1 }, () => [0, 0]); smoothIdx = 0;
    d[1][29] = `${sm}.00`;
    if (player) player.viewBob = Math.max(0.0001, v(d[1][30]) * 0.002);
    config!.pbAutoLoadConfig = v(d[1][31]) !== 0;
  }
  // (page 2, video: the renderer is WebGL, the resolution is the window; ParticleFX / DecalFX / Lightmap only set cEngine values
  //  that the already built systems and the loaded map never read again: they count after a restart)
  if (pages[2]) {
    displayModeSettings = d[2][3];
    setDecalOffset(parseInt(d[2][4].slice(0, 2)) || 24); camera.near = HITHER; camera.updateProjectionMatrix(); // SetDepthBuffer -> SetDecalOffset
    const tq = parseInt(d[2][5].charAt(0)); if (tq !== textureQuality()) setTextureQuality(scene, tq); // SetTextureQuality
    if (d[2][8] === 'off') coronas?.enable(false); else if (d[2][8] === 'on') coronas?.enable(true); // cEngine.SetCoronaFX
  }
  if (pages[3] && sound) {
    sound.setMasterVolume(Math.round(v(d[3][2]) / 10 * 255));
    const mp3 = gameHud?.mp3;
    if (mp3) {
      sound.enableBackgroundTrack(mp3.enable(v(d[3][6]) !== 0));
      mp3.cmd('SetVolume', Math.trunc(v(d[3][3]) / 10 * 255)); mp3.cmd('SETBUFFER', v(d[3][12]));
      for (let i = 1; i <= 5; i++) mp3.cmd('SETTRACKURL', i, d[3][6 + i]);
    }
    sound.mute(v(d[3][4]) !== 0);
    sound.positionalEffects = v(d[3][5]) !== 0; // cSound.SetEffect(#POSITIONAL)
  }
  if (pages[4]) {
    playerName = d[4][1]; playerEnt.displayName = playerName;
    cGame.spectator = v(d[4][2]) !== 0; playerClass = word1(d[4][3]) || 1; playerSkin = word1(d[4][4]) || 1; cGame.botClass = word1(d[4][7]) || 1;
    if (!(network?.pmode === 'CLIENT' && matchState !== 'none')) { // (a client in a game keeps the host's)
      cGame.botCount = v(d[4][5]);
      cGame.botSkill = BOT_SKILL_STRING.indexOf(d[4][6]) + 1 || 1; // SetEnumProperty(#BOTSKILL)
      cGame.fragLimit = v(d[4][9]); cGame.timeLimit = word1(d[4][10]);
    }
    cGame.playerTags = v(d[4][11]) !== 0;
    if (tags) tags.enabled = cGame.playerTags;
  }
  const n = network;
  if (pages[5] && n) {
    n.set('mode', d[5][1]); n.set('SERVERIP', d[5][2]); n.set('PORT', d[5][3]); n.set('udp', v(d[5][4]));
    n.set('password', d[5][5]); n.set('HOSTNAME', d[5][6]); n.set('HOSTPASSWORD', d[5][7]); n.set('HOSTPUBLISH', v(d[5][8]));
    n.set('HOSTMAXPLAYER', v(d[5][12])); n.set('INTERNETIP', d[5][10]); n.set('REMOTEHOSTNAME', d[5][11]);
  }
  if (!n) return;
  switch (n.pmode) {
    case 'CLIENT':
      if (playerName === 'Default Player') { playerName = 'Client Player'; playerEnt.displayName = playerName; }
      cGame.botCount = 0;
      break;
    case 'SERVER':
      if (playerName === 'Default Player') { playerName = 'Server Player'; playerEnt.displayName = playerName; }
      n.pHostMaxPlayer = Math.max(2, Math.min(n.pMaxConnections + 1, n.pHostMaxPlayer));
      if (cGame.botCount > n.pHostMaxPlayer - 2) cGame.botCount = n.pHostMaxPlayer - 2;
      d[4][5] = String(cGame.botCount); d[5][12] = String(n.pHostMaxPlayer);
      break;
  }
}
if (player) {
  const menuData: MenuData = await (await fetch('/menu/menu.json')).json();
  config = new Config(menuData.fields['DEF.ConfigDefault'], menuData.fields['DOC.KeyCodes']);
  config.readConfigFile();
  const gl = renderer.getContext(), dbg = gl.getExtension('WEBGL_debug_renderer_info');
  menu = new Menu(menuData, config, {
    async startGame() { // F_Main from "Start": the message box, cGame.StartGame, #Run
      enterDisplayMode();
      if (!cGame.spectator) controls.lock(); // (while the click still counts as a user gesture)
      fadeCommand('FROMBLACK', network?.pmode === 'CLIENT' ? 3600 : 2.5); // (a client: until C_Player.Spawn / Spectate fades in)
      sessionTimer = 0; // g3dSessionTimer
      gameHud?.msgBox.clear(); gameHud?.msgBox.print(menuData.fields.txtAppName, 'NOFADEIN');
      if (cGame.spectator) {
        gameHud?.msgBox.print('Spectator Mode:'); gameHud?.msgBox.print('  CLICK + DRAG = orbit camera');
        gameHud?.msgBox.print('  SPACE = change view, ARROW KEYS = move camera');
      }
      if (sound) gameHud?.speaker.update(sound); // F_Main.beginSprite: SpeakerIcon(#update)
      if (network?.pmode === 'CLIENT') gameHud?.msgStatic.print(`Connecting to ${network.get('SERVERIP')} (ESC to cancel)`); else gameHud?.msgStatic.reset(); // F_Main.beginSprite
      await startGame();
      switchState('Run');
    },
    resumeGame() { enterDisplayMode(); fadeCommand('FROMBLACK', 0.5); gameHud?.mp3.cmd('RESUMEGAME'); if (sound) gameHud?.speaker.update(sound); switchState(prePauseState); },
    applySettings,
    clientGame: () => network?.pmode === 'CLIENT' && matchState !== 'none' && server ? { botCount: server.getBotCount(),
      botSkill: ['1 - Recruit', '2 - Soldier', '3 - Mercenary', '4 - Warrior', '5 - Champion'][cGame.botSkill - 1] ?? '', gameType: 'Deathmatch', fragLimit: cGame.fragLimit, timeLimit: cGame.timeLimit } : null,
    lobby: () => lobby, netSetMode: mode => network?.set('mode', mode), // cNetLobby, cNetwork.Settings(#set, #mode, ..)
    msgBoxText: () => gameHud?.msgBox.getText() ?? '',
    rendererInfo: () => ({
      vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), model: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      version: gl.getParameter(gl.VERSION), depthBufferRange: '[16, 24]', colorBufferRange: '[16, 32]', textureUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
      maxTextureSize: `[${gl.getParameter(gl.MAX_TEXTURE_SIZE)}, ${gl.getParameter(gl.MAX_TEXTURE_SIZE)}]`, formats: '[#rgba8888, #rgba8880, #rgba5650, #rgba5551, #rgba5550, #rgba4444]',
    }),
    classNames: ACTOR_CLASS.slice(1).map(c => c!.name), skinNames: ACTOR_CLASS.slice(1).map(c => [...c!.skinNames]),
  });
  await menu.stage.init();
  pausePanel = new PausePanel(menuData.fields['HSR.PausePanel']); await pausePanel.init();
  showStatsKey = readProfileString(config.configFile, 'Engine', 'ShowStats');
  muteKey = readProfileString(config.configFile, 'Engine', 'Mute') || 'M';
  consoleKey = readProfileString(config.configFile, 'Engine', 'ShowConsole') || '`';
  initConsole(menuData, gl, dbg);
  editorKey = readProfileString(config.configFile, 'Engine', 'ShowEditor') || 'F12';
  await initEditor(menuData);
  (window as any).phosphor.hwCheck = () => menu?.go('HWCheck'); // F_HWCheck (no script of the original goes there)
  hud.textContent = '';
  await loadScreen?.step('initializing mapscript', 12);
  loadScreen?.cp('map loading complete');
  statsPerf.stop('EventBuild3DMap'); statsPerf.start('EventBuild3DPhysics'); statsPerf.stop('EventBuild3DPhysics'); statsPerf.stop('EventBuild3D'); statsPerf.stop('EventBuild');
  loadScreen?.hide(); loadScreen = undefined; // F_Build -> "Start"
  menu.go('Start');
  statsPerf.stop('EventInit'); // F_Start.beginSprite
}

/** C_Editor (F_Build) and its Configure in F_Main.InitAuxUI */
async function initEditor(md: MenuData) {
  if (!botInit) return;
  const { tw, mapDef } = botInit;
  const ed = new Editor({
    scene, camera, canvas: renderer.domElement, world: tw, nav: () => nav,
    config: (sec, key) => readProfileString(config!.configFile, sec, key), mapNav: mapDef.NAV ?? {},
    spectator: () => cGame.spectator, spectatorPosition: () => specEntity ? entPos(specEntity) : player?.position ?? new THREE.Vector3(),
    playerView: () => ({ position: player ? player.viewPosition.clone() : camera.position.clone(), rotation: new THREE.Vector3(player?.pitch ?? 0, player?.yaw ?? 0, 0) }),
    baseEyeHeight: CFG.baseEyeHeight,
    setPlayer(pos, rot) { if (!player) return; player.position.copy(pos); player.yaw = rot.y; player.pitch = rot.x; }, // cPlayer.pvPosition / pvRotation
    playerStats: () => playerStats().map(s => ({ displayName: s.entity.displayName, playerType: s.entity.playerType as 'local' | 'BOT', position: entPos(s.entity) })),
    localPlayer: () => ({ displayName: playerEnt.displayName, playerType: 'local', position: player?.position ?? new THREE.Vector3() }),
    proxies: () => [...(playerProxy ? [{ p: playerProxy, type: 'local' as const }] : []), ...bots.map(b => ({ p: b.proxy, type: 'BOT' as const }))]
      .filter(x => x.p.enabled).map(x => ({ matrix: x.p.matrix, type: x.type })), // (culled proxies are under pNodeOutWorld)
    collideNever: () => { const l: THREE.Object3D[] = []; scene.traverse(o => { if (NO_COLLIDE.test(o.name) && !NO_COLLIDE.test(o.parent?.name ?? '')) l.push(o); }); return l; },
    editorCrosshair: on => weapon?.editorCrosshair(on),
    calcCull(on) { for (const e of entities) if (on) e.cullProxy(); else e.unCullProxy(); }, // (the port's items have no collision models)
    botsInitNav() { for (const b of bots) b.navNodeData = nav!.nodes.map(() => ({ timeStamp: gameMs })); },
  });
  await ed.init(md.fields['HSR.EditorPanel']);
  editor = ed;
  (window as any).phosphor.editor = ed;
}

/** C_Console + C_Command with F_Main.InitAuxUI (PrintMsg #WELCOME) */
function initConsole(md: MenuData, gl: WebGLRenderingContext | WebGL2RenderingContext, dbg: WEBGL_debug_renderer_info | null) {
  const con = gameConsole = new Console();
  con.consoleKeyCode = Object.entries({ Backquote: '`' }).find(([, k]) => k === consoleKey)?.[0] ?? 'Backquote';
  const vec = (v: THREE.Vector3 | number[]) => { const a = Array.isArray(v) ? v : v.toArray(); return `vector( ${a.map(x => x.toFixed(4)).join(', ')} )`; };
  const graphics = () => {
    const ri = { vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), model: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
    return [`renderer: #webgl`, ` display: ${screen.width} x ${screen.height} ${screen.colorDepth} bit color  viewport: ${innerWidth} x ${innerHeight}`,
      `  driver: ${ri.vendor} ${ri.model}  ${gl.getParameter(gl.VERSION)}`,
      `          textureunits: ${gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)}  maxtexturesize: [${gl.getParameter(gl.MAX_TEXTURE_SIZE)}, ${gl.getParameter(gl.MAX_TEXTURE_SIZE)}]`,
      `          textureformats: [#rgba8888, #rgba8880, #rgba5650, #rgba5551, #rgba5550, #rgba4444]`, `          depthbuffer: [16, 24]  colorbuffer: [16, 32]`].join('\n');
  };
  const rebind = () => { config!.getSettings(); applySettings([0, 1, 0, 0, 0, 0, 0]); }; // cInput.BindAllInputKeys
  const setCtl = (k: string, v: string) => { config!.configFile = writeProfileString(config!.configFile, 'Controls', k, v); };
  const PRESET: Record<string, [string, string][]> = {
    WASD: [['MoveForward', 'W'], ['MoveBackward', 'S'], ['StrafeLeft', 'A'], ['StrafeRight', 'D'], ['Jump', 'SPACE'], ['Crouch', 'C']],
    CURSOR: [['MoveForward', 'UP'], ['MoveBackward', 'DOWN'], ['StrafeLeft', 'LEFT'], ['StrafeRight', 'RIGHT'], ['Jump', 'NUM0'], ['Crouch', 'NUM.']],
    WALKTHROUGH: [['MoveForward', 'UP'], ['MoveBackward', 'DOWN'], ['StrafeLeft', ','], ['StrafeRight', '.'], ['Jump', 'SPACE'], ['Crouch', 'C'],
      ['TurnLeft', 'LEFT'], ['TurnRight', 'RIGHT'], ['LookUp', 'PAGEUP'], ['LookDown', 'PAGEDOWN'], ['Fire', 'CTRL']],
  };
  const setVisible = (re: RegExp, on: boolean) => scene.traverse(o => { if (re.test(o.name)) o.visible = on; });
  const cmd = command = new Command({
    print: t => con.print(t),
    appName: md.fields.txtAppName.trim(), version: md.fields.txtVersion.trim(), lifespan: (md.fields.txtBuildLifeSpan ?? '').trim(),
    fps: () => fpsValue, frameTime: () => frameTimeValue,
    graphics, systemReport: () => [`${md.fields.txtAppName.trim()} build: ${md.fields.txtVersion.trim()}`, graphics(), `OS: ${navigator.platform} ${navigator.userAgent}`].join('\n'),
    disableTalkKey() { talkKeyDisabled = true; },
    switchState(s) {
      if (s === 'editor') { if (editor) switchState('editor'); return; }
      if (s === 'settings') { switchState('none'); menu!.gReturnFrame = 'Rez'; menu!.go('SET1'); return; }
      if (s === 'menu') { returnToStart(); return; }
      if (s === 'Run') { switchState('Run'); return; }
      switchState('pause');
    },
    get fov() { return camFx?.fov ?? CFG.fov; }, set fov(v) { camFx?.setFov(v); if (camFx) camFx.fovMax = camFx.fov; }, // C_Camera.SetFOV
    get brightness() { return brightnessPct; }, set brightness(v) { brightnessPct = setMapBrightness(v); },
    lightMap: (layer, on) => (on !== undefined && enableMapTex(layer, on), `lightmap mode = ${getLightMapMode()}, visibility = ${mapTexVisibility()}`),
    renderStyle(wire) { // SetRenderStyle(1 / 2) and cWorld.SetWorldColor
      scene.traverse(o => { const m = (o as THREE.Mesh).material; if (m) for (const x of Array.isArray(m) ? m : [m]) if ('wireframe' in x) (x as THREE.MeshBasicMaterial).wireframe = wire; });
      renderer.setClearColor(wire ? 0x808080 : 0x000000);
    },
    barrier: on => setVisible(/^_BAR_/, on), volumes: on => setVisible(/^_(WTR|DMG)_/, on),
    get timeDilation() { return timeDilation; }, set timeDilation(v) { timeDilation = v; if (sound) { sound.rate = v; if (!sound.muteState) sound.muteUnMuteUponUnPause = true; } },
    get maxFps() { return maxFps; }, set maxFps(v) { maxFps = v; },
    spectate: () => switchToSpectate(),
    cheat(c, on) { // C_Game.SetCheat
      cheats[c] = on;
      if (c === 'GOD') hitDisabled = on;
      if (c === 'BUDDHA') damageMultiplier = on ? 0 : 1;
      if (c === 'ghost' && player) player.ghost = on;
    },
    get masterVolume() { return sound?.masterVolume ?? 0; }, set masterVolume(v) { sound?.setMasterVolume(v); },
    get positional() { return sound?.positionalEffects ?? true; }, set positional(v) { if (sound) sound.positionalEffects = v; },
    mute: on => { if (sound) gameHud?.speaker.mute(sound, on); },
    get physics() { return player!.cfg; }, setJump: (g, j) => player?.setJump(g, j), enforceNetworkGame: m => enforceNetworkGame(m), scaleMap: sc => scaleMap?.(sc), get network() { return network; },
    lookSpeed: { get yaw() { return mouseYaw; }, set yaw(v) { mouseYaw = v; }, get pitch() { return mousePitch; }, set pitch(v) { mousePitch = v; } },
    position: () => `${vec(player!.position)}, ${vec([player!.pitch, player!.yaw, 0])}`,
    weaponCount: () => weapon?.inv.length ? weapon.inv.length - 1 : 0,
    weaponGet(i, max) {
      if (!weapon) return;
      weapon.inv[i] = 1; if (max !== 0) WEAPONS[i].maxAmmo = max; weapon.ammo[i] = WEAPONS[i].maxAmmo;
    },
    get pickupRadius() { return (items?.items[0] as unknown as { def: { radius: number } } | undefined)?.def.radius ?? 60; },
    set pickupRadius(r) { for (const it of [...(items?.items ?? []), ...(items?.auxItems ?? [])]) (it as unknown as { def: { radius: number } }).def.radius = r; },
    config: {
      save: () => config!.writeConfigFile(),
      autoload: v => { config!.configFile = writeProfileString(config!.configFile, 'Engine', 'AutoLoadConfig', v); },
      reset: () => { config!.resetDefault(); rebind(); },
      preset: p => { for (const [k, v] of PRESET[p]) setCtl(k, v); if (p === 'WALKTHROUGH' && player) player.pitch = 0; rebind(); },
      bind: (c, k) => { setCtl(c, k); rebind(); },
      keyNames: keyCodeNames,
    },
    bots: () => bots.map((b, i) => ({
      setSkill: (v: number) => b.ai.setSkill(v), attackInterval: 0, // (pAttackTestInterval: set, never read by C_BotAI)
      switchWeapon: (v: number) => { b.switchWeapon(v); b.ammo[v] = b.ammoMax[v]; },
      // C_Command "bot n skin / class [v]": without a value botIdx mod skinCnt / pActorClassCount (0 -> the count); C_Actor.SetSkin / SetClass
      skin: (v?: number) => {
        const a = actors.find(x => x.bot === b); if (!a) return;
        const cnt = ACTOR_CLASS[a.actorClass]!.skinNames.length;
        a.setSkin(v ?? ((i + 1) % cnt || cnt)); b.actorSkin = a.actorSkin;
      },
      cls: (v?: number) => {
        const a = actors.find(x => x.bot === b); if (!a) return;
        const cnt = ACTOR_CLASS.length - 1;
        a.setClass(v ?? ((i + 1) % cnt || cnt)); b.actorClass = a.actorClass; b.actorSkin = a.actorSkin;
      },
      proxy: (on: boolean) => { if (on) b.unCullProxy(); else b.cullProxy(); },
      cmd: (c: string) => b.cmd(c),
      debug: (v: number) => { b.debug = v; b.ai.debug = v; },
    })),
    restartLevel: () => { void startGame().then(() => switchState('Run')); },
  });
  con.exec = t => cmd.exec(t);
  cmd.printWelcome();
}
let brightnessPct = 100;
if (import.meta.env.DEV) (window as any).__game = { get player() { return player; }, mouseBtn, keys, health, get menu() { return menu; }, get state() { return mainState; }, switchState, cGame,
  get match() { return { matchState, matchTimer, matchInterval }; }, get server() { return server; }, get network() { return network; }, netPlayers, fragStat, get hud() { return gameHud; }, get missiles() { return missiles; },
  get coronas() { return coronas; }, get weapon() { return weapon; }, get camera() { return camera; }, get tags() { return tags; },
  get spec() { return { specEntity, orbit, gameState, talkFlag }; }, get sound() { return sound; }, scene, applySettings, get config() { return config; }, get command() { return command; }, get bots() { return bots; } };
/** F_Main #Run with the player in #SPECTATOR (spectator mode): the world, bots, missiles and items step; the camera follows
 * the viewed player; the HUD shows that player (UpdateGameHUD(pSpectatorEntity, #all)) */
function spectatorFrame(dt: number) {
  playerEnt.cullProxy();
  for (acc += dt; acc >= STEP; acc -= STEP) {
    gameMs += STEP * 1000; fx?.step(STEP); stepWorld();
    sound?.step(STEP, camera.position, camera.quaternion);
  }
  // C_Bot.Spawn of the viewed bot: cGame.SpectateUpdate (the view jumps)
  if (specEntity && specEntity.gameState !== specPrevState) { if (specEntity.gameState === 'SPAWN') orbitCmd(specEntity, 'MOUSE', false); specPrevState = specEntity.gameState; }
  spectatorKeys(dt); if (orbit) orbitStep(dt);
  const zone = zones?.step(camera.position); if (zone) sound?.play('world', 'map', zone, 'ambient', null); // C_World.CameraZoneSwitch
  tags?.step(dt, camera); overlayStep(dt); gameHud?.step(dt); coronas?.step(dt, camera);
  matchStep(dt);
  if (specEntity) {
    const b: Bot | NetPlayer | undefined = bots.find(x => x === specEntity) ?? netPlayers.find(x => x === specEntity); // (cOverlay.UpdateGameHUD of the viewed bot / net player)
    if (b) gameHud?.update(b.health[1], b.health[2], b.weaponCurIdx, b.ammo[b.weaponCurIdx], b.ammoMax[b.weaponCurIdx]);
    else gameHud?.update(health[1], health[2], weapon?.curIdx ?? 1, weapon?.ammo[weapon.curIdx] ?? 0, WEAPONS[weapon?.curIdx ?? 1].maxAmmo);
  }
  hud.textContent = debugHud ? 'Zuschauer: Klicken + Ziehen dreht die Kamera, Leertaste naechster Spieler, Pfeiltasten Abstand / Hoehe' : '';
  gameHud?.show(true); coronas?.show(true);
  for (const a of actors) a.render(dt, camera); for (const a of netActors) a.render(dt, camera);
  if (weapon) { weapon.render(camera, player!.walkBob, false); missiles!.render(camera); items?.render(camera); }
  playerSpawnFx?.step(dt); playerSpawnFx?.render(camera);
  updatePointLights();
  sky?.position.copy(camera.position);
  renderer.render(scene, camera);
}
const timer = new THREE.Timer();
renderer.setAnimationLoop(t => {
  if (mainState === 'Run' && t - lastFrameT < 1000 / maxFps - 1) return; // puppetTempo(pRunTempo)
  lastFrameT = t;
  timer.update(t); const raw = timer.getDelta(); fpsValue = raw > 0 ? 1 / raw : 0;
  if (mainState === 'Run') {
    sessionTimer += raw; fpsCnt++;
    if (t - fpsTime > 507) {
      gfps = 1000 * fpsCnt / (t - fpsTime); fpsTime = t; fpsCnt = 0;
      if (sessionTimer > 5) { if (gfps > gMax) gMax = gfps; if (gfps < gMin) gMin = gfps; } else { gMax = -9999; gMin = 99999; }
      gameHud?.sysInfo.update(gfps, gMax, gMin);
    }
  }
  const dt = frameTimeValue = Math.min(raw * timeDilation, 0.1); // F_Main: pFrameTime * gTimeDilation, capped at 0.1
  coronas?.show(!(menu?.active || mainState === 'none' || mainState === 'editor')); tags?.show(!(menu?.active || mainState === 'none'));
  // Step_Pause / Step_Spectator: the rollover layer of the speaker icon
  if (mainState === 'pause' || mpPause || (mainState === 'Run' && cGame.spectator)) gameHud?.speakerHover(mouseLoc.x, mouseLoc.y); else gameHud?.speakerHover(-1, -1);
  if (!(menu?.active || mainState === 'none')) gameHud?.mp3Step(dt, mouseLoc.x, mouseLoc.y, mouseDownFree); // C_Overlay.Step / Step_Pause
  if (menu?.active || mainState === 'none') return; // the score is on Start / SET1..6 (or F_Rez): no 3D sprite
  if (mainState === 'editor') { editor!.step(dt); sky?.position.copy(camera.position); renderer.render(scene, camera); return; } // F_Main #editor: cEditor.Step
  if (mainState === 'pause' || mainState === 'CONSOLE') { renderer.render(scene, camera); return; } // F_Main #pause / #CONSOLE: nothing steps
  if (mainState === 'EndMatch' && player) { // F_Main #EndMatch: world, player (#SPECTATOR), camera, overlay, cGame; the bots only render
    fx?.step(dt);
    spectatorKeys(dt); if (orbit) orbitStep(dt); // cPlayer.Step (#SPECTATOR), cCamera.Step
    tags?.step(dt, camera); overlayStep(dt); gameHud?.step(dt); coronas?.step(dt, camera);
    matchStep(dt);
    playerActor?.render(dt, camera);
    for (const a of actors) a.render(dt, camera); for (const a of netActors) a.render(dt, camera);
    playerSpawnFx?.step(dt); playerSpawnFx?.render(camera);
    updatePointLights();
    if (weapon) { weapon.render(camera, player.walkBob, false); missiles!.render(camera); items?.render(camera); }
    sky?.position.copy(camera.position);
    renderer.render(scene, camera);
    return;
  }
  if (mainState === 'Run') network?.step(dt); // F_Main #Run: cNetwork.Step
  // #SPECTATOR, and #INACTIVE until the session activates the player (a client: until it is connected)
  if (player && !fly && (gameState === 'SPECTATOR' || gameState === 'INACTIVE') && mainState === 'Run') { spectatorFrame(dt); return; }
  if (player && !fly) {
    const turn = KEYTURN * dt;
    if (down(KEY.turnL)) mouseX -= turn; if (down(KEY.turnR)) mouseX += turn;
    if (down(KEY.lookUp)) mouseY -= turn; if (down(KEY.lookDown)) mouseY += turn;
    smooth[smoothIdx] = [mouseX * mouseYaw, mouseY * mousePitch]; smoothIdx = (smoothIdx + 1) % smooth.length; mouseX = mouseY = 0;
    if (!mpPause) player.look(smooth.reduce((a, v) => a + v[0], 0) / smooth.length, smooth.reduce((a, v) => a + v[1], 0) / smooth.length);
    // C_Player/C_Collision work per frame and were tuned at F_Main's nominal 60 fps; at 120 Hz they jitter on walls.
    // So the physics runs in fixed 1/60 s steps and the camera is interpolated in between.
    const live = gameState === 'LIVE' && !talkFlag && !mpPause; // C_Player.Step: the move keys only count in #LIVE, not while talking nor in the multiplayer pause
    const input = !live ? { forward: false, back: false, left: false, right: false, jump: false, crouch: false, walk: false } : {
      forward: down(KEY.forward), back: down(KEY.back), left: down(KEY.left), right: down(KEY.right),
      jump: down(KEY.jump), crouch: down(KEY.crouch), walk: down(KEY.walk),
    };
    for (acc += dt; acc >= STEP; acc -= STEP) {
      prevView.copy(player.viewPosition);
      gameMs += STEP * 1000; // gCurMilliSeconds
      fx?.step(STEP); // C_World.Step + C_MapScript.Step
      playerEnt.cullProxy(); // F_Main: cPlayer.CullProxy, Step, camera, weapon, UnCullProxy
      player.step(STEP, input);
      playerProxy?.place(player.position, player.yaw); // C_Actor.Step_Player
      if (gameState === 'DEAD' && stepDead(STEP)) { stepWorld(); continue; }
      fx?.touch(player.groundModel); // C_World.CheckTriggers
      if (sound) for (const e of player.events) { // C_Player.PlaySound
        const surf = surfaceType(modelShader.get(player.groundModel));
        if (e === 'step') sound.play('local', 'Surface', surf, 'Step', null);
        else if (e === 'land') { sound.play('local', 'Surface', surf, 'Land', null); if (player.fallHeight > FATAL_FALL_HEIGHT) playerHit(10, 200, 1, null, WORLD_SOURCE); }
        else if (e === 'jump') sound.play('local', 'actor', playerClass, 'jump', null);
        else sound.play('world', 'world', 1, 'jumppad', player.position);
      }
      for (const e of player.events) if (e === 'jump' || e === 'jumppad') server?.exec('jump', playerEnt.netID, e === 'jump' ? 1 : 2); // C_Player.Jump / JumpPadLaunch
      if (sound && fx) for (const m of fx.movers) { // C_World.PlaySound for the lift
        for (const e of m.events) {
          if (e.snd === 'LIFTLOOP') moverSndChannel = sound.play('world', 'world', 1, 'LIFTLOOP', e.pos);
          else sound.play('world', 'world', 1, e.snd, e.pos, e.snd === 'LIFTEND' ? moverSndChannel : undefined);
        }
        m.events.length = 0;
      }
      // C_Camera.Step, C_Weapon.Step, C_MissileSys.Step
      if (weapon && camFx && missiles) {
        playerView(); camFx.step(STEP, viewQuat); camFx.apply(player.viewPosition, viewQuat, stepCamPos, stepCamQuat);
        const zone = zones?.step(stepCamPos); if (zone) sound?.play('world', 'map', zone, 'ambient', null); // C_World.CameraZoneSwitch
        if (gameState === 'SPAWN') { // C_Player.Step #Spawn (pSpawnDuration 2)
          playerSpawnFx?.rotate(180 * STEP); spawnTimer += STEP;
          if (spawnTimer > 2 - 1.0) playerSpawnFx?.endLoop();
          if (spawnTimer > 2) { server?.exec('ENDSPAWN', playerEnt.netID, playerSpawnNode); playerSpawnFx?.expire(); gameState = 'LIVE'; if (!cheats.GOD) hitDisabled = false; weapon.pickup(3, spawnWeapon, WEAPONS[spawnWeapon].itemValue); }
        }
        const sel = [1, 2, 3, 4, 5].find(n => down(KEY.weapon1 + n - 1)) ?? 0;
        weapon.step(STEP, talkFlag || mpPause ? { fire: false, altFire: false, next: false, prev: false, select: 0 } // C_Weapon: no input while talking
          : { fire: down(KEY.fire), altFire: down(KEY.altFire), next: down(KEY.next), prev: down(KEY.prev), select: sel },
          gameState === 'LIVE', stepCamPos, stepCamQuat, player.walkBob, viewQuat);
        playerEnt.unCullProxy();
        stepWorld();
        sound?.step(STEP, stepCamPos, stepCamQuat); // C_SoundInternal.Step
      } else playerEnt.unCullProxy();
      if ((dmgTimer += STEP) > DAMAGE_INTERVAL) {
        dmgTimer = 0;
        if (inDamageVolume(player.position)) playerHit(10, 200, 1, null, WORLD_SOURCE); // C_MapScript damage volume, cWorld as source
      }
    }
    if (acc < 0) acc = 0; // a respawn inside the loop resets acc
    camera.position.lerpVectors(prevView, player.viewPosition, acc / STEP);
    playerView();
    if (camFx) {
      camFx.apply(camera.position, viewQuat, camera.position, camera.quaternion);
      if (camera.fov !== camFx.fov) { camera.fov = camFx.fov; camera.updateProjectionMatrix(); }
    } else camera.quaternion.copy(viewQuat);
    tags?.step(dt, camera); overlayStep(dt); gameHud?.step(dt); coronas?.step(dt, camera); // C_Overlay.Step_Tags, Step
    vidTex.step(dt); // cWorld.Step_VidTex
    demo?.step(dt); // cDemo.Step
    matchStep(dt); // cGame.Step
    if (weapon) gameHud?.update(health[1], health[2], weapon.curIdx, weapon.ammo[weapon.curIdx], WEAPONS[weapon.curIdx].maxAmmo);
    const left = matchState === 'MATCH' ? Math.max(0, matchInterval - matchTimer) : 0;
    hud.textContent = `Match: ${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}  (Fraglimit ${cGame.fragLimit}, Backspace: Scoreboard)\n\nSpieler  ${player.position.toArray().map(Math.round).join(', ')}  ${player.state}  ${Math.round(player.speed2D)}/s\n` +
      `Boden: ${player.groundModel}${player.fallHeight > 16 ? '  Fallhoehe ' + Math.round(player.fallHeight) : ''}\n` +
      `Sound: ${!sound ? '-' : sound.ctx.state === 'running' ? sound.playing() || '-' : 'aus (klicken)'}\n` +
      `Gesundheit ${health[1]}  Ruestung ${health[2]}\n` +
      (weapon ? (gameState === 'SPAWN' ? 'Spawn ...' : gameState === 'DEAD' ? 'TOT' : `${weapon.name}  ${weapon.ammo[weapon.curIdx]}/${WEAPONS[weapon.curIdx].maxAmmo}`) + '\n' : '') +
      'P / ESC: Pause-Menue | R naechster Spawn | V Freiflug | H Debug-Anzeige';
    hud.style.display = debugHud ? '' : 'none';
  } else {
    controls.pointerSpeed = 1;
    const v = (keys.has('ShiftLeft') ? 2000 : 600) * dt;
    if (keys.has('KeyW')) camera.translateZ(-v);
    if (keys.has('KeyS')) camera.translateZ(v);
    if (keys.has('KeyA')) camera.translateX(-v);
    if (keys.has('KeyD')) camera.translateX(v);
    if (fx) for (acc += dt; acc >= STEP; acc -= STEP) fx.step(STEP);
    if (player) hud.textContent = 'Freiflug  ' + camera.position.toArray().map(Math.round).join(', ') + '\nV: Spieler hier absetzen';
  }
  if (player && !fly) controls.pointerSpeed = 0;
  gameHud?.show(!!player && !fly); if (fly) hud.style.display = '';
  coronas?.show(!!player && !fly);
  for (const a of actors) a.render(dt, camera); for (const a of netActors) a.render(dt, camera); // clBot[i].UnCull
  if (weapon && player) { weapon.render(camera, player.walkBob, !fly); missiles!.render(camera); items?.render(camera); }
  playerSpawnFx?.step(dt); playerSpawnFx?.render(camera);
  updatePointLights();
  for (const m of mixers) m.update(dt);
  sky?.position.copy(camera.position);
  renderer.render(scene, camera);
});
