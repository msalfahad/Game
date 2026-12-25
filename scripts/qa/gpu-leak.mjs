// GPU-leak and leftover check: N consecutive matches of mixed games in ONE
// page (the way a player actually plays), quitting to the menu in between.
//
// three.js never frees a buffer, texture, framebuffer or shader program by
// itself, so every match that forgets to clean up makes the next one heavier
// until a phone browser kills the tab. This script counts the LIVE WebGL
// objects (every create*/delete* call is tallied, see PROBE_PATCH in lib.mjs)
//   - in play, 12 s into each match, and
//   - back in the menu, 8 s after quitting (the engine releases the last
//     arena after 6 s idle),
// and fails when the numbers keep growing instead of reaching a plateau.
// The JS heap (after a forced GC) and the DOM size get the same treatment.
// It also fails when a match leaves listeners on window/document, extra DOM
// nodes, or more than one extra WebGL context behind.
//
//   node scripts/qa/gpu-leak.mjs [matches=10] [id,id,…]
//   node scripts/qa/gpu-leak.mjs 30        # long session (the list repeats)
//   node scripts/qa/gpu-leak.mjs 66 all    # every game twice: which game leaves something behind
// Output: PASS/FAIL lines, a table, <QA_OUT>/gpu-leak.json
import fs from 'node:fs';
import { launch, newPage, turbo, runFor, shot, gotoTitle, pickGame, screens, checker, GAMES, OUT } from './lib.mjs';

// Different mechanics and arena builders; the first two come back at the end so
// "the same game, later in the session" can be compared like for like.
const MIX = ['classic-2', 'pirate-2', 'frost-3', 'frost-1', 'dune-1', 'wild-1', 'inferno-2', 'dune-4', 'classic-2', 'pirate-2'];
const N = Number(process.argv[2] ?? 10);
const list = process.argv[3] === 'all' ? GAMES : process.argv[3] ? process.argv[3].split(',') : MIX;
const games = Array.from({ length: N }, (_, i) => list[i % list.length]);
const KINDS = ['Buffer', 'Texture', 'Framebuffer', 'Program'];
// The eight hero models are cached for the whole session on purpose (6 buffers
// + 1 texture each); rivals are random, so they trickle in over the first matches.
// Anything beyond that is a leak: typically a mesh a game detached mid-match
// (a thrown item, a spent pickup) whose geometry nobody disposed.
const HERO_BUFFERS = 6 * 8, HERO_TEXTURES = 8;

