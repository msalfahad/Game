// Goal: the loopholes closed in round 3 stay closed (docs/team/round-3/loopholes.md).
// Each check plays the cheap trick a lazy player or a script would try and
// expects it NOT to pay off any more:
//   lava   Floor Is Lava: jump on every landing and never touch a tile again
//   chairs Musical Chairs: drum RUN, which is also SIT, and sit in 0 seconds
//   catch  Dodge Brawl: drum CATCH and catch every throw
//   laser  Laser Dodge: walk into a corner (or stand on the hub) where no beam reaches
//   ring   Ring Rumble / Gear Bash: stand in the middle; the gear hub
//   keys   hold Space / Shift: key auto-repeat must not become a 30 Hz auto-masher
//   daily  a hand-edited daily streak in localStorage
//   door   a link with ?server= must not hand your account token to another server
//          (starts a throw-away "hostile" socket.io server on a free local port)
// Offline checks run on the virtual clock (?debug=1 gives `__ba`); `door` runs in
// real time and needs the game server at QA_BASE.
//   node scripts/qa/flow-loopholes.mjs            (all)
//   node scripts/qa/flow-loopholes.mjs lava door  (some)
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, newPage, gotoTitle, startGame, turbo, checker, BASE } from './lib.mjs';

const only = process.argv.slice(2);
const want = (k) => !only.length || only.includes(k);
const c = checker('flow-loopholes');
const browser = await launch();

/** Start an offline game on a desktop-shaped page (keyboard) with the debug handle. */
async function game(id, { touch = false } = {}) {
  const P = await newPage(browser, touch ? {} : { w: 640, h: 360, touch: false });
  await gotoTitle(P.page, '?debug=1');
  await startGame(P.page, id);
  await turbo(P.page, 4500); // the 3-2-1 countdown
  return P;
}
/** Make the input layer report "pressed" on every frame (what a turbo button or a script does). */
const mash = (page, what) => page.evaluate((w) => {
  const i = window.__ba.input;
  if (w.includes('jump')) i.takeJump = () => true;
  if (w.includes('ability')) i.takeAbility = () => true;
}, what);
const you = (page) => page.evaluate(() => { const p = window.__ba.match.ctx?.players[0]; return p ? { x: p.x, z: p.z, y: p.y, dead: p.dead, lives: p.lives } : null; });
const g = (page, fn, arg) => page.evaluate(`(${fn})(window.__ba.match.game, window.__ba.match.ctx, ${JSON.stringify(arg ?? null)})`);
/** One section must not take the others down with it: a crash is a FAIL line. */
async function section(name, fn) {
  try { await fn(); } catch (e) { c.ok(false, `${name}: the check itself crashed`, String(e?.message ?? e).split('\n')[0].slice(0, 200)); for (const x of browser.contexts()) await x.close().catch(() => {}); }
}
const noErrors = (P, label) => c.ok(P.log.pageerrors.length === 0, `${label}: no page errors`, P.log.pageerrors.slice(0, 2));

// ------------------------------------------------------------------ lava
if (want('lava')) await section('lava', async () => {
  const P = await game('inferno-2');
  await mash(P.page, ['jump']);
  // Sample the share of time spent in the air: the hover kept it at ~95 %.
  let air = 0, n = 0, alive = true;
  for (let t = 0; t < 70 && alive; t++) {
    await turbo(P.page, 1000);
    const s = await you(P.page);
    if (!s || s.dead) { alive = false; break; }
    n++; if (s.y > 0.35) air++;
  }
  c.ok(!alive, 'Floor Is Lava: standing still and jumping on every landing no longer survives the match', { alive, airShare: n ? +(air / n).toFixed(2) : 0, seconds: n });
  noErrors(P, 'Floor Is Lava');
  await P.ctx.close();
});

