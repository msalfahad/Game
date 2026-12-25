// Wind Gauntlet's wind model, without a browser (2 s).
//
//   node scripts/qa/wind-model.mjs
//
// 1. The client copy (src/game/windmodel.ts) and the server copy
//    (server/src/wind.ts) give the SAME gusts and the same wind at every
//    moment: phones draw the arrow from the match clock alone, so a
//    difference here would show an arrow that lies.
// 2. The fairness rules the numbers were chosen for:
//    - no gust before 6 s, every gust is announced at least 1 s ahead;
//    - a gust is stronger than a hero can walk (about 9.3 units/s);
//    - early in the match (the first three gusts, before 20 s) a gust cannot
//      carry a hero that STANDS STILL in the middle over the edge, and a hero
//      that leans into it loses less than a sixth of the island's width;
//    - at the very end a hero that leans into the gust from the upwind
//      rim still stays on (the game can always be survived), while one
//      that stands in the middle does not (it can always be lost).
// Needs Node 22.18+ (it imports the two TypeScript files directly).
import { checker } from './lib.mjs';
const A = await import('../../src/game/windmodel.ts');
const B = await import('../../server/src/wind.ts');
const c = checker('wind-model');
const WALK = 14 * 2.6 / -Math.log(0.02); // top speed 14, accel x2.6, grip 0.02^dt -> about 9.3 units/s
const HALF = 30, DUR = 75;

let same = true, worst = '';
for (let seed = 1; seed <= 400; seed += 7) {
  const ga = A.windSchedule(seed, DUR), gb = B.windSchedule(seed, DUR);
  if (JSON.stringify(ga) !== JSON.stringify(gb)) { same = false; worst = `schedule seed ${seed}`; break; }
  const wa = A.newWindState(), wb = B.newWindState();
  for (let t = 0; t <= DUR; t += 1 / 30) {
    A.windAt(ga, t, wa); B.windAt(gb, t, wb);
    if (JSON.stringify(wa) !== JSON.stringify(wb)) { same = false; worst = `seed ${seed} t ${t.toFixed(2)}`; break; }
  }
  if (!same) break;
}
c.ok(same, 'client and server wind are identical (58 seeds, every tick of a 75 s match)', worst);
c.ok(['WIND_FIRST', 'WIND_WARN', 'WIND_BREEZE', 'WIND_CURVE'].every((k) => A[k] === B[k]) && String(A.WIND_PEAK) === String(B.WIND_PEAK)
  && String(A.WIND_GUST_LEN) === String(B.WIND_GUST_LEN) && String(A.WIND_CALM_LEN) === String(B.WIND_CALM_LEN)
  && [0.5, 0.66, 0.82, 0.95].every((s) => A.windBotMiss(s) === B.windBotMiss(s)), 'client and server constants and bot error rates are identical');

// Distance a gust carries a hero that stands still / that leans into it (integrated at 30 Hz).
const carried = (gusts, i, walk) => {
  const g = gusts[i], w = A.newWindState();
  let d = 0;
  for (let t = g.start; t < g.end; t += 1 / 30) d += Math.max(0, A.windAt(gusts, t, w).carry - walk) / 30;
  return d;
};
let firstOk = true, warnOk = true, strongOk = true, turnOk = true, n = 0;
const still = [], lean = [], lastLean = [], lastStill = [], counts = [];
for (let seed = 1; seed <= 300; seed++) {
  const g = A.windSchedule(seed, DUR);
  counts.push(g.length);
  g.forEach((x, i) => {
    n++;
    if (x.start < 6) firstOk = false;
    if (i > 0 && x.start - g[i - 1].end < A.WIND_WARN + 1) warnOk = false;
    if (x.peak <= WALK + 1) strongOk = false;
    if (i > 0) { let d = Math.abs(x.angle - g[i - 1].angle) % (Math.PI * 2); if (d > Math.PI) d = Math.PI * 2 - d; if (d < Math.PI / 3 - 1e-9) turnOk = false; }
    if (x.start < 20) { still.push(carried(g, i, 0)); lean.push(carried(g, i, WALK)); }
  });
  lastLean.push(carried(g, g.length - 1, WALK));
  lastStill.push(carried(g, g.length - 1, 0));
}
const max = (a) => Math.max(...a), min = (a) => Math.min(...a);
c.ok(firstOk, 'no gust starts before 6 s');
c.ok(warnOk, 'every gust is announced: at least 1 s of calm before the warning');
c.ok(strongOk, 'every gust is stronger than a hero can walk', `walk ${WALK.toFixed(1)} units/s`);
c.ok(turnOk, 'every gust turns at least 60 degrees from the one before');
c.ok(min(counts) >= 9 && max(counts) <= 13, 'a 75 s match has 9 to 13 gusts', `${min(counts)}-${max(counts)}`);
// From the middle it is HALF + 1 = 31 units to the fall line whichever way the wind blows.
c.ok(max(still) < HALF + 1 - 4, 'first three gusts: a hero standing still in the middle is not carried over the edge', `carried at most ${max(still).toFixed(1)} of 31`);
c.ok(max(lean) < HALF / 3, 'first three gusts: a hero leaning into the gust loses under a sixth of the island', `at most ${max(lean).toFixed(1)} of 60`);
c.ok(max(lastLean) < 2 * HALF - 3, 'last gust: leaning into it from the upwind rim keeps you on the island', `carried ${min(lastLean).toFixed(1)}-${max(lastLean).toFixed(1)} of 57`);
c.ok(min(lastStill) > HALF + 1, 'last gust: standing still in the middle is a fall', `carried ${min(lastStill).toFixed(1)} of 31`);
c.note(`${n} gusts checked over 300 seeds; first three gusts: still ${min(still).toFixed(1)}-${max(still).toFixed(1)}, leaning ${min(lean).toFixed(1)}-${max(lean).toFixed(1)}`);
c.done();
