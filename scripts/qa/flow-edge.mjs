// Goal: the game degrades, it never hangs or dies. Edge devices and stuck states.
//
//   node scripts/qa/flow-edge.mjs [only=E3,S1,…]
//
// E  edge devices: no WebGL, WebGL1 only, a lost WebGL context (restored / never
//    restored), a zero-size window, very wide / very tall windows, device pixel
//    ratio 3, reduced motion, no audio / audio that refuses to start, hero models
//    that fail to download, a slow first load, a long tab-hide.
// S  stuck states: things a quit match must not leave behind (listeners, delayed
//    timers that fire into the menu or into the NEXT match).
import fs from 'node:fs';
import { launch, newPage, turbo, shot, gotoTitle, pickGame, startGame, domState, screens, checker, BASE, OUT } from './lib.mjs';

const only = (process.argv.find((a) => a.startsWith('only=')) ?? '').slice(5).split(',').filter(Boolean);
const want = (id) => only.length === 0 || only.includes(id);
const c = checker('flow-edge');
const dir = `${OUT}/edge`; fs.mkdirSync(dir, { recursive: true });
const browser = await launch();
const errs = (log) => [...new Set([...log.pageerrors.map((e) => e.split('\n')[0]), ...log.console])];
const probe = (page) => page.evaluate(() => window.__baProbe?.() ?? null);
const finite = (p) => !!p && p.players.every((q) => [q.x, q.z, q.y].every(Number.isFinite));
const hud = (page) => page.evaluate(() => !document.getElementById('hudHeads').classList.contains('hidden'));
/** Screenshot of one honest frame; a real frame is a PNG of tens of KB, a black / blank one a few KB. */
const frameKB = async (page, file) => { await shot(page, file); return Math.round(fs.statSync(file).size / 1024); };
const quit = async (page) => { await page.evaluate(() => history.back()); await page.clock.runFor(400).catch(() => page.waitForTimeout(400)); };
async function run(id, title, fn) {
  if (!want(id)) return;
  try { await fn(); } catch (e) { c.ok(false, `${id} ${title}`, 'test crashed: ' + String(e.stack || e).split('\n').slice(0, 2).join(' ').slice(0, 300)); }
}

// ---------------------------------------------------------------- E1 no WebGL
await run('E1', 'no WebGL', async () => {
  const P = await newPage(browser, { turbo: false, init: () => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, ...a) { return /webgl/i.test(t) ? null : g.call(this, t, ...a); }; } });
  await P.page.goto(BASE, { waitUntil: 'load' }); await P.page.waitForTimeout(2500);
  const s = await P.page.evaluate(() => { const l = document.getElementById('loading'); const vis = l && getComputedStyle(l).display !== 'none'; return { loading: vis ? l.textContent : null, title: document.getElementById('scrTitle') && !document.getElementById('scrTitle').classList.contains('hidden'), text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 160) }; });
  await P.page.screenshot({ path: `${dir}/E1-no-webgl.png` });
  c.ok(s.loading !== 'LOADING ARENA…', 'E1 without WebGL the player is not left on "LOADING ARENA…"', s);
  c.ok(/webgl|3d|graphics|browser/i.test(s.text), 'E1 … and is told why (graphics / browser), not just "tap to reload"', s.text);
  await P.ctx.close();
});

// ------------------------------------------------------------ E2 WebGL1 only
await run('E2', 'WebGL1 only', async () => {
  const P = await newPage(browser, { init: () => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, ...a) { return t === 'webgl2' ? null : g.call(this, t, ...a); }; } });
  await gotoTitle(P.page);
  const title = (await screens(P.page)).join();
  let live = false, kb = 0;
  if (title === 'scrTitle') { await startGame(P.page, 'classic-1'); await turbo(P.page, 5000); live = finite(await probe(P.page)); kb = await frameKB(P.page, `${dir}/E2-webgl1.png`); }
  c.ok(title === 'scrTitle' && live && kb > 15, 'E2 a WebGL1-only device boots, starts a match and draws it', { title, live, frameKB: kb, errs: errs(P.log).slice(0, 3) });
  c.ok(P.log.pageerrors.length === 0, 'E2 … with 0 uncaught errors', errs(P.log).slice(0, 3));
  await P.ctx.close();
});

