// Loophole regression checks against the SERVER's own simulation (no sockets,
// no browser, no real time): the authoritative FreeSim is stepped directly.
//   cd server && npm run build && cd .. && node scripts/loophole-sim.mjs
// Online Laser Dodge: the two beams must reach every spot a hero can stand on.
// Before the fix a hero in a corner of the square (further than HALF from the
// hub) or on the hub itself (closer than 1) was skipped by both beams.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server/dist');
const imp = (f) => import(pathToFileURL(path.join(dist, f)).href);
const { FreeSim } = await imp('freesim.js');
const { onlineGame } = await imp('catalog.js');
const { TICK_RATE } = await imp('protocol.js');
let fails = 0;
const ok = (cond, label, detail) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + JSON.stringify(detail) : ''}`); };

/** Play `runs` online Laser Dodge games with seat 0 driven by `drive(sim, me, input)`. */
function laser(runs, drive) {
  const out = { survived: 0, firstOut: 0, maxR: 0, lifeLost: 0 };
  for (let run = 0; run < runs; run++) {
    const seats = ['zap', 'slam', 'luna', 'rolo'].map((h, i) => ({ socketId: i === 0 ? 'human' : null, accountId: i === 0 ? 'a' : null, name: i === 0 ? 'YOU' : 'BOT' + i, heroKey: h, team: i % 2 }));
    let end = null;
    const sim = new FreeSim(seats, onlineGame('mech-2'), 'ffa', () => {}, (m) => { end = m; });
    const me = sim.players[0], lives0 = me.lives;
    let t = 0, seq = 0;
    while (!end && t < 200) {
      const inp = { seq: ++seq, ax: 0, ay: 0 };
      drive(sim, me, inp);
      sim.applyInput('human', inp);
      sim.step(1 / TICK_RATE); t += 1 / TICK_RATE;
      if (!me.dead) out.maxR = Math.max(out.maxR, Math.hypot(me.x, me.z));
    }
    if (!me.dead) out.survived++;
    if (me.lives < lives0) out.lifeLost++;
    if (end && end.ranking[end.ranking.length - 1]?.slot === 0) out.firstOut++;
  }
  out.maxR = +out.maxR.toFixed(1);
  return out;
}

const RUNS = 12;
const corner = laser(RUNS, (_s, _me, inp) => { inp.ax = 1; inp.ay = 1; });
ok(corner.maxR > 31, 'online Laser Dodge: the corner of the square is further from the hub than the old beam reach (30)', { maxR: corner.maxR });
ok(corner.survived === 0, `online Laser Dodge: walking into a corner and waiting no longer survives (${RUNS} games)`, corner);
const hub = laser(RUNS, (_s, me, inp) => { const L = Math.hypot(me.x, me.z); if (L > 0.4) { inp.ax = -me.x / L; inp.ay = -me.z / L; } });
ok(hub.survived === 0, `online Laser Dodge: standing on the hub no longer survives (${RUNS} games)`, hub);
console.log(`\nloophole-sim: ${fails ? fails + ' FAILED' : 'all passed'}`);
process.exit(fails ? 1 : 0);