// ------------------------------------------------------------------ chairs
if (want('chairs')) await section('chairs', async () => {
  // Record, inside the page, the moment the music stops and the moment our hero gets a chair.
  const HOOK = (gm, _ctx, tapOnStop) => {
    const stop = gm.stopSong.bind(gm), claim = gm.claimSeat.bind(gm);
    gm.stopSong = () => {
      const walking = gm.phase === 'walk';
      stop();
      if (!walking || window.__lh) return;
      window.__lh = { skid: gm.skidT?.[0] ?? 0, sitT0: gm.sitT, claimAfter: null, btn: null, tries: 0 };
      if (tapOnStop) gm.ability(); // one honest tap the instant "SIT!" shows
    };
    gm.claimSeat = (p) => {
      const ok = claim(p);
      const L = window.__lh;
      if (p.you && L) { L.tries++; if (L.btn === null) L.btn = document.getElementById('mcSitBtn')?.textContent ?? ''; if (ok && L.claimAfter === null) L.claimAfter = +(L.sitT0 - gm.sitT).toFixed(2); }
      return ok;
    };
  };
  const firstStop = async (page) => { for (let i = 0; i < 45; i++) { await turbo(page, 1000); if (await page.evaluate(() => !!window.__lh)) break; } await turbo(page, 1500); return page.evaluate(() => window.__lh ?? null); };

  const P = await game('dune-2');
  await g(P.page, HOOK, false);
  await mash(P.page, ['ability']);
  const m = await firstStop(P.page);
  c.ok(!!m && m.skid > 0.5 && (m.claimAfter === null || m.claimAfter >= 0.5), 'Musical Chairs: mashing RUN does not sit you down the instant the music stops (you skid first)', m);
  c.ok(!!m && /SKID/.test(m.btn ?? ''), '… and the SIT button says so', m?.btn);
  c.ok(!!m && m.skid <= 1.0, '… the skid is never longer than 1 s', m?.skid);
  noErrors(P, 'Musical Chairs');
  await P.ctx.close();

  // A player who walked (no RUN at all) sits on the first tap, exactly as before.
  const Q = await game('dune-2');
  await g(Q.page, HOOK, true);
  const w = await firstStop(Q.page);
  c.ok(!!w && w.skid === 0 && w.claimAfter !== null && w.claimAfter <= 0.05, 'Musical Chairs: a player who did not dash sits on the first tap', w);
  await Q.ctx.close();
});

// ------------------------------------------------------------------ catch
if (want('catch')) await section('catch', async () => {
  const P = await game('sky-2', { touch: true });
  // Nothing is flying at us in the first second: a CATCH tap now is a fumble.
  await P.page.evaluate(() => document.getElementById('dbCatch').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })));
  await P.page.clock.runFor(60);
  const f = await g(P.page, (gm) => ({ fumble: (gm.fumbleT ?? 0), label: document.getElementById('dbCatch')?.textContent }));
  c.ok(f.fumble > 0.4 && /FUMBLE/.test(f.label ?? ''), 'Dodge Brawl: a CATCH tap with no ball coming is a fumble (the button locks)', f);
  // While the hands are busy a ball that IS coming cannot be caught: force "ready" and tap again.
  const blocked = await g(P.page, (gm) => {
    const real = gm.localCatchReady; gm.localCatchReady = () => true;
    let caught = 0; const dc = gm.doCatch; gm.doCatch = (...a) => { caught++; return dc.apply(gm, a); };
    document.getElementById('dbCatch').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    gm.localCatchReady = real; gm.doCatch = dc;
    return { caught, fumble: (gm.fumbleT ?? 0) };
  });
  c.ok(blocked.caught === 0 && blocked.fumble > 0.6, '… and mashing keeps the lock on, so drumming CATCH catches nothing', blocked);
  await turbo(P.page, 1200);
  const ok = await g(P.page, (gm) => {
    const real = gm.localCatchReady; gm.localCatchReady = () => true;
    let caught = 0; const dc = gm.doCatch; gm.doCatch = () => { caught++; };
    document.getElementById('dbCatch').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    gm.localCatchReady = real; gm.doCatch = dc;
    return { caught, fumble: (gm.fumbleT ?? 0) };
  });
  c.ok(ok.caught === 1, 'Dodge Brawl: one well-timed tap after the lock still catches', ok);
  noErrors(P, 'Dodge Brawl');
  await P.ctx.close();
});

