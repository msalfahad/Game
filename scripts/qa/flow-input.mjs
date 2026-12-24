// Goal: input bugs stay fixed — keys sticking after Shift, Caps Lock killing
// WASD, keys stuck after the window loses focus, and touches on on-screen
// buttons also firing the ⚡ ability / spending the held item.
// Uses ?debug=1 for the `__ba` handle (engine / input / match).
//   node scripts/qa/flow-input.mjs
import { launch, newPage, gotoTitle, startGame, turbo, screens, tap, checker } from './lib.mjs';
const c = checker('flow-input');
const browser = await launch();
// `abilities` / `jumps` = how many presses the input layer has produced so far
// (already consumed by the game + still queued), so the checks do not depend
// on whether a frame ran in between.
const COUNT = () => {
  const i = window.__ba.input; if (i.__counted) return; i.__counted = true; window.__n = { a: 0, j: 0 };
  const ta = i.takeAbility.bind(i), tj = i.takeJump.bind(i);
  i.takeAbility = () => { const v = ta(); if (v) window.__n.a++; return v; };
  i.takeJump = () => { const v = tj(); if (v) window.__n.j++; return v; };
};
const inp = (page) => page.evaluate((count) => { (0, eval)(`(${count})()`); const i = window.__ba.input; return { ax: i.ax, ay: i.ay, keys: { ...i.keys }, abilities: window.__n.a + (i.abilityQueued ? 1 : 0), jumps: window.__n.j + (i.jumpQueued ? 1 : 0), stick: i.stick.id }; }, COUNT.toString());
const frame = (page, ms = 50) => page.clock.runFor(ms);

