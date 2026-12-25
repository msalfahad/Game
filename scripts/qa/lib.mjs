// Bash Arena QA harness — shared helpers.
// One headless Chromium, a virtual clock ("turbo") and WebGL draw skipping so a
// whole match runs in seconds instead of minutes on a software renderer.
//
// Environment:
//   QA_BASE      game URL                (default http://localhost:3016/)
//   QA_OUT       folder for screenshots  (default <os tmp>/bash-arena-qa)
//   QA_MODULES   folder that CONTAINS node_modules/playwright-core
//   QA_CHROMIUM  Chromium executable     (default /opt/pw-browsers/chromium, else Playwright's own)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

function loadPlaywright() {
  const here = fileURLToPath(import.meta.url);
  const roots = [process.env.QA_MODULES && path.join(process.env.QA_MODULES, 'x.js'), here,
    '/tmp/claude-0/s/691903547355/scratchpad/tools/x.js'].filter(Boolean);
  for (const r of roots) {
    for (const name of ['playwright-core', 'playwright']) {
      try { return createRequire(r)(name); } catch { /* try the next place */ }
    }
  }
  throw new Error('playwright-core not found. Run `npm i --no-save playwright-core` in the repo, or set QA_MODULES to a folder that contains node_modules/playwright-core.');
}
const { chromium } = loadPlaywright();

export const BASE = (process.env.QA_BASE ?? 'http://localhost:3016/').replace(/\/?$/, '/');
export const OUT = process.env.QA_OUT ?? path.join(os.tmpdir(), 'bash-arena-qa');
fs.mkdirSync(OUT, { recursive: true });

export const GAMES = [
  'frost-1', 'frost-2', 'frost-3', 'frost-4', 'inferno-1', 'inferno-2', 'inferno-3', 'inferno-4',
  'dune-1', 'dune-2', 'dune-3', 'dune-4', 'wild-1', 'wild-2', 'wild-3', 'wild-4',
  'sky-1', 'sky-2', 'sky-3', 'sky-4', 'mech-1', 'mech-2', 'mech-3', 'mech-4',
  'pirate-1', 'pirate-2', 'pirate-3', 'pirate-4', 'classic-1', 'classic-2', 'classic-3', 'classic-4', 'classic-5',
];
const FAMS = ['frost', 'inferno', 'dune', 'wild', 'sky', 'mech', 'pirate', 'classic'];
const famIndex = (id) => FAMS.indexOf(id.slice(0, id.lastIndexOf('-')));
const gameIndex = (id) => Number(id.slice(id.lastIndexOf('-') + 1)) - 1;

export async function launch() {
  const exe = process.env.QA_CHROMIUM ?? (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  return chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
}

// Skip all GL draw work while window.__skipDraw is true (logic-only frames).
const SKIP_PATCH = () => {
  window.__skipDraw = false;
  const names = ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'clear', 'blitFramebuffer'];
  for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
    if (!C) continue;
    for (const n of names) {
      const o = C.prototype[n];
      if (!o) continue;
      C.prototype[n] = function (...a) { if (window.__skipDraw) return; return o.apply(this, a); };
    }
  }
};