// ------------------------------------------------------- E3 WebGL context loss
await run('E3', 'context loss', async () => {
  const P = await newPage(browser, {});
  const { page, log } = P;
  await gotoTitle(page, '?debug=1');
  await startGame(page, 'classic-2');
  await turbo(page, 5000);
  const before = await frameKB(page, `${dir}/E3-before.png`);
  const p0 = await probe(page);
  await page.evaluate(() => window.__ba.engine.renderer.forceContextLoss());
  await page.waitForTimeout(300);
  await turbo(page, 2000);
  const lostKB = await frameKB(page, `${dir}/E3-lost.png`);
  const p1 = await probe(page);
  const msg = await page.evaluate(() => [...document.body.querySelectorAll('body > *')].filter((e) => !['SCRIPT', 'CANVAS'].includes(e.tagName) && getComputedStyle(e).display !== 'none' && +getComputedStyle(e).opacity > 0.1 && /graphics|reload|paused|context|restor/i.test(e.textContent)).map((e) => e.id + ':' + e.textContent.trim().slice(0, 60)));
  c.ok(log.pageerrors.length === 0, 'E3 losing the WebGL context mid-match throws nothing', errs(log).slice(0, 3));
  c.ok(msg.length > 0 || lostKB > before * 0.5, 'E3 while the context is lost the player sees a message (not a silent black / frozen arena)', { lostFrameKB: lostKB, message: msg });
  await page.evaluate(() => window.__ba.engine.renderer.forceContextRestore());
  await page.waitForTimeout(500);
  await turbo(page, 2000);
  const after = await frameKB(page, `${dir}/E3-restored.png`);
  const p2 = await probe(page);
  c.ok(finite(p2) && after > before * 0.5, 'E3 after the context is restored the arena is drawn again', { beforeKB: before, afterKB: after, live: !!p2 });
  c.ok(!!p0 && !!p1 && !!p2, 'E3 the match is still the same match (not thrown back to the menu)', { before: !!p0, lost: !!p1, after: !!p2 });
  const bad = errs(log).filter((e) => !/Context Lost|Context Restored|CONTEXT_LOST|context lost/i.test(e));
  c.ok(bad.length === 0, 'E3 no errors besides the browser\'s own "context lost" notices', bad.slice(0, 4));
  // The match must still be able to finish and a new one must draw.
  await quit(page);
  await startGame(page, 'frost-2'); await turbo(page, 4000);
  const next = await frameKB(page, `${dir}/E3-next-match.png`);
  c.ok(next > 15 && finite(await probe(page)), 'E3 the next match after a context loss draws normally', { frameKB: next });
  await P.ctx.close();
});