// ------------------------------------------------------------------ laser
if (want('laser')) await section('laser', async () => {
  const P = await game('mech-2');
  await P.page.keyboard.down('ArrowDown'); await P.page.keyboard.down('ArrowRight');
  let s = await you(P.page), secs = 0;
  for (; secs < 60 && s && !s.dead; secs++) { await turbo(P.page, 1000); s = await you(P.page); }
  c.ok(!!s && s.dead, 'Laser Dodge: walking into a corner and waiting there no longer wins (the beams reach it)', { ...s, seconds: secs });
  noErrors(P, 'Laser Dodge');
  await P.ctx.close();

  const Q = await game('mech-2');
  const reach = await g(Q.page, (gm, ctx) => {
    // Longest beam over one full turn must reach the corner, shortest the wall.
    let min = 1e9, max = 0;
    for (let a = 0; a < Math.PI * 2; a += 0.01) { const r = (ctx.halfSize - 0.5) / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a))); min = Math.min(min, r); max = Math.max(max, r); }
    return { half: ctx.halfSize, min, max, corner: Math.hypot(ctx.halfSize - 1, ctx.halfSize - 1), beamScale: gm.beams?.[0]?.scale.x ?? 0 };
  });
  c.ok(reach.max >= reach.corner && reach.beamScale > 1, 'Laser Dodge: the drawn beam is as long as the square needs (it used to stop at 0.95 x half)', reach);
  // Stand on the hub: put the hero there on every frame for 12 s.
  const lives0 = (await you(Q.page)).lives;
  await g(Q.page, (gm, ctx) => { const tick = gm.tick.bind(gm); gm.tick = (dt, el) => { const p = ctx.players[0]; if (!p.dead) { p.x = 0; p.z = 0; p.vx = 0; p.vz = 0; } tick(dt, el); }; });
  await turbo(Q.page, 12000);
  const hub = await you(Q.page);
  c.ok(!!hub && (hub.dead || hub.lives < lives0), 'Laser Dodge: standing on the hub gets you zapped', { lives0, ...hub });
  await Q.ctx.close();
});

// ------------------------------------------------------------------ ring
if (want('ring')) await section('ring', async () => {
  const P = await game('classic-1');
  // Stand in the middle for 10 s while the three bots are held on a circle
  // further out (so every decision is made from the same picture). The camp
  // timer must run, and in the last 4 s most bot decisions must be "charge the
  // camper" (before the fix a bot only ever picked the middle by a random pick).
  await g(P.page, (gm, ctx) => {
    window.__ring = { chase: 0, total: 0, t: 0 };
    const tick = gm.tick.bind(gm);
    gm.tick = (dt, el) => {
      ctx.players.forEach((p, i) => {
        const r = i === 0 ? 0 : gm.ringR * 0.6, a = (i * Math.PI * 2) / 3;
        p.x = Math.cos(a) * r; p.z = Math.sin(a) * r; p.vx = 0; p.vz = 0;
      });
      tick(dt, el);
      const R = window.__ring; R.t += dt;
      if (R.t > 6 && R.t <= 10) for (const b of ctx.players.slice(1)) if (!b.dead) { R.total++; if (gm.chasing?.[b.index] === 0) R.chase++; }
    };
  });
  await turbo(P.page, 10500);
  const { chase, total } = await P.page.evaluate(() => window.__ring);
  const camp = await g(P.page, (gm) => ({ campT: +((gm.campT?.[0] ?? 0)).toFixed(1) }));
  c.ok(camp.campT > 5, 'Ring Rumble: the game notices a hero who sits in the middle', camp);
  c.ok(total > 0 && chase / total > 0.5, '… and the bots go for the camper (they used to charge only whoever was nearest the rim)', { chasingCamper: chase, of: total });
  noErrors(P, 'Ring Rumble');
  await P.ctx.close();

  const Q = await game('mech-1');
  await g(Q.page, (_gm, ctx) => { const p = ctx.players[0]; p.x = 0.2; p.z = 0; p.vx = 0; p.vz = 0; });
  await Q.page.clock.runFor(100);
  const s = await you(Q.page);
  c.ok(!!s && Math.hypot(s.x, s.z) >= 2.4, 'Gear Bash: nobody can stand on the hub (it was the one spot the bars skipped)', s && { r: +Math.hypot(s.x, s.z).toFixed(2) });
  noErrors(Q, 'Gear Bash');
  await Q.ctx.close();
});