// Live WebGL object counters, per context: every create*/delete* call is
// tallied so a test can ask "how many buffers / textures / framebuffers /
// programs are alive right now" (three.js never frees GPU objects by itself).
// Also counts listeners left on window/document and running intervals, and
// keeps the REAL clock reachable after the virtual clock is installed.
const PROBE_PATCH = () => {
  const realNow = performance.now.bind(performance);
  window.__realNow = realNow;
  const kinds = ['Buffer', 'Texture', 'Framebuffer', 'Renderbuffer', 'Program', 'Shader', 'VertexArray'];
  const ctxs = [];
  const entry = (gl) => {
    let e = ctxs.find((c) => c.gl === gl);
    if (!e) { e = { gl, live: Object.fromEntries(kinds.map((k) => [k, 0])), created: Object.fromEntries(kinds.map((k) => [k, 0])) }; ctxs.push(e); }
    return e;
  };
  for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
    if (!C) continue;
    for (const k of kinds) {
      const mk = C.prototype['create' + k], rm = C.prototype['delete' + k];
      if (!mk || !rm) continue;
      C.prototype['create' + k] = function (...a) { const o = mk.apply(this, a); if (o) { const e = entry(this); e.live[k]++; e.created[k]++; } return o; };
      C.prototype['delete' + k] = function (o, ...a) { if (o && !o.__qaGone) { o.__qaGone = true; entry(this).live[k]--; } return rm.call(this, o, ...a); };
    }
  }
  /** One record per WebGL context: canvas size, whether it is lost, live object counts. */
  window.__glCounts = () => ctxs.map((e) => ({
    canvas: [e.gl.canvas?.width ?? 0, e.gl.canvas?.height ?? 0], main: e.gl.canvas === window.__ba?.engine?.renderer?.domElement,
    lost: e.gl.isContextLost(), live: e.gl.isContextLost() ? Object.fromEntries(kinds.map((k) => [k, 0])) : { ...e.live }, created: { ...e.created },
  }));
  // Listeners on window / document (a game that forgets one keeps reacting to taps in the next game).
  const lis = new Map(); // "target:type" -> Set of listeners
  for (const [name, T] of [['window', window], ['document', document]]) {
    const add = T.addEventListener.bind(T), rem = T.removeEventListener.bind(T);
    T.addEventListener = (type, fn, opt) => {
      const once = opt && typeof opt === 'object' && opt.once;
      if (fn && !once) { const key = name + ':' + type; if (!lis.has(key)) lis.set(key, new Set()); lis.get(key).add(fn); }
      return add(type, fn, opt);
    };
    T.removeEventListener = (type, fn, opt) => { lis.get(name + ':' + type)?.delete(fn); return rem(type, fn, opt); };
  }
  window.__listenerCounts = () => Object.fromEntries([...lis].map(([k, v]) => [k, v.size]).filter(([, n]) => n > 0));
};

// Our own virtual clock ("fast"): the same idea as Playwright's, but a whole
// second of game time is fired inside ONE call. Playwright's clock yields to
// the real event loop after every timer (~10 ms per frame on this machine), so
// a 60 fps match could not run faster than about real time; this one runs a
// match 5-10x faster. Time flows naturally while the test is not fast-forwarding.
//   window.__advance(ms)   fire every timer / animation frame due in the next ms
//   window.__natural=false freeze the natural flow: time then moves only through __advance()
//   window.__rafPaused=true animation frames stop (a hidden tab); timers keep running
//   window.__frameMs=33    animation frames come this far apart (a slow device)
//   window.__tick(ms)      called from inside a frame: that frame used ms of CPU time
const FAST_CLOCK = () => {
  const realNow = performance.now.bind(performance);
  window.__realNow ??= realNow;
  const realSetInterval = window.setInterval.bind(window), realSetTimeout = window.setTimeout.bind(window);
  const wall0 = Date.now(), perf0 = realNow();
  const FRAME = 1000 / 60;
  let now = 0, seq = 1, busy = false;
  const timers = new Map();
  performance.now = () => perf0 + now;
  Date.now = () => wall0 + Math.floor(now);
  const add = (fn, ms, args, every, raf) => { const id = seq++; timers.set(id, { id, at: now + ms, fn, args, every, raf }); return id; };
  window.setTimeout = (fn, ms, ...args) => add(fn, Math.max(0, +ms || 0), args, 0, false);
  window.setInterval = (fn, ms, ...args) => add(fn, Math.max(1, +ms || 0), args, Math.max(1, +ms || 0), false);
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  window.requestAnimationFrame = (fn) => add(fn, window.__frameMs ?? FRAME, [], 0, true); // __frameMs: pretend the device is slow
  window.cancelAnimationFrame = (id) => { timers.delete(id); };
  const run = async (ms) => {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const t of timers.values()) {
        if (t.raf && window.__rafPaused) continue; // a hidden tab: timers still run, animation frames do not
        if (t.at <= end && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
      }
      if (!next) break;
      if (next.at > now) now = next.at;
      if (next.every) next.at += next.every; else timers.delete(next.id);
      try {
        if (typeof next.fn === 'function') { if (next.raf) next.fn(perf0 + now); else next.fn(...next.args); }
      } catch (e) { realSetTimeout(() => { throw e; }); } // surfaces as a normal uncaught page error
      await null; // let promise callbacks run between timers, as a browser does
    }
    now = end;
  };
  // Let virtual time pass inside the running callback (a frame that takes `ms` of CPU).
  window.__tick = (ms) => { now += ms; };
  window.__advance = async (ms, draw) => {
    while (busy) await new Promise((f) => realSetTimeout(f, 1));
    busy = true;
    const keep = window.__skipDraw;
    window.__skipDraw = !draw;
    try { await run(ms); } finally { busy = false; window.__skipDraw = keep; last = realNow(); }
  };
  // Natural flow: while nobody fast-forwards, virtual time follows real time,
  // one frame at a time and without GL draws (software rendering would keep
  // the page busy for seconds; shot() draws an honest frame when one is needed).
  let last = realNow();
  realSetInterval(() => {
    if (busy) return;
    const t = realNow(), d = Math.min(t - last, FRAME + 0.01);
    last = t;
    if (window.__natural === false) return; // frozen: only __advance() moves time (repeatable runs)
    busy = true;
    const keep = window.__skipDraw;
    if (!window.__naturalDraw) window.__skipDraw = true;
    run(d).finally(() => { busy = false; window.__skipDraw = keep; });
  }, 12);
};

