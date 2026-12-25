// Goal: input bugs stay fixed — keys sticking after Shift, Caps Lock killing
// WASD, keys stuck after the window loses focus, and touches on on-screen
// buttons also firing the ⚡ ability / spending the held item.
// Uses ?debug=1 for the `__ba` handle (engine / input / match).
//   node scripts/qa/flow-input.mjs
import { launch, newPage, gotoTitle, startGame, turbo, screens, tap, checker, BASE } from './lib.mjs';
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
  // (bots may bump an idle hero, so "stays put" is judged on the input, not on the position)
  const idle = await inp(page);
  c.ok(idle.ax === 0 && idle.ay === 0 && !idle.keys.right && idle.stick === null, 'and nothing keeps steering afterwards', `x ${p2.x.toFixed(2)} -> ${p3.x.toFixed(2)}, input ${JSON.stringify(idle.keys)}`);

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

// ---------------------------------------------------------------- on-screen buttons
// Every button must fire exactly its own action: one pointerdown that lands on
// that button (nothing on top of it steals the touch), no stick, and no ⚡
// ability / jump on the side unless the button IS the ability / jump button.
const SPY = () => {
  if (window.__spy) return; window.__spy = [];
  addEventListener('pointerdown', (e) => {
    const b = e.target instanceof Element ? e.target.closest('button,[data-nostick]') : null;
    window.__spy.push(b ? b.id || b.className : '(none)');
  }, true);
};
const spy = (page) => page.evaluate((f) => { (0, eval)(`(${f})()`); const v = window.__spy.slice(); window.__spy.length = 0; return v; }, SPY.toString());
const visibleButtons = (page) => page.evaluate(() => [...document.querySelectorAll('body button, body [data-nostick]')].filter((el) => {
  if (el.closest('#screens') || ['quit', 'mute'].includes(el.id) || !el.id) return false;
  for (let p = el; p && p !== document.body; p = p.parentElement) { const cs = getComputedStyle(p); if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity < 0.05) return false; }
  const r = el.getBoundingClientRect(); return r.width > 0 && getComputedStyle(el).pointerEvents !== 'none' && !el.disabled;
}).map((el) => el.id));
// Which input-layer press each shared button is allowed to produce.
const OWN = { abilityHint: 'a', jumpBtn: 'j' };
for (const [id, name, expect, prefs] of [
  ['classic-1', 'Ring Rumble', ['abilityHint'], null],
  ['mech-1', 'Gear Bash', ['abilityHint', 'jumpBtn'], null],
  ['mech-1', 'Gear Bash, left-handed + large', ['abilityHint', 'jumpBtn'], { lefty: '1', btnBig: '1' }],
  ['inferno-2', 'Floor Is Lava', ['abilityHint'], null],
  ['dune-1', 'Race Kart', ['kItem', 'kSpeed'], null],
  ['sky-2', 'Dodge Brawl', ['dbThrow', 'dbCatch', 'dbDodge'], null],
  ['sky-1', 'Croc River Raft', ['rLeft', 'rRight'], null],
  ['pirate-4', 'Olympic Sprint', ['spRun', 'spPunch', 'spDash'], null],
  ['pirate-4', 'Olympic Sprint, left-handed', ['spRun', 'spPunch', 'spDash'], { lefty: '1' }],
  ['wild-4', 'Foot Brawl', ['fbWiden', 'fbSmash'], null],
  ['sky-4', 'Roller Rush Duo', ['coSpeed'], null],
  ['wild-3', 'Watermelon Bomb', ['hpPass'], null],
  ['dune-2', 'Musical Chairs', ['mcRun'], null],
]) {
  const { ctx, page, log } = await newPage(browser, { prefs });
  await gotoTitle(page, '?debug=1'); await startGame(page, id); await turbo(page, 6000);
  await inp(page); await spy(page);
  const btns = await visibleButtons(page);
  const missing = expect.filter((e) => !btns.includes(e));
  c.ok(missing.length === 0, `${name}: its buttons are on screen`, missing.length ? `missing ${missing} — have ${btns}` : btns.join(' '));
  let bad = [];
  for (const b of btns) {
    const n0 = await inp(page);
    await tap(page, '#' + b).catch((e) => bad.push(`${b}: ${String(e).slice(0, 60)}`));
    await frame(page, 60);
    const got = await spy(page), n1 = await inp(page);
    const da = n1.abilities - n0.abilities, dj = n1.jumps - n0.jumps;
    if (got.length !== 1 || got[0] !== b) bad.push(`${b}: touch landed on [${got}]`);
    if (n1.stick !== null) bad.push(`${b}: spawned a stick`);
    if (OWN[b] === 'a' ? (da !== 1 || dj !== 0) : OWN[b] === 'j' ? (dj !== 1 || da !== 0) : (da !== 0 || dj !== 0)) bad.push(`${b}: ability +${da}, jump +${dj}`);
    await frame(page, 400);
  }
  c.ok(bad.length === 0, `${name}: every button (${btns.length}) takes its own touch and fires only its own action`, bad.join(' | '));
  if (prefs?.lefty) {
    const side = await page.evaluate((b) => { const r = document.getElementById(b).getBoundingClientRect(); return (r.left + r.right) / 2 < innerWidth / 2 ? 'left' : 'right'; }, expect[0]);
    c.ok(side === 'left', `${name}: the main button sits on the LEFT`, side);
    // the bare corner next to the buttons follows them to the left
    const n0 = await inp(page);
    await page.touchscreen.tap(8, 772); await frame(page, 60);
    const n1 = await inp(page);
    c.ok(n1.stick === null && (id === 'pirate-4' || n1.abilities === n0.abilities + 1), `${name}: the bottom-LEFT corner is the action corner (no stick)`, n1);
  }
  c.ok(log.pageerrors.length === 0, `no page errors (${name})`, log.pageerrors);
  await ctx.close();
}

