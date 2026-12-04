// Port of C_NetPlayer: another player of a network game (on a client also the host's bots), moved by the SYN messages
// of its owner. Between two SYNs it runs on at the velocity the last two gave (pPosDeltaFactor 0.9, pRotDeltaFactor 0.8),
// snaps to the net position within 2 units, keeps on the ground below it, and plays the motions C_Actor.Step_Net picks
// from that velocity (also part of this file: the move direction is the angle between the model's and the control
// node's forward). Its owner decides its death (DIE); here it only shows hits, fires the missiles of FST..FSP (they
// hurt the local player and the local bots like anybody's), and after a death waits the fall, lay and fade times
// before cServer.Exec(#respawn). No rendering in here (C_Actor sits behind NetActor), so it runs in Node.
import { Vector3 } from 'three';
import { ActorProxy, GAME_STATE_INTERVAL, Vec2Rot2D } from './bot.ts';
import { WEAPONS, type Entity, type GameState, type HitSource } from './combat.ts';
import type { TriWorld } from './physics.ts';

const V = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const Sign = (n: number) => (n < 0 ? -1 : n > 0 ? 1 : 0);
const fwd = (yaw: number) => V(-Math.sin(yaw * D2R), 0, -Math.cos(yaw * D2R));
const angleBetween = (a: Vector3, b: Vector3) => (a.lengthSq() && b.lengthSq() ? a.angleTo(b) * R2D : 0);
const AMMO_MAX = WEAPONS.map(w => w.maxAmmo), FIRE_INTERVAL = WEAPONS.map(w => w.fire);
/** cEngine.pvPosOutWorld */
const POS_OUT_WORLD = V(0, -100000, 0);
const FIRING_MOTION = new Set(['RUNF_FIRE', 'RUNB_FIRE', 'RUNL_FIRE', 'RUNR_FIRE', 'Biggun_Aimed', 'Biggun_Burst', 'Rifle_Aimed', 'Rifle_Burst'].map(s => s.toLowerCase()));

/** C_Actor as C_NetPlayer uses it */
export interface NetActor {
  playMotion(id: string, force?: boolean): void;
  spawn(position: Vector3, groundPosition: Vector3, yaw: number, opt?: 'NOSPAWNFX'): void;
  setBlend(blend: number, opt?: 'WEAPONONLY' | 'ACTORONLY'): void;
  switchWeapon(idx: number): void;
  setClass(cls: number): void; setSkin(skin: number): void;
  fireWeaponNet(firePos: Vector3, fireDirN: Vector3, ray: (o: Vector3, d: Vector3) => Vector3 | null, launch: (pos: Vector3, dirN: Vector3) => void): void;
  fireStart(): void; fireStop(): void;
  playSound(cmd: 'fire' | 'ENDFIRE' | 'jumppad' | 'HEADSHOT' | 'GRUNT' | 'DEATH' | 'TAUNT'): void;
  /** the looping fire sound (the end of Step_Net) */
  stepBot(dt: number): void;
  setNode(position: Vector3, yaw: number): void;
  deactivate(): void;
  pause(on: boolean): void;
  spawnFxStep?(dt: number, endLoop: boolean): void; spawnFxExpire?(): void;
  /** the actor's view of its owner (C_Actor.pOwner) */
  bot: unknown;
}
/** what C_NetPlayer reaches through the globals */
export interface NetPlayerGame {
  world: TriWorld;
  nav: { nodes: { position: Vector3 }[]; binSpaceXYZ(p: Vector3): [number, number, number] };
  /** the milliSeconds */
  ms(): number;
  /** cNetwork.pSyncTimerInterval */
  syncInterval: number;
  getRandomWeapon(): number;
  launch(type: number, pos: Vector3, dirN: Vector3, owner: NetPlayer): void;
  /** cServer.Exec(#ENDSPAWN / #respawn, pNetID, a1) */
  serverExec(cmd: 'ENDSPAWN' | 'respawn', id: string, a1?: unknown): void;
  /** cServer.UpdatePlayerStats(#FRAG, ..) and cOverlay.pScoreBoard.cmd(#UPDATEIFVISIBLE) */
  frag(sourceID: string, targetID: string): void;
  /** cOverlay.pMsgBox.cmd(#print, ..) */
  print(msg: string): void;
  /** cGame.GetKillVerb(aIdx) */
  killVerb(idx: number): string;
  /** cGame.pbSpectator and cGame.pSpectatorEntity = me: cOverlay.UpdateGameHUD(me, ..) / cGame.SpectateUpdate */
  spectated?(np: NetPlayer): boolean; updateGameHud?(np: NetPlayer, what: string): void; spectateUpdate?(): void;
}