// Deterministic Math.random (mulberry32) for tests that compare numbers between runs.
const SEED_PATCH = (seed) => {
  let a = seed >>> 0;
  window.__reseed = (n) => { a = n >>> 0; }; // restart the sequence (e.g. before each match)
  Math.random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/**
 * New isolated page. Service workers are blocked so a cached old build can
 * never mask the build under test. `log` collects everything that must stay
 * empty: uncaught errors, console errors/warnings, HTTP >= 400, failed requests.
 */
export async function newPage(browser, { w = 390, h = 780, touch = true, turbo = true, init, serviceWorkers = 'block', userAgent, coach = false, prefs = null, probes = false, dpr = 1, seed, clock = 'playwright', proxy } = {}) {
  // `proxy` = { server } sends EVERY request of this page (the browser's own favicon / manifest fetches included) to a
  // local server, so a test can open the build under another host name without anything leaving this machine.
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, deviceScaleFactor: dpr, serviceWorkers, userAgent, ...(proxy ? { proxy } : {}) });
  const page = await ctx.newPage();
  const log = { pageerrors: [], console: [], bad: [], failed: [] };
  page.on('pageerror', (e) => log.pageerrors.push(String(e.stack || e).slice(0, 600)));
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    if (/Service Worker registration blocked by Playwright/.test(m.text())) return; // our own serviceWorkers:'block'
    if (/GL Driver Message \(OpenGL, Performance/.test(m.text())) return; // software-GL speed hint (screenshots), not a game error
    log.console.push(`[${m.type()}] ${m.text().slice(0, 300)}`);
  });
  page.on('response', (r) => { if (r.status() >= 400) log.bad.push(`${r.status()} ${r.url()}`); });
  page.on('requestfailed', (r) => log.failed.push(`${r.failure()?.errorText} ${r.url()}`));
  // The first-match coach (3 tips over the real controls) holds the countdown, so
  // tests start as a returning player unless they ask for it with { coach: true }.
  // `prefs` = settings to start with, e.g. { lefty: '1', btnBig: '1', lang: 'ar', cbMarks: '1' }.
  await page.addInitScript(([seen, prefs]) => {
    try {
      if (seen) localStorage.setItem('coachDone', '1');
      for (const [k, v] of Object.entries(prefs ?? {})) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
    } catch { /* storage blocked: the game falls back to memory */ }
  }, [!coach, prefs]);
  if (probes) await page.addInitScript(PROBE_PATCH);
  // A fixed seed makes rivals, spawns and bot choices repeat from run to run (perf baselines).
  if (seed != null) await page.addInitScript(SEED_PATCH, seed);
  if (init) await page.addInitScript(init);
  if (turbo) {
    await page.addInitScript(SKIP_PATCH);
    if (clock === 'fast') { await page.addInitScript(FAST_CLOCK); FAST_PAGES.add(page); } else await page.clock.install();
  }
  return { ctx, page, log };
}