// ---------------------------------------------------------- E4 zero-size window
await run('E4', 'zero size', async () => {
  const P = await newPage(browser, {});
  const { page, log } = P;
  await gotoTitle(page);
  await startGame(page, 'classic-1'); await turbo(page, 4000);
  // A minimised / collapsed window reports 0 x 0 (split-screen drag, iOS rotation glitch).
  await page.evaluate(() => { window.__sz = {}; for (const k of ['innerWidth', 'innerHeight']) { window.__sz[k] = Object.getOwnPropertyDescriptor(window, k); Object.defineProperty(window, k, { configurable: true, get: () => 0 }); } dispatchEvent(new Event('resize')); });
  await turbo(page, 3000);
  const p1 = await probe(page);
  c.ok(finite(p1) && log.pageerrors.length === 0, 'E4 a 0 x 0 window mid-match: no error, hero positions stay finite', { errs: errs(log).slice(0, 3), players: p1?.players.map((q) => [q.x, q.z]) });
  await page.evaluate(() => { for (const k of ['innerWidth', 'innerHeight']) Object.defineProperty(window, k, window.__sz[k]); dispatchEvent(new Event('resize')); });
  await turbo(page, 1500);
  const kb = await frameKB(page, `${dir}/E4-after-zero.png`);
  const cam = await page.evaluate(() => { const cv = document.querySelector('body > canvas'); return [cv.width, cv.height]; });
  c.ok(kb > 15 && cam[0] > 100, 'E4 … and the arena is drawn again when the window comes back', { frameKB: kb, canvas: cam });
  await page.setViewportSize({ width: 1, height: 1 }); await turbo(page, 2000);
  await page.setViewportSize({ width: 390, height: 780 }); await turbo(page, 1500);
  c.ok(finite(await probe(page)) && log.pageerrors.length === 0, 'E4 a 1 x 1 window and back: no error', errs(log).slice(0, 3));
  const glw = log.console.filter((l) => /FRAMEBUFFER/.test(l)).length;
  console.log(`       E4 (info) GL "framebuffer incomplete" warnings while the window had no size: ${glw} (the engine keeps drawing into a 0-pixel target)`);
  await P.ctx.close();
});

// ------------------------------------------------- E5 very wide / very tall
for (const [id, w, h] of [['E5w', 2560, 320], ['E5t', 320, 1800]]) {
  await run(id, 'extreme aspect', async () => {
    const P = await newPage(browser, { w, h });
    await gotoTitle(P.page);
    for (const g of ['dune-1', 'frost-1', 'classic-1']) {
      await startGame(P.page, g); await turbo(P.page, 4500);
      const d = await domState(P.page);
      const off = d.inter.filter((i) => i.off).map((i) => `${i.id}:${i.r.join(',')}`);
      const kb = await frameKB(P.page, `${dir}/${id}-${g}.png`);
      c.ok(finite(await probe(P.page)) && off.length === 0 && kb > 10, `${id} ${w}x${h} ${g}: match runs, every control is on screen`, { off, frameKB: kb });
      await quit(P.page);
    }
    c.ok(P.log.pageerrors.length === 0 && P.log.console.length === 0, `${id} ${w}x${h}: 0 errors`, errs(P.log).slice(0, 3));
    await P.ctx.close();
  });
}

// ------------------------------------------------------------------ E6 DPR 3
await run('E6', 'DPR 3', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3, serviceWorkers: 'block' });
  const page = await ctx.newPage(); const pe = []; page.on('pageerror', (e) => pe.push(String(e)));
  await page.goto(BASE + '?debug=1', { waitUntil: 'load' }); await page.waitForTimeout(800);
  await startGame(page, 'classic-1'); await page.waitForTimeout(2500);
  const d = await page.evaluate(() => window.__ENGINE_DEBUG());
  c.ok(d.canvas[0] <= 390 * 1.75 + 1 && d.sceneTarget[0] <= 390 * 1.75 + 1 && pe.length === 0, 'E6 on a DPR-3 phone the 3D resolution is capped (never 3x)', { tier: d.tier, pixelRatio: d.pixelRatio, canvas: d.canvas, sceneTarget: d.sceneTarget, shadowMaps: d.shadowMaps, errs: pe.slice(0, 2) });
  await ctx.close();
});

// ---------------------------------------------------------- E7 reduced motion
await run('E7', 'reduced motion', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const page = await ctx.newPage(); const pe = []; page.on('pageerror', (e) => pe.push(String(e)));
  await page.goto(BASE + '?debug=1', { waitUntil: 'load' }); await page.waitForTimeout(800);
  await startGame(page, 'classic-1'); await page.waitForTimeout(4000);
  const r = await page.evaluate(() => { const cam = window.__ba.engine.camera; cam.shake(1); return { shakeScale: cam.shakeScale ?? cam['shakeScale'], media: matchMedia('(prefers-reduced-motion: reduce)').matches, live: !!window.__baProbe() }; });
  c.ok(r.live && pe.length === 0, 'E7 with "reduce motion" switched on the match runs, 0 errors', { ...r, errs: pe.slice(0, 2) });
  c.note('E7 (info) camera shake scale under reduced motion:', JSON.stringify(r));
  await ctx.close();
});

