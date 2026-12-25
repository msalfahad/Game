// The Great Escape balance probe: a scripted player as guard (runs at the
// nearest runner) or as runner (runs away from the guard), whichever role the
// seed gives. Prints who won, how long it took and how many were caught.
//   QA_BASE=… node scripts/qa/chase-balance.mjs [matches=12] [firstSeed=1] [maze=1]
import { launch, newPage, gotoTitle, startGame, turbo } from './lib.mjs';
const N = Number(process.argv[2] ?? 12), S0 = Number(process.argv[3] ?? 1), MAZE = Number(process.argv[4] ?? 1);
const browser = await launch();
const rows = [];
for (let m = 0; m < N; m++) {
  const { ctx, page } = await newPage(browser, { seed: S0 + m });
  await gotoTitle(page, `?debug=1&maze=${MAZE}`); await startGame(page, 'dune-3');
  await turbo(page, 4200);
  let last = null;
  for (let t = 0; t < 70000; t += 150) {
    const st = await page.evaluate(() => {
      const g = window.__ba.match.game, inp = window.__ba.input;
      if (!g || !g.ctx) return null;
      const ps = g.ctx.players, you = ps[0], gi = g.guardIdx, H = g.ctx.halfSize;
      const info = { guard: gi === 0, left: g.timeLeft, caught: ps.filter((p, i) => i !== gi && (g.finished ? p._res === 'CAUGHT' : p.dead)).length, youDead: g.finished ? you._res === 'CAUGHT' : you.dead, done: g.finished };
      if (g.finished) { inp.ax = 0; inp.ay = 0; return info; }
      let dx = 0, dz = 0;
      if (gi === 0) {
        let best = null, bd = 1e9;
        for (const p of ps) { if (p.index === 0 || p.dead) continue; const d = Math.hypot(p.x - you.x, p.z - you.z); if (d < bd) { bd = d; best = p; } }
        if (best) { dx = best.x - you.x; dz = best.z - you.z; }
      } else if (!you.dead) {
        const gd = ps[gi]; dx = you.x - gd.x; dz = you.z - gd.z;
        // near the outer wall: slide along it instead of pushing into it
        if (Math.abs(you.x) > H - 5 && Math.sign(dx) === Math.sign(you.x)) { dx = 0; dz = Math.sign(dz || 1); }
        if (Math.abs(you.z) > H - 5 && Math.sign(dz) === Math.sign(you.z)) { dz = 0; dx = Math.sign(dx || -Math.sign(you.x) || 1); }
      }
      const L = Math.hypot(dx, dz) || 1; inp.ax = dx / L; inp.ay = dz / L;
      return info;
    });
    if (st) last = st;
    if (!st || st.done) break;
    await turbo(page, 150, 150);
  }
  const secs = +(55 - (last?.left ?? 0)).toFixed(1);
  rows.push({ ...last, secs });
  console.log(`seed ${S0 + m}: you are ${last.guard ? 'GUARD ' : 'RUNNER'}  caught ${last.caught}/3  ${secs}s  ${last.guard ? (last.caught === 3 ? 'WIN' : 'lose') : (last.youDead ? 'CAUGHT' : 'escaped')}`);
  await ctx.close();
}
const G = rows.filter((r) => r.guard), R = rows.filter((r) => !r.guard);
const avg = (a, f) => a.length ? (a.reduce((s, r) => s + f(r), 0) / a.length).toFixed(1) : '-';
console.log(`as GUARD : ${G.length} matches, caught all 3 in ${G.filter((r) => r.caught === 3).length}, avg caught ${avg(G, (r) => r.caught)}, avg length ${avg(G, (r) => r.secs)}s`);
console.log(`as RUNNER: ${R.length} matches, escaped ${R.filter((r) => !r.youDead).length}, guard caught all in ${R.filter((r) => r.caught === 3).length}, avg caught ${avg(R, (r) => r.caught)}, avg length ${avg(R, (r) => r.secs)}s`);
await browser.close();