// ---------------------------------------------------------------- keyboard
{
  const { ctx, page, log } = await newPage(browser, { w: 640, h: 360, touch: false });
  await gotoTitle(page, '?debug=1');
  await inp(page); // install the press counters before anything is pressed
  // A Space pressed on a menu must not become an ability on the first frame of the match.
  await page.keyboard.press('Space');
  await page.click('#scrTitle button[data-go="scrChar"]'); await page.click('#charNext');
  await page.evaluate(() => document.querySelectorAll('.famCard')[7].click());
  await page.evaluate(() => document.querySelectorAll('#gameRow > *')[1].click()); // classic-2 Gem Grab
  await page.keyboard.press('Space');
  await page.click('#startBtn'); // a real click: the button takes keyboard focus
  await page.waitForTimeout(200);
  c.ok((await inp(page)).abilities === 0, 'Space pressed in the menus is not queued as an ability');
  c.ok(await page.evaluate(() => document.activeElement === document.body), 'START does not keep keyboard focus during the match');
  await turbo(page, 4000);
  c.ok((await inp(page)).abilities === 0, '… and never reaches the game');
  const you = () => page.evaluate(() => { const p = window.__ba.match.ctx.players[0]; return { x: p.x, z: p.z }; });

  // Space/Enter in a match must not "click" START again and restart it.
  const clock0 = await page.textContent('#clock');
  await page.keyboard.press('Space'); await page.keyboard.press('Enter'); await turbo(page, 1000);
  const clock1 = await page.textContent('#clock');
  c.ok((await screens(page)).length === 0 && clock1 < clock0, 'Space in a match does not restart it', `${clock0} -> ${clock1}`);

  // 1. Hold D, press Shift (jump), release D while Shift is still down, release Shift.
  //    The browser reports that key-up as "D" (upper case).
  const p0 = await you();
  await page.keyboard.down('KeyD'); await turbo(page, 500);
  c.ok((await inp(page)).ax === 1, 'D moves right');
  await page.keyboard.down('ShiftLeft'); await frame(page);
  await page.keyboard.up('KeyD'); await page.keyboard.up('ShiftLeft');
  c.ok((await inp(page)).ax === 0, 'releasing D while Shift is held stops the hero (no stuck key)', await inp(page));
  const p1 = await you();
  c.ok(p1.x > p0.x + 0.5, 'the hero really moved right', `${p0.x.toFixed(1)} -> ${p1.x.toFixed(1)}`);
  await turbo(page, 1500); const p2 = await you(); await turbo(page, 1500); const p3 = await you();
  // A stuck key would carry the hero ~13 units in 1.5 s; a rival bumping into the idle hero moves it well under 1.
  c.ok(Math.abs(p3.x - p2.x) < 2 && (await inp(page)).ax === 0, 'and stays put afterwards', `${p2.x.toFixed(2)} -> ${p3.x.toFixed(2)}`);

  // 2. Caps Lock: letters arrive upper case.
  await page.evaluate(() => dispatchEvent(new KeyboardEvent('keydown', { key: 'A', code: 'KeyA', bubbles: true })));
  c.ok((await inp(page)).ax === -1, 'Caps Lock: "A" still moves left');
  await page.evaluate(() => dispatchEvent(new KeyboardEvent('keyup', { key: 'A', code: 'KeyA', bubbles: true })));
  for (const [k, code, axis, val] of [['W', 'KeyW', 'ay', -1], ['S', 'KeyS', 'ay', 1], ['D', 'KeyD', 'ax', 1]]) {
    await page.evaluate(([k, code]) => dispatchEvent(new KeyboardEvent('keydown', { key: k, code, bubbles: true })), [k, code]);
    const v = (await inp(page))[axis];
    await page.evaluate(([k, code]) => dispatchEvent(new KeyboardEvent('keyup', { key: k, code, bubbles: true })), [k, code]);
    c.ok(v === val && (await inp(page))[axis] === 0, `Caps Lock: "${k}" works and releases`);
  }
  // keyboards that send no `code` at all still work (fallback on the key name)
  await page.evaluate(() => dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })));
  const noCode = (await inp(page)).ax;
  await page.evaluate(() => dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft' })));
  c.ok(noCode === -1 && (await inp(page)).ax === 0, 'key events without a code still work');

  // 3. Window loses focus while a key is held -> everything is released.
  await page.keyboard.down('KeyD'); await page.keyboard.down('KeyW'); await frame(page);
  await page.evaluate(() => dispatchEvent(new Event('blur')));
  let s = await inp(page);
  c.ok(s.ax === 0 && s.ay === 0 && !s.keys.right && !s.keys.up, 'window blur releases held keys', s);
  await page.keyboard.up('KeyD'); await page.keyboard.up('KeyW');
  await page.keyboard.down('ArrowLeft'); await frame(page);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  s = await inp(page);
  c.ok(s.ax === 0 && !s.keys.left, 'switching tab / app releases held keys', s);
  await page.evaluate(() => { delete document.hidden; });
  await page.keyboard.up('ArrowLeft');

  // 4. Space = ability, Shift = jump (edge triggers) still work in a match.
  const n0 = await inp(page);
  await page.keyboard.down('Space'); await page.keyboard.up('Space');
  await page.keyboard.down('ShiftRight'); await page.keyboard.up('ShiftRight');
  await frame(page, 100);
  const n1 = await inp(page);
  c.ok(n1.abilities - n0.abilities === 1 && n1.jumps - n0.jumps === 1, 'Space = one ability, Shift = one jump', `abilities +${n1.abilities - n0.abilities}, jumps +${n1.jumps - n0.jumps}`);

  // Browser shortcuts are left alone (Ctrl+D must not steer the hero).
  await page.evaluate(() => dispatchEvent(new KeyboardEvent('keydown', { key: 'd', code: 'KeyD', ctrlKey: true, bubbles: true })));
  const ctrl = (await inp(page)).ax;
  await page.evaluate(() => dispatchEvent(new KeyboardEvent('keyup', { key: 'd', code: 'KeyD', ctrlKey: true, bubbles: true })));
  c.ok(ctrl === 0, 'Ctrl+D (a browser shortcut) is not treated as a move');

  // 5. Gamepad: stick pushed, then let go -> movement stops.
  await page.evaluate(() => { window.__pad = { axes: [1, 0], buttons: [] }; navigator.getGamepads = () => [window.__pad]; });
  await frame(page, 100);
  const g1 = (await inp(page)).ax;
  await page.evaluate(() => { window.__pad.axes = [0, 0]; });
  await frame(page, 100);
  c.ok(g1 === 1 && (await inp(page)).ax === 0, 'gamepad: releasing the stick stops the hero', `pushed=${g1} released=${(await inp(page)).ax}`);
  c.ok(log.pageerrors.length === 0, 'no page errors (keyboard)', log.pageerrors);
  await ctx.close();
}

