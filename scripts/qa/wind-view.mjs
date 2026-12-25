// Wind Gauntlet (sky-3): the wind can be SEEN, and the leaning island never
// leaks into another game.
//
//   QA_BASE=http://localhost:3016/ node scripts/qa/wind-view.mjs [outDir]
//
// Offline, 390x780 phone (and one 844x390 landscape frame), ?debug=1:
//   - calm / warning / gust: the arrow points the way the wind blows, the
//     warning comes about a second before the gust, the island leans further
//     in a gust than in the calm;
//   - everything on the island leans WITH it: heroes, the wind marks and the
//     effect kit hang off the same (tilted) scene root, and the "YOU" marker
//     drawn in screen space still sits on its hero when the island is tilted;
//   - a hero blown over the edge is seen falling before it is put back;
//   - quitting in the middle of a gust (and finishing a match) leaves the
//     shared scene level: the next game and the menus are not tilted.
// Screenshots: <outDir>/wind-{calm,warning,gust,fall,landscape,next-game,title}.png
import fs from 'node:fs';
import { launch, newPage, turbo, shot, gotoTitle, startGame, screens, checker, OUT } from './lib.mjs';

const dir = process.argv[2] ?? `${OUT}/wind`;
fs.mkdirSync(dir, { recursive: true });
const c = checker('wind-view');
const browser = await launch();

// Reads the state and, on the way, steers the local hero like a careful player
// (upwind before a gust, against it during one) so the match lasts long enough to look at.
const info = (page) => page.evaluate(() => {
  const m = window.__ba.match, g = m.game, e = window.__ba.engine, inp = window.__ba.input;
  const q = e.scene.quaternion;
  const wi = g?.windInfo?.(), you = m.ctx?.players[0];
  if (wi && you && !window.__handsOff) {
    let ax = -Math.cos(wi.angle), ay = -Math.sin(wi.angle);
    if (wi.phase !== 2) {
      const cl = (v) => Math.max(-26, Math.min(26, v));
      const dx = cl(-Math.cos(wi.next) * 22) - you.x, dz = cl(-Math.sin(wi.next) * 22) - you.z, len = Math.hypot(dx, dz);
      if (len > 1) { ax = dx / len; ay = dz / len; } else { ax *= 0.13; ay *= 0.13; }
    }
    if ((you.x > 27.5 && ax > 0) || (you.x < -27.5 && ax < 0)) ax = 0;
    if ((you.z > 27.5 && ay > 0) || (you.z < -27.5 && ay < 0)) ay = 0;
    inp.ax = ax; inp.ay = ay;
  }
  return { w: g?.windInfo?.() ?? null, sceneTilt: +(2 * Math.acos(Math.min(1, Math.abs(q.w))) * 180 / Math.PI).toFixed(2), falling: (g?.fallT ?? []).map((t) => +(+t).toFixed(2)), lives: m.ctx?.players.map((p) => p.lives) ?? [] };
});
/** Step the game until `cond(info)` is true (at most `sec` game seconds). */
async function until(page, cond, sec, stepMs = 50) {
  for (let t = 0; t < sec * 1000; t += stepMs) {
    const i = await info(page);
    if (cond(i)) return i;
    await turbo(page, stepMs, stepMs);
  }
  return null;
}

