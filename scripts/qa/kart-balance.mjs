// Race Kart balance probe: laps for the human (index 0) and three bots.
//   QA_BASE=… node scripts/qa/kart-balance.mjs <hold|inside|casual|idle> [matches] 
import { launch, newPage, gotoTitle, startGame, turbo } from './lib.mjs';
const mode = process.argv[2] ?? 'hold', N = Number(process.argv[3] ?? 6);
const browser = await launch();
const rows = [];
for (let m = 0; m < N; m++) {
  const { ctx, page } = await newPage(browser, { seed: 1000 + m });
  await gotoTitle(page, '?debug=1'); await startGame(page, 'dune-1');
  await turbo(page, 4500);
  for (let t = 0; t < 64000; t += 250) {
    const done = await page.evaluate(([mode, t]) => {
      const g = window.__ba.match.game, inp = window.__ba.input;
      if (!g || g.finished) return true;
      const you = g.ctx.players[0];
      const r = Math.hypot(you.x, you.z);
      if (mode === 'idle') { g.boosting = false; inp.ax = 0; }
      else if (mode === 'hold') { g.boosting = true; inp.ax = 0; }
      else if (mode === 'casual') { g.boosting = (t % 5000) < 4000; inp.ax = 0; }
      else { g.boosting = true; const want = g.innerR + 4; inp.ax = Math.max(-1, Math.min(1, (r - want) / 5)) * 1; }
      window.__k = g.progress.map((p) => +(p / (Math.PI * 2)).toFixed(2));
      return false;
    }, [mode, t]);
    if (done) break;
    await turbo(page, 250, 250);
  }
  const k = await page.evaluate(() => window.__k);
  rows.push(k); console.log(`match ${m + 1}: you ${k[0]}  bots ${k.slice(1).join(' / ')}  ${k[0] >= Math.max(...k.slice(1)) ? 'WIN' : 'lose'}`);
  await ctx.close();
}
const wins = rows.filter((k) => k[0] >= Math.max(...k.slice(1))).length;
const avg = (f) => (rows.reduce((s, k) => s + f(k), 0) / rows.length).toFixed(2);
console.log(`${mode}: wins ${wins}/${N}; you avg ${avg((k) => k[0])}; best bot avg ${avg((k) => Math.max(...k.slice(1)))}; worst bot avg ${avg((k) => Math.min(...k.slice(1)))}`);
await browser.close();