type MoveDir = 'forward' | 'back' | 'left' | 'right' | 'STOPPED';

export class NetPlayer implements Entity {
  readonly playerType = 'network' as const;
  index: number; proxyName: string; displayName = ''; netID = '';
  actorClass: number; actorSkin = 0;
  actor: NetActor; proxy: ActorProxy; spectator = false;
  gameState: GameState = 'INACTIVE';
  collisionHeight = 39; collisionRadius = 32; fatalHitFlag = false;
  // pvPosition / pvRotation and the net state
  position = V(); rotation = V(); prevNetPosition = V(); prevNetRotation = V(); positionDelta = V(); rotationDelta = V();
  posDeltaFactor = 0.9; rotDeltaFactor = 0.8;
  velocity = V(); rotVelocity = V(); velocity2D = V(); speed2D = 0; speed2dEpsilon = 0.01; maxRotSpeed = 360;
  debug = 0; speed2DHistory: [number, number][] = []; setSyncIntervals: number[] = [];
  netTimeStamp = 0; netTimeDelta = 0; netPosition = V(); netRotation = V();
  positionEpsilon = 2.0; rotationEpsilon = 1.0; groundContactEpsilon = 4.0;
  setSyncTimeStamp = 0; setSyncInterval = 0; setSyncElapsedTime = 0; setSyncElapsedMax: number; setSyncElapsedMaxExceedFlag = false;
  /** the control node's y rotation (it points along the 2D velocity while moving) */
  controlYaw = 0;
  groundModel = ''; groundPosition = V(); groundNormal = V(0, 1, 0);
  positionState: 'GROUND' | 'AIR' = 'GROUND';
  binSpaceXYZ: [number, number, number] = [0, 0, 0];
  curNavNode = 0; spawnNode = 0; spawnWeapon = 0; flagDropIn = false;
  spawnTimer = 0; spawnDuration = 0; timer = 0; deathStage = 0; deathDuration = 0;
  health = [0, 0, 0]; healthMax = [0, 100, 100]; ammo = [0, 0, 0, 0, 0, 0]; ammoMax = AMMO_MAX.slice(); weaponInv = [0, 0, 0, 0, 0, 0];
  weaponCurIdx = 2; weaponNextIdx = 0; fireInterval = FIRE_INTERVAL.slice();
  hitDisabled = false; damageMultiplier = 1.0; fragSource: HitSource | null = null;
  fireStartTimeStamp = 0; firePos = V(); fireDirN = V(); fireTimer = 0; fireState = false; fireFlagStart = false; fireFlagStop = false;
  // C_Actor's Step_Net state
  moveDirection: MoveDir = 'STOPPED'; walk = false; fire = false; flagJump = false; flagTaunt = false; chatMotion = false;
  targetLoopMotion = 'Idle_Rest'; activeLoopMotion = 'Idle_Rest'; idleTimer = 0; idleTimeout = 10.0;
  turnPrevRotY = 0; turnAccumRotY = 0; turnAccumMaxRotY = 15; turnTimer = -1; turnInterval = 0.666 / 1.5; speedStopEpsilon = 20.0;
  private game: NetPlayerGame; private frameTime = 0;

  constructor(game: NetPlayerGame, index: number, actorClass: number, actor: NetActor) {
    this.game = game; this.index = index; this.actorClass = actorClass; this.actor = actor;
    const nn = String(index).padStart(2, '0');
    this.proxyName = 'NAX_' + nn; // cActorSys.plProxyName[#actor][#network] & "_" & nn
    this.setSyncElapsedMax = game.syncInterval * 3.0 * 1000;
    this.proxy = new ActorProxy(game.world, this.proxyName);
    const self = this;
    // C_Actor's pOwner: a spectating net player is never shown (UnCull exits)
    actor.bot = {
      playerType: 'network',
      get gameState() { return self.gameState === 'SPECTATOR' ? 'INACTIVE' : self.gameState; },
      get weaponCurIdx() { return self.weaponCurIdx; }, get position() { return self.position; },
      get groundPosition() { return self.groundPosition; }, get groundNormal() { return self.groundNormal; },
    };
    this.deactivate();
  }

