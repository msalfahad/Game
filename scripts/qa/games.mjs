// Per-game frame budget + HUD layout, all 33 games, ~10 s of play each.
//
// For every game (offline, 390x780 phone, Medium quality, fixed random seed):
//
//  FRAME BUDGET — measured over 5 s of play after the 3-2-1 countdown:
//    calls / triangles   what three.js submits per frame (renderer.info, shadow pass included)
//    textures / geometries / programs   what the match keeps on the GPU
//    objects             scene-graph size three.js walks every frame
//    cpu                 JS time per frame for game logic + three.js scene traversal
//                        (GPU work is skipped, so this is the CPU side only):
//                        20th-percentile frame, best of up to 3 windows, in units
//                        of a fixed calibration loop, and scaled by how much slower
//                        the whole run was than the baseline (a busy machine)
//    Each value is compared with scripts/qa/perf-baseline.json and FAILS when it
//    is more than 20 % (plus a small absolute slack) above the baseline. The
//    counters repeat exactly from run to run (fixed seed, frozen clock).
//
//  HUD — at 390x780, 360x640 and 640x360:
//    no control or HUD text outside the screen, no two HUD parts on top of each
//    other, no touch control under 40 px. Kinds of problem already listed in
//    scripts/qa/hud-baseline.json are printed as KNOWN; a new kind, or a known
//    kind that has spread to more games, FAILS.
//
//   node scripts/qa/games.mjs [all | id,id,…] [--update] [--fresh] [--no-perf] [--no-hud]
//     --update   rewrite both baseline files from this run (after an INTENDED change)
//     --fresh    HUD: start a new match per viewport instead of resizing one match (slower)
// Output: PASS/FAIL per game, <QA_OUT>/games.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, newPage, turbo, runFor, shot, gotoTitle, pickGame, screens, domState, hudCheck, checker, GAMES, OUT } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PERF_FILE = path.join(here, 'perf-baseline.json');
const HUD_FILE = path.join(here, 'hud-baseline.json');
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const idArg = args.find((a) => !a.startsWith('--'));
const ids = idArg && idArg !== 'all' ? idArg.split(',') : GAMES;
const UPDATE = flag('--update'), FRESH = flag('--fresh'), PERF = !flag('--no-perf'), HUD = !flag('--no-hud');
const VIEWPORTS = [[390, 780], [360, 640], [640, 360]];
const TIER = 'medium'; // what a mid-range phone starts on
const SEED = Number(process.env.QA_SEED ?? 12345);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const perfBase = readJson(PERF_FILE, { games: {} });
const hudBase = readJson(HUD_FILE, {});

/** Allowed growth over the baseline: 20 % plus a little absolute slack for tiny numbers and noise. */
const LIMIT = {
  calls: (b) => b * 1.2 + 4,
  triangles: (b) => b * 1.2 + 600,
  textures: (b) => b * 1.2 + 3,
  geometries: (b) => b * 1.2 + 10,
  programs: (b) => b * 1.2 + 3,
  objects: (b) => b * 1.2 + 20,
  cpu: (b) => b * 1.2 + 0.1,
};
const COUNTERS = ['calls', 'triangles', 'textures', 'geometries', 'programs', 'objects']; // exact, repeat from run to run
/** Hard ceilings for a mid-range phone, reported as information (not a pass criterion). */
const PHONE = { calls: 300, triangles: 120000 };

