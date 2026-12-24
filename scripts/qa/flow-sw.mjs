// Service worker (public/sw.js): the game opens offline after one online visit
// (even when that visit was an invite link), missing files fail as missing
// files, old hashed bundles are pruned, live server data is never cached.
// Needs https or http://localhost (that is where the game registers it).
//   node scripts/qa/flow-sw.mjs
import { launch, newPage, screens, checker, BASE } from './lib.mjs';
const c = checker('flow-sw');
const browser = await launch();
const { ctx, page, log } = await newPage(browser, { turbo: false, serviceWorkers: 'allow' });
await page.goto(BASE + '?room=ABCD'); await page.waitForTimeout(800);
const ready = await page.evaluate(() => Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise((r) => setTimeout(() => r(false), 8000))]));
c.ok(ready, 'the service worker installs');
await page.reload(); await page.waitForTimeout(1500); // second load is controlled by the worker -> fills the cache
c.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'the page is controlled by the worker');
// plant an old bundle, then load again: it must be pruned
await page.evaluate(async () => { const k = (await caches.keys())[0]; const cch = await caches.open(k); await cch.put('assets/index-OLDOLD.js', new Response('old')); });
await page.goto(BASE + '?room=WXYZ'); await page.waitForTimeout(2000);
const keys = await page.evaluate(async () => { const out = []; for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname + new URL(r.url).search); return out; });
c.ok(keys.includes('/') && !keys.some((k) => k.includes('room=')), 'the page is stored once, without the invite query', keys.filter((k) => !k.includes('.')));
c.ok(!keys.some((k) => k.includes('OLDOLD')), 'bundles the page no longer references are pruned', keys.filter((k) => k.includes('/assets/')));
c.ok(keys.filter((k) => /\/assets\/.*\.js$/.test(k)).length === 1, 'exactly one JS bundle is kept', keys.filter((k) => k.includes('/assets/')));
// live data is not cached
await page.evaluate(() => fetch('leaderboard').then((r) => r.text()));
const keys2 = await page.evaluate(async () => { const out = []; for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname); return out; });
c.ok(!keys2.includes('/leaderboard'), 'the leaderboard is never cached');

await ctx.setOffline(true);
await page.goto(BASE).catch(() => {}); await page.waitForTimeout(1500);
c.ok((await screens(page).catch(() => [])).join() === 'scrTitle', 'offline: the game still opens to the title');
await page.goto(BASE + '?room=QQQQ').catch(() => {}); await page.waitForTimeout(1500);
c.ok(await page.evaluate(() => !!document.getElementById('inviteJoin')).catch(() => false), 'offline: an invite link still opens the game');
const miss = await page.evaluate(() => fetch('maps/does-not-exist.webp').then((r) => `${r.status} ${r.headers.get('content-type')}`, () => 'network error'));
c.ok(miss === 'network error', 'offline: a file that is not cached fails as a missing file (not answered with the HTML page)', miss);
// (no-store: the server lets the browser's own HTTP cache keep the board for 20 s)
const lb = await page.evaluate(() => fetch('leaderboard', { cache: 'no-store' }).then((r) => `${r.status}`, () => 'network error'));
c.ok(lb === 'network error', 'offline: the leaderboard request fails cleanly', lb);
await ctx.setOffline(false);
c.ok(log.pageerrors.length === 0, 'no page errors', log.pageerrors);
await browser.close();
c.done();
