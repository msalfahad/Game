// Pick-ups must show what they are (shape + icon badge + ground ring), cost
// nothing per item on the GPU, and the hero who takes one wears its badge while
// the effect lasts.
//
//   node scripts/qa/pickups.mjs [sheet] [match] [cb] [online]     (no argument = all four)
//
//   sheet   every kind side by side on all 8 world floors at 390x780
//           -> <QA_OUT>/pickups/floor-<world>.png and, when `sharp` is installed, sheet.png
//   match   a real Wind Gauntlet (sky-3) match: a shield and a speed boost on
//           the floor together, shared GPU resources, taking them, the worn
//           badges, their end                         -> sky3-floor.png, sky3-worn.png
//   cb      the same with the colour-blind player shapes on -> sky3-cb.png
//   online  (needs the game server at QA_BASE) Snowball Smash and Slip & Slide
//           online: the perks and the thunder box use the same art -> online-*.png
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { launch, newPage, turbo, runFor, shot, gotoTitle, startGame, checker, BASE, OUT } from './lib.mjs';

const want = process.argv.slice(2);
const on = (k) => !want.length || want.includes(k);
const dir = path.join(OUT, 'pickups'); fs.mkdirSync(dir, { recursive: true });
const c = checker('pickups');
const browser = await launch();
const KINDS = ['speed', 'shield', 'giant', 'magnet', 'heal'];
const clean = (log) => log.pageerrors.length + log.console.length + log.bad.length + log.failed.length === 0;

function loadSharp() {
  const roots = [process.env.QA_MODULES, process.cwd(), '/tmp/claude-0/s/691903547355/scratchpad/tools'].filter(Boolean);
  for (const r of roots) { try { return createRequire(path.join(r, 'x.js'))('sharp'); } catch { /* next */ } }
  return null;
}

// ---- 1. contact sheet: all kinds on all eight floors --------------------------------
if (on('sheet')) {
  const FLOORS = [['ice', 'frost-3'], ['lava', 'inferno-3'], ['sand', 'dune-3'], ['grass', 'wild-2'], ['sky', 'sky-3'], ['metal', 'mech-2'], ['wood', 'pirate-2'], ['classic', 'classic-1']];
  const files = [];
  for (const [floor, id] of FLOORS) {
    const { page, log, ctx } = await newPage(browser, { clock: 'fast' });
    await gotoTitle(page, '?debug=1');
    await startGame(page, id);
    await turbo(page, 5200);
    const n = await page.evaluate((kinds) => {
      const P = window.__baPickups, scene = window.__ba.engine.scene;
      const made = kinds.map((k, i) => { const g = P.makePickup(k); g.position.set(-16 + i * 8, 0, 13); scene.add(g); return g; });
      // The online-only kinds behind them (bolt, snowflake, struck-through note).
      ['zap', 'freeze', 'stop'].forEach((k, i) => { const g = P.makePickup(k); g.position.set(-8 + i * 8, 0, 3); scene.add(g); made.push(g); });
      const tick = () => { for (const g of made) P.animatePickup(g, 1 / 60); requestAnimationFrame(tick); };
      tick();
      return made.length;
    }, KINDS);
    await runFor(page, 900);
    const file = path.join(dir, `floor-${floor}.png`);
    await shot(page, file);
    files.push([floor, file]);
    c.ok(n === 8 && clean(log), `${floor} (${id}): all kinds drawn, no errors`, clean(log) ? '' : JSON.stringify(log).slice(0, 300));
    await ctx.close();
  }
  const sharp = loadSharp();
  if (sharp) {
    // Each tile: the lower half of the arena, where the row of pick-ups stands.
    const W = 390, H = 230, TOP = 350, COLS = 2;
    const tiles = await Promise.all(files.map(async ([, f]) => sharp(f).extract({ left: 0, top: TOP, width: W, height: H }).toBuffer()));
    await sharp({ create: { width: W * COLS, height: H * Math.ceil(tiles.length / COLS), channels: 3, background: '#000' } })
      .composite(tiles.map((input, i) => ({ input, left: (i % COLS) * W, top: Math.floor(i / COLS) * H })))
      .png().toFile(path.join(dir, 'sheet.png'));
    c.note(`contact sheet (speed, shield, giant, magnet, heal; behind: zap, freeze, stop) x ${files.map((f) => f[0]).join(', ')}: ${path.join(dir, 'sheet.png')}`);
  } else c.note('sharp not installed: no contact sheet, see the floor-*.png files in ' + dir);
}

