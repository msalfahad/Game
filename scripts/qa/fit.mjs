// QA: MOBILE FIT — every screen on every phone / tablet, nothing scrolls, nothing is cut off.
//
// One page is taken through every menu and a few matches. On each screen the
// viewport is switched through the device list below (portrait and landscape
// alternate, so every screen is also rotated both ways) with the notch / home
// indicator emulated through the game's ?debug=1 safe-area hook. After every
// switch the page must have:
//   - no document scroll and no scrolling menu (only real lists scroll, inside their panel),
//   - no button, text or picture outside the viewport or under the notch / home indicator,
//   - no tap target under 44 x 44 px,
//   - no text clipped inside (or spilling out of) a button,
//   - no two buttons on top of each other,
// and in a match: the canvas is exactly the visible area, HUD and controls are
// inside the safe area, and the camera aims at the middle of the free space
// between the HUD and the buttons.
//
//   node scripts/qa/fit.mjs                 everything (~3 min)
//   node scripts/qa/fit.mjs menus           menus only (no match, no online)
//   FIT_SHOTS=/some/dir node scripts/qa/fit.mjs    also save a screenshot of every screen x viewport
// Needs the game server for the online screens (they are skipped with a FAIL if it is not there).
import fs from 'node:fs';
import path from 'node:path';
import { launch, newPage, turbo, shot, checker, gotoTitle, GAMES } from './lib.mjs';

const MODE = process.argv[2] ?? 'all';
const SHOTS = process.env.FIT_SHOTS;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

// safe = [top, bottom, left, right] in CSS px (what env(safe-area-inset-*) gives on the device).
export const VIEWPORTS = [
  { id: 'iphone-se', w: 375, h: 548, safe: [0, 0, 0, 0], note: 'iPhone SE, Safari' },
  { id: 'land-659', w: 659, h: 393, safe: [0, 21, 47, 47], note: 'phone on its side, notch at the side' },
  { id: 'iphone15-bars', w: 393, h: 659, safe: [0, 0, 0, 0], note: 'iPhone 15, Safari with bars' },
  { id: 'land-852', w: 852, h: 393, safe: [0, 21, 59, 59], note: 'iPhone 15 on its side, installed' },
  { id: 'iphone15-min', w: 393, h: 745, safe: [0, 34, 0, 0], note: 'iPhone 15, Safari bars collapsed' },
  { id: 'ipad-land', w: 1024, h: 698, safe: [0, 0, 0, 0], note: 'iPad landscape' },
  { id: 'promax', w: 430, h: 739, safe: [0, 0, 0, 0], note: 'iPhone 15 Pro Max, Safari' },
  { id: 'android-small', w: 360, h: 560, safe: [0, 0, 0, 0], note: 'small Android, Chrome' },
  { id: 'ipad-port', w: 768, h: 954, safe: [0, 0, 0, 0], note: 'iPad portrait' },
  { id: 'installed', w: 393, h: 852, safe: [59, 34, 0, 0], note: 'iPhone 15 home-screen app' },
  { id: 'android-tall', w: 412, h: 800, safe: [0, 0, 0, 0], note: 'tall Android, Chrome' },
];
const byId = (id) => VIEWPORTS.find((v) => v.id === id);
const FEW = ['iphone-se', 'land-852', 'installed', 'ipad-port', 'ipad-land'].map(byId);

const c = checker('fit');
const browser = await launch();
const { page, log } = await newPage(browser, { w: 393, h: 659, clock: 'fast', seed: 11, dpr: 2 });
page.on('dialog', (d) => d.accept(/name/i.test(d.message()) ? 'FitQA' : ''));

async function setViewport(v) {
  await page.setViewportSize({ width: v.w, height: v.h });
  await page.evaluate(([t, b, l, r]) => window.__setSafe?.(t, b, l, r), v.safe);
  await turbo(page, 120);
}