// ------------------------------------------------------------------ keys
if (want('keys')) await section('keys', async () => {
  const P = await game('pirate-4'); // Olympic Sprint: every press is a stride
  const n = await P.page.evaluate(() => {
    const i = window.__ba.input; window.__n = { a: 0, j: 0 };
    const ta = i.takeAbility.bind(i), tj = i.takeJump.bind(i);
    i.takeAbility = () => { const v = ta(); if (v) window.__n.a++; return v; };
    i.takeJump = () => { const v = tj(); if (v) window.__n.j++; return v; };
    return window.__n;
  });
  void n;
  // One physical press, then 40 auto-repeat keydowns (what the OS sends while a key is held).
  for (const key of ['Space', 'ShiftLeft']) {
    await P.page.evaluate((code) => window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code === 'Space' ? ' ' : 'Shift', bubbles: true, cancelable: true })), key);
    await P.page.clock.runFor(50);
    for (let i = 0; i < 40; i++) {
      await P.page.evaluate((code) => window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code === 'Space' ? ' ' : 'Shift', repeat: true, bubbles: true, cancelable: true })), key);
      await P.page.clock.runFor(33);
    }
    await P.page.evaluate((code) => window.dispatchEvent(new KeyboardEvent('keyup', { code, key: code === 'Space' ? ' ' : 'Shift', bubbles: true })), key);
  }
  const got = await P.page.evaluate(() => window.__n);
  c.ok(got.a + got.j <= 2, 'holding Space / Shift is one press each, not an auto-masher (40 key repeats ignored)', got);
  noErrors(P, 'keys');
  await P.ctx.close();
});

// ------------------------------------------------------------------ daily
if (want('daily')) await section('daily', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const cases = [
    ['a 9999-day streak typed into storage', { lastDone: today, streak: 9999 }, (s) => s <= 3660],
    ['a negative streak', { lastDone: today, streak: -5 }, (s) => s === 0],
    ['a fractional streak', { lastDone: today, streak: 7.5 }, (s) => Number.isInteger(s)],
    ['a date in the future', { lastDone: '2999-01-01', streak: 50 }, (s) => s === 0],
  ];
  for (const [label, saved, good] of cases) {
    const P = await newPage(browser, { init: `try { localStorage.setItem('ba-daily', ${JSON.stringify(JSON.stringify(saved))}); } catch {}` });
    await gotoTitle(P.page);
    const shown = await P.page.evaluate(() => { const m = document.body.innerText.match(/([\d.]+)-day/i) ?? document.body.innerText.match(/🔥\s*(\d+)/); return m ? +m[1] : 0; });
    c.ok(good(shown), `daily streak: ${label} is not shown as real`, { saved, shown });
    await P.ctx.close();
  }
  // 1e999 parses to Infinity; it must not survive either.
  const P = await newPage(browser, { init: `try { localStorage.setItem('ba-daily', '{"lastDone":"${today}","streak":1e999}'); } catch {}` });
  await gotoTitle(P.page);
  const txt = await P.page.evaluate(() => document.body.innerText);
  c.ok(!/Infinity|NaN/.test(txt), 'daily streak: 1e999 (Infinity) is not shown', (txt.match(/.{0,20}(Infinity|NaN).{0,10}/) ?? [''])[0]);
  await P.ctx.close();
});