// ------------------------------------------------------------------ E8 audio
for (const [id, label, init] of [
  ['E8a', 'no AudioContext at all', () => { delete window.AudioContext; delete window.webkitAudioContext; window.AudioContext = undefined; window.webkitAudioContext = undefined; }],
  ['E8b', 'AudioContext constructor throws (too many contexts / blocked)', () => { window.AudioContext = function () { throw new DOMException('blocked', 'NotSupportedError'); }; window.webkitAudioContext = window.AudioContext; }],
  ['E8c', 'audio stays suspended and resume() rejects, clips refuse to play', () => { const R = AudioContext.prototype.resume; AudioContext.prototype.resume = function () { return Promise.reject(new DOMException('not allowed', 'NotAllowedError')); }; HTMLMediaElement.prototype.play = function () { return Promise.reject(new DOMException('not allowed', 'NotAllowedError')); }; void R; }],
]) {
  await run(id, label, async () => {
    const P = await newPage(browser, { init });
    const { page, log } = P;
    const rej = []; await page.exposeFunction('__rej', (m) => rej.push(m));
    await page.addInitScript(() => addEventListener('unhandledrejection', (e) => window.__rej(String(e.reason))));
    await gotoTitle(page);
    await page.touchscreen.tap(20, 20); // first gesture: the game unlocks audio here
    await pickGame(page, 'classic-2').catch(() => {});
    await page.click('#startBtn', { force: true }).catch(() => {});
    await page.waitForTimeout(300); await turbo(page, 6000);
    const live = finite(await probe(page));
    c.ok(live, `${id} ${label}: the match still starts and runs`, { hud: await hud(page), screens: await screens(page), errs: errs(log).slice(0, 2) });
    let over = false;
    for (let t = 0; t < 200 && !over; t += 5) { await turbo(page, 5000); over = (await screens(page)).includes('scrOver'); }
    c.ok(over, `${id} … and reaches the results screen`, { screens: await screens(page) });
    c.ok(log.pageerrors.length === 0 && rej.length === 0, `${id} … with 0 uncaught errors / unhandled rejections`, [...errs(log), ...rej.map((r) => 'rejection ' + r)].slice(0, 3));
    await P.ctx.close();
  });
}

// ---------------------------------------------- E9 hero models fail to download
await run('E9', 'model fails', async () => {
  const P = await newPage(browser, {});
  const { page, log } = P;
  let blocked = 0;
  await page.route(/\.glb(\?|$)/, (r) => { blocked++; return r.abort('failed'); });
  await gotoTitle(page, '?debug=1');
  await startGame(page, 'classic-1'); await turbo(page, 5000);
  const kb = await frameKB(page, `${dir}/E9-no-models.png`);
  const heroes = await page.evaluate(() => window.__ba.match.ctx.players.map((p) => ({ visible: p.group.visible, parts: p.group.children.length, use3d: p.use3d })));
  c.ok(blocked > 0 && finite(await probe(page)) && kb > 15, 'E9 with every hero model failing to download the match still starts and is drawn', { blocked, frameKB: kb, heroes });
  c.ok(log.pageerrors.length === 0, 'E9 … 0 uncaught errors', errs(log).slice(0, 3));
  // Network is back: the next match must get its models (a failed download must not be remembered forever).
  await page.unroute(/\.glb(\?|$)/);
  await quit(page);
  await startGame(page, 'classic-1'); await page.waitForTimeout(1500); await turbo(page, 4000); await page.waitForTimeout(1500); await turbo(page, 1000);
  const again = await page.evaluate(() => window.__ba.match.ctx.players.map((p) => !!p.use3d));
  c.ok(again.every(Boolean), 'E9 once the network is back, the next match shows the real 3D heroes again', { use3d: again });
  await P.ctx.close();
});