// ---- 2 + 3. a real Wind Gauntlet match --------------------------------------------
async function realMatch(tag, prefs) {
  const { page, log, ctx } = await newPage(browser, { clock: 'fast', prefs });
  await gotoTitle(page, '?debug=1');
  await startGame(page, 'sky-3');
  await turbo(page, 5200);
  // Hold the idle hero in the middle (the wind would blow it off) and stop the random drops.
  const hold = () => page.evaluate(() => { const m = window.__ba.match, p = m.ctx.players[0]; p.x = 0; p.z = 14; p.vx = p.vz = 0; m.game.powerups.t = 1e9; });
  const read = () => page.evaluate(() => {
    const m = window.__ba.match, pw = m.game.powerups, p = m.ctx.players[0], mem = window.__ba.engine.renderer.info.memory;
    return {
      items: pw.items.map((it) => ({ kind: it.kind, parts: it.m.children.length, geo: it.m.children[0].geometry.uuid, tex: it.m.children[2].material.map.uuid, ring: it.m.children[1].material.uuid })),
      worn: pw.worn.map((w) => ({ kind: w.kind, me: w.p === p, cx: w.s.center.x, vis: w.s.visible && w.s.parent === w.p.group })),
      shieldT: p.shieldT, speedT: p.speedT, dead: p.dead, badges: p.group.children.filter((k) => k.isSprite && k.material.map?.image?.width === 128).length,
      geometries: mem.geometries, textures: mem.textures,
      banner: document.getElementById('banner').textContent,
    };
  });
  await hold();
  const base = await read();
  await page.evaluate(() => { const pw = window.__ba.match.game.powerups; pw.items.length = 0; pw.drop('shield', -13, 20); pw.drop('speed', 13, 20); });
  await runFor(page, 700); await hold();
  const two = await read();
  await shot(page, path.join(dir, `${tag}-floor.png`));
  if (tag === 'sky3') {
    c.ok(two.items.length === 2 && two.items[0].kind === 'shield' && two.items[1].kind === 'speed', 'sky-3: a shield and a speed boost lie on the floor together', two.items.map((i) => i.kind).join());
    c.ok(two.items.every((i) => i.parts === 3), 'each pick-up is a model, a ground ring and an icon badge');
    c.ok(two.items[0].geo !== two.items[1].geo && two.items[0].tex !== two.items[1].tex && two.items[0].ring !== two.items[1].ring, 'the two kinds differ in shape, icon and ring colour');
    // Twenty more of every kind, parked outside the arena: the GPU must hold one set per kind, not one per item.
    await page.evaluate((kinds) => { const pw = window.__ba.match.game.powerups; for (let i = 0; i < 100; i++) pw.drop(kinds[i % 5], 400 + i * 9, 0); }, KINDS);
    await runFor(page, 300); await hold();
    const many = await read();
    const dg = many.geometries - base.geometries, dt = many.textures - base.textures;
    // 5 models + the ring quad (+ three's own sprite quad); 5 badge textures + the ring texture.
    // (A little slack: the match itself may build a hazard or an effect in the same moment.)
    c.ok(many.items.length === 102 && dg <= 12 && dt <= 8, '102 pick-ups of 5 kinds share their geometry and textures', `+${dg} geometries, +${dt} textures`);
    const ids = new Set(many.items.map((i) => i.kind + i.geo + i.tex + i.ring));
    c.ok(ids.size === 5, 'one geometry, one badge texture and one ring material per kind', ids.size);
    await page.evaluate(() => { const pw = window.__ba.match.game.powerups, s = window.__ba.engine.scene; for (const it of pw.items.splice(2)) s.remove(it.m); });
  }
  // Take both: drop them on the hero.
  await page.evaluate(() => { const pw = window.__ba.match.game.powerups; pw.items[0].x = 0; pw.items[0].z = 14; });
  await runFor(page, 100); await hold();
  const one = await read();
  c.ok(one.shieldT > 5 && one.items.length === 1 && /SHIELD/i.test(one.banner), `${tag}: walking into the shield gives the shield and names it`, `shieldT ${one.shieldT.toFixed(1)}, banner "${one.banner}"`);
  c.ok(one.worn.length === 1 && one.worn[0].kind === 'shield' && one.worn[0].me && one.worn[0].vis, `${tag}: the hero wears the shield badge`, one.worn);
  await page.evaluate(() => { const pw = window.__ba.match.game.powerups; pw.items[0].x = 0; pw.items[0].z = 14; });
  await runFor(page, 500); await hold();
  const both = await read();
  c.ok(both.speedT > 5 && both.worn.length === 2 && both.worn[0].cx !== both.worn[1].cx, `${tag}: with speed as well, two badges sit side by side`, both.worn.map((w) => `${w.kind}@${w.cx}`).join(' '));
  await shot(page, path.join(dir, `${tag}-worn.png`));
  for (let i = 0; i < 14; i++) { await turbo(page, 500); await hold(); }
  const after = await read();
  c.ok(both.badges === 2 && after.worn.length === 0 && after.shieldT === 0 && after.speedT === 0 && after.badges === 0, `${tag}: the badges leave when the effects end`, `badges on the hero ${both.badges} -> ${after.badges}`);
  c.ok(clean(log), `${tag}: no errors`, clean(log) ? '' : JSON.stringify(log).slice(0, 400));
  await ctx.close();
}
if (on('match')) await realMatch('sky3', null);
if (on('cb')) await realMatch('sky3-cb', { cbMarks: '1' });

