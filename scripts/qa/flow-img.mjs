// A picture that fails to load once must come back by itself, and one that
// never loads must be hidden — never the browser's broken-image box.
//   QA_BASE=http://localhost:3001/ node scripts/qa/flow-img.mjs
import { BASE, launch, newPage, checker } from './lib.mjs';

const c = checker('flow-img');
const browser = await launch();
try {
  // 1. The first request for one home-screen hero fails; later ones succeed.
  {
    const { ctx, page } = await newPage(browser, { turbo: false });
    let failed = 0;
    await page.route('**/chars/zip.webp*', (route) => (failed++ === 0 ? route.abort('failed') : route.continue()));
    await page.goto(BASE, { waitUntil: 'load' });
    const sel = '#scrTitle .titleCast img[src*="chars/zip.webp"]';
    const ok = await page.waitForFunction((s) => { const i = document.querySelector(s); return !!i && i.complete && i.naturalWidth > 0; }, sel, { timeout: 8000 }).then(() => true, () => false);
    const st = await page.evaluate((s) => { const i = document.querySelector(s); return i ? { retry: i.dataset.retry, vis: getComputedStyle(i).visibility, w: i.naturalWidth } : null; }, sel);
    c.ok(failed >= 2 && ok && st?.vis === 'visible', 'a hero picture whose first load failed is loaded again by itself', JSON.stringify({ requests: failed, ...st }));
    const others = await page.evaluate(() => [...document.querySelectorAll('#scrTitle .titleCast img')].filter((i) => !(i.complete && i.naturalWidth > 0)).length);
    c.ok(others === 0, 'every hero of the home screen line-up is drawn', `${others} missing`);
    await ctx.close();
  }
  // 2. The picture never loads: after the retries it is hidden (no "?" box).
  {
    const { ctx, page, log } = await newPage(browser, { turbo: false });
    let asked = 0;
    await page.route('**/chars/zip.webp*', (route) => { asked++; return route.abort('failed'); });
    await page.goto(BASE, { waitUntil: 'load' });
    const sel = '#scrTitle .titleCast img[src*="chars/zip.webp"]';
    const hidden = await page.waitForFunction((s) => { const i = document.querySelector(s); return !!i && getComputedStyle(i).visibility === 'hidden'; }, sel, { timeout: 10000 }).then(() => true, () => false);
    c.ok(hidden && asked >= 3, 'a picture that never loads is tried 3 times and then hidden, not shown broken', `asked ${asked} times`);
    c.ok(await page.evaluate(() => !document.getElementById('scrTitle').classList.contains('hidden') && !!document.getElementById('playBtn')), 'the home screen still works without it');
    void log;
    await ctx.close();
  }
} catch (e) {
  c.ok(false, 'run completed', String(e?.stack ?? e).slice(0, 500));
} finally {
  await browser.close();
}
c.done();