// ------------------------------------------------------- E10 slow first load
await run('E10', 'slow network', async () => {
  const P = await newPage(browser, { turbo: false });
  const { page, log } = P;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 300, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 }); // "slow 4G"
  const t0 = Date.now();
  await page.goto(BASE + '?debug=1', { waitUntil: 'commit' });
  const first = await page.waitForFunction(() => !!document.getElementById('loading'), null, { timeout: 30000 }).then(() => Date.now() - t0, () => -1);
  const title = await page.waitForFunction(() => window.__booted === true, null, { timeout: 90000 }).then(() => Date.now() - t0, () => -1);
  c.ok(first >= 0 && title > 0, 'E10 slow 4G (1.6 Mbit, 300 ms): loading text first, then the title', `loading text after ${first} ms, title usable after ${title} ms`);
  // Start a match at once, long before the 5 MB of hero models can have arrived.
  const t1 = Date.now();
  await pickGame(page, 'classic-1');
  await page.click('#startBtn', { force: true });
  const started = await page.waitForFunction(() => !!window.__baProbe?.(), null, { timeout: 20000 }).then(() => Date.now() - t1, () => -1);
  await page.waitForTimeout(1500);
  const heroes = await page.evaluate(() => window.__ba.match.ctx.players.map((p) => ({ use3d: !!p.use3d, visible: p.group.visible })));
  await page.screenshot({ path: `${dir}/E10-slow-start.png` });
  c.ok(started > 0 && heroes.every((h) => h.visible), 'E10 a match started before the hero models arrive does not wait for them', { startedAfterMs: started, heroes });
  const all3d = await page.waitForFunction(() => window.__ba.match.ctx?.players.every((p) => p.use3d), null, { timeout: 60000 }).then(() => Date.now() - t1, () => -1);
  c.ok(all3d > 0, 'E10 … and the 3D heroes pop in when their download finishes', `all four models in after ${all3d} ms`);
  c.ok(log.pageerrors.length === 0, 'E10 … 0 uncaught errors', errs(log).slice(0, 3));
  await P.ctx.close();
});

// ----------------------------------------------------------- E11 long tab-hide
await run('E11', 'tab hidden', async () => {
  const P = await newPage(browser, {});
  const { page, log } = P;
  await page.addInitScript(() => { window.__frames = 0; const r = requestAnimationFrame.bind(window); window.requestAnimationFrame = (cb) => r((t) => { window.__frames++; return cb(t); }); });
  await gotoTitle(page);
  await startGame(page, 'classic-2'); await turbo(page, 6000);
  const a = await probe(page);
  const clockA = (await domState(page)).clock;
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.clock.fastForward(5 * 60 * 1000); // five minutes in the background
  await page.evaluate(() => { delete document.hidden; delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); });
  const f0 = await page.evaluate(() => window.__frames);
  await turbo(page, 1000);
  const b = await probe(page);
  const clockB = (await domState(page)).clock;
  const frames = (await page.evaluate(() => window.__frames)) - f0;
  c.ok(!!a && !!b && finite(b), 'E11 after 5 minutes in a background tab the match is still there', { clockBefore: clockA, clockAfter: clockB });
  c.ok(frames >= 30 && frames <= 90, 'E11 … and resumes at normal speed (no burst of catch-up frames, no frozen loop)', `${frames} frames in the first second back`);
  const toSec = (s) => { const m = /(\d+):(\d+)/.exec(s ?? ''); return m ? +m[1] * 60 + +m[2] : NaN; };
  c.ok(toSec(clockA) - toSec(clockB) <= 3, 'E11 … the match clock did not jump (hidden time is not played)', `${clockA} -> ${clockB}`);
  c.ok(log.pageerrors.length === 0, 'E11 … 0 uncaught errors', errs(log).slice(0, 3));
  await P.ctx.close();
});

