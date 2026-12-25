// TEMP probe: staged screenshots of Night Heist at 390x780.
import { launch, newPage, turbo, shot, gotoTitle, startGame } from './lib.mjs';
const out = process.argv[2] ?? '/tmp/claude-0/s/691903547355/scratchpad/heist/shots';
const lang = process.argv[3] ?? 'en';
import fs from 'node:fs';
fs.mkdirSync(out, { recursive: true });
const browser = await launch();
const stage = async (role, fn) => {
  const { ctx, page, log } = await newPage(browser, { clock: 'fast', prefs: lang === 'ar' ? { lang: 'ar' } : null });
  await gotoTitle(page, '?debug=1');
  await page.evaluate((r) => { window.__mazeRole = r; }, role);
  await startGame(page, 'dune-4');
  await fn(page);
  if (log.pageerrors.length || log.console.length) console.log('LOG', log.pageerrors, log.console);
  await ctx.close();
};
const sfx = lang === 'ar' ? '-ar' : '';
await stage('robber', async (page) => {
  await turbo(page, 5500); // 3-2-1 + 2 s of the bright look
  await shot(page, `${out}/1-reveal${sfx}.png`);
  await turbo(page, 3500); // night
  await page.evaluate(() => { window.__natural = false; });
  // Stage: you in the lower middle, the cop 10 units ahead, torch on him; one mate also lighting.
  await page.evaluate(() => {
    const g = window.__ba.match.game, P = g.ctx.players, you = P[0], cop = P[g.policeIdx];
    const mates = g.robbers().filter((q) => q.index !== 0);
    g.moveBotPolice = () => {}; g.moveBotRobber = () => {}; // freeze the bots for the picture
    you.x = 4; you.z = 10; cop.x = 6; cop.z = -1; cop.vx = cop.vz = 0;
    mates[0].x = 16; mates[0].z = -6; mates[1].x = -18; mates[1].z = -16;
    g.faceAng[0] = Math.atan2(cop.x - you.x, cop.z - you.z);
    g.lightOn[0] = true; g.lightOn[mates[0].index] = true; g.wantFace[mates[0].index] = true;
    g.faceAng[mates[0].index] = Math.atan2(cop.x - mates[0].x, cop.z - mates[0].z);
    g.seenT = 0;
  });
  await turbo(page, 2500);
  await shot(page, `${out}/2-robber-torch${sfx}.png`);
  await page.evaluate(() => { const g = window.__ba.match.game, P = g.ctx.players; const cop = P[g.policeIdx]; cop.x = P[0].x + 2.5; cop.z = P[0].z + 3; g.lightOn[0] = false; g.stunRobber(P[0]); });
  await turbo(page, 700);
  await shot(page, `${out}/3-stunned${sfx}.png`);
  await turbo(page, 1600);
  await page.evaluate(() => { const g = window.__ba.match.game, P = g.ctx.players; const cop = P[g.policeIdx]; cop.x = P[0].x - 9; cop.z = P[0].z - 2; });
  await turbo(page, 500);
  await shot(page, `${out}/4-shield${sfx}.png`);
  // Three heroes on one spot: tags must not print over each other.
  await page.evaluate(() => {
    const g = window.__ba.match.game, P = g.ctx.players, you = P[0], cop = P[g.policeIdx];
    const m = g.robbers().filter((q) => q.index !== 0)[0];
    you.x = -6; you.z = 4; cop.x = -5; cop.z = 4.5; m.x = -7.5; m.z = 3.2; g.immuneT[0] = 0; you.shieldT = 0;
    g.lightOn[m.index] = false;
  });
  await turbo(page, 600);
  await shot(page, `${out}/5-together${sfx}.png`);
  // Dark, nothing lit: is the yard readable?
  await page.evaluate(() => {
    const g = window.__ba.match.game, P = g.ctx.players, cop = P[g.policeIdx];
    cop.x = 20; cop.z = -20; for (const q of g.robbers()) g.lightOn[q.index] = false;
    P[0].x = 0; P[0].z = 5;
  });
  await turbo(page, 600);
  await shot(page, `${out}/6-dark${sfx}.png`);
});
await stage('cop', async (page) => {
  await turbo(page, 9000);
  await page.evaluate(() => { window.__natural = false; });
  await page.evaluate(() => {
    const g = window.__ba.match.game, P = g.ctx.players, you = P[0];
    const r = g.robbers();
    g.moveBotRobber = () => {};
    you.x = 0; you.z = 4; r[0].x = 8; r[0].z = 0; r[1].x = -14; r[1].z = -12; r[2].x = 3; r[2].z = 20;
    g.lightOn[r[1].index] = true; g.wantFace[r[1].index] = true; g.faceAng[r[1].index] = Math.atan2(you.x - r[1].x, you.z - r[1].z);
    g.seenT = 0;
  });
  await turbo(page, 2500);
  await shot(page, `${out}/7-cop${sfx}.png`);
});
await stage('robber', async (page) => {
  await turbo(page, 9000);
  await page.evaluate(() => {
    const g = window.__ba.match.game;
    g.litSec = g.litSec.map((_, i) => (i === g.policeIdx ? 0 : i === 0 ? 12.4 : 5 + i * 2.3));
    g.exposure = 5.999; g.lightOn[0] = true;
    const P = g.ctx.players, cop = P[g.policeIdx]; cop.x = P[0].x; cop.z = P[0].z - 8; g.faceAng[0] = Math.PI; P[0].vx = P[0].vz = 0;
  });
  for (let i = 0; i < 40; i++) { await turbo(page, 500, 500); if (await page.evaluate(() => !document.getElementById('scrOver')?.classList.contains('hidden'))) break; if (i === 4) await shot(page, `${out}/8-parade${sfx}.png`); }
  await turbo(page, 1500);
  await shot(page, `${out}/9-results${sfx}.png`);
});
await browser.close();
console.log('shots in', out);