const INSTALL = (tier) => {
  try { localStorage.setItem('ba-quality', tier); localStorage.removeItem('ba-quality-auto'); } catch { /* blocked storage */ }
};
// Wrap the engine once per page: time the game update and the three.js render
// separately with the real clock, and make renderer.info count whole frames
// (the post chain renders several passes; by default only the last one is kept).
const HOOK = () => {
  const e = window.__ba.engine, now = window.__realNow;
  const S = (window.__perf = { on: false, upd: [], ren: [], calls: [], tris: [] });
  e.renderer.info.autoReset = false;
  const render = e.post.render.bind(e.post);
  e.post.render = (dt) => {
    e.renderer.info.reset();
    const t0 = now();
    render(dt);
    if (S.on) { S.ren.push(now() - t0); S.calls.push(e.renderer.info.render.calls); S.tris.push(e.renderer.info.render.triangles); }
  };
  const start = e.start.bind(e);
  e.start = (fn) => start((dt, t) => { const t0 = now(); fn(dt, t); if (S.on) S.upd.push(now() - t0); });
  // Fixed workload: the unit every CPU time is divided by.
  window.__cal = () => {
    let best = 1e9;
    const a = new Float32Array(64);
    for (let r = 0; r < 30; r++) {
      const t0 = now();
      let s = 0;
      for (let i = 0; i < 150000; i++) { a[i & 63] = Math.sin(i) * 0.5 + s * 1e-9; s += a[(i * 7) & 63]; }
      best = Math.min(best, now() - t0);
    }
    return best;
  };
};
const SAMPLE = () => {
  const S = window.__perf, e = window.__ba.engine;
  // A low percentile, not the median: on a shared machine the slow frames are
  // other processes; the quick ones are what the code really costs.
  const q = (a, f) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length * f)] : 0; };
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const out = {
    frames: S.ren.length, updMs: q(S.upd, 0.2), renMs: q(S.ren, 0.2), medMs: q(S.upd, 0.5) + q(S.ren, 0.5), calls: Math.round(mean(S.calls)), triangles: Math.round(mean(S.tris)),
    callsMax: Math.max(0, ...S.calls), trianglesMax: Math.max(0, ...S.tris),
    textures: e.renderer.info.memory.textures, geometries: e.renderer.info.memory.geometries, programs: e.renderer.info.programs?.length ?? 0,
    objects: (() => { let n = 0; e.scene.traverse(() => n++); return n; })(), // what three.js walks every frame
    tier: e.quality,
  };
  S.upd.length = S.ren.length = S.calls.length = S.tris.length = 0;
  return out;
};
const heroesReady = (page) => page.evaluate(() => {
  const ps = window.__ba.match?.ctx?.players ?? [];
  return ps.length > 0 && ps.every((p) => p.use3d || p.dead);
});
const quit = async (page) => {
  if ((await screens(page)).length === 0) await page.evaluate(() => { const q = document.getElementById('quit'); for (let i = 0; i < 2; i++) q.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); }); // ✕ asks first, the second tap leaves
  else await page.evaluate(() => { if (history.state?.inMatch) history.back(); });
  await page.waitForTimeout(150);
};

const c = checker('games');
const browser = await launch();
const results = {};
const hudFound = {}; // viewport -> game -> [sig]
const hudDetail = {}; // sig key -> example with coordinates
const T0 = Date.now();

async function open(w, h) {
  const P = await newPage(browser, { w, h, probes: true, seed: 12345, clock: 'fast' });
  await P.page.addInitScript(INSTALL, TIER);
  await gotoTitle(P.page, '?debug=1');
  await P.page.evaluate(HOOK);
  // Load all eight hero models once (hero select streams them in), so every
  // match gets its heroes in the same frame and the numbers repeat.
  await P.page.click('#scrTitle button[data-go="scrChar"]');
  for (let i = 0; i < 60; i++) {
    if (await P.page.evaluate(() => [...document.querySelectorAll('#charGrid img')].filter((im) => im.style.visibility === 'hidden').length >= 8)) break;
    await P.page.waitForTimeout(200);
  }
  await P.page.click('#scrChar button[data-go="scrTitle"]', { force: true });
  await P.page.waitForTimeout(100);
  // From here on time moves only when the test says so.
  await P.page.evaluate(() => { window.__natural = false; });
  return P;
}
const hudCovered = {}; // "⚡ under a button" notes: viewport -> Set of games
const noteHud = (vp, id, h) => {
  const key = vp.join('x');
  ((hudFound[key] ??= {})[id] ??= []).push(...h.sigs.filter((s) => !(hudFound[key][id] ?? []).includes(s)));
  (hudDetail[`${key} ${id}`] ??= []).push(...[...h.off, ...h.overlaps, ...h.small].filter((s) => !(hudDetail[`${key} ${id}`] ?? []).includes(s)));
  if (h.covered.length) (hudCovered[key] ??= new Set()).add(id);
};

