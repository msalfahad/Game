// Per-game frame budget + HUD layout, all 33 games, ~10 s of play each.
//
// For every game (offline, 390x780 phone, Medium quality, fixed random seed):
//
//  FRAME BUDGET — measured over 5 s of play after the 3-2-1 countdown:
//    calls / triangles   what three.js submits per frame (renderer.info, shadow pass included)
//    textures / geometries / programs   what the match keeps on the GPU
//    cpu                 JS time per frame for game logic + three.js scene traversal
//                        (GPU work is skipped, so this is the CPU side only),
//                        in units of a fixed calibration loop so a busy or
//                        different machine gives the same number
//    Each value is compared with scripts/qa/perf-baseline.json and FAILS when it
//    is more than 20 % (plus a small absolute slack) above the baseline.
//
//  HUD — at 390x780, 360x640 and 640x360:
//    no control or HUD text outside the screen, no two HUD parts on top of each
//    other, no touch control under 40 px. Problems already listed in
//    scripts/qa/hud-baseline.json are printed as KNOWN; anything new FAILS.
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
  cpu: (b) => b * 1.2 + 0.15,
};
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
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const out = {
    frames: S.ren.length, updMs: med(S.upd), renMs: med(S.ren), calls: Math.round(mean(S.calls)), triangles: Math.round(mean(S.tris)),
    callsMax: Math.max(0, ...S.calls), trianglesMax: Math.max(0, ...S.tris),
    textures: e.renderer.info.memory.textures, geometries: e.renderer.info.memory.geometries, programs: e.renderer.info.programs?.length ?? 0,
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
  if ((await screens(page)).length === 0) await page.evaluate(() => document.getElementById('quit').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
  else await page.evaluate(() => { if (history.state?.inMatch) history.back(); });
  await page.waitForTimeout(150);
};
/** A HUD problem without coordinates or live text, so a baseline entry survives score changes. */
const sig = (kind, s) => `${kind}: ${s.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '')}`;
const hudSigs = (h) => [...new Set([...h.off.map((s) => sig('off-screen', s)), ...h.overlaps.map((s) => sig('overlap', s)), ...h.small.map((s) => sig('small', s))])];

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
  return P;
}
const noteHud = (vp, id, h) => {
  const key = vp.join('x');
  const sigs = hudSigs(h);
  ((hudFound[key] ??= {})[id] ??= []).push(...sigs.filter((s) => !(hudFound[key][id] ?? []).includes(s)));
  for (const s of [...h.off, ...h.overlaps, ...h.small]) hudDetail[`${key} ${id} ${s.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '')}`] ??= s;
};