// =========================================================== stuck states
// Bookkeeping for S-tests: listeners on window/document and the music mood.
const TRACK = () => {
  const t = (window.__trk = { doc: new Map(), freqs: [] });
  const add = EventTarget.prototype.addEventListener, rem = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (type, fn, o) { if ((this === document || this === window) && fn) { const k = (this === document ? 'document:' : 'window:') + type; if (!t.doc.has(k)) t.doc.set(k, new Set()); t.doc.get(k).add(fn); } return add.call(this, type, fn, o); };
  EventTarget.prototype.removeEventListener = function (type, fn, o) { if ((this === document || this === window) && fn) t.doc.get((this === document ? 'document:' : 'window:') + type)?.delete(fn); return rem.call(this, type, fn, o); };
  // Every note the music scheduler plays: the lowest pitch tells which theme is on (menu = 110 Hz bass).
  const sv = AudioParam.prototype.setValueAtTime;
  AudioParam.prototype.setValueAtTime = function (v, at) { if (v > 40 && v < 4000) t.freqs.push(v); return sv.call(this, v, at); };
  t.count = (k) => t.doc.get(k)?.size ?? 0;
  t.bass = () => { const f = t.freqs.splice(0); return f.length ? Math.round(Math.min(...f) * 10) / 10 : null; };
};

// ------------------------------------ S1 Hot Potato: listener after ✕
await run('S1', 'hot potato listener', async () => {
  const P = await newPage(browser, { init: TRACK });
  const { page, log } = P;
  await gotoTitle(page);
  const base = await page.evaluate(() => window.__trk.count('document:pointerdown'));
  const seen = [];
  for (let i = 0; i < 3; i++) {
    await startGame(page, 'wild-3'); await turbo(page, 4000);
    await quit(page);
    seen.push(await page.evaluate(() => window.__trk.count('document:pointerdown')));
  }
  c.ok(seen.every((n) => n === base), 'S1 Watermelon Bomb: quitting with ✕ leaves no document tap-listener behind (3 matches)', `listeners: ${base} before, then ${seen.join(', ')}`);
  // A tap on the menu must not reach a dead match.
  await page.touchscreen.tap(195, 300); await turbo(page, 300);
  c.ok(log.pageerrors.length === 0, 'S1 … a tap on the menu afterwards throws nothing', errs(log).slice(0, 2));
  await P.ctx.close();
});

// ------------------- S2 Musical Chairs: quit between rounds, a timer fires later
await run('S2', 'musical chairs timer', async () => {
  const P = await newPage(browser, { init: TRACK });
  const { page, log } = P;
  await gotoTitle(page, '?debug=1');
  await page.touchscreen.tap(20, 20); await turbo(page, 1500);
  await page.evaluate(() => window.__trk.bass());
  await turbo(page, 3000);
  const menuBass = await page.evaluate(() => window.__trk.bass());
  await startGame(page, 'dune-2');
  // Play until a round has just been resolved (phase 'gap' = someone is out, next round in 1.4 s).
  let gap = false;
  for (let t = 0; t < 120000 && !gap; t += 100) { await turbo(page, 100, 100); gap = await page.evaluate(() => window.__ba.match.game?.phase === 'gap'); }
  await quit(page);
  await turbo(page, 500);
  await page.evaluate(() => window.__trk.bass());
  await turbo(page, 5000);
  const s = await page.evaluate(() => { const b = document.getElementById('banner'); return { banner: +getComputedStyle(b).opacity > 0.05 ? b.textContent : '', bass: window.__trk.bass(), chairs: window.__ba.engine.scene.children.length }; });
  c.ok(gap, 'S2 (setup) Musical Chairs reached the gap between two rounds', '');
  c.ok(s.banner === '', 'S2 Musical Chairs quit between rounds: no round banner pops up on the menu afterwards', `banner on the title: "${s.banner}"`);
  c.ok(s.bass === menuBass, 'S2 … and the menu music keeps playing (the old match does not switch the theme back)', `bass note on the title ${s.bass} Hz, menu theme is ${menuBass} Hz`);
  c.ok((await screens(page)).join() === 'scrTitle' && log.pageerrors.length === 0, 'S2 … title is the only screen, 0 errors', errs(log).slice(0, 2));
  await P.ctx.close();
});

