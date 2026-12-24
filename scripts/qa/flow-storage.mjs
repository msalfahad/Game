// Goal: the game boots and plays when the browser blocks storage (private
// mode, in-app browsers, sandboxed iframes, full quota).
//   node scripts/qa/flow-storage.mjs
import { launch, newPage, gotoTitle, startGame, turbo, screens, shot, checker, OUT } from './lib.mjs';
const c = checker('flow-storage');
const browser = await launch();

// Variant A: any access to window.localStorage throws (Safari "block all cookies").
const BLOCK_ALL = () => { Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('The operation is insecure.', 'SecurityError'); } }); };
// Variant B: storage exists but every call throws (quota exceeded / old private mode).
const THROW_CALLS = () => { for (const k of ['getItem', 'setItem', 'removeItem']) Storage.prototype[k] = function () { throw new DOMException('QuotaExceededError', 'QuotaExceededError'); }; };

for (const [tag, init] of [['access throws', BLOCK_ALL], ['every call throws', THROW_CALLS]]) {
  const { ctx, page, log } = await newPage(browser, { init });
  page.on('dialog', (d) => d.accept(/name/i.test(d.message()) ? 'QA_NoStore' : ''));
  await gotoTitle(page);
  const loading = await page.evaluate(() => getComputedStyle(document.getElementById('loading')).display);
  c.ok(loading === 'none' && (await screens(page)).join() === 'scrTitle', `[${tag}] boots to the title (no stuck LOADING)`, `loading=${loading} screens=${await screens(page)}`);
  // sound toggles must flip instead of throwing
  await page.click('#settingsBtn'); // the toggles live on the SETTINGS screen
  await page.click('#musicToggle'); await page.click('#soundToggle');
  const m = await page.textContent('#musicToggle'), s = await page.textContent('#soundToggle');
  c.ok(/OFF/.test(m) && /OFF/.test(s), `[${tag}] MUSIC / ALL SOUND toggles work`, `${m} | ${s}`);
  await page.click('#soundToggle');
  await page.click('#scrSettings [data-go="scrTitle"]');
  // play a whole match to the results screen
  await startGame(page, 'pirate-2');
  c.ok((await screens(page)).length === 0 && !(await page.evaluate(() => document.getElementById('clock').classList.contains('hidden'))), `[${tag}] a match starts`);
  await turbo(page, 2000);
  // in-match speaker button
  await page.evaluate(() => document.getElementById('mute').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
  c.ok((await page.textContent('#mute')) === '🔇', `[${tag}] in-match mute button works`);
  let over = false;
  for (let t = 0; t < 300 && !over; t += 5) { over = (await screens(page)).includes('scrOver'); if (!over) await turbo(page, 5000); }
  c.ok(over, `[${tag}] the match reaches the results screen`);
  if (tag === 'access throws') await shot(page, `${OUT}/storage-blocked-results.png`);
  // daily card + leaderboard + online sign-in also survive
  await page.click('#overGames', { force: true }); await page.click('#scrGames [data-go="scrFamilies"]'); await page.click('#scrFamilies [data-go="scrChar"]'); await page.click('#scrChar [data-go="scrTitle"]');
  c.ok(((await page.textContent('#dailyBtn')) ?? '').includes('DAILY'), `[${tag}] daily card renders`);
  await page.clock.resume(); // real time for the socket handshake
  await page.click('#onlineBtn');
  const home = await page.waitForFunction(() => document.getElementById('scrOnlineHome')?.classList.contains('hidden') === false, null, { timeout: 15000 }).then(() => true, () => false);
  c.ok(home && /QA_NoStore/.test((await page.textContent('#onlineWho')) ?? ''), `[${tag}] online sign-in works without storage`, await page.textContent('#onlineWho'));
  c.ok(log.pageerrors.length === 0, `[${tag}] no uncaught errors`, log.pageerrors);
  await ctx.close();
}

// Control: with working storage the settings are still saved across a reload.
{
  const { ctx, page, log } = await newPage(browser, { turbo: false });
  await gotoTitle(page);
  await page.click('#settingsBtn'); await page.click('#musicToggle');
  await page.reload(); await page.waitForTimeout(800);
  c.ok(/OFF/.test(await page.textContent('#musicToggle')) && (await page.evaluate(() => localStorage.getItem('muteMusic'))) === '1', '[normal storage] MUSIC OFF survives a reload');
  c.ok(log.pageerrors.length === 0, '[normal storage] no uncaught errors', log.pageerrors);
  await ctx.close();
}
await browser.close();
c.done();