// ---- 4. online: same art -------------------------------------------------------------
if (on('online')) {
  for (const [id, kinds, what] of [['frost-3', ['speed', 'zap', 'shield'], 'a Snowball Smash perk'], ['frost-2', ['zap'], 'the thunder box badge']]) {
    const P = await newPage(browser, { turbo: false });
    P.page.on('dialog', (d) => d.accept(/name/i.test(d.message()) ? 'QA_Pick' : ''));
    await P.page.goto(BASE + '?debug=1', { waitUntil: 'load' }); await P.page.waitForTimeout(800);
    await P.page.click('#onlineBtn');
    await P.page.waitForFunction(() => !document.getElementById('scrOnlineHome').classList.contains('hidden'), null, { timeout: 15000 });
    await P.page.click('#btnCreateParty');
    await P.page.waitForFunction(() => !document.getElementById('scrParty').classList.contains('hidden'), null, { timeout: 8000 });
    await P.page.selectOption('#partyGameSel', id); await P.page.waitForTimeout(400);
    await P.page.click('#partyStart');
    const started = await P.page.waitForFunction(() => !document.getElementById('clock').classList.contains('hidden'), null, { timeout: 30000 }).then(() => true, () => false);
    // Wait for the server to drop one, then let it finish popping in.
    const seen = started && await P.page.waitForFunction(() => {
      const found = [];
      window.__ba.engine.scene.traverse((o) => { if (o.isSprite && o.material.map?.image?.width === 128 && o.parent?.parent === window.__ba.engine.scene) found.push(o); });
      return found.length > 0;
    }, null, { timeout: 60000, polling: 250 }).then(() => true, () => false);
    await P.page.waitForTimeout(900);
    const info = started ? await P.page.evaluate(() => {
      const out = [];
      for (const o of window.__ba.engine.scene.children) {
        if (o.userData.pickup) out.push({ pickup: true, parts: o.children.length });
        else if (o.children.some((k) => k.isSprite && k.material.map?.image?.width === 128)) out.push({ box: true, parts: o.children.length });
      }
      return out;
    }) : [];
    const file = path.join(dir, `online-${id}.png`);
    await P.page.screenshot({ path: file });
    c.ok(started && seen && info.length > 0, `online ${id}: ${what} is drawn with the shared pick-up art (${kinds.join(' / ')})`, JSON.stringify(info));
    c.ok(clean(P.log), `online ${id}: no errors`, clean(P.log) ? '' : JSON.stringify(P.log).slice(0, 400));
    await P.ctx.close();
  }
}

await browser.close();
c.done();
