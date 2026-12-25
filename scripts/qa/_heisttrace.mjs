// TEMP probe: one traced match (idle human robber).
import { launch, newPage, turbo, gotoTitle, startGame } from './lib.mjs';
const browser = await launch();
const { ctx, page, log } = await newPage(browser, { clock: 'fast' });
await gotoTitle(page, '?debug=1');
await page.evaluate(() => { window.__mazeRole = 'robber'; });
await startGame(page, 'dune-4');
await turbo(page, 4000);
await page.evaluate(() => { window.__natural = false; });
const res = await page.evaluate(() => {
  const g = window.__ba.match.game, c = g.ctx, inp = window.__ba.input;
  let done = false;
  c.finish = () => { done = true; };
  g.init(c);
  const tr = [];
  for (let f = 0; f < 6000 && !done; f++) {
    inp.ax = 0; inp.ay = 0;
    g.tick(1 / 60, f / 60);
    if (f % 60 === 0) {
      const cop = c.players[g.policeIdx];
      tr.push(`${String(f / 60).padStart(2)} cop ${cop.x.toFixed(0).padStart(3)},${cop.z.toFixed(0).padStart(3)} ${g.copHiding ? 'hide' : 'hunt'}${g.copRestT > 0 ? ' rest' : ''} | ` + g.robbers().map((p) => `d${Math.hypot(p.x - cop.x, p.z - cop.z).toFixed(0).padStart(2)}${g.lightOn[p.index] ? (g.beamOn(p, cop) ? '*' : 'o') : ' '}${p.freezeT > 0 ? 'S' : g.immuneT[p.index] > 0 ? 'i' : ' '} b${g.battery[p.index].toFixed(0)}`).join(' | ') + ` | seen ${g.seenT.toFixed(1)} exp ${g.exposure.toFixed(2)}`);
    }
  }
  return { lit: g.litSec.map((v) => +v.toFixed(1)), stuns: g.stunCount, tr };
});
console.log(res.tr.join('\n')); console.log(res.lit, res.stuns, log.pageerrors);
await browser.close();