// --------- S3 a delayed "finish" from a quit match must not end the next match
await run('S3', 'stale finish', async () => {
  const P = await newPage(browser, {});
  const { page, log } = P;
  await gotoTitle(page, '?debug=1');
  await startGame(page, 'classic-1'); await turbo(page, 4000);
  // The local hero is knocked out of the ring for good: the game schedules its finish 0.9 s later.
  const armed = await page.evaluate(() => { const g = window.__ba.match.game, you = window.__ba.match.ctx.players[0]; you.lives = 1; you.x = 400; you.z = 400; return !!g; });
  let dead = false;
  for (let t = 0; t < 8000 && !dead; t += 50) { await turbo(page, 50, 50); dead = await page.evaluate(() => window.__ba.match.ctx.players[0].dead); }
  // Quit and start another match inside that 0.9 s (a fast REMATCH / daily-challenge tap, or a slow frame).
  await page.evaluate(() => { window.__oldCtx = window.__ba.match.ctx; history.back(); });
  await page.clock.runFor(50);
  await page.evaluate(() => { const b = document.getElementById('dailyBtn'); b.click(); });
  await page.clock.runFor(50);
  await page.evaluate(() => document.getElementById('startBtn')?.click());
  // Building the next arena blocks the page for a moment; the old game's timer is still pending behind it.
  let started = false;
  for (let i = 0; i < 20 && !started; i++) { await new Promise((r) => setTimeout(r, 100)); await page.clock.runFor(20); started = await page.evaluate(() => !!window.__ba.match.ctx && window.__ba.match.ctx !== window.__oldCtx); }
  await turbo(page, 2500);
  const p = await probe(page);
  const scr = await screens(page);
  // A stale finish stops the new match and starts the winners' parade with the OLD heroes: the HUD goes away.
  const st = await page.evaluate(() => ({ running: window.__ba.match.running, hud: !document.getElementById('hudHeads').classList.contains('hidden') }));
  c.ok(armed && dead && started, 'S3 (setup) knocked out on the last life, quit with ✕, next match started right away', { armed, dead, started });
  c.ok(!!p && p.countT <= 0.01 && scr.length === 0 && st.running && st.hud, 'S3 the finish timer of a quit match does not end the NEXT match', { nextMatchLive: !!p, screens: scr, ...st });
  c.ok(log.pageerrors.length === 0, 'S3 … 0 errors', errs(log).slice(0, 2));
  await P.ctx.close();
});

// ------------------------- S4 BACK during the finishing-order parade
await run('S4', 'back in parade', async () => {
  const P = await newPage(browser, {});
  const { page, log } = P;
  await gotoTitle(page, '?debug=1');
  await startGame(page, 'pirate-2');
  let parade = false;
  for (let t = 0; t < 200000 && !parade; t += 250) { await turbo(page, 250, 250); parade = await page.evaluate(() => !window.__baProbe() && document.getElementById('scrOver').classList.contains('hidden') && document.getElementById('hudHeads').classList.contains('hidden')); }
  await page.evaluate(() => history.back()); await turbo(page, 500);
  const s1 = await screens(page);
  await turbo(page, 12000);
  const s2 = await screens(page);
  c.ok(parade && s1.join() === 'scrTitle' && s2.join() === 'scrTitle', 'S4 phone BACK during the winners\' parade returns to the title and stays there', { parade, right_after: s1, after_12s: s2 });
  c.ok(await page.evaluate(() => window.__ba.engine.update === null) && log.pageerrors.length === 0, 'S4 … the 3D loop is stopped, 0 errors', errs(log).slice(0, 2));
  await P.ctx.close();
});

await browser.close();
c.done();
