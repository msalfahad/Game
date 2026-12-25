// Mid-range phone emulation: 390x780, device pixel ratio 3, CPU slowed 4x
// (Chrome DevTools "4x slowdown"). For five representative games and each
// quality tier it reports
//   - CPU time per frame: game logic + three.js building the frame (matrices,
//     sorting, skinning set-up, uniforms, GL state). Median and 95th percentile.
//   - what the GPU is asked to do: pixels in the canvas and the scene target,
//     shadow-map size, draw calls, triangles.
// It does NOT measure GPU time: headless Chromium rasterises in software, so
// the draw commands themselves are skipped. Treat the pixel / draw-call /
// triangle columns as the GPU side of the budget.
//
//   node scripts/qa/phone.mjs [ids] [--rate=4] [--tiers=low,medium,high]
// Information only (always exits 0 unless a game fails to start).
import fs from 'node:fs';
import { launch, newPage, turbo, gotoTitle, pickGame, screens, checker, OUT } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => (args.find((a) => a.startsWith(`--${k}=`)) ?? `--${k}=${d}`).split('=')[1];
const RATE = Number(opt('rate', 4));
const TIERS = opt('tiers', 'low,medium,high').split(',');
const idsArg = args.find((a) => !a.startsWith('--'));
// Light arena, most draw calls, biggest track, most triangles, busy water level.
const ids = idsArg ? idsArg.split(',') : ['classic-2', 'wild-1', 'dune-1', 'pirate-4', 'sky-1'];
const BUDGET_MS = 1000 / 60;

const HOOK = () => {
  const e = window.__ba.engine, now = window.__realNow;
  const S = (window.__perf = { on: false, frame: [], upd: [], calls: [], tris: [] });
  e.renderer.info.autoReset = false;
  let t0 = 0, u = 0;
  const render = e.post.render.bind(e.post);
  e.post.render = (dt) => {
    e.renderer.info.reset();
    render(dt);
    if (S.on) { S.frame.push(now() - t0); S.upd.push(u); S.calls.push(e.renderer.info.render.calls); S.tris.push(e.renderer.info.render.triangles); }
  };
  const start = e.start.bind(e);
  e.start = (fn) => start((dt, t) => { t0 = now(); fn(dt, t); u = now() - t0; });
};
const SAMPLE = () => {
  const S = window.__perf, e = window.__ba.engine, d = window.__ENGINE_DEBUG();
  const q = (a, f) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * f))] : 0; };
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const out = {
    frames: S.frame.length, p50: q(S.frame, 0.5), p95: q(S.frame, 0.95), upd50: q(S.upd, 0.5),
    calls: Math.round(mean(S.calls)), triangles: Math.round(mean(S.tris)),
    tier: d.tier, pixelRatio: d.pixelRatio, canvas: d.canvas, sceneTarget: d.sceneTarget, shadowMaps: d.shadowMaps,
    programs: e.renderer.info.programs?.length ?? 0,
  };
  S.frame.length = S.upd.length = S.calls.length = S.tris.length = 0;
  return out;
};