let P = await open(...VIEWPORTS[0]);
// Warm-up: the first seconds of the first match run on cold (not yet optimised) code and would read ~30 % slow.
if (PERF) {
  try {
    await pickGame(P.page, 'classic-2');
    await P.page.click('#startBtn', { force: true });
    await P.page.waitForTimeout(250);
    await turbo(P.page, 9000);
    await P.page.evaluate(() => document.getElementById('quit').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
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
    await page.click('#startBtn', { force: true });
    await page.waitForTimeout(250);
    await turbo(page, 3600); // 3-2-1 + GO
    for (let i = 0; i < 20 && !(await heroesReady(page)); i++) { await page.waitForTimeout(150); await turbo(page, 100, 100); }
    rec.heroes3d = await heroesReady(page);
    await turbo(page, 900);
    const s = await domState(page);
    rec.started = !!(s.clock || s.objective) && s.screen.length === 0;
    if (HUD) noteHud(VIEWPORTS[0], id, await hudCheck(page));
    if (PERF) {
      const cal = await page.evaluate(() => window.__cal());
      await page.evaluate(() => { window.__perf.on = true; });
      await turbo(page, 5000);
      await page.evaluate(() => { window.__perf.on = false; });
      const m = await page.evaluate(SAMPLE);
      const cal2 = await page.evaluate(() => window.__cal());
      m.calMs = Math.min(cal, cal2);
      m.cpu = +((m.updMs + m.renMs) / m.calMs).toFixed(3);
      // CPU time is the one noisy number: before calling it a regression, measure 3 more seconds and keep the better run.
      const b = perfBase.games?.[id];
      if (b?.cpu != null && !UPDATE && m.cpu > LIMIT.cpu(b.cpu) && !(await screens(page)).includes('scrOver')) {
        await page.evaluate(() => { window.__perf.on = true; });
        await turbo(page, 3000);
        await page.evaluate(() => { window.__perf.on = false; });
        const m2 = await page.evaluate(SAMPLE);
        const cpu2 = +((m2.updMs + m2.renMs) / Math.min(m.calMs, await page.evaluate(() => window.__cal()))).toFixed(3);
        if (cpu2 < m.cpu) { m.cpu = cpu2; m.updMs = m2.updMs; m.renMs = m2.renMs; m.retried = true; }
      }
      rec.perf = m;
    } else await turbo(page, 3000);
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

  // ---- verdict for this game
  const problems = [];
  if (rec.crash) problems.push('HARNESS CRASH ' + rec.crash);
  else {
    if (!rec.started) problems.push('did not start');
    if (!rec.backOnTitle) problems.push('✕ did not return to the title');
    problems.push(...rec.errors);
  }
  let perfLine = '';
  if (rec.perf) {
    const m = rec.perf, b = perfBase.games?.[id];
    perfLine = `calls ${m.calls} tris ${(m.triangles / 1000).toFixed(1)}k tex ${m.textures} geo ${m.geometries} prog ${m.programs} cpu ${m.cpu.toFixed(2)} (${(m.updMs + m.renMs).toFixed(2)} ms)`;
    if (!rec.heroes3d) problems.push('hero models were not on screen within 3 s of GO');
    if (b && !UPDATE) {
      for (const k of Object.keys(LIMIT)) {
        if (b[k] == null) continue;
        if (m[k] > LIMIT[k](b[k])) problems.push(`FRAME BUDGET ${k} ${k === 'cpu' ? m[k].toFixed(2) : m[k]} is ${Math.round((m[k] / b[k] - 1) * 100)}% over the baseline ${k === 'cpu' ? b[k].toFixed(2) : b[k]}`);
      }
    } else if (!b && !UPDATE) perfLine += '  (no baseline yet)';
  }
  rec.problems = problems;
  rec.pass = problems.length === 0;
  console.log(`${rec.pass ? 'PASS' : 'FAIL'}  ${id.padEnd(10)} ${String(rec.name ?? '').padEnd(20)} ${perfLine}  ${rec.realSec}s`);
  for (const p of problems) console.log('        ' + p);
  if (rec.perf && (rec.perf.calls > PHONE.calls || rec.perf.triangles > PHONE.triangles)) console.log(`        (info) over the phone budget of ${PHONE.calls} calls / ${PHONE.triangles / 1000}k triangles per frame`);
}
await P.ctx.close().catch(() => {});

// ---- HUD with a fresh match per viewport (full mode)
if (HUD && FRESH) {
  for (const vp of VIEWPORTS.slice(1)) {
    let Q = await newPage(browser, { w: vp[0], h: vp[1], clock: 'fast' });
    await gotoTitle(Q.page);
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
        Q = await newPage(browser, { w: vp[0], h: vp[1], clock: 'fast' });
        await gotoTitle(Q.page);
      }
    }
    await Q.ctx.close().catch(() => {});
  }
}
await browser.close();

// ---- summary: games
const list = Object.values(results);
const okGames = list.filter((r) => r.pass).length;
c.ok(okGames === list.length, `${list.length} games start, play 10 s, stay inside the frame budget and quit cleanly`, `${okGames}/${list.length}` + (okGames < list.length ? ' — failed: ' + list.filter((r) => !r.pass).map((r) => r.id).join(', ') : ''));