  /** MissileOwner.center */
  get center() { return this.position; }
  setDisplayName(n: string) { this.displayName = n; }
  /** C_Actor.SetClass / SetSkin (pOwner.pActorClass / pActorSkin follow) */
  setClass(cls: number) { this.actor.setClass(cls); this.actorClass = cls; }
  setSkin(skin: number) { this.actor.setSkin(skin); this.actorSkin = skin; }

  activate(id: string, spawnNode?: number, spawnWeapon?: number) {
    this.netID = id;
    this.actor.pause(false); // pActor.pAnimControl.UnPause()
    this.spawn(spawnNode, spawnWeapon);
  }
  deactivate() {
    this.gameState = 'INACTIVE';
    this.actorSkin = 0; this.netID = '';
    this.setPosOffWorld();
    this.rotation = V();
    this.controlYaw = 0;
    this.proxy.place(this.position, 0); this.proxy.set(false); // Decommission, CullAll
    this.actor.deactivate();
  }
  setPosOffWorld() { this.position = POS_OUT_WORLD.clone().add(V(this.index * 120, 0, 0)); }

  spawn(spawnNode?: number, spawnWeapon?: number) {
    const g = this.game;
    this.spawnNode = spawnNode ?? 0;
    this.spawnWeapon = spawnWeapon ?? g.getRandomWeapon();
    if (this.spawnNode) {
      this.curNavNode = this.spawnNode;
      this.netPosition = g.nav.nodes[this.curNavNode].position.clone(); this.netRotation = V();
      this.flagDropIn = false; this.hitDisabled = true;
    } else {
      this.netPosition = V(); this.netRotation = V();
      this.flagDropIn = true; this.hitDisabled = false;
    }
    this.dropIn();
    this.controlYaw = this.rotation.y;
    this.health[1] = this.healthMax[1]; this.health[2] = 0;
    this.damageMultiplier = 1.0; this.fatalHitFlag = false;
    this.ammo = [0, 0, 0, 0, 0, 0]; this.weaponInv = [0, 0, 0, 0, 0, 0];
    this.switchWeapon(this.spawnWeapon);
    this.weaponInv[this.weaponCurIdx] = 1;
    this.ammo[this.weaponCurIdx] = WEAPONS[this.weaponCurIdx].itemValue; // cItemSys.plItemDef[#WEAPON][i][#value]
    this.fireTimer = 0; this.fireState = false; this.fireFlagStart = false; this.fireFlagStop = false;
    this.groundNormal = V(0, 1, 0);
    this.groundPosition = this.position.clone().sub(V(0, this.collisionHeight, 0));
    this.positionState = 'GROUND';
    if (g.spectated?.(this)) { g.updateGameHud?.(this, 'all'); g.spectateUpdate?.(); }
    this.binSpaceXYZ = g.nav.binSpaceXYZ(this.position);
    this.actorSpawnReset();
    if (this.spectator) {
      this.spectate(true);
      this.actor.spawn(this.position, this.groundPosition, this.rotation.y, 'NOSPAWNFX');
      this.actor.playMotion('Idle_Rest');
      this.actor.pause(true);
    } else {
      this.spectate(false);
      if (this.spawnNode) {
        this.spawnTimer = 0; this.spawnDuration = GAME_STATE_INTERVAL.Spawn;
        this.actor.spawn(this.position, this.groundPosition, this.rotation.y);
        this.actor.playMotion('Idle_Rest');
        this.gameState = 'SPAWN';
      } else {
        this.actor.spawn(this.position, this.groundPosition, this.rotation.y, 'NOSPAWNFX');
        this.actor.setBlend(100);
        this.actor.playMotion('Idle_Ready');
        this.gameState = 'LIVE';
      }
    }
    this.proxy.place(this.position, this.rotation.y);
  }
  /** C_Actor.Spawn: the state Step_Net works with */
  private actorSpawnReset() {
    this.moveDirection = 'STOPPED'; this.walk = false; this.fire = false; this.flagJump = false; this.flagTaunt = false;
    this.activeLoopMotion = 'Idle_Rest'; this.chatMotion = false;
  }
  dropIn() {
    this.prevNetPosition = this.netPosition.clone(); this.prevNetRotation = this.netRotation.clone();
    this.position = this.netPosition.clone(); this.rotation = this.netRotation.clone();
    this.turnPrevRotY = this.rotation.y; this.turnAccumRotY = 0; this.turnTimer = -1;
  }
  /** SPECTATE: the proxies under pNodeWorld (#LIVE) or pNodeCollideNever (#SPECTATOR) */
  spectate(on: boolean) { this.gameState = on ? 'SPECTATOR' : 'LIVE'; }
  cullProxy() { this.proxy.set(false); }
  unCullProxy() { if (this.gameState === 'DEAD') return; this.proxy.set(this.gameState !== 'INACTIVE' && this.gameState !== 'SPECTATOR'); }
  pause(on: boolean) { if (this.gameState !== 'INACTIVE') this.actor.pause(on); }

