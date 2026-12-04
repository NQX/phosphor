// Port of C_StatsPerf and C_StatsEntity: measurements the original keeps but never shows (no command or overlay reads
// them; M_Util.DumpObject could print them in the Director message window). They are kept here for completeness and
// can be looked at from the browser console (window.phosphor.statsPerf / statsEntity).
import type { Vector3 } from 'three';

type PerfEvent = 'EventInit' | 'EventPreLoad' | 'EventSecurity' | 'EventLoad' | 'EventBuild' | 'EventBuildCore' | 'EventBuild3D'
  | 'EventBuild3DCore' | 'EventBuild3DScene' | 'EventBuild3DMap' | 'EventBuild3DPhysics';
interface PerfStat { startTimeMS: number; endTimeMS: number; durationSec: number; subEvent?: Record<string, PerfStat> }

const base = (): PerfStat => ({ startTimeMS: 0, endTimeMS: 0, durationSec: 0 });
const ms = () => Math.round(performance.now());

/** C_StatsPerf: the durations of the start-up phases, as a tree Init > (PreLoad, Security, Load, Build > (BuildCore,
 *  Build3D > (Build3DCore, Build3DScene, Build3DMap, Build3DPhysics))) */
export class StatsPerf {
  readonly plEventStat: Record<string, PerfStat>;
  constructor() {
    const sub = (ids: string[]) => Object.fromEntries(ids.map(i => [i, base()]));
    const init: PerfStat = { ...base(), subEvent: sub(['EventPreLoad', 'EventSecurity', 'EventLoad', 'EventBuild']) };
    const build = init.subEvent!.EventBuild; build.subEvent = sub(['EventBuildCore', 'EventBuild3D']);
    build.subEvent.EventBuild3D.subEvent = sub(['EventBuild3DCore', 'EventBuild3DScene', 'EventBuild3DMap', 'EventBuild3DPhysics']);
    this.plEventStat = { EventInit: init };
  }
  private ref(e: PerfEvent): PerfStat {
    const init = this.plEventStat.EventInit, build = init.subEvent!.EventBuild, b3d = build.subEvent!.EventBuild3D;
    switch (e) {
      case 'EventInit': return init;
      case 'EventPreLoad': case 'EventSecurity': case 'EventLoad': case 'EventBuild': return init.subEvent![e];
      case 'EventBuildCore': case 'EventBuild3D': return build.subEvent![e];
      default: return b3d.subEvent![e];
    }
  }
  start(e: PerfEvent) { this.ref(e).startTimeMS = ms(); }
  stop(e: PerfEvent) {
    const s = this.ref(e);
    if (s.startTimeMS === 0) return;
    s.endTimeMS = ms(); s.durationSec = (s.endTimeMS - s.startTimeMS) / 1000;
    s.startTimeMS = 0; // Lock
  }
  /** GetSubEventTotal */
  getSubEventTotal(e: PerfEvent) {
    const s = this.ref(e);
    if (!s.subEvent) { console.log(`WARNING: C_Perf.GetSubEventTotal(#${e}), no sub-events`); return undefined; }
    return Object.values(s.subEvent).reduce((t, x) => t + x.durationSec, 0);
  }
}

/** C_StatsEntity: the player's last jump (height, duration) and acceleration (time to the maximum speed, time to stop) */
export class StatsEntity {
  readonly plJump = { state: undefined as 'GROUND' | 'AIR' | undefined, startMS: 0, stopMS: 0, duration: 0, launchPos: null as Vector3 | null, landPos: null as Vector3 | null, maxHeightY: 0 };
  readonly plAccel = { state: 'STOPPED' as 'STOPPED' | 'MOVING' | 'maxSpeed', startMS: 0, stopMS: 0, duration: 0, curPos: null as Vector3 | null, prevPos: null as Vector3 | null,
    speed: 0, maxSpeed: 0, timeToMax: 0, timeToStop: 0 };
  /** Step(aFrameTime) with pEntity.pvPosition and pEntity.pCurMaxSpeed */
  step(dt: number, pos: Vector3, curMaxSpeed: number) {
    const j = this.plJump, a = this.plAccel;
    if (j.state === 'AIR' && j.launchPos) { const h = pos.y - j.launchPos.y; if (h > j.maxHeightY) j.maxHeightY = h; }
    a.prevPos = a.curPos ? a.curPos.clone() : pos.clone().set(0, 0, 0);
    a.curPos = pos.clone();
    if (dt <= 0) return;
    a.speed = a.curPos.distanceTo(a.prevPos) / dt;
    if (a.speed > 1) {
      if (a.state === 'STOPPED') { a.state = 'MOVING'; a.startMS = ms(); a.maxSpeed = curMaxSpeed; }
      if (a.state === 'MOVING' && Math.abs(a.speed - a.maxSpeed) < 1) { a.state = 'maxSpeed'; a.stopMS = ms(); a.timeToMax = (a.stopMS - a.startMS) / 1000; }
      if (a.state === 'maxSpeed' && Math.abs(a.speed - a.maxSpeed) > 1) { a.state = 'MOVING'; a.startMS = ms(); }
    } else if (a.state === 'MOVING') { a.state = 'STOPPED'; a.stopMS = ms(); a.timeToStop = (a.stopMS - a.startMS) / 1000; }
  }
  cmd(c: 'JUMPLAUNCH' | 'JUMPLAND', pos: Vector3) {
    const j = this.plJump;
    if (c === 'JUMPLAUNCH') { j.startMS = ms(); j.launchPos = pos.clone(); j.maxHeightY = -100000; j.state = 'AIR'; }
    else { j.stopMS = ms(); j.landPos = pos.clone(); j.duration = (j.stopMS - j.startMS) / 1000; j.state = 'GROUND'; }
  }
}
