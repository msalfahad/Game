// Frame-time profiler: every game, offline, 390x780 phone, CPU throttled 4x,
// one 10 s Chrome DevTools profile in the middle of a match with a scripted
// "busy thumb" (direction changes, ability, jump, every on-screen button).
//
//   node scripts/qa/profile.mjs [all | id,id,…] [--secs=10] [--throttle=4] [--label=before] [--draw] [--budget=16.7]
//
// Per game it reports
//   cpu ms/frame   main-thread CPU time per frame under the throttle, measured on the
//                  thread clock (other processes on the machine do not count), i.e.
//                  what a 4x slower phone core pays. THE ranking key.
//   wall ms        measured frame callback time under the throttle (mean / p95 / max)
//   long tasks     frames whose callback ran over 50 ms, and the gaps over 50 ms between frames
//   GC             time inside the garbage collector, number of pauses, longest pause
//   alloc          KB of JS memory allocated per frame (sampling heap profiler) and who allocates
//   layout/style   forced layouts + style recalcs per frame (HUD thrash)
//   GL             draw calls, triangles, texture uploads and buffer uploads per frame
//   top self-time  functions mapped back to src/ through the source map
//
// WebGL draws are skipped by default (as in the rest of the harness): headless
// Chromium rasterises in software, which says nothing about a phone GPU. The
// CPU side — game logic, three.js scene traversal, uniforms, DOM — is real.
// `--draw` keeps the draws for an end-to-end number on this machine.
//
// PASS = the match ran for the whole profile with 0 page errors and the 4x CPU
// cost per frame stays under the budget (default 16.7 ms = 60 FPS).
// Output: <QA_OUT>/profile/<label>.json and <label>.md, one PASS/FAIL line per game.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { launch, newPage, gotoTitle, pickGame, checker, GAMES, OUT, BASE } from './lib.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const a = argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : d; };
const ids = argv[0] && !argv[0].startsWith('--') && argv[0] !== 'all' ? argv[0].split(',') : GAMES;
const SECS = Number(opt('secs', 10)), THROTTLE = Number(opt('throttle', 4)), LABEL = opt('label', 'run'), BUDGET = Number(opt('budget', 16.7));
const DRAW = argv.includes('--draw');
const dir = `${OUT}/profile`; fs.mkdirSync(dir, { recursive: true });

// Page-side instrumentation: seeded random (same bots every run), frame timing,
// GL call counters, optional draw skipping.
const INSTR = (skipDraw) => {
  let s = 12345;
  Math.random = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pf = (window.__pf = { on: false, cb: [], gap: [], last: 0, draws: 0, tris: 0, tex: 0, texPx: 0, buf: 0, bufBytes: 0, long: 0, errs: [] });
  addEventListener('error', (e) => pf.errs.push(String(e.message)));
  addEventListener('unhandledrejection', (e) => pf.errs.push('rejection ' + String(e.reason)));
  try { new PerformanceObserver((l) => { if (pf.on) pf.long += l.getEntries().length; }).observe({ entryTypes: ['longtask'] }); } catch { /* not supported */ }
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf((t) => {
    if (!pf.on) return cb(t);
    const t0 = performance.now();
    if (pf.last) pf.gap.push(t0 - pf.last);
    pf.last = t0;
    const r = cb(t);
    pf.cb.push(performance.now() - t0);
    return r;
  });
  for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
    if (!C) continue;
    const P = C.prototype;
    const wrap = (n, count) => { const o = P[n]; if (!o) return; P[n] = function (...a) { if (pf.on) count(a, this); if (skipDraw && (n.startsWith('draw') || n === 'clear')) return; return o.apply(this, a); }; };
    const tri = (mode, n, inst = 1) => { pf.draws++; pf.tris += (mode === 4 ? n / 3 : mode === 5 || mode === 6 ? Math.max(0, n - 2) : 0) * inst; };
    wrap('drawArrays', (a) => tri(a[0], a[2]));
    wrap('drawElements', (a) => tri(a[0], a[1]));
    wrap('drawArraysInstanced', (a) => tri(a[0], a[2], a[3]));
    wrap('drawElementsInstanced', (a) => tri(a[0], a[1], a[4]));
    wrap('drawRangeElements', (a) => tri(a[0], a[3]));
    wrap('clear', () => {});
    const px = (a) => { const src = a[a.length - 1]; const w = typeof a[3] === 'number' && a.length >= 9 ? a[3] * a[4] : (src && (src.width || src.videoWidth || 0) * (src.height || src.videoHeight || 0)) || 0; pf.tex++; pf.texPx += w; };
    wrap('texImage2D', px); wrap('texSubImage2D', px); wrap('texStorage2D', () => {});
    wrap('bufferData', (a) => { pf.buf++; pf.bufBytes += typeof a[1] === 'number' ? a[1] : a[1]?.byteLength ?? 0; });
    wrap('bufferSubData', (a) => { pf.buf++; pf.bufBytes += a[2]?.byteLength ?? 0; });
  }
};