const c = checker('gpu-leak');
const browser = await launch();
const { page, log } = await newPage(browser, { probes: true, clock: 'fast' });
const rows = [];
const read = () => page.evaluate(() => {
  const all = window.__glCounts();
  const main = all.find((x) => x.main) ?? all[0];
  const others = all.filter((x) => x !== main && !x.lost);
  const sum = (k) => others.reduce((a, x) => a + x.live[k], 0);
  const mem = window.__ba.engine.renderer.info;
  return {
    live: main.live, contexts: all.filter((x) => !x.lost).length,
    other: { Buffer: sum('Buffer'), Texture: sum('Texture'), Framebuffer: sum('Framebuffer'), Program: sum('Program'), pixels: others.reduce((a, x) => a + x.canvas[0] * x.canvas[1], 0) },
    three: { geometries: mem.memory.geometries, textures: mem.memory.textures, programs: mem.programs?.length ?? 0 },
    listeners: window.__listenerCounts(),
    // Visible top-level nodes only (hidden singletons such as the taunt bubble are reused, not leaked).
    dom: [...document.body.children].filter((e) => { const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0.02 && r.width > 0 && r.height > 0; }).map((e) => e.tagName + '#' + e.id),
    nodes: document.getElementsByTagName('*').length,
  };
});
const cdp = await page.context().newCDPSession(page);
const heapMb = async () => {
  await cdp.send('HeapProfiler.collectGarbage');
  return Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576);
};
const T0 = Date.now();
try {
  await gotoTitle(page, '?debug=1');
  await turbo(page, 500);
  const title = await read();
  for (let i = 0; i < games.length; i++) {
    const id = games[i];
    await pickGame(page, id);
    await page.click('#startBtn', { force: true });
    await page.waitForTimeout(300);
    await turbo(page, 10000);
    await page.waitForTimeout(250); // let model / texture downloads land
    await turbo(page, 500);
    await page.evaluate(() => { window.__skipDraw = false; });
    await runFor(page, 60); // honest frames: everything on screen is uploaded
    const play = await read();
    const over = (await screens(page)).includes('scrOver');
    if (!over) await page.evaluate(() => { const q = document.getElementById('quit'); for (let i = 0; i < 2; i++) q.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
    else await page.evaluate(() => history.back());
    await page.waitForTimeout(200);
    await turbo(page, 7500);
    await page.waitForTimeout(350); // CSS fades (taunt bubble, banners) run on real time
    const menu = await read();
    menu.heap = await heapMb();
    const scr = await screens(page);
    rows.push({ i: i + 1, id, play, menu, scr });
    const f = (o) => KINDS.map((k) => String(o[k]).padStart(5)).join(' ');
    console.log(`       match ${String(i + 1).padStart(2)} ${id.padEnd(10)} in play [buf tex fbo prog] ${f(play.live)}   menu ${f(menu.live)}   hero-select ctx ${f(menu.other)}  heap ${menu.heap} MB`);
    if (i === 0) await shot(page, `${OUT}/gpu-leak-menu-1.png`);
  }
  await shot(page, `${OUT}/gpu-leak-menu-end.png`);
  fs.writeFileSync(`${OUT}/gpu-leak.json`, JSON.stringify({ title, rows }, null, 1));

  // 1. The menu floor must stop growing. Compare the second half of the session with match 3.
  const ref = rows[Math.min(2, rows.length - 1)].menu.live;
  const late = rows.slice(Math.ceil(rows.length / 2));
  const worst = (k) => Math.max(...late.map((r) => r.menu.live[k]));
  c.ok(worst('Buffer') <= ref.Buffer + HERO_BUFFERS, `menu: live buffers reach a plateau over ${rows.length} matches`, `after match 3: ${ref.Buffer}, worst later: ${worst('Buffer')} (allowed +${HERO_BUFFERS} for cached hero models)`);
  c.ok(worst('Texture') <= ref.Texture + HERO_TEXTURES, 'menu: live textures reach a plateau', `after match 3: ${ref.Texture}, worst later: ${worst('Texture')} (allowed +${HERO_TEXTURES})`);
  c.ok(worst('Framebuffer') <= ref.Framebuffer, 'menu: live framebuffers do not grow', `after match 3: ${ref.Framebuffer}, worst later: ${worst('Framebuffer')}`);
  // Programs: three.js keeps one depth / background shader per lighting set-up it has seen, so the
  // count rises while NEW games are played and must stay put when a game repeats (checked below).
  c.ok(worst('Program') <= 70, 'menu: live shader programs stay bounded', `after match 3: ${ref.Program}, worst later: ${worst('Program')} (limit 70)`);
  // 2. Last third vs middle third: the slope at the end of the session must be flat.
  if (rows.length >= 9) {
    const third = Math.floor(rows.length / 3);
    const avg = (rs, k) => rs.reduce((a, r) => a + r.menu.live[k], 0) / rs.length;
    const mid = rows.slice(third, 2 * third), end = rows.slice(2 * third);
    for (const k of ['Buffer', 'Texture']) {
      c.ok(avg(end, k) <= avg(mid, k) * 1.1 + 6, `menu: ${k.toLowerCase()}s flat between the middle and the end of the session`, `mean ${avg(mid, k).toFixed(0)} -> ${avg(end, k).toFixed(0)}`);
    }
  }
  // 3. The same game later in the session must not be heavier than the first time.
  const first = new Map();
  for (const r of rows) {
    if (!first.has(r.id)) { first.set(r.id, r); continue; }
    const a = first.get(r.id).play.live, b = r.play.live;
    c.ok(b.Buffer <= a.Buffer * 1.1 + HERO_BUFFERS && b.Texture <= a.Texture * 1.1 + HERO_TEXTURES && b.Framebuffer <= a.Framebuffer + 1,
      `in play: ${r.id} in match ${r.i} is no heavier than in match ${first.get(r.id).i}`,
      `buffers ${a.Buffer} -> ${b.Buffer}, textures ${a.Texture} -> ${b.Texture}, framebuffers ${a.Framebuffer} -> ${b.Framebuffer}, programs ${a.Program} -> ${b.Program}`);
    const prev = rows[r.i - 2].menu.live.Program;
    // (+3: three.js caches a shadow-pass shader per material variant, and the random rivals bring a few new variants.)
    c.ok(r.menu.live.Program <= prev + 3, `menu: playing ${r.id} again (match ${r.i}) adds (almost) no shader programs`, `${prev} -> ${r.menu.live.Program}`);
  }
  // 4. Absolute ceiling in the menu (a phone should hold almost nothing while idle).
  const last = rows[rows.length - 1].menu;
  c.ok(last.live.Buffer <= 300 && last.live.Texture <= 90, 'menu: little GPU memory is held while idle', `${last.live.Buffer} buffers, ${last.live.Texture} textures, ${last.live.Framebuffer} framebuffers`);
  // 5. Nothing else left behind.
  const lis = (o) => Object.entries(o).map(([k, n]) => `${k}=${n}`).sort().join(' ');
  // Name the match after which a count first rose (later matches inherit it).
  const leaks = [];
  for (let i = 1; i < rows.length; i++) {
    for (const [k, n] of Object.entries(rows[i].menu.listeners)) {
      const before = rows[i - 1].menu.listeners[k] ?? 0;
      if (n > before) leaks.push(`${rows[i].id} (match ${rows[i].i}) left ${k} +${n - before}`);
    }
  }
  c.ok(leaks.length === 0, 'no match leaves a listener on window/document', leaks.length ? leaks.join(' | ') : lis(rows[0].menu.listeners));
  const baseDom = new Set(rows[0].menu.dom);
  const stray = rows.flatMap((r) => r.menu.dom.filter((d) => !baseDom.has(d)).map((d) => `${r.id}:${d}`));
  c.ok(stray.length === 0, 'no match leaves DOM nodes behind', stray.join(' '));
  c.ok(rows.every((r) => r.scr.length === 1 && r.scr[0] === 'scrTitle'), 'every match returns to the title screen', rows.filter((r) => r.scr.join() !== 'scrTitle').map((r) => `${r.id}:${r.scr}`).join(' '));
  c.ok(last.contexts <= 2, 'at most two WebGL contexts exist (game + hero select)', `${last.contexts}`);
  // 6. The hero-select context must not keep its models and a full-screen buffer while matches run.
  const sel = rows[rows.length - 1].play.other;
  c.ok(sel.Buffer <= 8 && sel.Texture <= 4 && sel.pixels <= 64 * 64, 'hero-select WebGL context holds (almost) nothing during a match', `${sel.Buffer} buffers, ${sel.Texture} textures, ${sel.pixels} canvas pixels`);
  const h3 = rows[Math.min(2, rows.length - 1)].menu;
  c.ok(last.heap <= h3.heap * 1.3 + 12, 'JS heap (after a forced GC) does not keep growing', `after match 3: ${h3.heap} MB, after match ${rows.length}: ${last.heap} MB`);
  c.ok(last.nodes <= h3.nodes + 12, 'the DOM does not keep growing', `after match 3: ${h3.nodes} elements, after match ${rows.length}: ${last.nodes}`);
  c.ok(log.pageerrors.length === 0 && log.console.length === 0, 'no errors or warnings during the session', [...new Set([...log.pageerrors, ...log.console])].slice(0, 4).join(' | '));
} catch (e) {
  c.ok(false, 'harness crashed', String(e.stack || e).slice(0, 400));
}
await browser.close();
console.log(`       ${rows.length} matches in ${Math.round((Date.now() - T0) / 1000)} s`);
c.done();