  switchWeapon(idx: number) {
    this.weaponCurIdx = idx; this.weaponNextIdx = 0; this.fireTimer = 0;
    this.actor.switchWeapon(idx);
    if (this.game.spectated?.(this)) this.game.updateGameHud?.(this, 'WEAPONAMMO');
  }
  enemyKilled(_fragged: Entity) {}

  /** Pickup([type, index], count): what the item gives; the inventory is its owner's (ISC sets it again) */
  pickup(type: number, idx: number, count: number): boolean {
    const g = this.game;
    switch (type) {
      case 1:
        if (this.health[idx] >= this.healthMax[idx]) return false;
        this.health[idx] = Math.min(this.healthMax[idx], this.health[idx] + count);
        if (g.spectated?.(this)) g.updateGameHud?.(this, 'HEALTH');
        break;
      case 2:
        if (idx >= 2 && idx <= 5) {
          if (this.ammo[idx] >= this.ammoMax[idx]) return false;
          this.ammo[idx] = Math.min(this.ammoMax[idx], this.ammo[idx] + count);
          if (idx === this.weaponCurIdx && g.spectated?.(this)) g.updateGameHud?.(this, 'AMMO');
        }
        break;
      case 3:
        if (this.weaponInv[idx] === 1 && this.ammo[idx] >= this.ammoMax[idx]) return false;
        if (this.weaponInv[idx] === 0) { this.weaponInv[idx] = 1; this.switchWeapon(idx); }
        this.pickup(2, idx, count);
        break;
    }
    return true;
  }

  hit(_weapon: number, damage: number, proxy: number, _push: Vector3 | null, _source: HitSource) {
    if (this.hitDisabled || this.gameState !== 'LIVE') return;
    if (!proxy) proxy = 1;
    this.idleTimer = 0; // pActor.Hit()
    this.actor.playSound('GRUNT');
    this.actor.playMotion(['', 'HitF', 'HitB', 'HitL', 'HitR', 'HitF'][proxy], true);
    if (this.health[2] > 0) {
      this.health[2] = Math.round(this.health[2] - damage * this.damageMultiplier);
      if (this.health[2] < 0) { this.health[1] = Math.max(0, this.health[1] + this.health[2]); this.health[2] = 0; }
    } else this.health[1] = Math.max(0, Math.round(this.health[1] - damage * this.damageMultiplier));
    if (this.game.spectated?.(this)) this.game.updateGameHud?.(this, 'HEALTH');
  }