// The action button says what it does, shows the cooldown, and is greyed where it does nothing.
{
  const { ctx, page } = await newPage(browser, {});
  await gotoTitle(page, '?debug=1'); await startGame(page, 'classic-1'); await turbo(page, 6000);
  const st = () => page.evaluate(() => { const b = document.getElementById('abilityHint'); return { cls: b.className, label: b.querySelector('.abLb').textContent, cd: getComputedStyle(b).getPropertyValue('--cd').trim(), you: window.__ba.match.ctx.players[0].cd }; });
  const s0 = await st();
  c.ok(s0.label === 'POWER' && /\bready\b/.test(s0.cls), 'Ring Rumble: the button reads POWER and shows READY', s0);
  await tap(page, '#abilityHint'); await frame(page, 300);
  const s1 = await st();
  c.ok(s1.you > 0 && !/\bready\b/.test(s1.cls) && Number(s1.cd) > 0, 'after a tap the power is on cooldown and the ring shows it', s1);
  await turbo(page, (s1.you + 1) * 1000); await frame(page, 100);
  const s2 = await st();
  c.ok(/\bready\b/.test(s2.cls), 'the ring fills and the button is READY again', s2);
  c.ok((await page.evaluate(() => getComputedStyle(document.getElementById('jumpBtn')).display)) === 'none', 'no JUMP button in a game without jumping');
  await ctx.close();
  for (const [id, want] of [['frost-1', 'POWER SHOT'], ['frost-3', 'THROW'], ['inferno-2', 'JUMP'], ['classic-3', 'BOMB'], ['classic-5', 'SMASH']]) {
    const P = await newPage(browser, {});
    await gotoTitle(P.page, '?debug=1'); await startGame(P.page, id); await turbo(P.page, 5000);
    const lb = () => P.page.textContent('#abilityHint .abLb');
    if (id === 'frost-3') {
      // pick-up-and-throw games: POWER with empty hands, THROW once you hold something
      const hold = (v) => P.page.evaluate((v) => { window.__ba.match.ctx.players[0].held = v; }, v).then(() => P.page.clock.runFor(100));
      await hold(false); const empty = await lb();
      await hold(true);
      c.ok(empty === 'POWER' && (await lb()) === 'THROW', `${id}: POWER with empty hands, THROW while holding a snowball`, `${empty} -> ${await lb()}`);
    } else c.ok((await lb()) === want, `${id}: the action button reads ${want}`, await lb());
    await P.ctx.close();
  }
  const P = await newPage(browser, {});
  await gotoTitle(P.page); await startGame(P.page, 'dune-3'); await turbo(P.page, 5000);
  c.ok(await P.page.evaluate(() => document.getElementById('abilityHint').classList.contains('abNone')), 'The Great Escape (no action in this game): the button is greyed out');
  await P.ctx.close();
}