const FAST_PAGES = new WeakSet();
/** Advance virtual time by `ms` with whichever clock the page has, drawing every frame for real. */
export async function runFor(page, ms) {
  if (FAST_PAGES.has(page)) await page.evaluate((d) => window.__advance(d, true), ms); // honest frames
  else await page.clock.runFor(ms);
}
/** Advance virtual time by `ms` without drawing (fast), in chunks so network/asset callbacks can land. */
export async function turbo(page, ms, chunk = 1000) {
  if (FAST_PAGES.has(page)) {
    // One round trip per chunk; the draw switch is flipped inside the same call.
    for (let t = 0; t < ms; t += chunk) {
      await page.evaluate((d) => window.__advance(d, false), Math.min(chunk, ms - t));
    }
    return;
  }
  await page.evaluate(() => { window.__skipDraw = true; });
  for (let t = 0; t < ms; t += chunk) await page.clock.runFor(Math.min(chunk, ms - t));
  await page.evaluate(() => { window.__skipDraw = false; });
}
/** Draw one honest frame then screenshot. */
export async function shot(page, file) {
  await page.evaluate(() => { window.__skipDraw = false; });
  await runFor(page, 40);
  await page.screenshot({ path: file });
}

export async function gotoTitle(page, query = '') {
  await page.goto(BASE + query, { waitUntil: 'load' });
  await page.waitForTimeout(800);
}
/** Title -> hero select -> world -> game: ends on the versus screen of `id`. */
export async function pickGame(page, id) {
  await page.click('#scrTitle button[data-go="scrChar"]');
  await page.click('#charNext', { force: true });
  await page.evaluate((i) => document.querySelectorAll('.famCard')[i].click(), famIndex(id));
  await page.waitForTimeout(100);
  await page.evaluate((i) => document.querySelectorAll('#gameRow > *')[i].click(), gameIndex(id));
  await page.waitForTimeout(100);
}
export async function startGame(page, id) {
  await pickGame(page, id);
  await page.click('#startBtn', { force: true });
  await page.waitForTimeout(300);
}

/** Ids of the menu screens that are currently showing (exactly one is expected on a menu, none in a match). */
export const screens = (page) => page.evaluate(() => [...document.querySelectorAll('#screens .screen')].filter((s) => !s.classList.contains('hidden')).map((s) => s.id));
/** Which screen owns the pixel in the middle of the viewport (what the player can actually touch). */
export const topScreen = (page) => page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('.screen')?.id ?? null);

/** Snapshot of everything a player can see in the DOM layer. */
export async function domState(page) {
  return page.evaluate(() => {
    const vis = (el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0.02 && r.width > 0 && r.height > 0; };
    const kids = [...document.body.children].map((el) => {
      const r = el.getBoundingClientRect();
      return { tag: el.tagName, id: el.id, vis: vis(el), r: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
    });
    const inter = [];
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('#screens')) continue;
      const cs = getComputedStyle(el);
      if (!vis(el)) continue;
      let hidden = false; for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { if (!vis(p)) { hidden = true; break; } }
      if (hidden) continue;
      if (!(el.tagName === 'BUTTON' || cs.cursor === 'pointer' || el.hasAttribute('data-nostick'))) continue;
      const r = el.getBoundingClientRect();
      inter.push({ id: el.id || el.className || el.tagName, r: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], off: r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1 });
    }
    const t = (id) => { const e = document.getElementById(id); return e && vis(e) ? e.innerText.replace(/\s+/g, ' ').slice(0, 200) : null; };
    const scr = [...document.querySelectorAll('#screens .screen')].filter((s) => !s.classList.contains('hidden')).map((s) => s.id);
    return { clock: t('clock'), objective: t('objective'), heads: t('hudHeads'), banner: t('banner'), screen: scr, over: scr.includes('scrOver') ? document.getElementById('scrOver').innerText.replace(/\s+/g, ' ').slice(0, 400) : '', kids, inter };
  });
}

