// temp probe: falls before the first gust
import { launch, newPage, gotoTitle, startGame } from './lib.mjs';
const N = Number(process.argv[2] ?? 100);
const browser = await launch();
const { page } = await newPage(browser, { clock: 'fast', seed: Number(process.argv[3] ?? 21) });
await gotoTitle(page, '?debug=1');
await startGame(page, 'sky-3');
const out = await page.evaluate(async (N) => {
  const m = window.__ba.match, hero = m.ctx.players[0].hero, res = [];
  for (let i = 0; i < N; i++) {
    m.start({ hero, diff: 'normal', gameId: 'sky-3', onFinish: () => {} });
    window.__skipDraw = true;
    const trail = [];
    let hit = null;
    for (let s = 0; s < 500 && !hit; s++) {
      await window.__advance(34, false);
      const g = m.game, w = g?.windInfo?.();
      if (!w || w.t > 6.3) break;
      const ps = m.ctx.players;
      window.__ba.input.ax = -Math.cos(w.angle) * 0.13; window.__ba.input.ay = -Math.sin(w.angle) * 0.13;
      trail.push(ps.map((p) => [+p.x.toFixed(1), +p.z.toFixed(1), +Math.hypot(p.vx, p.vz).toFixed(1), +p.cd.toFixed(1), +p.y.toFixed(1)]));
      const f = ps.findIndex((p) => p.lives < 3);
      if (f >= 0) hit = { match: i, who: f, t: +w.t.toFixed(2), last: trail.slice(-8).map((r) => r[f]), others: trail[trail.length - 2] };
    }
    if (hit) res.push(hit);
  }
  return res;
}, N);
console.log(`${out.length} of ${N} matches had a fall before 6.3 s`);
for (const o of out) console.log(JSON.stringify(o));
await browser.close();