// Keyboard reaches every touch-only action: the key presses the on-screen button itself.
for (const [id, name, keys] of [
  ['dune-1', 'Race Kart', [['ArrowUp', 'kSpeed'], ['ShiftLeft', 'kSpeed'], ['KeyE', 'kItem']]],
  ['sky-1', 'Croc River Raft', [['ArrowLeft', 'rLeft'], ['ArrowRight', 'rRight'], ['KeyA', 'rLeft'], ['KeyD', 'rRight']]],
  ['sky-2', 'Dodge Brawl', [['Space', 'dbThrow'], ['KeyE', 'dbCatch'], ['ShiftLeft', 'dbDodge']]],
  ['pirate-4', 'Olympic Sprint', [['KeyE', 'spPunch'], ['KeyQ', 'spDash']]],
  ['wild-4', 'Foot Brawl', [['KeyE', 'fbWiden']]],
]) {
  const { ctx, page, log } = await newPage(browser, { w: 640, h: 360, touch: false });
  await gotoTitle(page, '?debug=1'); await startGame(page, id); await turbo(page, 6000);
  await spy(page);
  const bad = [];
  for (const [key, btn] of keys) {
    await page.keyboard.down(key); await frame(page, 60); await page.keyboard.up(key); await frame(page, 60);
    const got = await spy(page);
    if (got.length !== 1 || got[0] !== btn) bad.push(`${key} -> [${got}] (wanted ${btn})`);
    await frame(page, 300);
  }
  c.ok(bad.length === 0, `${name}: ${keys.map(([k, b]) => `${k}=${b}`).join(', ')}`, bad.join(' | '));
  c.ok(log.pageerrors.length === 0, `no page errors (${name}, keyboard)`, log.pageerrors);
  await ctx.close();
}
// Kart: holding ↑ really is the SPEED button (hold, not a tap).
{
  const { ctx, page } = await newPage(browser, { w: 640, h: 360, touch: false });
  await gotoTitle(page, '?debug=1'); await startGame(page, 'dune-1'); await turbo(page, 6000);
  const sp = () => page.evaluate(() => { const g = window.__ba.match.game; return Math.hypot(g.karts?.[0]?.vx ?? 0, g.karts?.[0]?.vz ?? 0) || (g.speed?.[0] ?? g.karts?.[0]?.speed ?? 0); });
  await turbo(page, 2000); const cruise = await sp();
  // Best of several samples: a banana or a shot at the wrong moment slows the kart for a second.
  await page.keyboard.down('ArrowUp'); let fast = 0;
  for (let i = 0; i < 6; i++) { await turbo(page, 500); fast = Math.max(fast, await sp()); }
  await page.keyboard.up('ArrowUp');
  c.ok(fast > cruise * 1.05, 'Race Kart: holding ↑ makes the kart faster than cruising', `${cruise.toFixed(2)} -> ${fast.toFixed(2)}`);
  await ctx.close();
}

