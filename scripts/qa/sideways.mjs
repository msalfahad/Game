// No menu can be moved sideways, and everything is centred — on every phone size.
//
// Some art is wider than a phone on purpose (the title's rays and heroes). The
// screen hides the overhang, but "hidden" is not "cannot move": the screen must
// not be scrollable sideways by a finger, by a script, or by a focus jump.
// For each device size and each main menu this
//   - swipes sideways with a real touch gesture, and forces scrollLeft / scrollTo by script,
//   - then requires: window, <html>, <body> and the screen all at 0, the page no wider than
//     the device, no laid-out part of the screen outside it, and the headline and the big
//     buttons centred on the device (portrait).
//
//   QA_BASE=http://localhost:3001/ node scripts/qa/sideways.mjs
import { launch, newPage, gotoTitle, checker } from './lib.mjs';

const SIZES = [
  [320, 568, 'small phone'], [360, 640, 'Android small'], [375, 667, 'iPhone SE'], [375, 812, 'iPhone mini'],
  [393, 852, 'iPhone 15'], [430, 932, 'iPhone Pro Max'], [412, 915, 'Android large'],
  [768, 1024, 'iPad'], [820, 1180, 'iPad Air'], [852, 393, 'iPhone sideways'], [932, 430, 'Pro Max sideways'],
];
const SCREENS = [
  ['home', null],
  ['hero select', '#scrTitle button[data-go="scrChar"]'],
  ['settings', '#settingsBtn'],
  ['connect to tv', '#tvBtn'],
  ['play with friends', '#onlineBtn'],
];
const c = checker('sideways');
const browser = await launch();
for (const [w, h, name] of SIZES) {
  const bad = [];
  for (const [label, open] of SCREENS) {
    const { ctx, page } = await newPage(browser, { w, h, turbo: false });
    await gotoTitle(page, '');
    await page.waitForTimeout(400);
    if (open) { await page.evaluate((s) => document.querySelector(s)?.click(), open); await page.waitForTimeout(label === 'play with friends' ? 2600 : 600); }
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Input.synthesizeScrollGesture', { x: w / 2, y: h / 2, xDistance: -Math.round(w * 0.6), yDistance: 0, gestureSourceType: 'touch', speed: 1200 }).catch(() => {});
    await page.evaluate(() => {
      window.scrollTo(200, 0); document.documentElement.scrollLeft = 200; document.body.scrollLeft = 200;
      for (const s of document.querySelectorAll('#screens .screen:not(.hidden)')) s.scrollLeft = 200;
    });
    await page.waitForTimeout(150);
    const r = await page.evaluate(() => {
      const scr = [...document.querySelectorAll('#screens .screen')].find((s) => !s.classList.contains('hidden'));
      const W = innerWidth, off = [], uncentred = [];
      for (const e of scr ? [...scr.children] : []) {
        const cs = getComputedStyle(e); if (cs.display === 'none' || cs.position === 'absolute' || cs.position === 'fixed') continue;
        const b = e.getBoundingClientRect(); if (!b.width) continue;
        if (b.left < -1 || b.right > W + 1) off.push(`${e.id || e.className} ${Math.round(b.left)}..${Math.round(b.right)}`);
      }
      if (innerHeight > innerWidth && scr) for (const e of scr.querySelectorAll(':scope > button.big, :scope > h1, :scope > h2')) {
        const cs = getComputedStyle(e); if (cs.display === 'none' || cs.position === 'absolute') continue; // (the TV chip sits in a corner)
        const b = e.getBoundingClientRect(); if (!b.width) continue;
        // (the logo is tilted and carries a lightning bolt on one side: its box sits a few px off its ink)
        if (Math.abs((b.left + b.right) / 2 - W / 2) > (e.tagName === 'H1' ? 10 : 1.5)) uncentred.push(`${e.id || e.textContent.trim().slice(0, 14)} at ${Math.round((b.left + b.right) / 2)}, middle is ${W / 2}`);
      }
      return { id: scr?.id ?? null, sx: scrollX, html: document.documentElement.scrollLeft, body: document.body.scrollLeft, scr: scr?.scrollLeft ?? 0, docW: document.documentElement.scrollWidth, W, off, uncentred };
    });
    const ok = r.id && r.sx === 0 && r.html === 0 && r.body === 0 && r.scr === 0 && r.docW <= r.W && !r.off.length && !r.uncentred.length;
    if (!ok) bad.push(`${label} (${r.id}): moved window ${r.sx} / html ${r.html} / body ${r.body} / screen ${r.scr}; page ${r.docW} of ${r.W} px; outside [${r.off.join('; ')}]; off-centre [${r.uncentred.join('; ')}]`);
    await ctx.close();
  }
  c.ok(bad.length === 0, `${name} ${w}x${h}: ${SCREENS.length} menus cannot be moved sideways and are centred`, bad.join(' | '));
}
await browser.close();
c.done();
