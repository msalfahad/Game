// Monkey tester: plays every game offline with random input on the virtual
// clock and checks that nothing crashes, freezes, drifts to NaN or is left
// behind. Each session is seeded (page Math.random + the action stream), so a
// failing line can be re-run:  node scripts/qa/monkey.mjs frost-1 --seed=7 --seeds=1
//
//   node scripts/qa/monkey.mjs [all | id,id,…] [--seeds=2] [--seed=1] [--episodes=3] [--cap=420] [--verbose]
//
// One session = one page, several "episodes" (matches) of the same game:
//   play to the results screen / quit with ✕ in the countdown / quit mid-match,
//   then REMATCH or walk the menus again. During play the monkey holds random
//   direction keys, drags a touch stick, spams ability + jump, taps every
//   on-screen game button, resizes / rotates the window, hides and shows the
//   tab, blurs the window and pauses.
//
// FAIL when: an uncaught error / unhandled rejection / console error, a
// non-finite or runaway hero position or score, a match with no results screen
// after `cap` game seconds, a render loop that stops producing frames, HUD or
// game buttons left on screen after the match, timers / listeners / sounds that
// outlive the match, or a menu that is not the only visible screen.
// Output: PASS/FAIL per session, <QA_OUT>/monkey/results.json.
import fs from 'node:fs';
import { launch, newPage, shot, gotoTitle, pickGame, domState, screens, checker, GAMES, OUT } from './lib.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const a = argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : d; };
const ids = argv[0] && !argv[0].startsWith('--') && argv[0] !== 'all' ? argv[0].split(',') : GAMES;
const SEEDS = Number(opt('seeds', 2)), SEED0 = Number(opt('seed', 1)), EPISODES = Number(opt('episodes', 3)), CAP = Number(opt('cap', 420));
const VERBOSE = argv.includes('--verbose');
// Farthest a hero may legitimately be from the origin: the Roller Rush track runs to z = -420.
const WORLD = 2000;
const dir = `${OUT}/monkey`; fs.mkdirSync(dir, { recursive: true });