// ---- source map: minified position -> src file + line
let smc = null;
async function loadMap(page) {
  try {
    const url = await page.evaluate(() => [...document.scripts].map((x) => x.src).find((x) => /assets\/index-.*\.js$/.test(x)));
    const SM = createRequire(fileURLToPath(import.meta.url))('source-map-js');
    const map = await (await fetch(url + '.map')).json();
    smc = new SM.SourceMapConsumer(map);
  } catch { smc = null; }
}
const short = (src) => (src ?? '').replace(/^(\.\.\/)+/, '').replace(/^node_modules\/three\/.*\/([^/]+)$/, 'three/$1').replace(/^node_modules\//, '');
const lineCache = new Map();
/** The function's own name, read from the original source line (the minifier renamed everything). */
function nameAt(source, line, fallback) {
  const k = source + ':' + line;
  if (lineCache.has(k)) return lineCache.get(k) || fallback;
  let name = '';
  try {
    const text = (smc.sourceContentFor(source, true) ?? '').split('\n')[line - 1] ?? '';
    const m = /(?:function\s*\*?\s*|(?:private|public|protected|static|async|export|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)|\([^)]*\)\s*(?::\s*[^{]+)?\{|:\s*(?:async\s*)?(?:function\b|\())/.exec(text.replace(/^\s*(?:this\.|[\w$]+\.)+/, ''));
    name = m && !/^(if|for|while|switch|return|catch|function)$/.test(m[1]) ? m[1] : text.trim().slice(0, 34);
  } catch { /* no source content */ }
  lineCache.set(k, name);
  return name || fallback;
}
function where(cf) {
  if (!cf.url) return { name: cf.functionName || '(native)', file: '', key: cf.functionName || '(native)' };
  let file = cf.url.replace(/^https?:\/\/[^/]+\//, ''), line = cf.lineNumber + 1, name = cf.functionName || '(anonymous)';
  if (smc && /assets\/index-/.test(cf.url)) {
    const o = smc.originalPositionFor({ line: cf.lineNumber + 1, column: cf.columnNumber + 1 });
    if (o.source) { file = short(o.source); line = o.line; name = nameAt(o.source, o.line, name); }
  }
  return { name, file: `${file}:${line}`, key: `${name} ${file}:${line}` };
}

const pct = (arr, p) => { if (!arr.length) return 0; const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; };
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const r1 = (x) => Math.round(x * 10) / 10, r2 = (x) => Math.round(x * 100) / 100;

async function profileGame(browser, id) {
  const rec = { id };
  const P = await newPage(browser, { turbo: false, init: `(${INSTR})(${!DRAW})` });
  const { page, log } = P;
  try {
    const cdp = await page.context().newCDPSession(page);
    await gotoTitle(page);
    if (!smc) await loadMap(page);
    await pickGame(page, id);
    rec.name = (await page.evaluate((i) => document.querySelectorAll('#gameRow > *')[i]?.querySelector('.nm')?.firstChild?.textContent ?? '', Number(id.slice(id.lastIndexOf('-') + 1)) - 1)).trim();
    await page.click('#startBtn', { force: true });
    // Wait for GO (the countdown is frozen game time), then let the match get going.
    await page.waitForFunction(() => { const p = window.__baProbe?.(); return p && p.countT <= 0; }, null, { timeout: 60000, polling: 100 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
    // Scripted busy thumb, identical for every run.
    const dirs = [['KeyW'], ['KeyW', 'KeyD'], ['KeyD'], ['KeyS', 'KeyD'], ['KeyS'], ['KeyS', 'KeyA'], ['KeyA'], ['KeyW', 'KeyA']];
    let step = 0, stop = false, held = [];
    const thumb = (async () => {
      while (!stop) {
        for (const k of held) await page.keyboard.up(k).catch(() => {});
        held = dirs[(step * 3) % dirs.length];
        for (const k of held) await page.keyboard.down(k).catch(() => {});
        if (step % 2 === 0) await page.keyboard.press('Space').catch(() => {});
        if (step % 5 === 3) await page.keyboard.press('ShiftLeft').catch(() => {});
        if (step % 3 === 1) {
          const btns = await page.evaluate(() => [...document.querySelectorAll('body > div[id$="UI"] button')].map((el) => { const r = el.getBoundingClientRect(); return r.width > 4 && getComputedStyle(el).display !== 'none' ? [r.left + r.width / 2, r.top + r.height / 2] : null; }).filter(Boolean)).catch(() => []);
          for (const b of btns) await page.touchscreen.tap(b[0], b[1]).catch(() => {});
        }
        step++;
        await new Promise((r) => setTimeout(r, 650));
      }
      for (const k of held) await page.keyboard.up(k).catch(() => {});
    })();
    await page.waitForTimeout(2500);

    await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    await cdp.send('HeapProfiler.enable');
    const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    await cdp.send('HeapProfiler.startSampling', { samplingInterval: 8192, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    await cdp.send('Profiler.start');
    const m0 = await metrics();
    await page.evaluate(() => { window.__pf.on = true; });
    const t0 = Date.now();
    await page.waitForTimeout(SECS * 1000);
    const pf = await page.evaluate(() => { const p = window.__pf; p.on = false; return { ...p, live: !!window.__baProbe?.() }; });
    const wallSec = (Date.now() - t0) / 1000;
    const m1 = await metrics();
    const { profile } = await cdp.send('Profiler.stop');
    const heap = await cdp.send('HeapProfiler.stopSampling');
    stop = true; await thumb;
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });

    // ---- frames
    const frames = pf.cb.length;
    rec.frames = frames; rec.wallSec = r1(wallSec); rec.live = pf.live;
    rec.fps = r1(frames / wallSec);
    rec.cbMean = r2(mean(pf.cb)); rec.cbP95 = r1(pct(pf.cb, 0.95)); rec.cbMax = r1(Math.max(0, ...pf.cb));
    rec.gapP95 = r1(pct(pf.gap, 0.95)); rec.gapMax = r1(Math.max(0, ...pf.gap));
    rec.longFrames = pf.cb.filter((x) => x > 50).length; rec.longGaps = pf.gap.filter((x) => x > 50).length; rec.longTasks = pf.long;
    // ---- thread-time metrics
    const d = (k) => (m1[k] ?? 0) - (m0[k] ?? 0);
    // Chrome throttles by making the main thread burn time, so its thread clock
    // already runs at the throttled cost: this IS the "4x slower core" number.
    rec.cpuMs4x = r2((d('TaskDuration') * 1000) / Math.max(1, frames));
    rec.cpuMs = r2(rec.cpuMs4x / THROTTLE);
    rec.scriptMs = r2((d('ScriptDuration') * 1000) / Math.max(1, frames));
    rec.layoutMs = r2(((d('LayoutDuration') + d('RecalcStyleDuration')) * 1000) / Math.max(1, frames));
    rec.layouts = r2(d('LayoutCount') / Math.max(1, frames)); rec.styles = r2(d('RecalcStyleCount') / Math.max(1, frames));
    rec.heapMB = r1((m1.JSHeapUsedSize ?? 0) / 1048576); rec.domNodes = m1.Nodes;
    // ---- GL
    rec.draws = Math.round(pf.draws / Math.max(1, frames)); rec.tris = Math.round(pf.tris / Math.max(1, frames));
    rec.texUploads = r2(pf.tex / Math.max(1, frames)); rec.texKpx = Math.round(pf.texPx / 1000 / Math.max(1, frames));
    rec.bufUploads = r1(pf.buf / Math.max(1, frames)); rec.bufKB = r1(pf.bufBytes / 1024 / Math.max(1, frames));
    // ---- CPU profile: self time per function, GC pauses
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const self = new Map();
    let total = 0, gcMs = 0, gcPauses = 0, gcMax = 0, run = 0, idle = 0;
    for (let i = 0; i < profile.samples.length; i++) {
      const dt = (profile.timeDeltas[i + 1] ?? profile.timeDeltas[i] ?? 0) / 1000;
      const n = byId.get(profile.samples[i]);
      const fn = n.callFrame.functionName;
      if (fn === '(idle)') { idle += dt; if (run) { gcPauses++; gcMax = Math.max(gcMax, run); run = 0; } continue; }
      total += dt;
      if (fn === '(garbage collector)') { gcMs += dt; run += dt; } else if (run) { gcPauses++; gcMax = Math.max(gcMax, run); run = 0; }
      const w = where(n.callFrame);
      const e = self.get(w.key) ?? { ...w, ms: 0 };
      e.ms += dt; self.set(w.key, e);
    }
    rec.busyMs = Math.round(total); rec.gcMs = Math.round(gcMs); rec.gcPauses = gcPauses; rec.gcMaxMs = r1(gcMax);
    const tops = [...self.values()].sort((a, b) => b.ms - a.ms);
    rec.top = tops.slice(0, 14).map((e) => ({ fn: e.name, at: e.file, ms: Math.round(e.ms), pct: r1((e.ms / total) * 100) }));
    const cat = (e) => { const f = e.file; return /^three\//.test(f) ? 'three.js' : /^src\/game\/games\//.test(f) ? 'src/game/games' : /^src\/game\//.test(f) ? 'src/game' : /^src\//.test(f) ? f.split('/').slice(0, 2).join('/') : f ? 'other' : e.name === '(garbage collector)' ? 'GC' : e.name === '(program)' ? 'browser (compositor, throttle)' : 'GL + DOM calls'; };
    const cats = {};
    for (const e of self.values()) cats[cat(e)] = (cats[cat(e)] ?? 0) + e.ms;
    rec.split = Object.fromEntries(Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, r1((v / total) * 100)]));
    // The slowest functions of the GAME's own code (what we can fix).
    rec.topGame = tops.filter((e) => /^src\//.test(e.file)).slice(0, 8).map((e) => ({ fn: e.name, at: e.file, ms: Math.round(e.ms), pct: r1((e.ms / total) * 100) }));
    // ---- allocations
    const alloc = new Map(); let bytes = 0;
    (function walk(n) { if (n.selfSize) { bytes += n.selfSize; const w = where(n.callFrame); const e = alloc.get(w.key) ?? { ...w, b: 0 }; e.b += n.selfSize; alloc.set(w.key, e); } for (const ch of n.children ?? []) walk(ch); })(heap.profile.head);
    rec.allocKBframe = r1(bytes / 1024 / Math.max(1, frames)); rec.allocMBs = r2(bytes / 1048576 / wallSec);
    rec.topAlloc = [...alloc.values()].sort((a, b) => b.b - a.b).slice(0, 8).map((e) => ({ fn: e.name, at: e.file, kbFrame: r2(e.b / 1024 / Math.max(1, frames)) }));
    rec.errs = [...new Set([...pf.errs, ...log.pageerrors.map((e) => e.split('\n')[0]), ...log.console])];
  } catch (e) {
    rec.crash = String(e.stack || e).split('\n').slice(0, 2).join(' ').slice(0, 300);
  }
  await P.ctx.close().catch(() => {});
  return rec;
}

const c = checker(`profile(${LABEL})`);
const browser = await launch();
const results = [];
for (const id of ids) {
  const rec = await profileGame(browser, id);
  results.push(rec);
  const ok = !rec.crash && rec.live && !(rec.errs?.length) && rec.cpuMs4x <= BUDGET;
  const hot = rec.topGame?.[0];
  c.ok(ok, `${id.padEnd(10)} ${String(rec.name ?? '').padEnd(18)} cpu ${String(rec.cpuMs4x ?? '?').padStart(5)} ms/frame at ${THROTTLE}x (${String(rec.cpuMs ?? '?')} at 1x)  wall ${rec.cbMean}/${rec.cbP95}/${rec.cbMax} ms  long ${rec.longFrames}  gc ${rec.gcMs} ms/${rec.gcPauses}  alloc ${rec.allocKBframe} KB/f  layout ${rec.layouts}/f  draws ${rec.draws}  tris ${rec.tris}`,
    rec.crash ? rec.crash : !rec.live ? 'match ended during the profile' : rec.errs?.length ? rec.errs.join(' | ').slice(0, 200) : rec.cpuMs4x > BUDGET ? `over the ${BUDGET} ms budget` : '');
  if (hot) console.log(`        hot: ${hot.fn} ${hot.at} ${hot.pct}%  |  split: ${Object.entries(rec.split).slice(0, 4).map(([k, v]) => `${k} ${v}%`).join(', ')}`);
  fs.writeFileSync(`${dir}/${LABEL}.json`, JSON.stringify(results, null, 1));
}
await browser.close();

// ---- ranking table
const ranked = results.filter((r) => !r.crash).sort((a, b) => b.cpuMs4x - a.cpuMs4x);
const md = [`# Frame-time profile "${LABEL}" — ${new Date().toISOString().slice(0, 16)} — ${BASE}`, '',
  `390x780, CPU throttle ${THROTTLE}x, ${SECS} s per game, draws ${DRAW ? 'ON (software GL)' : 'skipped'}.`, '',
  `| # | game | cpu ms/frame x${THROTTLE} | wall mean / p95 / max ms | long frames | GC ms (pauses, max) | alloc KB/frame | layouts+styles /frame | draws | tris | tex up/f | top game-code function |`,
  '|---|---|---|---|---|---|---|---|---|---|---|---|',
  ...ranked.map((r, i) => `| ${i + 1} | ${r.id} ${r.name} | ${r.cpuMs4x} | ${r.cbMean} / ${r.cbP95} / ${r.cbMax} | ${r.longFrames} | ${r.gcMs} (${r.gcPauses}, ${r.gcMaxMs}) | ${r.allocKBframe} | ${r.layouts}+${r.styles} | ${r.draws} | ${r.tris} | ${r.texUploads} | ${r.topGame?.[0] ? `${r.topGame[0].fn} ${r.topGame[0].at} ${r.topGame[0].pct}%` : ''} |`)].join('\n');
fs.writeFileSync(`${dir}/${LABEL}.md`, md + '\n');
console.log('\nWorst to best (CPU ms per frame at ' + THROTTLE + 'x):');
for (const [i, r] of ranked.entries()) console.log(`${String(i + 1).padStart(2)}. ${r.id.padEnd(10)} ${String(r.cpuMs4x).padStart(6)} ms  alloc ${String(r.allocKBframe).padStart(6)} KB/f  draws ${String(r.draws).padStart(4)}  ${r.topGame?.[0] ? r.topGame[0].fn + ' ' + r.topGame[0].at : ''}`);
console.log(`table: ${dir}/${LABEL}.md`);
c.done();