/**
 * Layout check of everything a thumb can press plus the HUD it must not cover:
 * returns { items, overlaps, off } for what is visible right now. Two controls
 * "overlap" when their boxes share more than 3 px in both directions and one is
 * not inside the other in the DOM.
 */
export async function controlLayout(page) {
  return page.evaluate(() => {
    const vis = (el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0.02 && r.width > 0 && r.height > 0; };
    const shown = (el) => { for (let p = el; p && p !== document.body; p = p.parentElement) if (!vis(p)) return false; return true; };
    const els = [];
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('#screens') || el.closest('#coach')) continue;
      const cs = getComputedStyle(el);
      const press = el.tagName === 'BUTTON' || cs.cursor === 'pointer' || el.hasAttribute('data-nostick');
      const hud = ['clock', 'objective'].includes(el.id) || el.parentElement?.id === 'hudHeads'; // the score tiles themselves, not their full-width row
      if (!(press || hud) || cs.pointerEvents === 'none' && !hud || !shown(el)) continue;
      els.push(el);
    }
    const name = (el) => el.id || String(el.className).split(' ')[0] || el.tagName;
    const box = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; };
    const items = els.map((el) => ({ id: name(el), r: box(el) }));
    const overlaps = [], off = [];
    els.forEach((a, i) => {
      const ra = a.getBoundingClientRect();
      if (ra.left < -1 || ra.top < -1 || ra.right > innerWidth + 1 || ra.bottom > innerHeight + 1) off.push(`${name(a)}:${box(a).join(',')}`);
      for (let j = i + 1; j < els.length; j++) {
        const b = els[j]; if (a.contains(b) || b.contains(a)) continue;
        const rb = b.getBoundingClientRect();
        const ox = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), oy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (ox > 3 && oy > 3) overlaps.push(`${name(a)} x ${name(b)} (${Math.round(ox)}x${Math.round(oy)}px)`);
      }
    });
    return { items, overlaps, off };
  });
}
/** The four control layouts a player can choose in SETTINGS (classes that the settings put on <html>). */
export const LAYOUTS = [['normal', []], ['left-handed', ['lefty']], ['large', ['btn-big']], ['left-handed + large', ['lefty', 'btn-big']]];
/** Check `controlLayout` in every layout; returns a list of problem strings (empty = fine). Restores the page's own layout. */
export async function layoutProblems(page) {
  const out = [];
  const own = await page.evaluate(() => ['lefty', 'btn-big'].filter((c) => document.documentElement.classList.contains(c)));
  const set = (cls) => page.evaluate((cls) => { for (const c of ['lefty', 'btn-big']) document.documentElement.classList.toggle(c, cls.includes(c)); }, cls);
  for (const [label, cls] of LAYOUTS) {
    await set(cls);
    const L = await controlLayout(page);
    for (const o of L.overlaps) out.push(`[${label}] OVERLAP ${o}`);
    for (const o of L.off) out.push(`[${label}] OFF-SCREEN ${o}`);
  }
  await set(own);
  return out;
}

/** Tap an element the way a phone does (a real touch at its centre, plus an optional offset). */
export async function tap(page, sel, dx = 0, dy = 0) {
  const box = await page.locator(sel).boundingBox();
  if (!box) throw new Error('no box for ' + sel);
  await page.touchscreen.tap(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy);
}

/** Tiny assertion collector: every script prints PASS/FAIL lines and exits non-zero on any FAIL. */
export function checker(name) {
  let fails = 0, n = 0;
  const t0 = Date.now();
  return {
    ok(cond, label, detail = '') {
      n++;
      if (!cond) fails++;
      console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? '  — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
      return !!cond;
    },
    note: (...a) => console.log('      ', ...a),
    done() {
      console.log(`\n${name}: ${n - fails}/${n} checks passed in ${Math.round((Date.now() - t0) / 1000)}s${fails ? `  — ${fails} FAILED` : ''}`);
      process.exitCode = fails ? 1 : 0;
      return fails;
    },
  };
}

