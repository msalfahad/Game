// Goals: developer leftovers hidden from players (FPS badge, TUNING, test
// handle only with ?debug=1), no 404 for missing per-game backgrounds, the
// camera re-frames when the phone is rotated mid-match, and a failed boot
// offers a reload instead of an endless loading screen.
//   node scripts/qa/flow-misc.mjs
import { launch, newPage, gotoTitle, startGame, turbo, shot, screens, checker, OUT, BASE } from './lib.mjs';
const c = checker('flow-misc');
const browser = await launch();

// ---- developer tools are hidden from players
{
  const { ctx, page, log } = await newPage(browser, { turbo: false });
  await page.addInitScript(() => { try { localStorage.setItem('bash-arena-tuning', JSON.stringify({ botScale: 0.5, hazardScale: 0 })); } catch { /* */ } });
  await gotoTitle(page);
  const s = await page.evaluate(() => ({ fps: !!document.getElementById('fpsMeter'), tune: document.getElementById('tuneBtn')?.getBoundingClientRect().width ?? 0, drawer: document.getElementById('tuneDrawer')?.classList.contains('hidden'), handle: typeof window.__ba }));
  c.ok(!s.fps, 'player build: no FPS badge');
  c.ok(s.tune === 0 && s.drawer, 'player build: no TUNING button / panel', s);
  c.ok(s.handle === 'undefined', 'player build: no debug handle on window');
  await page.screenshot({ path: `${OUT}/title-player.png` });
  await gotoTitle(page, '?debug=1');
  const d = await page.evaluate(() => ({ fps: !!document.getElementById('fpsMeter'), tune: document.getElementById('tuneBtn')?.getBoundingClientRect().width ?? 0, handle: typeof window.__ba, bot: document.querySelector('#tuneDrawer input[data-k="botScale"]')?.value }));
  c.ok(d.fps && d.tune > 0 && d.handle === 'object', '?debug=1: FPS badge, TUNING and the debug handle are available', d);
  c.ok(d.bot === '50', '?debug=1: saved tuning values are loaded', d.bot);
  c.ok(log.pageerrors.length === 0, 'no page errors (debug gating)', log.pageerrors);
  await ctx.close();
}
// saved tuning must NOT change the game for a normal player
{
  const { ctx, page } = await newPage(browser, { turbo: false });
  await page.addInitScript(() => { try { localStorage.setItem('bash-arena-tuning', JSON.stringify({ timeScale: 0.5 })); } catch { /* */ } });
  await gotoTitle(page); await startGame(page, 'classic-2'); await page.waitForTimeout(500);
  const clock = await page.textContent('#clock');
  await gotoTitle(page, '?debug=1'); await startGame(page, 'classic-2'); await page.waitForTimeout(500);
  const clockDbg = await page.textContent('#clock');
  c.ok(clock !== clockDbg, 'saved tuning (half match length) is ignored without ?debug=1', `player clock ${clock} vs debug clock ${clockDbg}`);
  await ctx.close();
}

// ---- no 404 for per-game backgrounds; the family background still loads
for (const id of ['frost-1', 'frost-2', 'frost-4', 'mech-2', 'dune-4']) {
  const { ctx, page, log } = await newPage(browser, {});
  await gotoTitle(page, '?debug=1'); await startGame(page, id);
  await page.waitForFunction(() => window.__ba.engine.scene.background?.isTexture, null, { timeout: 8000 }).catch(() => {});
  await turbo(page, 2000);
  const bg = await page.evaluate(() => { const b = window.__ba.engine.scene.background; return b?.isTexture ? String(b.image?.currentSrc || b.image?.src || '').split('/').pop() : 'flat colour'; });
  const expected = { 'frost-1': 'frost-1-bg.webp', 'frost-2': 'frost-bg.webp', 'frost-4': 'frost-4-bg.webp', 'mech-2': 'mech-bg.webp', 'dune-4': 'dune-4-bg.webp' }[id];
  c.ok(bg === expected, `${id}: background picture = ${expected}`, bg);
  c.ok(log.bad.length === 0 && log.failed.length === 0 && log.console.length === 0, `${id}: no 404 / console errors`, [...log.bad, ...log.failed, ...log.console]);
  await ctx.close();
}

// ---- rotation mid-match: the camera must end up exactly where a fresh start in that orientation puts it
const cam = (page) => page.evaluate(() => {
  const k = window.__ba.engine.camera, p = k.cam.position, h = k.halfSize;
  // how far outside the screen the four arena corners are (NDC; <= 1 means on screen)
  const worst = Math.max(...[[-h, -h], [h, -h], [-h, h], [h, h]].map(([x, z]) => { const v = p.clone().set(x, 0, z).project(k.cam); return Math.max(Math.abs(v.x), Math.abs(v.y)); }));
  return { x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3), aspect: +k.cam.aspect.toFixed(3), worst: +worst.toFixed(3) };
});
const same = (a, b) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.z - b.z) < 0.01 && a.aspect === b.aspect;
for (const [id, name] of [['frost-1', 'Ice Hockey'], ['dune-1', 'Race Kart'], ['classic-2', 'Gem Grab'], ['dune-3', 'Great Escape (top-down)']]) {
  const A = await newPage(browser, { w: 390, h: 780 });
  await gotoTitle(A.page, '?debug=1'); await startGame(A.page, id); await turbo(A.page, 2500);
  const pFresh = await cam(A.page);
  await A.page.setViewportSize({ width: 780, height: 390 }); await A.page.waitForTimeout(250); await turbo(A.page, 500);
  const lRot = await cam(A.page);
  if (id === 'frost-1') await shot(A.page, `${OUT}/rotate-hockey-portrait-to-landscape.png`);
  await A.ctx.close();
  const B = await newPage(browser, { w: 780, h: 390 });
  await gotoTitle(B.page, '?debug=1'); await startGame(B.page, id); await turbo(B.page, 2500);
  const lFresh = await cam(B.page);
  if (id === 'frost-1') await shot(B.page, `${OUT}/rotate-hockey-landscape-fresh.png`);
  await B.page.setViewportSize({ width: 390, height: 780 }); await B.page.waitForTimeout(250); await turbo(B.page, 500);
  const pRot = await cam(B.page);
  if (id === 'frost-1') await shot(B.page, `${OUT}/rotate-hockey-landscape-to-portrait.png`);
  c.ok(same(lRot, lFresh), `${name}: portrait -> landscape matches a fresh landscape start`, { rotated: lRot, fresh: lFresh });
  c.ok(same(pRot, pFresh), `${name}: landscape -> portrait matches a fresh portrait start`, { rotated: pRot, fresh: pFresh });
  c.ok(B.log.pageerrors.length === 0, `${name}: no page errors while rotating`, B.log.pageerrors);
  await B.ctx.close();
}

// ---- a failed boot offers a reload
{
  const { ctx, page } = await newPage(browser, { turbo: false });
  await page.route('**/assets/*.js', (r) => r.abort());
  await page.goto(BASE); await page.waitForTimeout(800);
  const t = await page.textContent('#loading');
  c.ok(/RELOAD/i.test(t ?? ''), 'game script failed to load: the loading screen offers a reload', t);
  await page.unroute('**/assets/*.js');
  await page.click('#loading'); await page.waitForTimeout(1500);
  c.ok((await screens(page)).join() === 'scrTitle', 'tapping it reloads into the title');
  await ctx.close();
}
await browser.close();
c.done();
