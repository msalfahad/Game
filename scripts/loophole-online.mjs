// Loophole regression test for the ONLINE server (round 3, "loophole hunter").
// Plays the cheater with plain sockets: no browser needed.
//
//   npm run build && (cd server && npm run build)
//   FORCE_GAME=pirate-2 BA_HOLD_SEC=5 BA_CARD_SEC=1 BA_GAME_RESULT_SEC=1 BA_AFK_SEC=0 MAX_CONN_PER_IP=2000 \
//     PORT=3031 DATA_DIR=/tmp/ba-loophole node server/dist/index.js &
//   node scripts/loophole-online.mjs http://localhost:3031            # all checks, ~2 min
//   node scripts/loophole-online.mjs http://localhost:3031 quit,dupe  # only some
//
// The server MUST run with FORCE_GAME=pirate-2 (Sinking Ship: an idle player is
// out in ~10 s, so a whole game fits in seconds). Use a throw-away DATA_DIR.
// Results are recorded when a PARTY (5 games) ends, so the short card / result
// times keep a party under a minute; BA_AFK_SEC=0 keeps idle tabs seated as
// "humans"; the connection cap is lifted because every cheat here comes from one address.
//
// Output, one line per check:
//   PASS  the hole is closed
//   FAIL  a hole that was fixed in round 3 is open again        -> exit code 1
//   OPEN  a proven hole that is NOT fixed yet (see docs/team/round-3/loopholes.md);
//         printed with the measured numbers, does not fail the run
import { io } from 'socket.io-client';

const URL_ = process.argv[2] ?? 'http://localhost:3031';
const ONLY = process.argv[3] ? new Set(process.argv[3].split(',')) : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0, open = 0;
const line = (tag, name, detail) => console.log(`${tag}  ${name}${detail ? '  — ' + detail : ''}`);
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; line(ok ? 'PASS' : 'FAIL', name, detail); };
/** A hole that is known and not fixed: reported, never a failure. `closed` = it got fixed meanwhile. */
const known = (name, closed, detail = '') => { closed ? pass++ : open++; line(closed ? 'PASS' : 'OPEN', name, detail); };
const want = (k) => !ONLY || ONLY.has(k);

const all = [];
/** Connect + sign in. Returns { s, w (welcome), ev (event log), once(event) }. */
function mk(name, opts = {}) {
  return new Promise((res, rej) => {
    const s = io(URL_, { transports: ['websocket'], reconnection: false, forceNew: true });
    all.push(s);
    const ev = [];
    const waiters = [];
    s.onAny((e, m) => {
      if (e !== 'state') ev.push([e, m]);
      for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].e === e && (!waiters[i].f || waiters[i].f(m))) { waiters[i].res(m); waiters.splice(i, 1); }
    });
    const once = (e, ms = 20000, f = null) => new Promise((r2) => {
      const w = { e, f, res: r2 };
      waiters.push(w);
      setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); r2(null); } }, ms);
    });
    const t = setTimeout(() => rej(new Error('connect timeout ' + name)), 8000);
    s.on('connect', () => s.emit('hello', { name, token: opts.token, tv: opts.tv }, (w) => { clearTimeout(t); res({ s, w, ev, once, name }); }));
    s.on('connect_error', (e) => { clearTimeout(t); rej(e); });
  });
}
const ask = (c, event, ...args) => new Promise((r) => { const t = setTimeout(() => r(undefined), 4000); c.s.emit(event, ...args, (v) => { clearTimeout(t); r(v); }); });
/** Fresh stats of an account: sign in again with its token. */
async function stats(token) { const c = await mk(undefined, { token }); const w = c.w; c.s.close(); return w; } // no name = no rename
/** Keep a player alive on the Sinking Ship: walk a big square so no plank is held for 2 s. */
function walker(c) {
  let seq = 0; const t0 = Date.now();
  const iv = setInterval(() => {
    const k = Math.floor((Date.now() - t0) / 900) % 4;
    const d = [[1, 0], [0, 1], [-1, 0], [0, -1]][k];
    c.s.emit('input', { seq: ++seq, ax: d[0] * 0.75, ay: d[1] * 0.75 });
  }, 33);
  return () => clearInterval(iv);
}
/** Play a whole party: results are recorded when the party ends, not after each game. */
async function playParty(c, ms = 300000) { const stop = walker(c); const end = await c.once('series:end', ms); stop(); await sleep(400); return end; }
const board = async () => (await (await fetch(URL_ + '/leaderboard')).json()).rows;