/**
 * HUD layout check for the match that is on screen right now.
 * Looks at everything a player can see outside the menus and reports
 *   off      — a control or HUD text that sticks out of the viewport,
 *   overlaps — two controls on top of each other, or HUD text / a control from
 *              one HUD part covering another part (clock over a button, …),
 *   small    — a touch control under 40x40 CSS px (thumbs miss it on a phone),
 *   covered  — (information) a faint hint that lies under a real control,
 *   sigs     — one stable name per problem, for comparing with a baseline.
 * Transient centre-screen callouts (banner, 3-2-1, the control ribbon, the YOU
 * marker, taunt bubbles) and the stick are not compared with each other.
 */
export async function hudCheck(page, { minTap = 40 } = {}) {
  return page.evaluate((minTap) => {
    const TRANSIENT = new Set(['banner', 'countNum', 'howLine', 'youMark', 'taunt', 'stickBase', 'stickKnob', 'loading', 'fpsMeter', 'titleBanner']);
    const W = innerWidth, H = innerHeight;
    const vis = (el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0.05 && r.width > 1 && r.height > 1; };
    const boxes = [];
    for (const group of document.body.children) {
      if (group.id === 'screens' || group.tagName === 'CANVAS' || group.tagName === 'SCRIPT' || !vis(group)) continue;
      const walk = (el) => {
        if (!vis(el)) return;
        const cs = getComputedStyle(el);
        const control = el.tagName === 'BUTTON' || cs.cursor === 'pointer' || el.hasAttribute('data-nostick');
        const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== '');
        const pic = el.tagName === 'IMG' || el.tagName === 'CANVAS' || el.tagName === 'svg';
        if (control || ownText || pic) {
          const r = el.getBoundingClientRect();
          const short = (el.id || (typeof el.className === 'string' && el.className.split(' ')[0]) || el.tagName).slice(0, 24);
          let opacity = 1;
          for (let p = el; p && p !== document.body; p = p.parentElement) opacity *= +getComputedStyle(p).opacity;
          boxes.push({
            group: group.id || group.className || group.tagName, el, short,
            name: short + (el.innerText ? `"${el.innerText.replace(/\s+/g, ' ').slice(0, 14)}"` : ''),
            control, faint: !control && opacity < 0.5,
            transient: TRANSIENT.has(group.id), x: r.left, y: r.top, w: r.width, h: r.height,
          });
          if (control) return; // a control is one box: its label is part of it
        }
        for (const k of el.children) walk(k);
      };
      walk(group);
    }
    const fmt = (b) => `${b.name}[${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.w)}x${Math.round(b.h)}]`;
    const offBoxes = boxes.filter((b) => !['stickBase', 'stickKnob'].includes(b.group) && (b.x < -1 || b.y < -1 || b.x + b.w > W + 1 || b.y + b.h > H + 1));
    const overlaps = [], covered = [], sigs = new Set();
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        if (a.transient || b.transient) continue;
        if (a.group === b.group && !(a.control && b.control)) continue; // parts of one HUD widget are laid out together
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (ix <= 2 || iy <= 2) continue;
        const area = ix * iy, small = Math.min(a.w * a.h, b.w * b.h);
        if (area < 36 || area < small * 0.12) continue;
        // A faint, untouchable hint (the ⚡ corner mark) lying under a real button is untidy, not a blocker.
        if (a.faint || b.faint) { covered.push(`${fmt(a)} x ${fmt(b)}`); continue; }
        overlaps.push(`${fmt(a)} x ${fmt(b)}`);
        // Stable name for baselines: which HUD parts collide (not which label, not where).
        sigs.add(a.group === b.group ? `overlap: ${a.short} x ${b.short}` : `overlap: ${[a.group, b.group].sort().join(' x ')}`);
      }
    }
    const smallBoxes = boxes.filter((b) => b.control && !b.transient && (b.w < minTap || b.h < minTap));
    for (const b of offBoxes) sigs.add(`off-screen: ${b.group === b.short ? b.short : b.group + ' ' + b.short}`);
    for (const b of smallBoxes) sigs.add(`small: ${b.group === b.short ? b.short : b.group + ' ' + b.short}`);
    return { off: offBoxes.map(fmt), overlaps, small: smallBoxes.map(fmt), covered, sigs: [...sigs], count: boxes.length, viewport: [W, H] };
  }, minTap);
}
