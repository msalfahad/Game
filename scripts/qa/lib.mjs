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

/**
 * New isolated page. Service workers are blocked so a cached old build can
 * never mask the build under test. `log` collects everything that must stay
 * empty: uncaught errors, console errors/warnings, HTTP >= 400, failed requests.
 */
export async function newPage(browser, { w = 390, h = 780, touch = true, turbo = true, init, serviceWorkers = 'block', userAgent } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1, serviceWorkers, userAgent });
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
  if (init) await page.addInitScript(init);
  if (turbo) {
    await page.addInitScript(SKIP_PATCH);
    await page.clock.install();
  }
  return { ctx, page, log };
}

/** Advance virtual time by `ms` without drawing (fast), in chunks so network/asset callbacks can land. */
export async function turbo(page, ms, chunk = 1000) {
  await page.evaluate(() => { window.__skipDraw = true; });
  for (let t = 0; t < ms; t += chunk) await page.clock.runFor(Math.min(chunk, ms - t));
  await page.evaluate(() => { window.__skipDraw = false; });
}
/** Draw one honest frame then screenshot. */
export async function shot(page, file) {
  await page.evaluate(() => { window.__skipDraw = false; });
  await page.clock.runFor(40);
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
