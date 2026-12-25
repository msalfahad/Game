// Goal: no menu can trap the player. Every screen has a working exit, and BACK
// from PLAY WITH FRIENDS / LEADERBOARD lands on a title screen that can be used.
//   node scripts/qa/flow-back.mjs
import { launch, newPage, gotoTitle, startGame, turbo, screens, topScreen, tap, checker, OUT, BASE } from './lib.mjs';
const c = checker('flow-back');
const browser = await launch();
// Real time (no virtual clock): this is menu logic + a socket connection.
const { ctx, page, log } = await newPage(browser, { turbo: false });
page.on('dialog', (d) => d.accept(/name/i.test(d.message()) ? 'QA_Back' : ''));
const only = async (id, label) => {
  const s = await screens(page), top = await topScreen(page);
  return c.ok(s.length === 1 && s[0] === id && top === id, label, `visible=${JSON.stringify(s)} touchable=${top}`);
};
const waitScr = (id, ms = 15000) => page.waitForFunction((i) => document.getElementById(i)?.classList.contains('hidden') === false, id, { timeout: ms }).then(() => true, () => false);
const usable = async (label) => {
  // The title must really take input again: press PLAY and arrive on hero select.
  const r = await page.click('#scrTitle button[data-go="scrChar"]', { timeout: 3000 }).then(() => true, () => false);
  c.ok(r && (await screens(page)).join() === 'scrChar', label + ' — PLAY works afterwards');
  await page.click('#scrChar [data-go="scrTitle"]');
};

await gotoTitle(page);
await only('scrTitle', 'boot shows only the title');

// --- leaderboard
await page.click('#boardBtn'); await page.waitForTimeout(1200);
await only('scrBoard', 'LEADERBOARD opens');
await page.click('#boardBack'); await page.waitForTimeout(200);
await only('scrTitle', 'LEADERBOARD ◀ BACK returns to the title');
await usable('after LEADERBOARD BACK');

// --- play with friends
await page.click('#onlineBtn');
c.ok(await waitScr('scrOnlineHome'), 'PLAY WITH FRIENDS reaches the friends screen');
await only('scrOnlineHome', 'the friends screen is the only screen');
await page.click('#onlineBack'); await page.waitForTimeout(200);
await only('scrTitle', 'PLAY WITH FRIENDS ◀ BACK returns to the title');
await usable('after PLAY WITH FRIENDS BACK');
await page.screenshot({ path: `${OUT}/back-online-title.png` });

// --- PLAY: finding players has CANCEL, CHANGE HERO does not trap either
await page.click('#playBtn'); await page.waitForTimeout(300);
await only('scrQueue', 'PLAY shows "finding players"');
await page.click('#queueCancel'); await page.waitForTimeout(300);
await only('scrTitle', 'finding players: CANCEL returns to the title');
await page.click('#playBtn'); await page.waitForTimeout(200);
await page.click('#findHero'); await page.waitForTimeout(200);
c.ok(await page.locator('#queueCancel').isVisible(), 'CHANGE HERO: CANCEL is still there');
await page.click('#queueCancel'); await page.waitForTimeout(300);
await only('scrTitle', 'CHANGE HERO then CANCEL returns to the title');
await page.waitForTimeout(6500); // the server's bot-fill wait: a cancelled search must not start a party behind the title
await only('scrTitle', 'a cancelled search starts nothing afterwards');
await usable('after a cancelled PLAY');

// --- party room: LEAVE
await page.click('#onlineBtn'); await waitScr('scrOnlineHome');
await page.click('#btnCreateParty'); c.ok(await waitScr('scrParty', 5000), 'CREATE PARTY opens the party room');
await page.click('#partyLeave'); await page.waitForTimeout(300);
await only('scrOnlineHome', 'party LEAVE returns to the friends screen');
await page.click('#onlineBack'); await page.waitForTimeout(200);
await only('scrTitle', 'back on the title after queue + party');