// ---------------------------------------------------------------------------
// 1. Quitting a game you are losing must cost something.
if (want('quit')) {
  const a = await mk('Quitter');
  a.s.emit('queue:join');
  const st = await a.once('match:start', 15000);
  await sleep(1500);            // the game is running, the player sees it going badly…
  a.s.emit('series:leave');     // …and bails (same as the ✕ button)
  await sleep(600);
  a.s.close();
  const after = await stats(a.w.token);
  check('leaving a running game is recorded as a played game (a loss)', !!st && after.games >= 1 && after.wins === 0,
    `games=${after.games} wins=${after.wins} after quitting mid-game`);

  // The same by simply closing the tab.
  const b = await mk('TabCloser');
  b.s.emit('queue:join');
  await b.once('match:start', 15000);
  await sleep(1200);
  b.s.close();
  // A dropped connection keeps its seat for a while (it may be a Wi-Fi blip): the
  // loss is recorded when the game ends without them, or when the empty series closes.
  let afterB = await stats(b.w.token);
  for (let i = 0; i < 70 && afterB.games < 1; i++) { await sleep(1000); afterB = await stats(b.w.token); }
  check('closing the tab in a running game is recorded as a loss too', afterB.games >= 1 && afterB.wins === 0, `games=${afterB.games}`);

  // Leaving in the countdown BEFORE a game costs nothing (nothing was played).
  const c = await mk('EarlyBird');
  c.s.emit('queue:join');
  await c.once('series:next', 15000);
  c.s.emit('series:leave');
  await sleep(400);
  c.s.close();
  const afterC = await stats(c.w.token);
  check('leaving in the countdown before a game is free', afterC.games === 0, `games=${afterC.games}`);
}

// ---------------------------------------------------------------------------
// 2. One account in two seats (two tabs with the same saved token) must count once.
if (want('dupe')) {
  const main1 = await mk('Twin');
  const main2 = await mk('Twin', { token: main1.w.token });
  const idle1 = await mk('IdleOne'), idle2 = await mk('IdleTwo');
  const code = await ask(main1, 'room:create');
  main1.s.emit('room:mode', '2v2');
  const j2 = await ask(main2, 'room:join', code);
  let teamOk = true;
  if (j2) {
    main2.s.emit('room:team');                      // hop next to the first tab (team 0)
    await ask(idle1, 'room:join', code); await ask(idle2, 'room:join', code);
    await sleep(200);
    const ru = [...idle1.ev].reverse().find((e) => e[0] === 'room:update')?.[1];
    // make sure the two idle alts sit together on the other team
    const me = ru?.players.find((p) => p.you);
    if (me && me.team === 0) idle1.s.emit('room:team');
    await sleep(150);
    const ru2 = [...idle2.ev].reverse().find((e) => e[0] === 'room:update')?.[1];
    if (ru2?.players.find((p) => p.you)?.team === 0) idle2.s.emit('room:team');
    await sleep(200);
    const fin = [...main1.ev].reverse().find((e) => e[0] === 'room:update')?.[1];
    teamOk = !!fin && fin.players.filter((p) => p.team === 0).length === 2;
    // Since rooms can be re-joined, the newest connection of the host's account is the host.
    main1.s.emit('room:start'); main2.s.emit('room:start');
    await main1.once('match:start', 15000);
    const end = await playParty(main1);
    const after = await stats(main1.w.token);
    check('the same account seated twice is credited once per party', !!end && after.games === 1 && after.wins <= 1,
      `second tab joined the room; the party ${end ? 'ended' : 'DID NOT END'} → games=${after.games} wins=${after.wins} xp=${after.xp} (teams set: ${teamOk})`);
  } else {
    check('the same account cannot take a second seat in one room', true, 'second tab was refused');
  }
  for (const c of [main1, main2, idle1, idle2]) c.s.close();
  await sleep(300);
}

// ---------------------------------------------------------------------------
// 3. A stranger's TV must not be able to start (or silently watch) somebody's party.
if (want('tv')) {
  const host = await mk('PartyHost');
  const code = await ask(host, 'room:create');
  const tv = await mk('x', { tv: true });
  const att = await ask(tv, 'tv:join', code);
  tv.s.emit('room:start');
  const started = await host.once('series:next', 1500);
  known('a TV that did not open the room cannot start the match', !started,
    `stranger TV attached=${att?.ok}; ${started ? 'the host\'s lobby was force-started' : 'lobby still waiting'}`);
  host.s.close(); tv.s.close();

  // The living-room flow must still work: a room opened BY the TV starts from the TV.
  const tv2 = await mk('x', { tv: true });
  const code2 = await ask(tv2, 'tv:create');
  const phone = await mk('Phone');
  await ask(phone, 'room:join', code2);
  tv2.s.emit('room:start');
  const ok2 = await phone.once('series:next', 2500);
  check('a room opened by the TV can still be started from the TV', !!ok2);
  phone.s.close(); tv2.s.close();
  await sleep(200);
}

