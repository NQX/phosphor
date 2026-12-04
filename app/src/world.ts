// Port of the C_World movers (LoadMovers / Step / CheckTriggers / StartMover). No rendering, so the test can use it.
import { Vector3 } from 'three';

type Wait = number | 'TOUCH' | 'KILL';
export interface MoverDef { name: string; positions: Vector3[]; wait: Wait[]; interval: number[]; triggeredWait: number }

/** DAT.Mover of dm_acheron_bluffs. WestLift/EastLift follow the first END and are never loaded. */
export const MOVERS: MoverDef[] = [{
  name: '_stream_lift',
  positions: [new Vector3(-488.98, -539.85, -1800), new Vector3(-488.98, -46.56, -1800), new Vector3(-488.98, -461.85, -1800)],
  wait: ['TOUCH', 2, 'KILL'], interval: [4, 0.8455, 0.1545], triggeredWait: 0.75,
}];

export class Mover {
  state: 'wait' | 'triggeredWait' | 'move' = 'wait';
  idx = 0; next = 1; timer = 0; velocity = new Vector3();
  position: Vector3;
  def: MoverDef;
  /** C_World.PlaySound calls of the last step / touch, with the position of the mover's current index */
  events: { snd: 'LIFTSTART' | 'LIFTLOOP' | 'LIFTEND'; pos: Vector3 }[] = [];
  constructor(def: MoverDef) { this.def = def; this.position = def.positions[0].clone(); }

  private advance() {
    const p = this.def.positions;
    this.next = (this.idx + 1) % p.length;
    this.velocity.subVectors(p[this.next], p[this.idx]).divideScalar(this.def.interval[this.idx]);
    this.timer = 0; this.state = 'move';
  }

  step(dt: number) {
    const w = this.def.wait[this.idx];
    switch (this.state) {
      case 'wait':
        if (w === 'KILL') this.advance(); // MoverKillCheck only knows model MAP_22_F_732, which this map does not have
        else if (typeof w === 'number' && (this.timer += dt) > w) this.advance();
        break;
      case 'triggeredWait':
        if ((this.timer += dt) > this.def.triggeredWait) { this.advance(); this.events.push({ snd: 'LIFTLOOP', pos: this.def.positions[this.idx] }); }
        break;
      case 'move': {
        this.timer += dt;
        if (this.timer > this.def.interval[this.idx]) {
          this.timer = this.def.interval[this.idx]; this.state = 'wait';
          if (this.def.wait[this.next] !== 'KILL') this.events.push({ snd: 'LIFTEND', pos: this.def.positions[this.idx] });
        }
        this.position.copy(this.def.positions[this.idx]).addScaledVector(this.velocity, this.timer);
        if (this.state !== 'move') { this.idx = this.next; this.next = 0; this.timer = 0; }
      }
    }
  }

  /** C_World.CheckTriggers: standing on (or last touching) the mover while it waits for #TOUCH starts it */
  touch(groundModel: string) {
    if (groundModel === this.def.name && this.state === 'wait' && this.def.wait[this.idx] === 'TOUCH') { this.start(); return true; }
    return false;
  }
  /** cServer.Exec(#WORLDSTARTMOVER, VOID, aMoverIdx): set by the game */
  onStart?: () => void;
  /** C_World.StartMover(aMoverIdx, aOpt): #NETMSG (another player started it) is not sent on */
  start(opt?: 'NETMSG') {
    this.state = 'triggeredWait';
    this.events.push({ snd: 'LIFTSTART', pos: this.def.positions[this.idx] });
    this.timer = 0; this.idx = 0; this.next = 0;
    if (opt !== 'NETMSG') this.onStart?.();
  }

  /** offset from the model's rest position in the map file (transform.position = positions[idx]) */
  offset(rest: Vector3) { return this.position.clone().sub(rest); }
}