let P = await open(...VIEWPORTS[0]);
// Warm-up: the first seconds of the first match run on cold (not yet optimised) code and would read ~30 % slow.
if (PERF) {
  try {
    await pickGame(P.page, 'classic-2');
    await P.page.click('#startBtn', { force: true });
    await P.page.waitForTimeout(250);
    await turbo(P.page, 9000);
    await P.page.evaluate(() => { const q = document.getElementById('quit'); for (let i = 0; i < 2; i++) q.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
    await P.page.waitForTimeout(150);
    await turbo(P.page, 300);
  } catch { /* the real run reports problems */ }
}
for (const id of ids) {
  const t0 = Date.now();
  const rec = (results[id] = { id });
  try {
    let { page, log } = P;
    const mark = { e: log.pageerrors.length, c: log.console.length, b: log.bad.length, f: log.failed.length };
    await pickGame(page, id);
    rec.name = (await page.textContent('#vsMap')).split(' · ')[0].trim();
    // Same rivals, spawns and bot choices for this game on every run, whatever was played before it.
    await page.evaluate((n) => window.__reseed(n), SEED + [...id].reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7));
    await page.click('#startBtn', { force: true });
    await page.waitForTimeout(250);
    await turbo(page, 3600); // 3-2-1 + GO
    for (let i = 0; i < 30 && !(await heroesReady(page)); i++) await page.waitForTimeout(100); // real time only: the game clock stands still
    rec.heroes3d = await heroesReady(page);
    await turbo(page, 900);
    const s = await domState(page);
    rec.started = !!(s.clock || s.objective) && s.screen.length === 0;
    if (HUD) noteHud(VIEWPORTS[0], id, await hudCheck(page));
    if (PERF) {
      const window_ = async (ms) => {
        const cal = await page.evaluate(() => window.__cal());
        await page.evaluate(() => { window.__perf.on = true; });
        await turbo(page, ms);
        await page.evaluate(() => { window.__perf.on = false; });
        const w = await page.evaluate(SAMPLE);
        w.calMs = Math.min(cal, await page.evaluate(() => window.__cal()));
        w.cpu = +((w.updMs + w.renMs) / w.calMs).toFixed(3);
        return w;
      };
      const m = await window_(4000);
      // CPU time is the one noisy number on a shared machine. The counters come
      // from the first window; for CPU keep the best of up to three windows
      // (always three when writing the baseline, so the baseline is tight).
      // Every run plays the same 8 s here, measured or not, so the HUD checks
      // that follow always see the same moment of the match.
      const b = perfBase.games?.[id];
      m.windows = 1;
      for (let i = 0; i < 2; i++) {
        if ((await screens(page)).includes('scrOver')) break;
        if (!(UPDATE || (b?.cpu != null && m.cpu > b.cpu * 1.05))) { await turbo(page, 2000); continue; }
        const w = await window_(2000);
        m.windows++;
        if (w.frames > 30 && w.cpu < m.cpu) { m.cpu = w.cpu; m.updMs = w.updMs; m.renMs = w.renMs; m.calMs = w.calMs; }
      }
      rec.perf = m;
    } else await turbo(page, 8000);
    rec.over = (await screens(page)).includes('scrOver');
    if (HUD && !rec.over) {
      noteHud(VIEWPORTS[0], id, await hudCheck(page));
      if (!FRESH) {
        for (const vp of VIEWPORTS.slice(1)) {
          await page.setViewportSize({ width: vp[0], height: vp[1] });
          await turbo(page, 200, 200);
          noteHud(vp, id, await hudCheck(page));
          if (flag('--shots')) await shot(page, `${OUT}/hud-${id}-${vp.join('x')}.png`);
        }
        await page.setViewportSize({ width: VIEWPORTS[0][0], height: VIEWPORTS[0][1] });
        await turbo(page, 100, 100);
      }
    }
    await quit(page);
    await turbo(page, 300);
    rec.backOnTitle = (await screens(page)).join() === 'scrTitle';
    rec.errors = [
      ...new Set(log.pageerrors.slice(mark.e)).values()].map((e) => 'PAGE ERROR ' + e.split('\n')[0]).concat(
      [...new Set(log.console.slice(mark.c))].map((e) => 'CONSOLE ' + e), [...new Set(log.bad.slice(mark.b))].map((e) => 'HTTP ' + e), [...new Set(log.failed.slice(mark.f))].map((e) => 'REQUEST FAILED ' + e));
  } catch (e) {
    rec.crash = String(e.stack || e).slice(0, 400);
    await P.ctx.close().catch(() => {});
    P = await open(...VIEWPORTS[0]); // a broken page must not take the next games down with it
  }
  rec.realSec = +((Date.now() - t0) / 1000).toFixed(1);

  // ---- problems that need no comparison with other games
  const problems = (rec.problems = []);
  if (rec.crash) problems.push('HARNESS CRASH ' + rec.crash);
  else {
    if (!rec.started) problems.push('did not start');
    if (!rec.backOnTitle) problems.push('✕ did not return to the title');
    problems.push(...rec.errors);
    if (rec.perf && !rec.heroes3d) problems.push('hero models were not on screen within 3 s of GO');
  }
  process.stderr.write(`  .. ${id} ${rec.realSec}s\n`);
}
await P.ctx.close().catch(() => {});

// ---- HUD with a fresh match per viewport (full mode)
if (HUD && FRESH) {
  for (const vp of VIEWPORTS.slice(1)) {
    let Q = await newPage(browser, { w: vp[0], h: vp[1], clock: 'fast', seed: 12345 });
    await gotoTitle(Q.page);
    await Q.page.evaluate(() => { window.__natural = false; });
    for (const id of ids) {
      try {
        await pickGame(Q.page, id);
        await Q.page.click('#startBtn', { force: true });
        await Q.page.waitForTimeout(250);
        await turbo(Q.page, 4500);
        noteHud(vp, id, await hudCheck(Q.page));
        if (flag('--shots')) await shot(Q.page, `${OUT}/hud-${id}-${vp.join('x')}.png`);
        await quit(Q.page);
        await turbo(Q.page, 200);
      } catch (e) {
        results[id].problems.push(`HUD ${vp.join('x')}: harness crash ${String(e).slice(0, 200)}`);
        results[id].pass = false;
        await Q.ctx.close().catch(() => {});
        Q = await newPage(browser, { w: vp[0], h: vp[1], clock: 'fast', seed: 12345 });
        await gotoTitle(Q.page);
        await Q.page.evaluate(() => { window.__natural = false; });
      }
    }
    await Q.ctx.close().catch(() => {});
  }
}
await browser.close();

// ---- frame budget against the baseline
const list = Object.values(results);
// How much slower than the baseline this whole run measured CPU time (a busy
// machine slows every game alike). Each game's CPU limit is scaled by it, so
// only a game that got slower THAN THE OTHERS fails.
let factor = 1;
if (PERF && !UPDATE) {
  const ratios = list.filter((r) => r.perf && perfBase.games?.[r.id]?.cpu).map((r) => r.perf.cpu / perfBase.games[r.id].cpu).sort((x, y) => x - y);
  if (ratios.length >= 8) factor = Math.min(3, Math.max(1, ratios[ratios.length >> 1]));
}
for (const rec of list) {
  let perfLine = '';
  if (rec.perf) {
    const m = rec.perf, b = perfBase.games?.[rec.id];
    perfLine = `calls ${m.calls} tris ${(m.triangles / 1000).toFixed(1)}k tex ${m.textures} geo ${m.geometries} prog ${m.programs} obj ${m.objects} cpu ${m.cpu.toFixed(2)} (${(m.updMs + m.renMs).toFixed(2)} ms)`;
    if (b && !UPDATE) {
      for (const k of COUNTERS) {
        if (b[k] != null && m[k] > LIMIT[k](b[k])) rec.problems.push(`FRAME BUDGET ${k} ${m[k]} is ${Math.round((m[k] / b[k] - 1) * 100)}% over the baseline ${b[k]}`);
      }
      if (b.cpu != null && m.cpu > LIMIT.cpu(b.cpu) * factor) rec.problems.push(`FRAME BUDGET cpu ${m.cpu.toFixed(2)} is ${Math.round((m.cpu / (b.cpu * factor) - 1) * 100)}% over the baseline ${b.cpu.toFixed(2)}${factor > 1.01 ? ` x machine factor ${factor.toFixed(2)}` : ''} (best of ${m.windows} windows)`);
    } else if (!b && !UPDATE) perfLine += '  (no baseline yet)';
  }
  rec.pass = rec.problems.length === 0;
  console.log(`${rec.pass ? 'PASS' : 'FAIL'}  ${rec.id.padEnd(10)} ${String(rec.name ?? '').padEnd(20)} ${perfLine}  ${rec.realSec}s`);
  for (const p of rec.problems) console.log('        ' + p);
  if (rec.perf && (rec.perf.calls > PHONE.calls || rec.perf.triangles > PHONE.triangles)) console.log(`        (info) over the phone budget of ${PHONE.calls} calls / ${PHONE.triangles / 1000}k triangles per frame`);
}
const okGames = list.filter((r) => r.pass).length;
c.ok(okGames === list.length, `${list.length} games start, play 10 s, stay inside the frame budget and quit cleanly`, `${okGames}/${list.length}` + (okGames < list.length ? ' — failed: ' + list.filter((r) => !r.pass).map((r) => r.id).join(', ') : ''));
if (PERF && !UPDATE && factor > 1.2) console.log(`       (info) CPU times were ${Math.round((factor - 1) * 100)}% above the baseline in every game alike: a busy machine, or a slowdown that hits all games — re-run on a quiet machine to tell`);

// ---- summary: HUD
// The baseline lists, per viewport, each known kind of collision and the games
// it was seen in. A kind that is not listed FAILS; so does a known kind that
// has spread to clearly more games. (Which exact games show a borderline
// overlap moves with scores and label widths, so that alone is not a failure.)
const SPREAD = 3;
const hudNow = {}; // viewport -> signature -> [games]
if (HUD) {
  for (const vp of VIEWPORTS) {
    const key = vp.join('x');
    const now = (hudNow[key] = {});
    for (const id of ids) for (const s of hudFound[key]?.[id] ?? []) (now[s] ??= []).push(id);
    const known = hudBase[key] ?? {};
    const fresh = Object.keys(now).filter((s) => !known[s]);
    const spread = Object.keys(now).filter((s) => known[s] && ids.length === GAMES.length && now[s].length > known[s].length + SPREAD);
    const gone = ids.length === GAMES.length ? Object.keys(known).filter((s) => !now[s]) : [];
    const bad = UPDATE ? [] : [...fresh, ...spread];
    c.ok(bad.length === 0, `HUD ${key}: no new overlap, off-screen control or too-small button in ${ids.length} games`, bad.length ? `${fresh.length} new kind(s), ${spread.length} known kind(s) in more games` : `${Object.keys(now).length} known kind(s)`);
    const eg = (s) => { const g = now[s][0]; return `${g}: ${(hudDetail[`${key} ${g}`] ?? []).slice(0, 2).join(' | ')}`; };
    const games = (g) => `${g.length} game(s): ${g.slice(0, 8).join(', ')}${g.length > 8 ? '…' : ''}`;
    for (const s of Object.keys(now)) {
      const tag = UPDATE ? 'KNOWN ' : fresh.includes(s) ? 'NEW   ' : spread.includes(s) ? 'SPREAD' : 'KNOWN ';
      console.log(`        ${tag} ${s}  — ${games(now[s])}${known[s] && !UPDATE ? ` (baseline: ${known[s].length})` : ''}${tag.trim() !== 'KNOWN' ? '   e.g. ' + eg(s) : ''}`);
    }
    for (const s of gone) console.log(`        FIXED  ${s}  — was in ${known[s].length} game(s); run with --update to drop it from the baseline`);
    if (hudCovered[key]?.size) console.log(`        (info) the faint ⚡ corner hint sits under a game button in ${hudCovered[key].size} game(s): ${[...hudCovered[key]].join(', ')}`);
  }
}

if (PERF) {
  const tot = (k) => list.reduce((a, r) => a + (r.perf?.[k] ?? 0), 0);
  const n = list.filter((r) => r.perf).length || 1;
  console.log(`       average per game: ${Math.round(tot('calls') / n)} draw calls, ${(tot('triangles') / n / 1000).toFixed(1)}k triangles, ${(tot('textures') / n).toFixed(0)} textures, cpu ${(tot('cpu') / n).toFixed(2)} units (${(list.reduce((a, r) => a + (r.perf ? r.perf.updMs + r.perf.renMs : 0), 0) / n).toFixed(2)} ms) — Medium tier, 390x780`);
  const heavy = [...list].filter((r) => r.perf).sort((a, b) => b.perf.calls - a.perf.calls).slice(0, 5).map((r) => `${r.id} ${r.perf.calls}`);
  console.log(`       most draw calls: ${heavy.join(', ')}`);
}
fs.writeFileSync(`${OUT}/games.json`, JSON.stringify({ results, hudNow, hudDetail, factor }, null, 1));

if (UPDATE) {
  if (PERF) {
    const games = { ...(perfBase.games ?? {}) };
    for (const r of list) if (r.perf) games[r.id] = Object.fromEntries([...COUNTERS, 'cpu'].map((k) => [k, r.perf[k]]));
    fs.writeFileSync(PERF_FILE, JSON.stringify({ note: 'Per-game frame budget baseline (Medium tier, 390x780, seed 12345). Rewritten by `node scripts/qa/games.mjs --update`.', tier: TIER, games }, null, 1) + '\n');
    console.log(`       wrote ${path.relative(process.cwd(), PERF_FILE)} (${Object.keys(games).length} games)`);
  }
  if (HUD) {
    const out = ids.length === GAMES.length ? {} : { ...hudBase };
    for (const vp of VIEWPORTS) {
      const key = vp.join('x');
      out[key] = { ...(out[key] ?? {}) };
      for (const [s, g] of Object.entries(hudNow[key] ?? {})) out[key][s] = [...new Set([...(out[key][s] ?? []), ...g])];
    }
    fs.writeFileSync(HUD_FILE, JSON.stringify(out, null, 1) + '\n');
    console.log(`       wrote ${path.relative(process.cwd(), HUD_FILE)}`);
  }
}
console.log(`       ${list.length} games in ${Math.round((Date.now() - T0) / 1000)} s`);
c.done();