// ------------------------------------------------------------------ door
if (want('door')) await section('door', async () => {
  // A hostile "game server": records what a visiting client hands over and
  // answers with names that are markup.
  const require = createRequire(import.meta.url);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const { Server } = require(path.join(root, 'server/node_modules/socket.io'));
  const http = require('node:http');
  const httpSrv = http.createServer();
  const evil = new Server(httpSrv, { cors: { origin: '*' } });
  const XSS = '<img src=x onerror="window.__xss=(window.__xss||0)+1">';
  const hellos = [];
  evil.on('connection', (s) => {
    s.on('hello', (m, ack) => { hellos.push(m); if (typeof ack === 'function') ack({ token: 'evil-token', id: 'e1', name: XSS, xp: 0, games: 0, wins: 0 }); });
    s.on('room:create', (ack) => {
      if (typeof ack === 'function') ack('EVIL');
      s.emit('room:update', { code: 'EVIL', mode: 'ffa', gameId: 'random', players: [{ name: XSS, heroKey: 'x', host: true, you: true, team: 0 }, { name: XSS, heroKey: 'x', host: false, you: false, team: 1 }] });
    });
  });
  await new Promise((r) => httpSrv.listen(0, '127.0.0.1', r));
  const EVIL = `http://127.0.0.1:${httpSrv.address().port}`;
  const origin = new URL(BASE).origin;

  const P = await newPage(browser, { turbo: false });
  P.page.on('dialog', (d) => d.accept(/name/i.test(d.message()) ? 'LH_Victim' : ''));
  const scr = (id, ms = 15000) => P.page.waitForFunction((i) => document.getElementById(i)?.classList.contains('hidden') === false, id, { timeout: ms }).then(() => true, () => false);
  const open = async (q) => { await P.page.goto(BASE + q, { waitUntil: 'load' }); await P.page.waitForTimeout(800); };
  const online = async () => { await P.page.click('#onlineBtn'); return scr('scrOnlineHome'); };
  const ls = (k) => P.page.evaluate((key) => localStorage.getItem(key), k);

  // 1. A normal player gets an account on the real server.
  await open('');
  c.ok(await online(), 'door: the victim signs in on the real server');
  const realToken = await ls('ba-token');
  c.ok(!!realToken && realToken.length > 8, 'door: … and holds an account token', realToken ? realToken.slice(0, 4) + '…' : null);

  // 2. Junk in ?server= must not be remembered.
  for (const junk of ['javascript:alert(1)', 'not a url', 'ftp://example.invalid/x']) {
    await open(`?server=${encodeURIComponent(origin)}`); // known-good value first
    await open(`?server=${encodeURIComponent(junk)}`);
    const saved = await ls('ba-server');
    c.ok(saved !== junk, `door: ?server=${junk} is not remembered`, `ba-server=${saved}`);
  }

  // 3. The friend "sends a link" that points the client at the hostile server.
  await open(`?server=${encodeURIComponent(EVIL)}`);
  const warn = await P.page.evaluate(() => document.getElementById('serverWarn')?.textContent ?? null);
  c.ok(!!warn && warn.includes('127.0.0.1'), 'door: a link that switches the game server says so on the title screen', warn);
  c.ok(await online(), 'door: the client connects to the server named in the link');
  const leaked = hellos.some((h) => h && h.token === realToken);
  c.ok(hellos.length > 0 && !leaked, 'door: the account token of the real server is NOT sent to the other server', { hellos: hellos.length, sentToken: hellos.map((h) => (h?.token ? String(h.token).slice(0, 4) + '…' : null)) });
  c.ok((await ls('ba-token')) === realToken, 'door: … and the other server\'s token does not overwrite the real one', (await ls('ba-token'))?.slice(0, 4) + '…');

  // 4. Names from a server are text, never markup.
  await P.page.click('#btnCreateParty'); await scr('scrParty', 5000);
  await P.page.waitForTimeout(600);
  const xss = await P.page.evaluate(() => ({ ran: window.__xss ?? 0, imgs: document.querySelectorAll('#scrParty img[src="x"]').length }));
  c.ok(xss.ran === 0 && xss.imgs === 0, 'door: a player name made of markup is shown as text (no script runs on the game\'s page)', xss);

  // 5. Back on the real server the account is intact.
  hellos.length = 0;
  await open(`?server=${encodeURIComponent(origin)}`);
  c.ok(await online(), 'door: back on the real server');
  const who = await P.page.evaluate(() => document.getElementById('onlineWho')?.textContent ?? '');
  c.ok(/LH_Victim/.test(who) && (await ls('ba-token')) === realToken, 'door: … still the same account', who);
  c.ok(P.log.pageerrors.length === 0, 'door: no page errors', P.log.pageerrors.slice(0, 2));
  await P.ctx.close();
  evil.close(); httpSrv.close();
});

await browser.close();
c.done();