// ---------------------------------------------------------------- touch
// Kart + boat: pressing SPEED must not spend the held item, nor spawn a stick.
for (const [id, name] of [['dune-1', 'Race Kart'], ['wild-1', 'River Rush']]) {
  const { ctx, page, log } = await newPage(browser, {});
  await gotoTitle(page, '?debug=1'); await startGame(page, id); await turbo(page, 5000);
  const held = () => page.evaluate(() => window.__ba.match.game.held[0]);
  await page.evaluate(() => { const g = window.__ba.match.game; g.held[0] = 'boost'; });
  const box = await page.locator('#kSpeed').boundingBox();
  c.note(`${name}: SPEED button box`, JSON.stringify(box), '(⚡ corner = x>=240, y>=630)');
  const n0 = await inp(page);
  await tap(page, '#kSpeed');
  await frame(page, 200);
  const s = await inp(page);
  c.ok(s.abilities === n0.abilities && s.stick === null, `${name}: a tap on SPEED is not also an ⚡ tap or a stick`, s);
  c.ok((await held()) === 'boost', `${name}: pressing SPEED keeps the held item`, await held());
  await tap(page, '#kItem'); await frame(page, 100);
  c.ok((await held()) === null, `${name}: the ITEM button still uses the item`);
  // the bare ⚡ corner (no button under the finger) still counts as the ability
  await page.evaluate(() => { window.__ba.match.game.held[0] = 'boost'; });
  const el = await page.evaluate(() => document.elementFromPoint(382, 772)?.tagName);
  await page.touchscreen.tap(382, 772); // inside the corner zone, below/right of the buttons
  await frame(page, 100);
  c.ok(el !== 'BUTTON' && (await held()) === null, `${name}: the bare ⚡ corner still fires the ability`, `element there: ${el}`);
  c.ok(log.pageerrors.length === 0, `no page errors (${name})`, log.pageerrors);
  await ctx.close();
}

// Night Heist: the TORCH button toggles exactly once wherever you touch it.
{
  let done = false;
  for (let attempt = 0; attempt < 6 && !done; attempt++) {
    const { ctx, page } = await newPage(browser, {});
    await gotoTitle(page, '?debug=1'); await startGame(page, 'dune-4'); await turbo(page, 5200);
    const box = await page.locator('#mzLight').boundingBox().catch(() => null);
    if (box && !(await page.evaluate(() => window.__ba.match.game.youPolice))) {
      const on = () => page.evaluate(() => window.__ba.match.game.lightOn[0]);
      const before = await on(), n0 = await inp(page);
      c.note('TORCH button box', JSON.stringify(box), '(⚡ corner = x>=240, y>=630)');
      await tap(page, '#mzLight', box.width / 2 - 6, 0); // right edge: inside the ⚡ corner
      await frame(page, 200);
      const after = await on();
      c.ok(before !== after && (await inp(page)).abilities === n0.abilities, 'Night Heist: TORCH right edge toggles once (not twice)', `${before} -> ${after}`);
      const box2 = await page.locator('#mzLight').boundingBox(); // the label changed, so did the width
      await tap(page, '#mzLight', -box2.width / 2 + 8, 0); await frame(page, 200);
      c.ok((await on()) === before, 'Night Heist: TORCH left edge toggles back', `${after} -> ${await on()}`);
      done = true;
    }
    await ctx.close();
  }
  c.ok(done, 'Night Heist: got a robber round to test the torch');
}

// Free-movement game: corner tap = ability, elsewhere = stick, ✕ / 🔊 = neither.
{
  const { ctx, page, log } = await newPage(browser, {});
  await gotoTitle(page, '?debug=1'); await startGame(page, 'classic-2'); await turbo(page, 3000);
  const n0 = await inp(page);
  await page.touchscreen.tap(360, 750);
  await frame(page, 100);
  c.ok((await inp(page)).abilities === n0.abilities + 1, 'corner tap = one ⚡ ability');
  await tap(page, '#mute');
  let s = await inp(page);
  c.ok(s.stick === null && s.abilities === n0.abilities + 1 && (await page.evaluate(() => getComputedStyle(document.getElementById('stickBase')).display)) === 'none', 'tapping 🔊 does not spawn a stick', s);
  await tap(page, '#mute');
  // a held touch on the left spawns the stick; losing focus drops it
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 100, y: 600, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 150, y: 600, id: 1 }] });
  s = await inp(page);
  c.ok(s.stick !== null && s.ax > 0.5, 'dragging on the left steers with the stick', s);
  await page.evaluate(() => dispatchEvent(new Event('blur')));
  s = await inp(page);
  c.ok(s.stick === null && s.ax === 0, 'window blur drops a held stick', s);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  c.ok(log.pageerrors.length === 0, 'no page errors (touch)', log.pageerrors);
  await ctx.close();
}
await browser.close();
c.done();