// Gamepad: A = action, X = jump (pressed once each, edge-triggered).
{
  const { ctx, page } = await newPage(browser, { w: 640, h: 360, touch: false });
  await gotoTitle(page, '?debug=1'); await startGame(page, 'mech-1'); await turbo(page, 6000);
  const n0 = await inp(page);
  const pad = (down) => page.evaluate((down) => { const b = Array.from({ length: 16 }, (_, i) => ({ pressed: down.includes(i), value: down.includes(i) ? 1 : 0 })); window.__pad = { axes: [0, 0], buttons: b }; navigator.getGamepads = () => [window.__pad]; }, down);
  await pad([0]); await frame(page, 100); await pad([]); await frame(page, 100);
  const n1 = await inp(page);
  await pad([2]); await frame(page, 100); await pad([]); await frame(page, 100);
  const n2 = await inp(page);
  c.ok(n1.abilities - n0.abilities === 1 && n1.jumps === n0.jumps, 'gamepad A = one action', `abilities +${n1.abilities - n0.abilities}, jumps +${n1.jumps - n0.jumps}`);
  c.ok(n2.jumps - n1.jumps === 1 && n2.abilities === n1.abilities, 'gamepad X = one jump', `abilities +${n2.abilities - n1.abilities}, jumps +${n2.jumps - n1.jumps}`);
  await ctx.close();
}

// First-run coach: three steps on the very first match, the countdown waits, never again.
{
  const { ctx, page, log } = await newPage(browser, { coach: true });
  await gotoTitle(page, '?debug=1'); await startGame(page, 'classic-1'); await frame(page, 500);
  const step = () => page.evaluate(() => { const e = document.getElementById('coach'); return e && getComputedStyle(e).display !== 'none' ? document.getElementById('coachStep').textContent : null; });
  const s1 = await step();
  c.ok(/1/.test(s1 ?? ''), 'first match ever: the coach opens on step 1', s1);
  await turbo(page, 3000);
  c.ok(await page.evaluate(() => document.body.classList.contains('counting')), 'the countdown waits while the coach is up');
  await tap(page, '#coachNext'); await frame(page, 200); const s2 = await step();
  await tap(page, '#coachNext'); await frame(page, 200); const s3 = await step();
  c.ok(/2/.test(s2 ?? '') && /3/.test(s3 ?? ''), 'NEXT walks through steps 2 and 3', `${s2} | ${s3}`);
  await tap(page, '#coachNext'); await frame(page, 200);
  c.ok((await step()) === null && (await page.evaluate(() => localStorage.getItem('coachDone'))) === '1', 'GOT IT closes it and it is remembered');
  await turbo(page, 6000);
  c.ok(!(await page.evaluate(() => document.body.classList.contains('counting'))), 'then the match counts down and starts');
  // second match: no coach
  await tap(page, '#quit'); await frame(page, 100); await tap(page, '#quit'); await page.waitForTimeout(300); await frame(page, 200);
  await startGame(page, 'classic-2'); await frame(page, 500);
  c.ok((await step()) === null, 'second match: no coach');
  c.ok(log.pageerrors.length === 0, 'no page errors (coach)', log.pageerrors);
  await ctx.close();
  // SKIP ends it at once
  const P = await newPage(browser, { coach: true });
  await gotoTitle(P.page); await startGame(P.page, 'frost-1'); await P.page.clock.runFor(500);
  await tap(P.page, '#coachSkip'); await P.page.clock.runFor(200);
  c.ok((await P.page.evaluate(() => !document.getElementById('coach') || getComputedStyle(document.getElementById('coach')).display === 'none')) && (await P.page.evaluate(() => localStorage.getItem('coachDone'))) === '1', 'SKIP closes the coach for good');
  await P.ctx.close();
}