// ---------------------------------------------------------------------------
// 4. Names: nobody may be invisible or unreadable on the leaderboard.
if (want('names')) {
  const cases = [
    ['invisible Hangul fillers', '\u3164\u3164\u3164\u3164', (n) => /^Basher\d+$/.test(n)],
    ['half-width filler + spaces', '\uFFA0 \u115F \u1160', (n) => /^Basher\d+$/.test(n)],
    ['zalgo (stacked marks)', 'Z' + '\u0336\u0335\u0334\u0333\u0332\u0331\u0330\u032f\u032e\u032d\u032c\u032b\u032a\u0329\u0328', (n) => (n.match(/\p{M}/gu) ?? []).length <= 4],
    ['full-width look-alike', '\uFF21\uFF44\uFF4D\uFF49\uFF4E', (n) => n === 'Admin'],
    ['markup', '<img src=x onerror=alert(1)>', (n) => !/[<>&"']/.test(n)],
    ['very long', 'A'.repeat(5000), (n) => Array.from(n).length <= 16],
    ['Arabic stays', '\u0645\u062d\u0645\u062f', (n) => n === '\u0645\u062d\u0645\u062f'],
    ['Arabic with harakat stays', '\u0645\u064f\u062d\u064e\u0645\u0651\u064e\u062f', (n) => n.normalize('NFC') === '\u0645\u064f\u062d\u064e\u0645\u0651\u064e\u062f'.normalize('NFC')],
  ];
  for (const [label, raw, ok] of cases) {
    const c = await mk(raw);
    check(`name filter: ${label}`, ok(c.w.name), JSON.stringify(c.w.name));
    c.s.close();
  }
  // Renaming an existing account goes through the same filter.
  const r = await mk('Renamer');
  const r2 = await mk('\u3164\u3164', { token: r.w.token });
  check('renaming to an invisible name is ignored', r2.w.name === 'Renamer', JSON.stringify(r2.w.name));
  const r3 = await mk('\u0645\u062d\u0645\u062f', { token: r.w.token });
  check('renaming to an Arabic name works', r3.w.name === '\u0645\u062d\u0645\u062f', JSON.stringify(r3.w.name));
  r.s.close(); r2.s.close(); r3.s.close();
  // Two different accounts may still show the same name (no unique names yet).
  const i1 = await mk('TopPlayer'), i2 = await mk('TopPlayer');
  known('two accounts cannot show the identical name (impersonation)', i1.w.name !== i2.w.name, `both signed in as "${i1.w.name}" / "${i2.w.name}"`);
  i1.s.close(); i2.s.close();
}

// ---------------------------------------------------------------------------
// 5. What the server must keep refusing (round-1 guard) — tried again here.
if (want('guard')) {
  const a = await mk('Prober');
  // inputs with no match, garbage payloads, giant numbers: must not disconnect or crash
  for (const p of [null, 0, 'x', [], { ax: 1e308, ay: -1e308 }, { ax: NaN }, { seq: {} }, { ax: '1', ay: [1] }, { __proto__: { ax: 1 } }, 'A'.repeat(15000)]) a.s.emit('input', p);
  for (const e of ['room:join', 'tv:join', 'hero', 'room:mode', 'room:game', 'reaction']) for (const p of [null, {}, [], 12, 'A'.repeat(15000), { toString: 1 }]) a.s.emit(e, p);
  await sleep(400);
  check('garbage payloads on every event: socket stays up, server alive', a.s.connected && (await fetch(URL_ + '/healthz')).ok);
  // a 4-seat room refuses a fifth; a started room is gone
  const code = await ask(a, 'room:create');
  const m = []; for (let i = 0; i < 3; i++) { const c = await mk('M' + i); await ask(c, 'room:join', code); m.push(c); }
  const fifth = await mk('Fifth');
  check('a full room refuses a fifth player', (await ask(fifth, 'room:join', code)) === null);
  // non-host cannot start, change mode or game
  m[0].s.emit('room:start'); m[0].s.emit('room:mode', '2v2'); m[0].s.emit('room:game', 'classic-1');
  const early = await a.once('series:next', 700);
  const ru = [...a.ev].reverse().find((e) => e[0] === 'room:update')?.[1];
  check('a guest cannot start the room or change its mode / game', !early && ru?.mode === 'ffa' && ru?.gameId === 'random');
  a.s.emit('room:start');
  await a.once('match:start', 15000);
  check('a started room cannot be joined', (await ask(fifth, 'room:join', code)) === null);
  // a second hello on the same socket must not swap the seated account
  const w2 = await ask(m[1], 'hello', { name: 'Hijack', token: a.w.token });
  check('a second hello cannot swap the seated account', w2?.id === m[1].w.id);
  // input flood far above 30 Hz: the sim is tick-based, so no extra speed. Measure it.
  const fast = m[2];
  let me = null, n = 0, d0 = null, d1 = null, t0 = 0;
  fast.s.on('state', (sm) => { const slot = fast.ev.find((e) => e[0] === 'match:start')?.[1].youSlot; me = sm.players[slot]; });
  await sleep(300);
  const flood = setInterval(() => { for (let i = 0; i < 20; i++) fast.s.emit('input', { seq: ++n, ax: 1, ay: 0 }); }, 10); // 2000 Hz
  await sleep(250); d0 = me?.[1]; t0 = Date.now();
  await sleep(700); d1 = me?.[1];
  clearInterval(flood);
  const speed = d0 != null && d1 != null ? Math.abs(d1 - d0) / ((Date.now() - t0) / 1000) : NaN;
  check('2000 inputs/s move a player no faster than the walking limit (~15.4 u/s)', !(speed > 17.5), `measured ${speed.toFixed(1)} u/s; socket ${fast.s.connected ? 'still connected' : 'closed for flooding'}`);
  // a TV-mode viewer can never act as a player
  const tv = await mk('x', { tv: true });
  tv.s.emit('queue:join');
  const q = await tv.once('queue:update', 600);
  const rc = await ask(tv, 'room:create');
  check('a TV viewer cannot queue or create a player room', !q && rc === null);
  // voting twice counts once (votes are a set of seats) — checked on the wire after the series
  for (const c of [a, ...m, fifth, tv]) c.s.close();
  await sleep(300);
}

// ---------------------------------------------------------------------------
// 6. Known, proven, NOT fixed (policy decisions for the online developer).
if (want('farm')) {
  // 6a. One phone + three idle tabs: the idle seats are "humans", the wins are real.
  const main = await mk('Farmer');
  const alts = [await mk('AltA'), await mk('AltB'), await mk('AltC')];
  const code = await ask(main, 'room:create');
  for (const c of alts) await ask(c, 'room:join', code);
  main.s.emit('room:start');
  await main.once('match:start', 15000);
  const t0 = Date.now();
  const end = await playParty(main);
  const after = await stats(main.w.token);
  const rows = await board();
  known('wins against your own idle tabs do not reach the leaderboard', after.wins === 0,
    `1 phone + 3 idle tabs: party ${end ? 'over' : 'DID NOT END'} in ${((Date.now() - t0) / 1000).toFixed(0)} s, account games=${after.games} wins=${after.wins} on the top-10 board=${rows.some((r) => r.name === 'Farmer')}`);
  for (const c of [main, ...alts]) c.s.close();
  await sleep(300);

  // 6b. Quick Play alone = 3 bots; every win counts the same as a win against people.
  const solo = await mk('SoloBot');
  solo.s.emit('queue:join');
  await solo.once('match:start', 15000);
  const end2 = await playParty(solo);
  const st2 = await stats(solo.w.token);
  known('games against bots only are kept off the ranked leaderboard', st2.games === 0,
    `solo party against three bots ${end2 ? 'finished' : 'DID NOT END'}; account games=${st2.games} wins=${st2.wins} xp=${st2.xp}`);
  solo.s.close();
}

if (want('codes')) {
  // 6c. Room codes: 24^4 = 331,776. The guess limit is per SOCKET (8 + 0.5/s) and sockets are free.
  const victims = [];
  for (let i = 0; i < 12; i++) { const v = await mk('V' + i); v.code = await ask(v, 'room:create'); victims.push(v); }
  const N = 250, t0 = Date.now();
  const socks = await Promise.all(Array.from({ length: N }, () => mk('g')));
  let tried = 0, hit = null;
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const rnd = () => Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * 24)]).join('');
  const deadline = Date.now() + 12000;
  await Promise.all(socks.map(async (c) => {
    while (!hit && Date.now() < deadline) {
      const code = rnd();
      const r = await ask(c, 'room:join', code);
      if (r === undefined) { await sleep(500); continue; } // over this socket's limit: wait for the refill
      tried++;
      if (r) hit = r;
    }
  }));
  const sec = (Date.now() - t0) / 1000;
  const perRoom = 331776 / victims.length;
  known('room codes cannot be guessed at speed from one machine', tried / sec < 20,
    `${N} sockets from one machine made ${tried} guesses in ${sec.toFixed(1)} s (${(tried / sec).toFixed(0)}/s); with ${victims.length} open rooms a stranger lands in one every ~${(perRoom / (tried / sec)).toFixed(0)} s${hit ? ` — and did: joined room ${hit} uninvited` : ''}`);
  for (const c of [...socks, ...victims]) c.s.close();
  await sleep(500);
}

for (const s of all) s.close();
console.log(`\n${pass} passed, ${fail} failed, ${open} known-open`);
process.exit(fail ? 1 : 0);