  step(dt: number) {
    if (this.gameState === 'INACTIVE') return;
    const g = this.game;
    this.frameTime = dt;
    this.cullProxy();
    const h = g.world.ray(this.position, V(0, -1, 0)); // modelsUnderRay(pvPosition, gvDN, 1, #detailed)
    if (h) { this.groundModel = h.model; this.groundPosition = h.position.clone(); this.groundNormal = h.normal.clone(); }
    switch (this.gameState) {
      case 'LIVE': case 'DEAD': {
        const live = this.gameState === 'LIVE';
        this.setSyncElapsedTime = g.ms() - this.setSyncTimeStamp;
        if (this.setSyncElapsedTime > this.setSyncElapsedMax && !this.setSyncElapsedMaxExceedFlag) {
          this.setSyncElapsedMaxExceedFlag = true; this.velocity.multiplyScalar(0.1); this.flagDropIn = true;
        }
        this.position.addScaledVector(this.velocity, dt);
        if (this.position.distanceTo(this.netPosition) < this.positionEpsilon) this.position = this.netPosition.clone();
        const gy = this.groundPosition.y;
        if (this.position.y < gy + this.collisionHeight && this.position.y > gy - this.collisionHeight) this.position.y = gy + this.collisionHeight;
        this.positionState = this.position.y < gy + this.collisionHeight + this.groundContactEpsilon ? 'GROUND' : 'AIR';
        if (live) {
          this.rotation.addScaledVector(this.rotVelocity, dt);
          if (this.rotation.y > 180) this.rotation.y -= 360;
          if (this.rotation.y < -179.9999) this.rotation.y += 360;
          if (this.rotation.distanceTo(this.netRotation) < this.rotationEpsilon) this.rotation = this.netRotation.clone();
        }
        this.controlYaw = this.speed2D > this.speed2dEpsilon ? Vec2Rot2D(this.velocity2D) : this.rotation.y; // pControlNode.pointAt / rotation
        this.stepActorNet(dt);
        if (live) {
          if (this.weaponCurIdx > 1 && this.fireState) {
            this.fireTimer += dt;
            if (this.fireTimer > this.fireInterval[this.weaponCurIdx]) {
              this.fireTimer = 0; this.fireFlagStart = false;
              this.actor.fireWeaponNet(this.firePos, this.fireDirN,
                (o, d) => g.world.ray(o, d)?.position ?? null,
                (pos, dirN) => g.launch(this.weaponCurIdx, pos, dirN, this));
              this.ammo[this.weaponCurIdx] = Math.max(0, this.ammo[this.weaponCurIdx] - 1);
              if (g.spectated?.(this)) g.updateGameHud?.(this, 'AMMO');
            }
            if (this.fireFlagStop) { this.fireFlagStop = false; this.fireTimer = 0; this.fireState = false; this.actorFireStop(); }
          }
          break;
        }
        this.timer += dt;
        switch (this.deathStage) {
          case 1:
            if (this.timer > this.deathDuration) {
              this.timer = 0; this.deathDuration = GAME_STATE_INTERVAL.deathLay; this.deathStage = 2;
              g.frag(this.fragSource?.netID ?? '', this.netID);
              this.fragSource?.enemyKilled?.(this);
            }
            break;
          case 2:
            if (this.timer > this.deathDuration) { this.timer = 0; this.deathDuration = GAME_STATE_INTERVAL.deathFade; this.deathStage = 3; }
            break;
          case 3:
            this.actor.setBlend(100 - Math.round(this.timer / this.deathDuration * 100));
            if (this.timer > this.deathDuration) { this.timer = 0; this.deathDuration = 0; this.deathStage = 0; g.serverExec('respawn', this.netID); }
            break;
        }
        break;
      }
      case 'SPAWN': {
        this.spawnTimer += dt;
        let bld = Math.round(this.spawnTimer / this.spawnDuration * 100);
        this.actor.spawnFxStep?.(dt, this.spawnTimer > this.spawnDuration - 1.0);
        if (this.spawnTimer > this.spawnDuration) {
          g.serverExec('ENDSPAWN', this.netID, this.spawnNode);
          bld = 100; this.hitDisabled = false; this.actor.spawnFxExpire?.(); this.gameState = 'LIVE';
        }
        this.actor.setBlend(bld);
        this.rotation.addScaledVector(this.rotVelocity, dt);
        if (this.rotation.distanceTo(this.netRotation) < this.rotationEpsilon) { this.rotation = this.netRotation.clone(); this.rotVelocity = V(); }
        this.controlYaw = this.rotation.y;
        this.actor.setNode(this.position, this.rotation.y); // pActorModelNode.transform.rotation = vector(0, pvRotation.y, 0)
        this.proxy.place(this.position, this.rotation.y);
        this.turnAccumRotY = 0; this.turnPrevRotY = this.rotation.y; this.turnTimer = 0;
        break;
      }
    }
    this.unCullProxy();
  }