const rng = (seed) => { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

// Runs in the page before the game: seeded Math.random + bookkeeping of
// frames, timers, global listeners and sounds.
const INSTR = (seed) => {
  let s = seed >>> 0;
  Math.random = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const mk = (window.__mk = { frames: 0, errs: [], intervals: new Map(), timeouts: new Map(), fired: 0, listeners: new Map(), osc: new Set(), oscStarted: 0, audios: [] });
  const where = () => (new Error().stack || '').split('\n').slice(3, 6).map((l) => l.trim().replace(/https?:\/\/[^/]+\//, '')).join(' < ');
  addEventListener('unhandledrejection', (e) => mk.errs.push('unhandledrejection: ' + String(e.reason && (e.reason.stack || e.reason)).slice(0, 300)));
  addEventListener('error', (e) => { if (e.target === window) mk.errs.push('error: ' + String(e.message).slice(0, 300)); });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf((t) => { mk.frames++; return cb(t); });
  const si = window.setInterval.bind(window), ci = window.clearInterval.bind(window);
  window.setInterval = (fn, ms, ...a) => { const id = si((...b) => { mk.fired++; return fn(...b); }, ms, ...a); mk.intervals.set(id, `${ms}ms ${where()}`); return id; };
  window.clearInterval = (id) => { mk.intervals.delete(id); return ci(id); };
  const st = window.setTimeout.bind(window), ct = window.clearTimeout.bind(window);
  window.setTimeout = (fn, ms, ...a) => { const w = where(); const id = st((...b) => { mk.timeouts.delete(id); mk.fired++; return typeof fn === 'function' ? fn(...b) : undefined; }, ms, ...a); mk.timeouts.set(id, `${Math.round(ms || 0)}ms ${w}`); return id; };
  window.clearTimeout = (id) => { mk.timeouts.delete(id); return ct(id); };
  // Listeners on window / document / body: the ones a finished match must not leave behind.
  const add = EventTarget.prototype.addEventListener, rem = EventTarget.prototype.removeEventListener;
  const key = (t, type, o) => `${t === window ? 'window' : t === document ? 'document' : 'body'}:${type}${(typeof o === 'boolean' ? o : o && o.capture) ? ':capture' : ''}`;
  const global = (t) => t === window || t === document || t === document.body;
  EventTarget.prototype.addEventListener = function (type, fn, o) {
    if (global(this) && fn) { const k = key(this, type, o); let set = mk.listeners.get(k); if (!set) mk.listeners.set(k, (set = new Map())); if (!set.has(fn)) set.set(fn, where()); }
    return add.call(this, type, fn, o);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, o) {
    if (global(this) && fn) mk.listeners.get(key(this, type, o))?.delete(fn);
    return rem.call(this, type, fn, o);
  };
  // Sounds: an oscillator / looping buffer that is started and never told to stop plays forever.
  for (const C of [window.OscillatorNode, window.AudioBufferSourceNode]) {
    if (!C) continue;
    const start = C.prototype.start, stop = C.prototype.stop;
    C.prototype.start = function (...a) { mk.oscStarted++; if (!('loop' in this) || this.loop) mk.osc.add(this); return start.apply(this, a); };
    C.prototype.stop = function (...a) { mk.osc.delete(this); return stop.apply(this, a); };
  }
  const A = window.Audio;
  if (A) window.Audio = function (...a) { const el = new A(...a); mk.audios.push(el); return el; };
  mk.snap = () => ({
    frames: mk.frames, fired: mk.fired,
    intervals: [...mk.intervals.values()], timeouts: [...mk.timeouts.values()],
    listeners: Object.fromEntries([...mk.listeners].map(([k, v]) => [k, v.size])),
    listenerSrc: Object.fromEntries([...mk.listeners].map(([k, v]) => [k, [...v.values()]])),
    endless: mk.osc.size, playing: mk.audios.filter((x) => !x.paused && !x.ended).length,
  });
};

const PEEK = () => {
  const on = (id) => { const e = document.getElementById(id); return !!e && !e.classList.contains('hidden'); };
  return {
    over: on('scrOver'), title: on('scrTitle'), hud: on('hudHeads') || on('clock') || on('objective'),
    frames: window.__mk.frames, errs: window.__mk.errs.length, probe: window.__baProbe ? window.__baProbe() : null,
  };
};
/** Game buttons a thumb can reach right now (everything clickable outside the menus, except ✕). */
const BUTTONS = () => {
  const out = [];
  for (const el of document.querySelectorAll('body > div[id$="UI"] button, body > div[id$="UI"] [data-nostick], #abilityHint, #mute')) {
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    if (r.width < 4 || r.height < 4 || cs.display === 'none' || cs.visibility === 'hidden') continue;
    out.push({ id: el.id || el.textContent.trim().slice(0, 12), x: r.left + r.width / 2, y: r.top + r.height / 2 });
  }
  return out;
};
const SIZES = [[390, 780], [780, 390], [640, 360], [360, 640], [1280, 720], [320, 480], [1600, 360], [300, 1300], [120, 90], [844, 390]];
const KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'];

async function session(browser, id, seed) {
  const R = rng(seed * 7919 + GAMES.indexOf(id) * 104729 + 13);
  const ri = (a, b) => a + Math.floor(R() * (b - a + 1));
  const rec = { id, seed, episodes: [], problems: [], maxAbs: 0, minY: 0, maxY: 0, steps: 0 };
  const bad = (msg) => { if (!rec.problems.includes(msg)) rec.problems.push(msg); };
  const P = await newPage(browser, {});
  const { page, log } = P;
  rec.log = log;
  await page.addInitScript(`(${INSTR})(${seed})`);
  const cdp = await page.context().newCDPSession(page);
  let size = [390, 780];
  const held = new Set();
  let touching = false;
  const releaseAll = async () => {
    for (const k of held) await page.keyboard.up(k).catch(() => {});
    held.clear();
    if (touching) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }).catch(() => {}); touching = false; }
  };
  const peek = () => page.evaluate(PEEK);
  // Logic-only frames for the whole session (draws stay skipped; shot() draws one honest frame when needed).
  const adv = async (ms) => { await page.clock.runFor(ms); };
  const trail = [];
  const act = (a) => { trail.push(a); if (trail.length > 14) trail.shift(); };

  // Checks that only make sense while a match is live.
  const checkProbe = (s, tag) => {
    if (!s.probe) return;
    for (const [i, p] of s.probe.players.entries()) {
      for (const k of ['x', 'z', 'y', 'cd', 'score', 'lives', 'hp']) {
        const v = p[k];
        if (v === undefined || v === null) continue;
        if (typeof v !== 'number' || !Number.isFinite(v)) bad(`${tag}: player ${i} ${k} = ${v} (not a finite number)`);
      }
      if (Number.isFinite(p.x) && Number.isFinite(p.z)) rec.maxAbs = Math.max(rec.maxAbs, Math.abs(p.x), Math.abs(p.z));
      if (Number.isFinite(p.y)) { rec.minY = Math.min(rec.minY, p.y); rec.maxY = Math.max(rec.maxY, p.y); }
      if (Math.abs(p.x) > WORLD || Math.abs(p.z) > WORLD || Math.abs(p.y) > WORLD) bad(`${tag}: player ${i} left the world (x=${p.x?.toFixed?.(1)}, y=${p.y?.toFixed?.(1)}, z=${p.z?.toFixed?.(1)})`);
    }
  };
  const cleanMenu = async (tag, want) => {
    await releaseAll();
    await adv(600);
    let d = await domState(page);
    const strays = (d) => d.kids.filter((k) => k.vis && !rec.baseKids.includes(k.tag + '#' + k.id));
    // CSS fade-outs run in real time, not on the virtual clock: give them a real half second.
    if (strays(d).length) { await new Promise((r) => setTimeout(r, 500)); d = await domState(page); }
    if (d.screen.join() !== want) bad(`${tag}: expected only ${want}, visible screens = [${d.screen.join()}]`);
    const left = d.kids.filter((k) => k.vis && !rec.baseKids.includes(k.tag + '#' + k.id)).map((k) => k.tag + '#' + k.id);
    if (left.length) bad(`${tag}: left on screen: ${left.join(', ')}`);
    if (d.clock || d.heads || d.objective) bad(`${tag}: HUD still visible (clock=${d.clock} heads=${!!d.heads} objective=${d.objective})`);
    const extra = await page.evaluate(() => ({ counting: document.body.classList.contains('counting'), stick: getComputedStyle(document.getElementById('stickBase')).opacity, hint: getComputedStyle(document.getElementById('abilityHint')).display }));
    if (extra.counting) bad(`${tag}: body still has the "counting" class (buttons would stay blocked)`);
    if (extra.hint !== 'none') bad(`${tag}: ⚡ ability hint still shown`);
  };

  try {
    await gotoTitle(page);
    await page.evaluate(() => { window.__skipDraw = true; });
    if (!(await page.evaluate(() => !!window.__mk))) throw new Error('instrumentation did not install');
    const base0 = await domState(page);
    rec.baseKids = base0.kids.map((k) => k.tag + '#' + k.id);
    // Unlock audio + start menu music first (that is the steady state the title returns to).
    // Also open the hero select once: it builds its 3D tiles lazily and keeps them for the session.
    await page.touchscreen.tap(8, 8);
    await page.click('#scrTitle button[data-go="scrChar"]');
    await adv(1500);
    await page.click('#scrChar button[data-go="scrTitle"]');
    await adv(3000);
    const before = await page.evaluate(() => window.__mk.snap());
    await adv(3000);
    const before2 = await page.evaluate(() => window.__mk.snap());
    rec.baseline = { framesPer3s: before2.frames - before.frames, firedPer3s: before2.fired - before.fired, intervals: before2.intervals.length, listeners: before2.listeners };

    let at = 'title';
    const onChrome = (x, y) => page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('#quit, #mute'), [x, y]);
    // Every session plays one match to the end, quits one in the countdown and one mid-match (random order).
    const modes = ['end', 'quitCountdown', 'quitMid'];
    for (let i = modes.length - 1; i > 0; i--) { const j = ri(0, i); [modes[i], modes[j]] = [modes[j], modes[i]]; }
    for (let ep = 0; ep < EPISODES; ep++) {
      const mode = modes[ep] ?? ['end', 'quitCountdown', 'quitMid', 'quitMid'][ri(0, 3)];
      const tag = `ep${ep + 1}(${mode})`;
      // --- get into the match
      if (at === 'over' && R() < 0.6) {
        await page.click('#rematchBtn', { force: true });
      } else {
        if (at === 'over') { await page.goBack().catch(() => {}); await adv(400); }
        const scr = await screens(page);
        if (scr.join() !== 'scrTitle') { bad(`${tag}: could not get back to the title, screens = [${scr.join()}]`); break; }
        await pickGame(page, id);
        await page.click('#startBtn', { force: true });
      }
      at = 'match';
      await page.waitForTimeout(250);
      let s = await peek();
      if (!s.hud) { await adv(500); s = await peek(); }
      if (!s.hud) { bad(`${tag}: the match did not start (no HUD)`); break; }
      const quitAt = mode === 'quitCountdown' ? R() * 2.6 : mode === 'quitMid' ? 3 + R() * 45 : Infinity;
      let gt = 0, lastFrames = s.frames, stalled = 0, ended = 'cap';
      // --- play
      while (gt < CAP) {
        rec.steps++;
        const a = R();
        if (a < 0.34) { // change held direction keys
          act('keys');
          for (const k of [...held]) if (R() < 0.6) { await page.keyboard.up(k); held.delete(k); }
          const n = ri(0, 2);
          for (let i = 0; i < n; i++) { const k = KEYS[ri(0, KEYS.length - 1)]; if (!held.has(k)) { await page.keyboard.down(k); held.add(k); } }
        } else if (a < 0.48) { // touch stick: press, drag, sometimes let go
          act('stick');
          const x = ri(20, Math.max(21, size[0] >> 1) - 10), y = ri(size[1] >> 1, size[1] - 20);
          // On a tiny window the ✕ / mute buttons cover the stick area: a thumb landing there is a quit, not a bug.
          if (!touching && await onChrome(x, y)) continue;
          if (!touching) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] }); touching = true; }
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + ri(-90, 90), y: y + ri(-90, 90), id: 1 }] });
          if (R() < 0.35) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); touching = false; }
        } else if (a < 0.62) { act('space'); await page.keyboard.press('Space'); }
        else if (a < 0.70) { act('shift'); await page.keyboard.press('ShiftLeft'); }
        else if (a < 0.88) { // tap an on-screen button (or the bare ⚡ corner)
          if (touching) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); touching = false; }
          const btns = await page.evaluate(BUTTONS);
          if (btns.length && R() < 0.85) { const b = btns[ri(0, btns.length - 1)]; act('tap ' + b.id); for (let i = ri(1, 4); i > 0; i--) await page.touchscreen.tap(b.x, b.y); }
          else { const cx = Math.max(1, size[0] - ri(10, 90)), cy = Math.max(1, size[1] - ri(10, 160)); if (!(await onChrome(cx, cy))) { act('tap corner'); await page.touchscreen.tap(cx, cy); } }
        } else if (a < 0.91) { // resize / rotate
          size = SIZES[ri(0, SIZES.length - 1)];
          act('resize ' + size.join('x'));
          await page.setViewportSize({ width: size[0], height: size[1] });
        } else if (a < 0.935) { // tab hidden for a while, then back
          act('hide tab');
          await releaseAll();
          await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('blur')); });
          await page.clock.fastForward(ri(2, 40) * 1000);
          await page.evaluate(() => { delete document.hidden; delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
          lastFrames = (await peek()).frames;
        } else if (a < 0.95) { act('blur'); await page.evaluate(() => window.dispatchEvent(new Event('blur'))); held.clear(); touching = false; } // alt-tab: the game drops held input
        else if (a < 0.97) { act('pause'); const p = ri(800, 2500); await adv(p); gt += p / 1000; } // hands off
        // else: nothing this step
        const ms = ri(60, 700);
        await adv(ms); gt += ms / 1000;
        s = await peek();
        checkProbe(s, tag);
        // Finishing-order parade: the match is over, the HUD is gone and the results are on their way.
        if (!s.hud && !s.over && !s.title) {
          await releaseAll();
          let w = 0;
          for (; w < 40 && !s.over; w++) { await adv(500); s = await peek(); }
          if (!s.over) bad(`${tag}: the HUD went away at t=${gt.toFixed(1)}s but no results screen followed within 20s`);
          gt += w / 2;
          ended = s.over ? 'results' : 'limbo';
          break;
        }
        if (s.frames === lastFrames && ms >= 60) { if (++stalled >= 3) { bad(`${tag}: render loop frozen — no frame for ${stalled} steps at t=${gt.toFixed(1)}s`); break; } } else stalled = 0;
        lastFrames = s.frames;
        if (s.over) { ended = 'results'; break; }
        if (s.title) { ended = 'title?'; bad(`${tag}: the title appeared by itself at t=${gt.toFixed(1)}s — last actions: ${trail.join(', ')}`); break; }
        if (gt >= quitAt) { ended = 'quit'; break; }
      }
      rec.episodes.push(`${mode}:${ended}@${gt.toFixed(0)}s`);
      if (VERBOSE) console.log(`      ${id} seed ${seed} ${tag} -> ${ended} at ${gt.toFixed(1)}s`);
      // --- leave the match
      if (ended === 'cap') {
        bad(`${tag}: no results screen after ${CAP}s of play`);
        await shot(page, `${dir}/${id}-s${seed}-stuck.png`).catch(() => {});
        await releaseAll();
        await page.touchscreen.tap(...(await page.evaluate(() => { const r = document.getElementById('quit').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })));
        await cleanMenu(tag + ' ✕ after cap', 'scrTitle'); at = 'title';
      } else if (ended === 'quit') {
        await releaseAll();
        const q = await page.evaluate(() => { const r = document.getElementById('quit').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.width]; });
        if (!q[2]) bad(`${tag}: no ✕ button to quit with`);
        await page.touchscreen.tap(q[0], q[1]);
        await cleanMenu(tag + ' after ✕', 'scrTitle'); at = 'title';
        // A quit match must stay quit: nothing may bring a results screen or a HUD back.
        await adv(4000);
        const later = await peek();
        if (later.over || later.hud || !later.title) bad(`${tag}: 4s after ✕ the menu changed by itself (results=${later.over} hud=${later.hud} title=${later.title})`);
      } else if (ended === 'results') {
        await cleanMenu(tag + ' at results', 'scrOver'); at = 'over';
        const t = await page.evaluate(() => document.getElementById('scrOver').innerText.replace(/\s+/g, ' ').slice(0, 200));
        if (/NaN|Infinity|undefined|null/.test(t)) bad(`${tag}: results screen shows a broken value: ${t}`);
      } else { at = 'title'; await page.screenshot({ path: `${dir}/${id}-s${seed}-${ended.replace('?', '')}.png` }).catch(() => {}); break; }
      if (size[0] !== 390 || size[1] !== 780) { size = [390, 780]; await page.setViewportSize({ width: 390, height: 780 }); await adv(200); }
    }

    // --- back on the title: nothing from the matches may still be running
    if (at === 'over') { await page.goBack().catch(() => {}); await adv(500); }
    await releaseAll();
    await adv(9000); // > the engine's idle GPU release, the longest in-game setTimeout and every banner
    const a1 = await page.evaluate(() => window.__mk.snap());
    await adv(3000);
    const a2 = await page.evaluate(() => window.__mk.snap());
    const scr = await screens(page);
    if (scr.join() !== 'scrTitle') bad(`end: expected the title, screens = [${scr.join()}]`);
    const frames = a2.frames - a1.frames, fired = a2.fired - a1.fired;
    if (frames > rec.baseline.framesPer3s + 5) bad(`end: a render/animation loop is still running on the title (${frames} frames in 3s, was ${rec.baseline.framesPer3s} before the first match)`);
    if (a2.intervals.length > rec.baseline.intervals) bad(`end: ${a2.intervals.length - rec.baseline.intervals} setInterval timer(s) outlived the match: ${a2.intervals.slice(rec.baseline.intervals).join(' | ').slice(0, 300)}`);
    if (fired > rec.baseline.firedPer3s * 1.5 + 10) bad(`end: timers fire more often than before the first match (${fired} vs ${rec.baseline.firedPer3s} callbacks in 3s)`);
    for (const [k, n] of Object.entries(a2.listeners)) {
      const was = rec.baseline.listeners[k] ?? 0;
      if (n > was) bad(`end: ${n - was} extra ${k} listener(s) left behind: ${(a2.listenerSrc[k] ?? []).slice(was).join(' | ').slice(0, 260)}`);
    }
    if (a2.endless > 0) bad(`end: ${a2.endless} sound source(s) started without a stop time (plays forever)`);
    if (a2.playing > 0) {
      // <audio> clips play in REAL time, not on the virtual clock: give the longest clip (about 4 s) real seconds to end.
      await new Promise((r) => setTimeout(r, 6000));
      const a3 = await page.evaluate(() => window.__mk.snap());
      if (a3.playing > 0) bad(`end: ${a3.playing} voice clip(s) still playing 6 real seconds after the last match`);
    }
    const errs = await page.evaluate(() => window.__mk.errs);
    for (const e of new Set(errs)) bad('PAGE ' + e.split('\n')[0]);
  } catch (e) {
    bad('HARNESS ' + String(e.stack || e).split('\n').slice(0, 2).join(' ').slice(0, 300));
    await page.screenshot({ path: `${dir}/${id}-s${seed}-crash.png` }).catch(() => {});
  }
  for (const e of new Set(log.pageerrors)) bad('PAGE ERROR ' + e.split('\n').slice(0, 3).join(' '));
  for (const e of new Set(log.console)) bad('CONSOLE ' + e);
  for (const e of new Set(log.bad)) bad('HTTP ' + e);
  for (const e of new Set(log.failed)) bad('REQUEST FAILED ' + e);
  await P.ctx.close().catch(() => {});
  return rec;
}