// --- local menu chain: every screen has a way back
await page.click('#scrTitle button[data-go="scrChar"]');
await only('scrChar', 'PLAY opens hero select');
c.ok(await page.locator('#scrChar [data-go="scrTitle"]').isVisible(), 'hero select has a BACK button');
await page.click('#charNext'); await only('scrFamilies', 'NEXT opens the world list');
await page.evaluate(() => document.querySelectorAll('.famCard')[7].click()); await only('scrGames', 'a world opens its game list');
await page.evaluate(() => document.querySelectorAll('#gameRow > *')[1].click()); await only('scrVs', 'a game opens the versus screen');
await page.click('#vsBack'); await only('scrGames', 'versus ◀ BACK -> game list');
await page.click('#scrGames [data-go="scrFamilies"]'); await only('scrFamilies', 'game list ◀ WORLDS -> world list');
await page.click('#scrFamilies [data-go="scrChar"]'); await only('scrChar', 'world list ◀ BACK -> hero select');
await page.click('#scrChar [data-go="scrTitle"]'); await only('scrTitle', 'hero select ◀ BACK -> title');

// --- every screen in the DOM has at least one button (no dead ends by construction)
const dead = await page.evaluate(() => [...document.querySelectorAll('#screens .screen')].filter((s) => !s.querySelector('button, .gameBtn, .famCard')).map((s) => s.id));
c.ok(dead.length === 0, 'every screen contains an exit control', dead);
c.ok(await page.evaluate(() => !!document.querySelector('#scrSeries #serLeave')), 'the party card has a LEAVE button');
c.ok(await page.evaluate(() => !!document.querySelector('#scrOnlineOver #onlineFindNew') && !!document.querySelector('#scrNoServer #noSrvBack') && !!document.querySelector('#scrAway #awayHome')), 'the podium, the no-server screen and the away screen each have a way out');

// --- in a match: ✕ returns to the title; phone BACK on the results returns to the title
await ctx.close();
{
  const { ctx, page, log: log2 } = await newPage(browser, {});
  const scr = () => screens(page);
  await gotoTitle(page);
  await startGame(page, 'classic-2'); await turbo(page, 1500);
  c.ok((await scr()).length === 0, 'match running: no menu screen on top');
  const h0 = await page.evaluate(() => history.length);
  // ✕ asks first: one tap arms it ("LEAVE? ✕"), a second tap leaves; left alone it disarms.
  await tap(page, '#quit'); await page.waitForTimeout(200); await page.clock.runFor(200);
  c.ok((await scr()).length === 0 && (await page.evaluate(() => document.getElementById('quit').classList.contains('ask'))), 'one ✕ tap does not quit the match, it asks LEAVE?', await page.textContent('#quit'));
  await page.clock.runFor(4000);
  c.ok((await scr()).length === 0 && !(await page.evaluate(() => document.getElementById('quit').classList.contains('ask'))), 'the question goes away by itself after a few seconds');
  await tap(page, '#quit'); await page.waitForTimeout(200); await page.clock.runFor(200);
  await tap(page, '#quit'); await page.waitForTimeout(300); await page.clock.runFor(200);
  c.ok((await scr()).join() === 'scrTitle' && (await topScreen(page)) === 'scrTitle', '✕ twice in a match returns to the title', await scr());
  // finish a fast game, REMATCH twice, then the phone BACK button
  await startGame(page, 'pirate-2');
  const toEnd = async () => { for (let t = 0; t < 300; t += 5) { if ((await scr()).includes('scrOver')) return true; await turbo(page, 5000); } return false; };
  c.ok(await toEnd(), 'a match reaches the results screen');
  for (let i = 0; i < 2; i++) { await page.click('#rematchBtn', { force: true }); await page.waitForTimeout(200); await toEnd(); }
  const h1 = await page.evaluate(() => history.length);
  c.ok(h1 - h0 <= 1, 'rematches do not pile up history entries', `history ${h0} -> ${h1}`);
  await page.goBack().catch(() => {}); await page.waitForTimeout(300); await page.clock.runFor(200);
  c.ok((await scr()).join() === 'scrTitle' && (await topScreen(page)) === 'scrTitle', 'phone BACK on the results screen returns to the title', await scr());
  c.ok(log2.pageerrors.length === 0, 'no page errors (match part)', log2.pageerrors);
  await ctx.close();
}
c.ok(log.pageerrors.length === 0, 'no page errors (menu part)', log.pageerrors);
await browser.close();
c.done();