{
  const { page, log } = await newPage(browser, { clock: 'fast', seed: 11 });
  await gotoTitle(page, '?debug=1');
  await startGame(page, 'sky-3');

  // --- the YOU marker on a tilted island (during the intro, with the lean forced to 7 degrees) ---
  await turbo(page, 2600, 100); // past 3-2-1: the marker stays up for a few seconds after GO
  const mark = await page.evaluate(async () => {
    const m = window.__ba.match, e = window.__ba.engine, fx = m.game.windFx, you = m.ctx.players[0];
    fx.tx = 0.12; fx.tz = 0.03; fx.tvx = fx.tvz = 0; // about 7 degrees, mostly sideways
    const home = [you.x, you.z];
    you.x = 24; you.z = -18; // out near the rim, where a lean moves a hero most
    await window.__advance(34, false); // one frame: applies the lean, moves the marker
    const V = you.group.position.constructor;
    const head = (tilted) => {
      const v = new V(you.x, you.y, you.z);
      if (tilted) v.applyMatrix4(e.scene.matrixWorld);
      v.y += 3 * 2.15 * 0.9;
      v.project(e.camera.cam);
      return [(v.x * 0.5 + 0.5) * innerWidth, (-v.y * 0.5 + 0.5) * innerHeight];
    };
    const r = document.getElementById('youMark')?.getBoundingClientRect();
    const q = e.scene.quaternion;
    const out = { mark: r && r.width ? [r.left + r.width / 2, r.bottom] : null, tilted: head(true), flat: head(false), deg: 2 * Math.acos(q.w) * 180 / Math.PI };
    you.x = home[0]; you.z = home[1];
    return out;
  });
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  c.ok(mark.mark && d(mark.mark, mark.tilted) < 3, 'tilted island: the YOU marker sits on its hero', mark.mark ? `${d(mark.mark, mark.tilted).toFixed(1)} px off at ${mark.deg.toFixed(1)} degrees` : 'no marker');
  c.ok(d(mark.tilted, mark.flat) > 4, '… and the check means something: without the tilt it would be drawn somewhere else', `${d(mark.tilted, mark.flat).toFixed(1)} px away`);

  // --- calm, warning, gust ---
  const calm = await until(page, (i) => i.w && i.w.phase === 0 && i.w.toGust < 2.2 && i.w.toGust > 1.6, 10);
  await shot(page, `${dir}/wind-calm.png`);
  const warn = await until(page, (i) => i.w && i.w.phase === 1 && i.w.toGust < 0.6, 10);
  const banner = await page.evaluate(() => document.getElementById('banner')?.textContent ?? '');
  await shot(page, `${dir}/wind-warning.png`);
  c.ok(!!calm && !!warn && warn.w.toGust > 0, 'a warning comes before the gust', warn ? `${warn.w.toGust.toFixed(2)} s to go, banner "${banner}"` : '');
  c.ok(/GUST/.test(banner), 'the warning says GUST!', banner);
  // A strong, late gust at its peak.
  const gust = await until(page, (i) => i.w && i.w.phase === 2 && i.w.k > 0.97 && i.w.t > 40, 70);
  await turbo(page, 400, 50);
  const peak = await info(page);
  await shot(page, `${dir}/wind-gust.png`);
  c.ok(!!gust && peak.sceneTilt > 4 && peak.sceneTilt < 10, 'the island leans a few degrees in a gust', `${peak.sceneTilt} degrees at carry ${peak.w?.carry.toFixed(1)}`);
  c.ok(calm && calm.sceneTilt > 0.3 && calm.sceneTilt < peak.sceneTilt / 2, '… and much less in the calm', `${calm?.sceneTilt} degrees`);
  // Everything on the island hangs off the tilted scene root.
  const roots = await page.evaluate(() => {
    const m = window.__ba.match, e = window.__ba.engine, s = e.scene;
    const top = (o) => { while (o.parent) o = o.parent; return o; };
    const V = m.ctx.players[0].group.position.constructor;
    const heroes = m.ctx.players.filter((p) => !p.dead);
    // Height of each hero's feet above the tilted floor plane (0 = glued), measured in world space.
    const up = new V(0, 1, 0).applyQuaternion(s.quaternion);
    const lift = heroes.map((p) => { const w = p.group.getWorldPosition(new V()); return +(w.dot(up) - p.y).toFixed(3); });
    return { heroes: heroes.every((p) => top(p.group) === s), lift, cameraOutside: top(e.camera.cam) !== s, kids: s.children.length };
  });
  c.ok(roots.heroes && roots.lift.every((v) => Math.abs(v) < 0.01), 'heroes stand ON the leaning floor (not floating, not sunk)', `height above the floor: ${roots.lift.join(', ')}`);
  c.ok(roots.cameraOutside, 'the camera is not part of the leaning scene');

  // --- a hero falling ---
  // (for the picture, one that falls toward the camera: a hero going over the far edge drops behind the island)
  const fall = await until(page, (i) => i.falling.some((t) => t > 0.05 && t < 0.4) && (Math.sin(i.w.angle) > 0.2 || i.w.t > 55), 60, 34);
  await shot(page, `${dir}/wind-fall.png`);
  const fy = fall ? await page.evaluate(() => window.__ba.match.ctx.players.map((p, i) => (window.__ba.match.game.fallT[i] > 0 ? +p.y.toFixed(1) : 0))) : [];
  c.ok(!!fall && fy.some((y) => y < -0.5), 'a hero blown over the edge is seen dropping before it comes back', fall ? `y = ${fy.join(', ')}` : 'nobody fell in 60 s');

  // --- quit in the middle of a gust: the scene must be level again ---
  const mid = await until(page, (i) => !i.w || (i.w.phase === 2 && i.w.k > 0.9), 20);
  if (mid?.w) {
    await page.dispatchEvent('#quit', 'pointerdown');
    await page.waitForTimeout(100);
    await page.dispatchEvent('#quit', 'pointerdown');
    await page.waitForTimeout(300);
    const after = await info(page);
    c.ok(mid.sceneTilt > 2 && after.sceneTilt === 0, 'quit mid-gust: the shared scene is level again', `${mid.sceneTilt} -> ${after.sceneTilt} degrees, screen ${(await screens(page)).join()}`);
  } else {
    // The match ended before another gust came (the local hero was out): finishing must level it too.
    for (let i = 0; i < 20 && !(await screens(page)).length; i++) await turbo(page, 500, 500);
    c.ok((await info(page)).sceneTilt === 0, 'match over: the shared scene is level again');
  }
  await shot(page, `${dir}/wind-title.png`);

  // --- the next game is not tilted and has no wind marks ---
  const next = await page.evaluate(async () => {
    const m = window.__ba.match, e = window.__ba.engine;
    const hero = m.ctx.players[0].hero;
    m.start({ hero, diff: 'normal', gameId: 'wild-2', onFinish: () => {} });
    await window.__advance(8000, false);
    const q = e.scene.quaternion;
    return { identity: q.x === 0 && q.y === 0 && q.z === 0 && q.w === 1, wind: m.game.windInfo(), running: m.running };
  });
  c.ok(next.identity && next.wind === null && next.running, 'the next game (Rolling Logs) runs on a level scene with no wind', JSON.stringify(next));
  await shot(page, `${dir}/wind-next-game.png`);
  c.ok(log.pageerrors.length === 0 && log.console.length === 0, '0 page errors / console errors', [...log.pageerrors, ...log.console].slice(0, 3));
  await page.context().close();
}

// --- landscape: the arrow and the lean on a phone held sideways ---
{
  const { page, log } = await newPage(browser, { clock: 'fast', seed: 12, w: 844, h: 390 });
  await gotoTitle(page, '?debug=1');
  await startGame(page, 'sky-3');
  const gust = await until(page, (i) => i.w && i.w.phase === 2 && i.w.k > 0.97 && i.w.t > 17, 40);
  await turbo(page, 300, 50);
  await shot(page, `${dir}/wind-landscape.png`);
  c.ok(!!gust && log.pageerrors.length === 0, 'landscape 844x390: a gust runs, 0 page errors');
  await page.context().close();
}
await browser.close();
console.log(`screenshots in ${dir}`);
c.done();