const c = checker('monkey');
const browser = await launch();
const results = [];
for (const id of ids) {
  for (let k = 0; k < SEEDS; k++) {
    const seed = SEED0 + k;
    const t0 = Date.now();
    const rec = await session(browser, id, seed);
    rec.realSec = Math.round((Date.now() - t0) / 1000);
    results.push(rec);
    c.ok(rec.problems.length === 0, `${id.padEnd(10)} seed ${String(seed).padStart(3)}  ${rec.episodes.join(', ').padEnd(44)} steps=${String(rec.steps).padStart(4)} real=${rec.realSec}s`, rec.problems.length ? `${rec.problems.length} problem(s)` : '');
    for (const p of rec.problems) console.log('        ' + p);
    fs.writeFileSync(`${dir}/results.json`, JSON.stringify(results.map(({ log, baseKids, ...r }) => r), null, 1));
  }
}
await browser.close();
const far = results.filter((r) => r.maxAbs > 0).sort((a, b) => b.maxAbs - a.maxAbs).slice(0, 5).map((r) => `${r.id} |x,z|<=${r.maxAbs.toFixed(0)} y ${r.minY.toFixed(0)}..${r.maxY.toFixed(0)}`);
console.log(`\n(info) widest hero positions seen: ${far.join('; ') || 'n/a'}`);
c.done();