  /** C_Actor.Step_Net */
  private stepActorNet(dt: number) {
    const a = this.actor;
    a.setNode(this.position, this.rotation.y); // pvProxyRotation.y = pOwner.pvRotation.y
    this.proxy.place(this.position, this.rotation.y);
    if (this.gameState === 'DEAD') return;
    if (Math.abs(this.rotVelocity.y) < 45) {
      const mf = fwd(this.rotation.y), cf = fwd(this.controlYaw);
      const ang = angleBetween(mf, cf) * Sign(mf.clone().cross(cf).y);
      if (this.speed2D < this.speedStopEpsilon) this.moveDirection = 'STOPPED';
      else if (ang >= 0) this.moveDirection = ang >= 45 && ang < 135 ? 'left' : ang >= 135 ? 'back' : 'forward';
      else this.moveDirection = ang <= -45 && ang > -135 ? 'right' : ang <= -135 ? 'back' : 'forward';
    }
    const d = this.moveDirection;
    if (this.walk) {
      if (this.fire) this.idleTimer = 0;
      else this.targetLoopMotion = { forward: 'WalkF', back: 'WALKB', left: 'WALKL', right: 'WALKR', STOPPED: 'Idle_Ready' }[d];
    } else if (this.fire) {
      this.idleTimer = 0;
      this.targetLoopMotion = d !== 'STOPPED' ? { forward: 'RUNF_FIRE', back: 'RUNB_FIRE', left: 'RUNL_FIRE', right: 'RUNR_FIRE' }[d]
        : (['', '', 'Biggun_Burst', 'Biggun_Burst', 'Biggun_Aimed', 'Rifle_Aimed'][this.weaponCurIdx] || this.targetLoopMotion);
    } else this.targetLoopMotion = { forward: 'RunF', back: 'RunB', left: 'RUNL', right: 'RUNR', STOPPED: 'Idle_Ready' }[d];
    const same = (x: string, y: string) => x.toLowerCase() === y.toLowerCase(); // (symbols)
    if (this.chatMotion) {
      this.targetLoopMotion = 'Idle_Chat';
      if (!same(this.targetLoopMotion, this.activeLoopMotion)) { this.activeLoopMotion = this.targetLoopMotion; a.playMotion(this.activeLoopMotion); }
      this.turnAccumRotY = 0; this.turnTimer = 0;
      return;
    }
    if (same(this.targetLoopMotion, 'Idle_Ready')) {
      this.idleTimer += dt;
      if (this.idleTimer > this.idleTimeout) this.targetLoopMotion = 'Idle_Rest';
    } else this.idleTimer = 0;
    if (!same(this.targetLoopMotion, this.activeLoopMotion) && (this.positionState !== 'AIR' || FIRING_MOTION.has(this.targetLoopMotion.toLowerCase()))) {
      this.activeLoopMotion = this.targetLoopMotion; a.playMotion(this.activeLoopMotion);
    }
    let trigger = 'none';
    if (d === 'STOPPED' && !this.fire) {
      this.turnAccumRotY += this.rotation.y - this.turnPrevRotY;
      this.turnPrevRotY = this.rotation.y;
      if (this.turnTimer === -1) {
        if (this.turnAccumRotY > 0) {
          if (this.turnAccumRotY > this.turnAccumMaxRotY) { trigger = 'TurnL'; this.turnAccumRotY = 0; this.turnTimer = 0; this.idleTimer = 0; }
        } else if (this.turnAccumRotY < -this.turnAccumMaxRotY) { trigger = 'TurnR'; this.turnAccumRotY = 0; this.turnTimer = 0; this.idleTimer = 0; }
      } else if ((this.turnTimer += dt) > this.turnInterval) { this.turnAccumRotY = 0; this.turnTimer = -1; }
    }
    if (this.flagJump) { trigger = d === 'STOPPED' || this.fire ? 'Jump_Stand' : 'Jump_Run'; this.flagJump = false; this.idleTimer = 0; }
    if (this.flagTaunt) { trigger = 'Gesture'; this.flagTaunt = false; }
    if (trigger !== 'none') a.playMotion(trigger);
    a.stepBot(dt); // the looping fire sound
  }
  /** C_Actor.FIRESTART / FIRESTOP */
  private actorFireStart() { this.fire = true; this.actor.fireStart(); }
  private actorFireStop() { this.actor.fireStop(); this.fire = false; }