// PLAY: ONE tap from the title to a running party game (real clock: the server seats the bots and counts down).
{
  const { ctx, page, log } = await newPage(browser, { turbo: false });
  await gotoTitle(page, '?debug=1');
  await page.click('#playBtn'); await page.waitForTimeout(300);
  c.ok((await screens(page)).join() === 'scrQueue', 'tap 1: PLAY opens "finding players"', (await screens(page)).join());
  const card = await page.waitForFunction(() => document.getElementById('scrSeries')?.classList.contains('hidden') === false, null, { timeout: 16000 }).then(() => true, () => false);
  c.ok(card && /1/.test(await page.textContent('#serTitle')), 'the HOW TO PLAY card of game 1 follows by itself', `${await page.textContent('#serTitle')} · ${await page.textContent('#serGame .htName')}`);
  const run = await page.waitForFunction(() => document.querySelectorAll('#screens .screen:not(.hidden)').length === 0, null, { timeout: 16000 }).then(() => true, () => false);
  c.ok(run, 'and the game starts by itself — no second tap');
  await page.goBack().catch(() => {}); await page.waitForTimeout(500);
  c.ok((await screens(page)).join() === 'scrTitle', 'BACK leaves the party for the title', (await screens(page)).join());
  c.ok(log.pageerrors.length === 0, 'no page errors (PLAY)', log.pageerrors);
  await ctx.close();
}

// Settings are saved and applied on the next visit; Arabic turns the page right-to-left.
{
  const { ctx, page, log } = await newPage(browser, { turbo: false });
  await gotoTitle(page);
  await page.click('#settingsBtn');
  for (const [pref, v] of [['big', '1'], ['lefty', '1'], ['cb', '1'], ['lang', 'ar']]) await page.click(`#scrSettings .seg[data-pref="${pref}"] button[data-v="${v}"]`);
  const st = () => page.evaluate(() => ({ cls: document.documentElement.className, dir: document.documentElement.dir, lang: document.documentElement.lang, title: document.querySelector('#scrSettings h2').textContent }));
  const a = await st();
  c.ok(/btn-big/.test(a.cls) && /lefty/.test(a.cls) && /\bcb\b/.test(a.cls) && a.dir === 'rtl' && a.lang === 'ar' && /الإعدادات/.test(a.title), 'LARGE + LEFT + SHAPES + العربية apply at once', a);
  await page.reload(); await page.waitForTimeout(800);
  const b = await st();
  c.ok(/btn-big/.test(b.cls) && /lefty/.test(b.cls) && /\bcb\b/.test(b.cls) && b.dir === 'rtl', '… and survive a reload', b);
  const quick = await page.textContent('#playBtn');
  c.ok(/العب/.test(quick) && /العب مع الأصدقاء/.test(await page.textContent('#onlineBtn')), 'the title is in Arabic after the reload', quick);
  const latin = await page.evaluate(() => [...document.querySelectorAll('#scrTitle button, #scrTitle p')].filter((e) => e.offsetParent && !e.closest('[data-noi18n]') && e.id !== 'langBtn' && /[A-Za-z]{3,}/.test(e.textContent.replace(/Bash Arena|XP/gi, ''))).map((e) => e.textContent.trim().slice(0, 40)));
  c.ok(latin.length === 0, 'no English left on the Arabic title screen', latin);
  c.ok(log.pageerrors.length === 0, 'no page errors (settings)', log.pageerrors);
  await ctx.close();
  // A phone set to Arabic starts in Arabic.
  const browserCtx = await browser.newContext({ viewport: { width: 390, height: 780 }, locale: 'ar-KW', serviceWorkers: 'block' });
  const p2 = await browserCtx.newPage();
  await p2.goto(BASE, { waitUntil: 'load' }); await p2.waitForTimeout(800);
  c.ok((await p2.evaluate(() => document.documentElement.dir)) === 'rtl', 'a browser set to Arabic (ar-KW) starts in Arabic, right-to-left');
  await browserCtx.close();
}

await browser.close();
c.done();
