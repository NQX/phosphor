// Headless check of the camera zone lookup (C_NavNet bin space + ZON.*): node test/zones.test.mjs
// Each zone ambient position from MAP [SOUND] ZonePosNN must lie in its own zone.
import fs from 'node:fs';
import { Vector3 } from 'three';
import { CameraZones, parseIni } from '../src/sound.ts';
const dir = new URL('../../assets/glb/sounds/', import.meta.url);
const map = parseIni(fs.readFileSync(new URL('MAP.dm_acheron_bluffs.txt', dir), 'utf8'));
const z = new CameraZones(map, fs.readFileSync(new URL('ZON.dm_acheron_bluffs.txt', dir), 'utf8'));
let bad = 0;
for (let i = 2; i <= Number(map.SOUND.ZoneCount); i++) {
  const p = map.SOUND['ZonePos' + String(i).padStart(2, '0')].match(/vector\(([^)]*)\)/)[1].split(',').map(Number), got = z.zoneAt(new Vector3(...p));
  console.log(`zone ${i} ambient at ${p} -> zone ${got}`); if (got !== i) bad++;
}
console.log(bad ? `${bad} FAILED` : 'ALL OK'); process.exit(bad ? 1 : 0);