  netCmd(c: string, a1?: unknown, a2?: unknown) {
    const g = this.game;
    switch (c) {
      case 'SETSYNC': {
        const s = a1 as [number, Vector3, Vector3, Vector3, Vector3];
        this.netTimeDelta = (s[0] - this.netTimeStamp) / 1000;
        if (this.netTimeDelta <= 0) return;
        this.netTimeStamp = s[0];
        const ms = g.ms();
        this.setSyncInterval = ms - this.setSyncTimeStamp; this.setSyncTimeStamp = ms;
        if (this.debug) { this.setSyncIntervals.push(this.setSyncInterval); if (this.setSyncIntervals.length > 20) this.setSyncIntervals.shift(); }
        if (this.netTimeStamp > this.fireStartTimeStamp) { this.firePos = s[3].clone(); this.fireDirN = s[4].clone(); }
        this.prevNetPosition.copy(this.position).add(this.netPosition).multiplyScalar(0.5);
        this.prevNetRotation.copy(this.rotation);
        this.netPosition = s[1].clone(); this.netRotation = s[2].clone();
        if (this.flagDropIn) { this.flagDropIn = false; this.dropIn(); }
        this.setSyncElapsedMaxExceedFlag = false;
        this.positionDelta = this.netPosition.clone().sub(this.prevNetPosition).multiplyScalar(this.posDeltaFactor);
        this.rotationDelta = this.netRotation.clone().sub(this.prevNetRotation).multiplyScalar(this.rotDeltaFactor);
        if (this.prevNetRotation.y > 90 && this.netRotation.y < -90) this.rotationDelta.y = (360 + this.netRotation.y - this.prevNetRotation.y) * this.rotDeltaFactor;
        if (this.prevNetRotation.y < -90 && this.netRotation.y > 90) this.rotationDelta.y = -(360 + this.prevNetRotation.y - this.netRotation.y) * this.rotDeltaFactor;
        this.velocity = this.positionDelta.clone().divideScalar(this.netTimeDelta);
        this.rotVelocity = this.rotationDelta.clone().divideScalar(this.netTimeDelta);
        if (Math.abs(this.rotVelocity.y) > this.maxRotSpeed) this.rotVelocity.y = this.maxRotSpeed * Sign(this.rotVelocity.y);
        this.velocity2D.set(this.velocity.x, 0, this.velocity.z);
        this.speed2D = this.velocity2D.length();
        if (this.debug) { this.speed2DHistory.push([this.speed2D, this.netTimeStamp]); if (this.speed2DHistory.length > 40) this.speed2DHistory.shift(); }
        break;
      }
      case 'FIRESTART': {
        const f = a1 as [number, Vector3, Vector3];
        this.fireStartTimeStamp = f[0]; this.firePos = f[1].clone(); this.fireDirN = f[2].clone();
        this.fireTimer = 100000; this.fireFlagStart = true; this.fireState = true;
        this.actorFireStart();
        break;
      }
      case 'FIRESTOP':
        if (this.fireFlagStart) this.fireFlagStop = true;
        else { this.fireTimer = 0; this.fireState = false; this.actorFireStop(); }
        break;
      case 'WEAPON': this.switchWeapon(a1 as number); break;
      case 'jump':
        if (a1 === 1) this.flagJump = true;
        else if (a1 === 2) { this.flagJump = true; this.actor.playSound('jumppad'); }
        break;
      case 'TALKSTART': this.chatMotion = true; break;
      case 'TALKSTOP': this.chatMotion = false; break;
      case 'TAUNT': this.flagTaunt = true; this.actor.playSound('TAUNT'); break;
      case 'INVSYNC': {
        const inv = a1 as [number[], number[], number[]];
        // (Lingo lists are 1-based: [health, armor], [ammo 1..5], [weapons 1..5])
        this.health = [0, ...inv[0]]; this.ammo = [0, ...inv[1]]; this.weaponInv = [0, ...inv[2]];
        if (g.spectated?.(this)) g.updateGameHud?.(this, 'HEALTHAMMO');
        break;
      }
      case 'FRAGGED': {
        const d = a2 as [number, number, number];
        this.health[1] = 0; this.gameState = 'DEAD'; this.hitDisabled = true;
        this.fragSource = a1 as HitSource; this.timer = 0; this.deathStage = 1;
        this.actor.playMotion(['', 'DeathF', 'DeathB', 'DeathL', 'DeathR', 'DeathF'][d[0]] || 'DeathF'); // pActor.DIE
        this.actor.playSound('DEATH');
        this.deathDuration = GAME_STATE_INTERVAL.deathFall;
        if (d[2] === 1) g.print('HEADSHOT!');
        g.print(this.fragSource.displayName + ' ' + g.killVerb(d[1]) + ' ' + this.displayName + '!');
        break;
      }
    }
  }
  /** the inventory as ISC sends it: [plHealth, plAmmo, plWeaponInv] (1-based lists without the 0 slot) */
  get inventory() { return [this.health.slice(1), this.ammo.slice(1), this.weaponInv.slice(1)]; }
}
