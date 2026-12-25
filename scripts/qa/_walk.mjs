// TEMP probe: victory walk + results podium (+ unlock toast).  node scripts/qa/_walk.mjs 390x780 classic-1 en
import path from 'node:path';
import { launch, newPage, gotoTitle, startGame, turbo, runFor, shot, screens, OUT } from './lib.mjs';
const [w, h] = (process.argv[2] ?? '390x780').split('x').map(Number);
const game = process.argv[3] ?? 'classic-1';
const lang = process.argv[4] ?? 'en';
const hero = Number(process.argv[5] ?? 0);
const tag = `${w}x${h}-${game}-${lang}`;
const browser = await launch();
const { page, log } = await newPage(browser, { w, h, prefs: { lang }, init: () => {
  if (!localStorage.getItem('ba-daily')) localStorage.setItem('ba-daily', JSON.stringify({ lastDone: new Date().toISOString().slice(0, 10), streak: 3 }));
} });
await gotoTitle(page, '?debug=1');
const FAMS = ['frost', 'inferno', 'dune', 'wild', 'sky', 'mech', 'pirate', 'classic'];
await page.click('#scrTitle button[data-go="scrChar"]');
await page.evaluate((i) => document.querySelectorAll('#charGrid .cc')[i].click(), hero);
await page.click('#charNext', { force: true });
await page.evaluate((i) => document.querySelectorAll('.famCard')[i].click(), FAMS.indexOf(game.slice(0, game.lastIndexOf('-'))));
await page.waitForTimeout(100);
await page.evaluate((i) => document.querySelectorAll('#gameRow > *')[i].click(), Number(game.slice(game.lastIndexOf('-') + 1)) - 1);
await page.waitForTimeout(100);
await page.click('#startBtn', { force: true });
await page.waitForTimeout(300);
let parade = false;
for (let t = 0; t < 400000 && !parade; t += 250) { await turbo(page, 250, 250); parade = await page.evaluate(() => !window.__baProbe() && document.getElementById('scrOver').classList.contains('hidden') && document.getElementById('hudHeads').classList.contains('hidden')); }
console.log('parade', parade);
await turbo(page, 1300, 100);
for (let i = 0; i < 8; i++) {
  await shot(page, path.join(OUT, `walk-${tag}-${i}.png`));
  const st = await page.evaluate(() => window.__ba.match.ctx?.players.map((p) => `${p.hero.key}:${p.dance}:${p.celebrate ? 'D' : p.podium || '-'}:y${p.charGroup.position.y.toFixed(2)}`).join(' '));
  if (i === 0 || i === 4) console.log('players', st);
  await turbo(page, 520, 40);
}
let over = false;
for (let t = 0; t < 30 && !over; t++) { await turbo(page, 500, 100); over = (await screens(page)).includes('scrOver'); }
await runFor(page, 1500);
await shot(page, path.join(OUT, `over-${tag}-a.png`));
await runFor(page, 700);
await shot(page, path.join(OUT, `over-${tag}-b.png`));
console.log('over', over, await page.evaluate(() => ({ title: document.getElementById('overTitle').innerText, toast: document.getElementById('unlockToast').className + ' / ' + document.getElementById('unlockToast').innerText.replace(/\n/g, ' | '), locker: localStorage.getItem('ba-locker'),
  pod: [...document.querySelectorAll('#overPodium .podCol')].map((c) => c.className + ' ' + c.innerText.replace(/\n/g, ' ')) })));
await page.evaluate(() => document.getElementById('unlockToast').click());
await runFor(page, 600);
await shot(page, path.join(OUT, `over-${tag}-c.png`));
console.log('errors', log.pageerrors.length + log.console.length + log.bad.length, log.pageerrors[0] ?? log.console[0] ?? log.bad[0] ?? '');
await browser.close();
