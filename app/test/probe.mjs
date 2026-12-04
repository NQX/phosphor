import fs from 'node:fs';
// reuse the loader of walk.test.mjs up to the first console.log
const src = fs.readFileSync(new URL('./walk.test.mjs', import.meta.url), 'utf8').split("console.log('collision triangles'")[0] + "\nconst none = { forward: false, back: false, left: false, right: false, jump: false, crouch: false, walk: false };";
fs.writeFileSync(new URL('./_w.mjs', import.meta.url), src + '\nexport { world, SPAWNS, PADS, Player, none };');
const { world, SPAWNS, PADS, Player, none } = await import('./_w.mjs'); fs.unlinkSync(new URL('./_w.mjs', import.meta.url));

let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
done: for (const s of SPAWNS) { const pl = new Player(world, PADS); pl.spawn(s.pos, s.yaw); const log = [];
  for (let t = 0; t < 60; t += 0.5) { pl.look((rnd() - .5) * 160, 0); const jump = rnd() < .3;
    for (let u = 0; u < 0.5; u += 1 / 60) { pl.step(1 / 60, { ...none, forward: true, jump });
      const p = pl.position; log.push(`${t} ${p.toArray().map(x => x.toFixed(1))} yaw ${pl.yaw.toFixed(0)} ${pl.state} ${pl.groundModel} vert ${pl.vert.status1}/${pl.vert.status2} main ${pl.main.status1}/${pl.main.status2} org ${pl.vert.org?.model}@${pl.vert.org?.distance.toFixed(0)} mainorg ${pl.main.org?.model}@${pl.main.org?.distance.toFixed(0)}`);
      if (p.y < -700) { const i = log.findLastIndex(l => Number(l.split(' ')[1].split(',')[1]) > -300); console.log(log.slice(Math.max(0, i - 10), i + 4).join('\n')); break done; } } } }