const c = checker('phone');
const browser = await launch();
const rows = [];
for (const tier of TIERS) {
  const { ctx, page, log } = await newPage(browser, { w: 390, h: 780, dpr: 3, probes: true, seed: 12345, clock: 'fast' });
  await page.addInitScript((t) => { try { localStorage.setItem('ba-quality', t); localStorage.removeItem('ba-quality-auto'); } catch { /* */ } }, tier);
  await gotoTitle(page, '?debug=1');
  await page.evaluate(HOOK);
  await page.evaluate(() => { window.__natural = false; });
  const cdp = await ctx.newCDPSession(page);
  // Warm-up match at full speed (JIT), then slow the CPU down.
  await pickGame(page, 'classic-1');
  await page.click('#startBtn', { force: true });
  await page.waitForTimeout(250);
  await turbo(page, 8000);
  await page.evaluate(() => { const q = document.getElementById('quit'); for (let i = 0; i < 2; i++) q.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
  await page.waitForTimeout(150);
  await turbo(page, 300);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
  for (const id of ids) {
    try {
      await pickGame(page, id);
      const name = (await page.textContent('#vsMap')).split(' · ')[0].trim();
      await page.evaluate((n) => window.__reseed(n), 12345 + [...id].reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7));
      await page.click('#startBtn', { force: true });
      await page.waitForTimeout(400);
      await turbo(page, 3600);
      for (let i = 0; i < 40; i++) {
        if (await page.evaluate(() => { const ps = window.__ba.match?.ctx?.players ?? []; return ps.length > 0 && ps.every((p) => p.use3d || p.dead); })) break;
        await page.waitForTimeout(150);
      }
      await turbo(page, 1500);
      await page.evaluate(() => { window.__perf.on = true; });
      await turbo(page, 6000);
      await page.evaluate(() => { window.__perf.on = false; });
      const m = await page.evaluate(SAMPLE);
      rows.push({ id, name, ...m, want: tier });
      const over = (await screens(page)).includes('scrOver');
      if (!over) await page.evaluate(() => { const q = document.getElementById('quit'); for (let i = 0; i < 2; i++) q.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
      else await page.evaluate(() => history.back());
      await page.waitForTimeout(300);
      await turbo(page, 300);
    } catch (e) {
      rows.push({ id, want: tier, crash: String(e).slice(0, 200) });
    }
  }
  c.ok(log.pageerrors.length === 0, `${tier}: no page errors`, log.pageerrors.slice(0, 3).join(' | '));
  await ctx.close();
}
await browser.close();

const px = (a) => (a ? `${a[0]}x${a[1]}` : '?');
const mp = (a) => (a ? ((a[0] * a[1]) / 1e6).toFixed(2) : '?');
console.log(`\n       390x780 at device pixel ratio 3, CPU slowed ${RATE}x — CPU time per frame (budget ${BUDGET_MS.toFixed(1)} ms at 60 FPS)`);
console.log('       game       tier    cpu p50   p95    logic   fits 60?  draw calls  triangles  canvas (Mpx)        shadow map');
for (const r of rows) {
  if (r.crash) { console.log(`       ${r.id.padEnd(10)} ${r.want.padEnd(7)} CRASH ${r.crash}`); continue; }
  const fits = r.p50 <= BUDGET_MS * 0.75 ? 'yes' : r.p50 <= BUDGET_MS ? 'tight' : r.p50 <= 33.3 ? 'no (30+)' : 'no (<30)';
  console.log(`       ${r.id.padEnd(10)} ${r.tier.padEnd(7)} ${r.p50.toFixed(1).padStart(5)} ms ${r.p95.toFixed(1).padStart(5)} ms ${r.upd50.toFixed(1).padStart(5)} ms  ${fits.padEnd(9)} ${String(r.calls).padStart(6)}     ${(r.triangles / 1000).toFixed(1).padStart(6)}k   ${px(r.canvas).padEnd(10)} (${mp(r.canvas)})   ${(r.shadowMaps ?? []).map((s) => Math.abs(s)).join(',')}`);
}
const ok = rows.filter((r) => !r.crash);
c.ok(ok.length === rows.length, `${rows.length} measurements taken`, rows.filter((r) => r.crash).map((r) => `${r.id}/${r.want}`).join(' '));
for (const tier of TIERS) {
  const t = ok.filter((r) => r.want === tier);
  if (!t.length) continue;
  const avg = (k) => t.reduce((a, r) => a + r[k], 0) / t.length;
  c.note(`${tier}: mean CPU ${avg('p50').toFixed(1)} ms per frame (p95 ${avg('p95').toFixed(1)}), ${Math.round(avg('calls'))} draw calls, ${(avg('triangles') / 1000).toFixed(0)}k triangles, ${mp(t[0].canvas)} Mpx canvas; ${t.filter((r) => r.p50 > BUDGET_MS).length}/${t.length} games over the 60 FPS CPU budget`);
}
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(`${OUT}/phone.json`, JSON.stringify({ rate: RATE, rows }, null, 1));
c.done();