// ---- summary: HUD
if (HUD) {
  for (const vp of VIEWPORTS) {
    const key = vp.join('x');
    const found = hudFound[key] ?? {};
    const known = hudBase[key] ?? {};
    const fresh = [], old = [], fixed = [];
    for (const id of ids) {
      for (const s of found[id] ?? []) ((known[id] ?? []).includes(s) ? old : fresh).push([id, s]);
      for (const s of known[id] ?? []) if (!(found[id] ?? []).includes(s)) fixed.push([id, s]);
    }
    const group = (pairs) => {
      const m = new Map();
      for (const [id, s] of pairs) m.set(s, [...(m.get(s) ?? []), id]);
      return [...m].map(([s, g]) => ({ s, g }));
    };
    c.ok(UPDATE || fresh.length === 0, `HUD ${key}: no new overlap, off-screen control or too-small button in ${ids.length} games`, fresh.length && !UPDATE ? `${group(fresh).length} new problem(s)` : `${old.length} known`);
    if (!UPDATE) for (const { s, g } of group(fresh)) console.log(`        NEW    ${s}  — ${g.length} game(s): ${g.slice(0, 8).join(', ')}${g.length > 8 ? '…' : ''}   e.g. ${hudDetail[`${key} ${g[0]} ${s.slice(s.indexOf(': ') + 2)}`] ?? ''}`);
    for (const { s, g } of group(old)) console.log(`        KNOWN  ${s}  — ${g.length} game(s): ${g.slice(0, 8).join(', ')}${g.length > 8 ? '…' : ''}`);
    for (const { s, g } of group(fixed)) console.log(`        FIXED  ${s}  — ${g.length} game(s) (run with --update to drop it from the baseline)`);
  }
}

if (PERF) {
  const tot = (k) => list.reduce((a, r) => a + (r.perf?.[k] ?? 0), 0);
  const n = list.filter((r) => r.perf).length || 1;
  console.log(`       average per game: ${Math.round(tot('calls') / n)} draw calls, ${(tot('triangles') / n / 1000).toFixed(1)}k triangles, ${(tot('textures') / n).toFixed(0)} textures, cpu ${(tot('cpu') / n).toFixed(2)} units (${(list.reduce((a, r) => a + (r.perf ? r.perf.updMs + r.perf.renMs : 0), 0) / n).toFixed(2)} ms) — Medium tier, 390x780`);
  const heavy = [...list].filter((r) => r.perf).sort((a, b) => b.perf.calls - a.perf.calls).slice(0, 5).map((r) => `${r.id} ${r.perf.calls}`);
  console.log(`       most draw calls: ${heavy.join(', ')}`);
}
fs.writeFileSync(`${OUT}/games.json`, JSON.stringify({ results, hudFound, hudDetail }, null, 1));

if (UPDATE) {
  if (PERF) {
    const games = { ...(perfBase.games ?? {}) };
    for (const r of list) if (r.perf) games[r.id] = Object.fromEntries(['calls', 'triangles', 'textures', 'geometries', 'programs', 'cpu'].map((k) => [k, r.perf[k]]));
    fs.writeFileSync(PERF_FILE, JSON.stringify({ note: 'Per-game frame budget baseline (Medium tier, 390x780, seed 12345). Rewritten by `node scripts/qa/games.mjs --update`.', tier: TIER, games }, null, 1) + '\n');
    console.log(`       wrote ${path.relative(process.cwd(), PERF_FILE)} (${Object.keys(games).length} games)`);
  }
  if (HUD) {
    const out = { ...hudBase };
    for (const vp of VIEWPORTS) {
      const key = vp.join('x');
      const cur = { ...(out[key] ?? {}) };
      for (const id of ids) { if (hudFound[key]?.[id]?.length) cur[id] = [...hudFound[key][id]].sort(); else delete cur[id]; }
      out[key] = cur;
    }
    fs.writeFileSync(HUD_FILE, JSON.stringify(out, null, 1) + '\n');
    console.log(`       wrote ${path.relative(process.cwd(), HUD_FILE)}`);
  }
}
console.log(`       ${list.length} games in ${Math.round((Date.now() - T0) / 1000)} s`);
c.done();