/** Everything that is wrong with the layout on screen right now (empty = fine). */
function problems(opts) {
  return page.evaluate(({ minTap, inMatch, allowScroll }) => {
    const out = [];
    const V = window.__VIEWPORT_DEBUG?.();
    const W = innerWidth, H = innerHeight;
    const safe = V?.safe ?? { top: 0, right: 0, bottom: 0, left: 0 };
    const box = { l: safe.left, t: safe.top, r: W - safe.right, b: H - safe.bottom };
    const name = (el) => (el.id ? '#' + el.id : el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/)[0] : el.tagName.toLowerCase()) +
      (el.id ? '' : ':' + (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 18));
    const rr = (r) => [r.left, r.top, r.right, r.bottom].map((n) => Math.round(n)).join(',');
    const visible = (el) => {
      for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity < 0.05) return false;
      }
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };
    // 1. the page itself never scrolls
    const se = document.scrollingElement;
    if (se.scrollHeight > H + 1 || se.scrollWidth > W + 1) out.push(`DOCUMENT SCROLLS ${se.scrollWidth}x${se.scrollHeight} in ${W}x${H}`);
    if (scrollX || scrollY) out.push(`document is scrolled to ${scrollX},${scrollY}`);
    if (V && (V.w !== W || V.h !== H)) out.push(`viewport.ts measured ${V.w}x${V.h}, window is ${W}x${H}`);

    const scopes = [];
    const screens = [...document.querySelectorAll('#screens .screen')].filter((s) => !s.classList.contains('hidden'));
    if (!inMatch) {
      if (screens.length !== 1) out.push(`${screens.length} menu screens showing: ${screens.map((s) => s.id).join(' ')}`);
      for (const s of screens) {
        const r = s.getBoundingClientRect();
        if (Math.abs(r.left) > 1 || Math.abs(r.top) > 1 || Math.abs(r.right - W) > 1 || Math.abs(r.bottom - H) > 1) out.push(`${name(s)} does not cover the viewport: ${rr(r)}`);
        const cs = getComputedStyle(s);
        if (s.classList.contains('fitScroll') || ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && s.scrollHeight > s.clientHeight + 1)) {
          if (!allowScroll) out.push(`${name(s)} SCROLLS: content ${s.scrollHeight}px in ${s.clientHeight}px (fit ${s.style.getPropertyValue('--fit')})`);
        }
        scopes.push(s);
      }
    } else {
      if (screens.length) out.push(`menu screen over the match: ${screens.map((s) => s.id).join(' ')}`);
      for (const el of document.body.children) {
        if (el.id === 'screens' || el.tagName === 'CANVAS' || el.tagName === 'SCRIPT' || el.id === 'safeProbe' || el.id === 'fpsMeter' || el.id === 'loading') continue;
        scopes.push(el);
      }
      const cv = window.__ba?.engine?.renderer?.domElement;
      if (cv) {
        const r = cv.getBoundingClientRect();
        if (Math.abs(r.left) > 0.5 || Math.abs(r.top) > 0.5 || Math.abs(r.width - W) > 0.5 || Math.abs(r.height - H) > 0.5) out.push(`canvas is ${rr(r)}, visible area is ${W}x${H}`);
      }
    }

    // A scrolling list: its rows may be below its edge, the panel itself may not.
    const scroller = (el) => {
      for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
        const oy = getComputedStyle(n).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && !n.classList.contains('screen')) return n;
      }
      return null;
    };
    const TRANSIENT = '#banner, #countNum, #howLine, #youMark, #taunt, #stickBase, #stickKnob, #coach, #tvPops, #onlinePops, .confetti, [aria-hidden=true], #titleBanner';
    const pressable = [];
    for (const scope of scopes) {
      if (!visible(scope)) continue;
      const all = [scope, ...scope.querySelectorAll('*')];
      for (const el of all) {
        if (el.closest(TRANSIENT) || !visible(el)) continue;
        const cs = getComputedStyle(el);
        const tag = el.tagName;
        const press = tag === 'BUTTON' || tag === 'SELECT' || tag === 'INPUT' || tag === 'A' ||
          (cs.cursor === 'pointer' && getComputedStyle(el.parentElement).cursor !== 'pointer') || (el.hasAttribute('data-nostick') && cs.pointerEvents !== 'none' && inMatch && el.id);
        const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        const hudPart = inMatch && (el.id === 'clock' || el.id === 'objective' || el.classList.contains('head'));
        if (!(press || ownText || tag === 'IMG' || tag === 'CANVAS' || hudPart)) continue;
        if (cs.pointerEvents === 'none' && press && !hudPart && tag !== 'BUTTON') continue;
        const r = el.getBoundingClientRect();
        const sc = scroller(el);
        const lim = { ...box };
        if (sc) { lim.t = -1e6; lim.b = 1e6; } // rows of a list scroll vertically
        // text inside a box that clips or ellipsizes is measured by that box
        let clipBy = null;
        for (let n = el; n && !n.classList.contains('screen') && n !== document.body; n = n.parentElement) {
          const o = getComputedStyle(n);
          if ((o.overflowX === 'hidden' || o.overflowX === 'clip') && n !== el && (o.textOverflow === 'ellipsis' || n.tagName === 'BUTTON' || n.classList.contains('famCard') || n.classList.contains('cc') || n.classList.contains('gameBtn') || n.classList.contains('podStep') || n.classList.contains('head'))) { clipBy = n; break; }
        }
        const er = clipBy ? clipBy.getBoundingClientRect() : r;
        if (er.left < lim.l - 1 || er.right > lim.r + 1 || er.top < lim.t - 1 || er.bottom > lim.b + 1) {
          const where = er.left < 0 || er.right > W + 1 || er.top < -1 || er.bottom > H + 1 ? 'OFF-SCREEN' : 'IN UNSAFE AREA';
          out.push(`${where} ${name(el)} ${rr(er)}`);
        }
        if (press) {
          pressable.push(el);
          const small = tag === 'INPUT' && el.type === 'range' ? r.height < minTap - 0.5 : r.width < minTap - 0.5 || r.height < minTap - 0.5;
          if (small && cs.pointerEvents !== 'none') out.push(`SMALL TAP TARGET ${name(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
          // text clipped inside / spilling out of the button
          if (tag !== 'INPUT' && tag !== 'SELECT' && el.textContent.trim()) {
            const range = document.createRange();
            range.selectNodeContents(el);
            for (const tr of range.getClientRects()) {
              if (tr.width < 1 || tr.height < 1) continue;
              if (tr.left < r.left - 1.5 || tr.right > r.right + 1.5 || tr.top < r.top - 2.5 || tr.bottom > r.bottom + 2.5) { out.push(`TEXT CLIPPED in ${name(el)}: text ${rr(tr)} button ${rr(r)}`); break; }
            }
          }
        }
        if (el.scrollWidth > el.clientWidth + 1 && (cs.overflowX === 'hidden' || cs.overflowX === 'clip') && cs.textOverflow !== 'ellipsis' && ownText && cs.whiteSpace === 'nowrap') out.push(`TEXT CUT in ${name(el)} (${el.scrollWidth} > ${el.clientWidth})`);
      }
    }
    // 2. buttons on top of each other
    for (let i = 0; i < pressable.length; i++) {
      for (let j = i + 1; j < pressable.length; j++) {
        const a = pressable[i], b = pressable[j];
        if (a.contains(b) || b.contains(a)) continue;
        if (scroller(a) !== scroller(b)) continue;
        if (getComputedStyle(a).pointerEvents === 'none' || getComputedStyle(b).pointerEvents === 'none') continue;
        const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        const ox = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), oy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (ox > 3 && oy > 3) out.push(`OVERLAP ${name(a)} x ${name(b)} (${Math.round(ox)}x${Math.round(oy)})`);
      }
    }
    // 3. a list that is longer than its panel must really scroll
    for (const s of screens) for (const p of s.children) {
      const o = getComputedStyle(p).overflowY;
      if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight + 1 && p.clientHeight < 100) out.push(`LIST PANEL TOO SHORT ${name(p)} ${p.clientHeight}px`);
    }
    // 4. the board fills the free space: inside it, and as big as its width or height allows
    if (inMatch && V && window.__ba?.engine) {
      const cam = window.__ba.engine.camera, d = cam.debugFit();
      if (!cam.cam.position.lengthSq()) out.push('camera has no framing');
      if (Math.abs(cam.cam.aspect - W / H) > 0.01) out.push(`camera aspect ${cam.cam.aspect.toFixed(3)} but the screen is ${(W / H).toFixed(3)}`);
      if (!d.chasing && d.box) {
        const b = d.box, f = d.free, r = (v) => Math.round(v);
        const wf = (b.x1 - b.x0) / (f.x1 - f.x0), hf = (b.y1 - b.y0) / (f.y1 - f.y0);
        if (b.x0 < f.x0 - 2 || b.x1 > f.x1 + 2) out.push(`BOARD WIDER THAN THE FREE AREA ${r(b.x0)}..${r(b.x1)} in ${r(f.x0)}..${r(f.x1)}`);
        if (b.y0 < f.y0 - 2) out.push(`BOARD UNDER THE HUD top ${r(b.y0)} < ${r(f.y0)}`);
        // (backing off 12 % for the buttons costs the near edge up to a fifth of its size)
        if (wf < 0.7 && hf < 0.7) out.push(`BOARD SMALL: ${Math.round(wf * 100)}% of the free width, ${Math.round(hf * 100)}% of the free height`);
      }
    }
    return [...new Set(out)];
  }, { minTap: 44, inMatch: false, allowScroll: false, ...opts });
}

/**
 * A fingerprint of where everything is (to prove that rotating there and back
 * changes nothing). In a match the score cards and the clock change by
 * themselves, so only their row is compared, plus every button and the
 * camera's framing of the board.
 */
const fingerprint = () => page.evaluate(() => {
  const scr = [...document.querySelectorAll('#screens .screen')].find((s) => !s.classList.contains('hidden'));
  const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((n) => Math.round(n)); };
  const shown = (e) => e.getClientRects().length;
  if (scr) return [...scr.querySelectorAll('button, select, .diff, .cc, .famCard, .gameBtn')].filter(shown).map((e) => box(e).join(',')).join(' | ');
  const out = [...document.querySelectorAll('#quit, #mute')].filter(shown).map((e) => box(e).join(','));
  for (const e of document.querySelectorAll('#hudHeads, #clock')) if (shown(e)) { const b = box(e); out.push(`${e.id} y${b[1]} h${b[3]}`); }
  out.push(`${[...document.querySelectorAll('.ctl')].filter(shown).length} controls`);
  const f = window.__ba?.engine.camera.debugFit();
  if (f?.box) out.push('board ' + [f.box.x0, f.box.y0, f.box.x1, f.box.y1].map((n) => Math.round(n)).join(','));
  return out.join(' | ');
});

let shotN = 0;
async function checkScreen(label, { vps = VIEWPORTS, inMatch = false, allowScroll = false, expect = null } = {}) {
  let first = null;
  for (const v of vps) {
    await setViewport(v);
    if (expect) {
      const on = await page.evaluate(() => [...document.querySelectorAll('#screens .screen')].filter((s) => !s.classList.contains('hidden')).map((s) => s.id));
      if (!on.includes(expect)) { c.ok(false, `${label} @ ${v.id}: the screen is still showing`, `showing: ${on.join(' ') || 'none'}`); return; }
    }
    const p = await problems({ inMatch, allowScroll });
    c.ok(p.length === 0, `${label} @ ${v.id} ${v.w}x${v.h}${v.safe.some(Boolean) ? ' safe ' + v.safe.join('/') : ''}`, p.slice(0, 6).join(' ; '));
    if (!first) first = await fingerprint();
    if (SHOTS) {
      const file = path.join(SHOTS, `${label.replace(/[^a-z0-9]+/gi, '-')}@${v.id}.png`);
      if (inMatch) await shot(page, file); else await page.screenshot({ path: file });
      shotN++;
    }
  }
  if (vps.length > 1) {
    await setViewport(vps[0]);
    const again = await fingerprint();
    c.ok(again === first, `${label}: after rotating through ${vps.length} sizes the first layout comes back exactly`, again === first ? '' : `before: ${first.slice(0, 160)} … after: ${again.slice(0, 160)}`);
  }
}

const visibleScreen = () => page.evaluate(() => [...document.querySelectorAll('#screens .screen')].filter((s) => !s.classList.contains('hidden')).map((s) => s.id).join(' '));
/** Click the first of `sels` that exists; false if none does. */
const press = (...sels) => page.evaluate((sels) => { for (const s of sels) { const e = document.querySelector(s); if (e) { e.click(); return true; } } return false; }, sels);
async function reach(want, ...sels) {
  const ok = await press(...sels);
  await turbo(page, 150);
  const on = await visibleScreen();
  return c.ok(ok && on === want, `reach ${want}`, ok ? `showing: ${on}` : `none of ${sels.join(', ')} exists`);
}

// Entrance animations move things for half a second and the idle ones (logo
// bob, YOU pulse) never stop: measure the resting layout.
const freeze = () => page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; }' });

await gotoTitle(page, '?debug=1');
await freeze();
c.ok(await page.evaluate(() => typeof window.__setSafe === 'function'), 'the ?debug=1 safe-area hook is there');
await setViewport(byId('installed'));
const env = await page.evaluate(() => { const cs = getComputedStyle(document.getElementById('safeProbe')); return [cs.paddingTop, cs.paddingBottom].join(' '); });
c.ok(env === '59px 34px', 'the emulated notch reaches the stylesheet', env);

// --- menus ---------------------------------------------------------------------
await checkScreen('title', { expect: 'scrTitle' });
// CONNECT TO TV (the explainer a phone gets). Shown by hand, so every size is checked — also the
// ones that skip it and become the TV at once — with an address as long as the real one.
await page.evaluate(() => {
  document.querySelectorAll('#screens .screen').forEach((s) => s.classList.add('hidden'));
  document.getElementById('tvHowUrl').textContent = 'msalfahad.github.io/Game/?tv=1';
  document.getElementById('scrTvHow').classList.remove('hidden');
});
await turbo(page, 100);
await checkScreen('connect to tv', { expect: 'scrTvHow' });
await page.evaluate(() => { document.getElementById('scrTvHow').classList.add('hidden'); document.getElementById('scrTitle').classList.remove('hidden'); });
await turbo(page, 100);
if (await reach('scrSettings', '[data-go="scrSettings"]', '#settingsBtn')) {
  await checkScreen('settings', { expect: 'scrSettings' });
  // The list is longer than a phone: it must scroll inside its own panel, the screen must not.
  await setViewport(byId('iphone-se'));
  const sc = await page.evaluate(() => {
    const l = document.querySelector('.setList');
    l.scrollTop = 9999;
    const moved = l.scrollTop;
    const last = l.lastElementChild.getBoundingClientRect(), box = l.getBoundingClientRect();
    l.scrollTop = 0;
    return { moved, lastVisible: last.bottom <= box.bottom + 1, screenScroll: document.getElementById('scrSettings').scrollTop };
  });
  c.ok(sc.moved > 0 && sc.lastVisible && sc.screenScroll === 0, 'settings on an iPhone SE: the list scrolls inside its panel to the last row, the screen stays put', sc);
  await press('#scrSettings [data-go="scrTitle"]');
  await turbo(page, 100);
}
if (await reach('scrChar', '[data-go="scrChar"]')) {
  await checkScreen('hero select', { expect: 'scrChar' });
  if (await reach('scrFamilies', '#charNext')) {
    await checkScreen('world select', { expect: 'scrFamilies' });
    await page.evaluate(() => document.querySelectorAll('.famCard')[7].click()); // Classic: 5 games, the longest list
    await turbo(page, 150);
    await checkScreen('game list (5 games)', { expect: 'scrGames', allowScroll: false });
    await page.evaluate(() => document.querySelector('#gameRow > *').click());
    await turbo(page, 150);
    await checkScreen('how-to card', { expect: 'scrVs' });

    // Every game's how-to card (33 different texts) on the three tightest screens.
    const tight = ['iphone-se', 'land-659', 'android-small'].map(byId);
    const bad = [];
    for (const v of tight) {
      await setViewport(v);
      for (const id of GAMES) {
        const fam = ['frost', 'inferno', 'dune', 'wild', 'sky', 'mech', 'pirate', 'classic'].indexOf(id.slice(0, id.lastIndexOf('-')));
        const gi = Number(id.slice(id.lastIndexOf('-') + 1)) - 1;
        await page.evaluate(([fam, gi]) => {
          document.querySelector('#vsBack')?.click();
          document.querySelector('#scrGames [data-go="scrFamilies"]')?.click();
          document.querySelectorAll('.famCard')[fam].click();
          document.querySelectorAll('#gameRow > *')[gi].click();
        }, [fam, gi]);
        const p = await problems({});
        if (p.length) bad.push(`${id}@${v.id}: ${p[0]}`);
      }
    }
    c.ok(bad.length === 0, `all ${GAMES.length} how-to cards fit on ${tight.map((v) => v.id).join(', ')} with START on screen`, bad.slice(0, 5).join(' ; '));
  }
}

// --- Arabic (longer words, right-to-left) on the tightest phone -------------------
{
  const A = await newPage(browser, { w: 375, h: 548, clock: 'fast', prefs: { lang: 'ar' } });
  await gotoTitle(A.page, '?debug=1');
  await A.page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; }' });
  const pg = A.page;
  const run = async (label) => {
    const p = await pg.evaluate(() => {
      const s = [...document.querySelectorAll('#screens .screen')].find((x) => !x.classList.contains('hidden'));
      const out = [];
      if (!s) return ['no screen'];
      if (s.classList.contains('fitScroll')) out.push('screen scrolls');
      for (const b of s.querySelectorAll('button')) {
        if (!b.getClientRects().length) continue;
        const r = b.getBoundingClientRect();
        if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) out.push('off-screen ' + (b.id || b.textContent.slice(0, 12)));
        if (r.height < 43.5 || r.width < 43.5) out.push('small ' + (b.id || b.textContent.slice(0, 12)));
      }
      return out;
    });
    c.ok(p.length === 0, `Arabic, iPhone SE: ${label}`, p.slice(0, 4).join(' ; '));
  };
  await turbo(pg, 200);
  await run('title');
  await pg.evaluate(() => document.querySelector('[data-go="scrChar"]')?.click());
  await turbo(pg, 150);
  await run('hero select');
  await pg.evaluate(() => { document.querySelector('#charNext')?.click(); document.querySelectorAll('.famCard')[0]?.click(); document.querySelector('#gameRow > *')?.click(); });
  await turbo(pg, 150);
  await run('how-to card');
  c.ok(A.log.pageerrors.length === 0, 'Arabic: no uncaught errors', A.log.pageerrors.slice(0, 2).join(' | '));
  await A.ctx.close();
}

if (MODE !== 'menus') {
  // --- in a match -----------------------------------------------------------------
  const playing = () => page.evaluate(() => !document.getElementById('clock').classList.contains('hidden') && !document.querySelector('#screens .screen:not(.hidden)'));
  async function startMatch(id) {
    const fam = ['frost', 'inferno', 'dune', 'wild', 'sky', 'mech', 'pirate', 'classic'].indexOf(id.slice(0, id.lastIndexOf('-')));
    const gi = Number(id.slice(id.lastIndexOf('-') + 1)) - 1;
    await setViewport(byId('iphone15-bars'));
    await page.evaluate(([fam, gi]) => {
      const scr = [...document.querySelectorAll('#screens .screen')].find((s) => !s.classList.contains('hidden'))?.id;
      if (scr !== 'scrGames' && scr !== 'scrVs') { document.querySelector('[data-go="scrChar"]')?.click(); document.querySelector('#charNext')?.click(); }
      if (scr === 'scrVs') document.querySelector('#vsBack')?.click();
      document.querySelector('#scrGames [data-go="scrFamilies"]')?.click();
      document.querySelectorAll('.famCard')[fam].click();
      document.querySelectorAll('#gameRow > *')[gi].click();
      document.querySelector('#startBtn').click();
    }, [fam, gi]);
    await turbo(page, 7000);
    return c.ok(await playing(), `${id}: the match is running`);
  }
  const quit = async () => { await page.evaluate(() => history.back()); await turbo(page, 300); };

  const MATCHES = [
    ['classic-2', 'standard arena', VIEWPORTS],
    ['frost-1', 'hockey rink', FEW],
    ['dune-3', 'top-down', FEW],
    ['wild-1', 'chase camera (boat)', FEW],
    ['frost-4', 'climb', FEW],
    ['wild-4', 'football pitch', FEW],
    ['sky-1', 'raft (two paddles)', FEW],
  ];
  for (const [id, what, vps] of MATCHES) {
    if (!(await startMatch(id))) continue;
    await checkScreen(`match ${id} (${what})`, { vps, inMatch: true });
    // The arena must be inside the picture: its middle half projects into the free area.
    for (const v of [byId('iphone15-bars'), byId('land-852')]) {
      await setViewport(v);
      const a = await page.evaluate(() => {
        const e = window.__ba.engine, V = window.__VIEWPORT_DEBUG(), cam = e.camera;
        const you = window.__ba.match?.ctx?.players?.[0];
        if (!you) return null;
        const p = you.group.getWorldPosition(cam.look.clone()).project(cam.cam);
        return { x: Math.round((p.x * 0.5 + 0.5) * innerWidth), y: Math.round((-p.y * 0.5 + 0.5) * innerHeight), ins: V.insets, w: innerWidth, h: innerHeight };
      });
      if (a) c.ok(a.x > a.ins.left && a.x < a.w - a.ins.right && a.y > a.ins.top * 0.6 && a.y < a.h - a.ins.bottom * 0.5, `${id} @ ${v.id}: your hero is in the free part of the screen`, a);
    }
    if (id === 'classic-2') {
      // Play it to the end (idle player) for the results screen.
      await setViewport(byId('iphone15-bars'));
      let over = false;
      for (let t = 0; t < 200 && !over; t += 5) { await turbo(page, 5000); over = (await visibleScreen()) === 'scrOver'; }
      if (c.ok(over, 'the match ends on the results screen')) {
        await turbo(page, 800);
        await checkScreen('results (lost, with tip)', { expect: 'scrOver' });
        await press('#overGames');
        await turbo(page, 150);
      }
    } else await quit();
  }
  c.ok(log.pageerrors.length === 0, 'matches at 11 screen sizes: no uncaught errors', log.pageerrors.slice(0, 3).join(' | '));

  // --- online: lobby, queue, party room, intermission -----------------------------
  await page.evaluate(() => { const s = [...document.querySelectorAll('#screens .screen')].find((x) => !x.classList.contains('hidden')); if (s?.id !== 'scrTitle') history.back(); });
  await turbo(page, 300);
  if ((await visibleScreen()) !== 'scrTitle') { await page.evaluate(() => document.querySelector('.screen:not(.hidden) [data-go="scrTitle"]')?.click()); await turbo(page, 200); }
  await setViewport(byId('iphone15-bars'));
  await press('#onlineBtn');
  let online = false;
  for (let i = 0; i < 40 && !online; i++) { await page.waitForTimeout(150); await turbo(page, 100); online = (await visibleScreen()) === 'scrOnlineHome'; }
  if (c.ok(online, 'online lobby opens (needs the game server)', await visibleScreen())) {
    await checkScreen('online lobby', { expect: 'scrOnlineHome' });
    await press('#btnCreateParty');
    let party = false;
    for (let i = 0; i < 30 && !party; i++) { await page.waitForTimeout(100); await turbo(page, 100); party = (await visibleScreen()) === 'scrParty'; }
    if (c.ok(party, 'party room opens', await visibleScreen())) {
      await checkScreen('party room', { expect: 'scrParty' });
      await page.evaluate(() => document.querySelector('#modeRow [data-mode="2v2"]')?.click());
      await page.waitForTimeout(300); await turbo(page, 100);
      await checkScreen('party room (2 v 2 teams)', { expect: 'scrParty', vps: FEW });
      await page.evaluate(() => document.querySelector('#modeRow [data-mode="ffa"]')?.click());
      await page.waitForTimeout(300); await turbo(page, 100);
      await press('#partyStart');
      let inter = false;
      for (let i = 0; i < 40 && !inter; i++) { await page.waitForTimeout(100); await turbo(page, 50); inter = (await visibleScreen()) === 'scrSeries'; }
      if (c.ok(inter, 'the intermission (next game + countdown) shows', await visibleScreen())) {
        await page.evaluate(() => { window.__natural = false; }); // hold the countdown while we look
        await checkScreen('intermission', { expect: 'scrSeries', vps: [byId('iphone-se'), byId('land-659'), byId('installed'), byId('ipad-land'), byId('android-small'), byId('ipad-port')] });
        await page.evaluate(() => { window.__natural = true; });
        // Series over, with four finishers: build it the way renderSeriesEnd does.
        await press('#serLeave');
        await page.waitForTimeout(300); await turbo(page, 200);
      }
    }
    // Party-over screen (filled by hand: a real one takes five matches): the podium of three with
    // their points, the fourth player in a row under it — what renderPartyEnd + mountPodium build.
    await page.evaluate(() => {
      document.querySelectorAll('#screens .screen').forEach((s) => s.classList.add('hidden'));
      const who = ['Zip', 'Rax', 'Luna', 'Ollie'];
      const pod = document.getElementById('partyPodium');
      pod.classList.remove('hidden');
      pod.innerHTML = [1, 0, 2].map((i) => `<div class="podCol pod${i + 1}${i === 1 ? ' you' : ''}">${i === 0 ? '<div class="podRays"></div>' : ''}` +
        `<div class="podHero"><img src="chars/${who[i].toLowerCase()}.webp"></div>` +
        `<div class="podStep"><b>${i + 1}</b><span>${who[i].toUpperCase()} THE GREAT</span><em class="podPts">${[38, 27, 19][i]} pts</em></div></div>`).join('');
      const list = document.getElementById('onlineResList');
      list.className = 'pBelow';
      list.innerHTML = `<div class="resRow"><b class="rk rk4">4</b><img src="chars/ollie.webp"><div class="rn">Ollie the Great</div><div class="rs">9 pts</div></div>`;
      document.getElementById('onlineOverTitle').textContent = '🥈 2ND PLACE!';
      document.getElementById('onlineOverSub').textContent = '5 games played · +120 XP';
      document.getElementById('onlineToParty')?.classList.remove('hidden');
      const st = document.getElementById('rematchStatus'); if (st) st.textContent = '1 / 2 players want a rematch';
      document.getElementById('scrOnlineOver').classList.remove('hidden');
    });
    await turbo(page, 100);
    await checkScreen('series over', { expect: 'scrOnlineOver' });
    await page.evaluate(() => { document.getElementById('scrOnlineOver').classList.add('hidden'); document.getElementById('scrTitle').classList.remove('hidden'); });
  }
  // Leaderboard with 40 rows: the list scrolls in its panel.
  await press('#boardBtn');
  await page.waitForTimeout(400); await turbo(page, 200);
  if (c.ok((await visibleScreen()) === 'scrBoard', 'leaderboard opens', await visibleScreen())) {
    await page.evaluate(() => {
      const l = document.getElementById('boardList');
      l.innerHTML = Array.from({ length: 40 }, (_, i) => `<div class="resRow"><div class="rn">${i + 1}. Player Number ${i + 1}</div><div class="rs">${90 - i} 🏆</div></div>`).join('');
    });
    await turbo(page, 100);
    await checkScreen('leaderboard (40 rows)', { expect: 'scrBoard' });
    const sc = await page.evaluate(() => { const l = document.getElementById('boardList'); l.scrollTop = 99999; const m = l.scrollTop; l.scrollTop = 0; return { moved: m, scr: document.getElementById('scrBoard').scrollTop, back: !!document.getElementById('boardBack').getClientRects().length }; });
    c.ok(sc.moved > 0 && sc.scr === 0 && sc.back, 'leaderboard: 40 rows scroll inside the panel, BACK stays on screen', sc);
  }

  // --- TV lobby opened on a phone / tablet -----------------------------------------
  {
    const T = await newPage(browser, { w: 393, h: 659, clock: 'fast' });
    await T.page.goto((process.env.QA_BASE ?? 'http://localhost:3016/').replace(/\/?$/, '/') + '?debug=1&tv=1', { waitUntil: 'load' });
    await T.page.waitForTimeout(1500);
    await T.page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; }' });
    for (const v of VIEWPORTS) {
      await T.page.setViewportSize({ width: v.w, height: v.h });
      await T.page.evaluate(([t, b, l, r]) => window.__setSafe?.(t, b, l, r), v.safe);
      await T.page.waitForTimeout(120);
      const p = await T.page.evaluate(() => {
        const s = document.getElementById('scrTv'), out = [];
        if (!s || s.classList.contains('hidden')) return ['TV lobby is not showing'];
        const V = window.__VIEWPORT_DEBUG(), W = innerWidth, H = innerHeight;
        const cs = getComputedStyle(s);
        if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && s.scrollHeight > s.clientHeight + 1) out.push(`TV lobby SCROLLS ${s.scrollHeight} in ${s.clientHeight}`);
        if (document.scrollingElement.scrollHeight > H + 1 || document.scrollingElement.scrollWidth > W + 1) out.push('document scrolls');
        for (const el of s.querySelectorAll('.tvLogo, .tvBadge, .tvQrBox, .tvJoinH, .tvStep, .tvCode, .tvCard, .tvStatus, .tvHint, .tvExit')) {
          if (!el.getClientRects().length || !el.textContent.trim() && !el.querySelector('canvas')) continue;
          const r = el.getBoundingClientRect();
          if (r.left < V.safe.left - 1 || r.right > W - V.safe.right + 1 || r.top < V.safe.top - 1 || r.bottom > H - V.safe.bottom + 1) out.push(`outside: .${el.className.split(' ')[0]} ${[r.left, r.top, r.right, r.bottom].map(Math.round)}`);
        }
        const ex = document.getElementById('tvExit').getBoundingClientRect();
        if (ex.height < 43.5 || ex.width < 43.5) out.push(`EXIT is ${Math.round(ex.width)}x${Math.round(ex.height)}`);
        return out;
      });
      c.ok(p.length === 0, `TV lobby @ ${v.id} ${v.w}x${v.h}`, p.slice(0, 5).join(' ; '));
      if (SHOTS) await T.page.screenshot({ path: path.join(SHOTS, `tv-lobby@${v.id}.png`) });
    }
    await T.ctx.close();
  }
}

// --- a fresh visit at an odd size (first paint, no resize to help) ------------------
for (const v of [byId('iphone-se'), byId('land-852'), byId('installed')]) {
  const F = await newPage(browser, { w: v.w, h: v.h, clock: 'fast' });
  await F.page.goto((process.env.QA_BASE ?? 'http://localhost:3016/').replace(/\/?$/, '/') + `?debug=1&safe=${v.safe.join(',')}`, { waitUntil: 'load' });
  await F.page.waitForTimeout(700);
  const r = await F.page.evaluate(() => {
    const s = document.getElementById('scrTitle'), V = window.__VIEWPORT_DEBUG();
    const btns = [...s.querySelectorAll('button')].filter((b) => b.getClientRects().length).map((b) => b.getBoundingClientRect());
    return {
      fit: s.style.getPropertyValue('--fit'), scroll: s.classList.contains('fitScroll'), safe: V.safe,
      out: btns.filter((r) => r.top < V.safe.top - 1 || r.bottom > innerHeight - V.safe.bottom + 1 || r.left < V.safe.left - 1 || r.right > innerWidth - V.safe.right + 1).length,
      small: btns.filter((r) => r.height < 43.5).length, n: btns.length,
    };
  });
  c.ok(!r.scroll && r.out === 0 && r.small === 0 && r.n >= 4, `fresh visit @ ${v.id}: the title fits at first paint (?safe= in the address)`, r);
  await F.ctx.close();
}

// --- iPhone Safari: the one-time "Add to Home Screen" note --------------------------
{
  const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  const base = (process.env.QA_BASE ?? 'http://localhost:3016/').replace(/\/?$/, '/');
  const F = await newPage(browser, { w: 393, h: 659, clock: 'fast', userAgent: IOS });
  const look = () => F.page.evaluate(() => {
    const s = document.getElementById('scrTitle'), tip = document.getElementById('iosTip'), x = document.getElementById('iosTipX');
    const r = tip?.getBoundingClientRect(), xr = x?.getBoundingClientRect();
    const btns = [...s.querySelectorAll('button')].filter((b) => b.getClientRects().length).map((b) => b.getBoundingClientRect());
    return {
      tip: !!tip, text: tip?.textContent.trim().slice(0, 40), inside: !!r && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
      x: xr ? [Math.round(xr.width), Math.round(xr.height)] : null, install: !!document.getElementById('installBtn'),
      scroll: s.classList.contains('fitScroll'), small: btns.filter((b) => b.height < 43.5).length,
      over: btns.some((b) => r && b !== xr && !(b.right <= r.left || b.left >= r.right || b.bottom <= r.top || b.top >= r.bottom) && !(xr && b.left === xr.left && b.top === xr.top)),
    };
  });
  for (const [w, h] of [[393, 659], [659, 393], [375, 548]]) {
    await F.page.setViewportSize({ width: w, height: h });
    await F.page.goto(base + '?debug=1', { waitUntil: 'load' });
    await F.page.waitForTimeout(600);
    const r = await look();
    c.ok(r.tip && r.inside && r.x && r.x[0] >= 44 && r.x[1] >= 44 && !r.scroll && !r.small && !r.over && !r.install, `iPhone Safari ${w}x${h}: the Add-to-Home-Screen note shows, fits and covers nothing (no INSTALL button)`, r);
    if (SHOTS) { await F.page.screenshot({ path: path.join(SHOTS, `ios-tip@${w}x${h}.png`) }); shotN++; }
  }
  await F.page.evaluate(() => document.getElementById('iosTipX').click());
  const gone = await look();
  await F.page.goto(base + '?debug=1', { waitUntil: 'load' });
  await F.page.waitForTimeout(500);
  const after = await look();
  c.ok(!gone.tip && !after.tip, 'the note goes away when closed and does not come back', { gone: gone.tip, after: after.tip });
  c.ok(F.log.pageerrors.length === 0, 'iPhone Safari visit: no uncaught errors', F.log.pageerrors.slice(0, 2).join(' | '));
  await F.ctx.close();
}

c.ok(log.pageerrors.length === 0 && log.console.length === 0, 'no errors or warnings in the console during the whole tour', [...log.pageerrors, ...log.console].slice(0, 3).join(' | '));
if (SHOTS) console.log(`       ${shotN} screenshots in ${SHOTS}`);
await browser.close();
c.done();
