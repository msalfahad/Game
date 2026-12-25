// Foot Brawl picture set: the five moments worth looking at, on a phone.
//   node scripts/qa/foot-shots.mjs <outDir> [tag=shot] [refs]
// Writes <outDir>/<tag>-{kickoff,play,widen,goal,goal2,dizzy}.png at 390x780 and
// <tag>-land-{play,goal}.png at 844x390. With `refs` it also saves frost-1 and
// inferno-1 at 390x780 for comparison. The moments are forced through the
// ?debug=1 handle (WIDEN pressed, the ball put in front of the red goal, the
// player made DIZZY), so the set is the same on every run. FOOT_DPR=2 saves
// them at twice the pixels for a closer look.
import fs from 'node:fs';
import { launch, newPage, gotoTitle, pickGame, shot } from './lib.mjs';
const [out = '/tmp/foot-shots', tag = 'shot', refs] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const browser = await launch();

async function open(id, w, h) {
  const P = await newPage(browser, { clock: 'fast', seed: 7, w, h, dpr: +(process.env.FOOT_DPR || 1) });
  await gotoTitle(P.page, '?debug=1');
  await pickGame(P.page, id);
  await P.page.click('#startBtn', { force: true });
  await P.page.waitForTimeout(300);
  await P.page.evaluate(() => { window.__natural = false; });
  const adv = (ms) => P.page.evaluate((d) => window.__advance(d, false), ms);
  for (let i = 0; i < 200; i++) { await adv(100); if (await P.page.evaluate(() => window.__baProbe?.()?.countT === 0)) break; }
  return { ...P, adv };
}
// The rules object: `core` in the current build, the game itself in the old one.
const G = 'const game = window.__ba.match.game, g = game.core ?? game;';

async function foot(w, h, name) {
  const { page, ctx, adv, log } = await open('wild-4', w, h);
  const file = (n) => `${out}/${tag}-${name}${n}.png`;
  // Wait out a goal pause (a rival may score at any time), then let play settle.
  const live = async () => {
    for (let i = 0; i < 80; i++) { if (await page.evaluate(`{ ${G} g.resetT <= 0 }`)) break; await adv(100); }
    await adv(400);
  };
  if (name === '') { await adv(1900); await shot(page, file('kickoff')); }
  await adv(name === '' ? 3200 : 5000); await live();
  await page.evaluate(`{ ${G} g.bx = -1; g.bz = 2.5; g.bvx = 14; g.bvz = 6; }`);
  await adv(120); await shot(page, file('play'));
  if (name === '') {
    await live();
    // (the ball rolls gently through the middle and nobody may SMASH, so no goal spoils the picture)
    const calm = `g.bx = -2; g.bz = -4; g.bvx = 7; g.bvz = 3; if (g.smashCd?.length) for (let i = 1; i < 4; i++) g.smashCd[i] = 2.5;`;
    await page.evaluate(`{ ${G} ${calm} if (g.widenCd) g.widenCd[0] = 0; (g.doWiden ? g : game).doWiden(0); }`);
    await adv(700); await shot(page, file('widen'));
    await page.evaluate(`{ ${G} ${calm} if (g.immuneT) g.immuneT[0] = 0; g.applyStun(0); }`);
    await adv(250); await shot(page, file('dizzy'));
    await adv(900);
  }
  await live();
  // A SMASH from the player's rail into the open red goal.
  await page.evaluate(`{ ${G} g.smashCd[0] = 0; (g.pz ?? []).length ? (g.pz[0] = 3, g.pz[3] = -5, g.pz[2] = -6) : 0; g.bx = g.railX[0] + 3; g.bz = 3; g.bvx = 10; g.bvz = 0; g.doSmash(0); }`);
  await adv(150); if (name === '') await shot(page, file('smash'));
  for (let i = 0; i < 40; i++) { await adv(50); if (await page.evaluate(`{ ${G} g.score[0] + g.score[1] > 0 }`)) break; }
  await adv(250); await shot(page, file('goal'));
  if (name === '') { await adv(600); await shot(page, file('goal2')); }
  const errs = [...log.pageerrors, ...log.console, ...log.bad];
  if (errs.length) console.log('ERRORS', errs.slice(0, 5));
  await ctx.close();
}
await foot(390, 780, '');
await foot(844, 390, 'land-');
if (refs) for (const id of ['frost-1', 'inferno-1']) {
  const { page, ctx, adv } = await open(id, 390, 780);
  await adv(5000); await shot(page, `${out}/ref-${id}.png`);
  await ctx.close();
}
await browser.close();
console.log('saved to', out);
