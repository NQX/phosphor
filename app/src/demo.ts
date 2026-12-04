// Port of C_Demo: records the player's position and rotation 15 times a second and plays them back in a loop.
// F_Build creates it and F_Main steps it every Run frame, but nothing in the original ever sends #RECORD or #play
// (no command, key or menu): it stays #idle. Here the same; the browser console can drive it (window.phosphor.demo).
// The recording copies the position (the original adds cPlayer.pvPosition itself, a reference the player keeps changing).
import type { Vector3 } from 'three';

export interface DemoPlayer { position: Vector3; yaw: number; pitch: number }

export class Demo {
  pState: 'idle' | 'RECORDING' | 'PLAYBACK' = 'idle';
  private sampleTimer = 0; private sampleInterval = 1 / 15; private playbackTimer = 0; private playbackIndex = 0;
  plDataPlayer: [Vector3, { x: number; y: number }][] = [];
  constructor(private player: () => DemoPlayer) { this.cmd('reset'); }
  cmd(c: 'reset' | 'RECORD' | 'stop' | 'play') {
    switch (c) {
      case 'reset': this.plDataPlayer = []; this.pState = 'idle'; break;
      case 'RECORD': this.sampleTimer = 0; this.sampleInterval = 1 / 15; this.pState = 'RECORDING'; break;
      case 'stop': this.pState = 'idle'; break;
      case 'play': this.playbackTimer = 0; this.playbackIndex = 0; this.pState = 'PLAYBACK'; break;
    }
  }
  step(dt: number) {
    const p = this.player();
    switch (this.pState) {
      case 'RECORDING':
        if ((this.sampleTimer += dt) > this.sampleInterval) { this.plDataPlayer.push([p.position.clone(), { x: p.pitch, y: p.yaw }]); this.sampleTimer = 0; }
        break;
      case 'PLAYBACK': {
        if (!this.plDataPlayer.length) break; // (Lingo would fail on the empty list)
        this.playbackTimer += dt;
        this.playbackIndex = Math.round(this.playbackTimer * 15); // integer(): rounds
        if (this.playbackIndex < 1) this.playbackIndex = 1;
        if (this.playbackIndex > this.plDataPlayer.length) { this.playbackTimer = 0; this.playbackIndex = 1; }
        const [pos, rot] = this.plDataPlayer[this.playbackIndex - 1];
        p.position.copy(pos); p.pitch = rot.x; p.yaw = rot.y;
        break;
      }
    }
  }
}
