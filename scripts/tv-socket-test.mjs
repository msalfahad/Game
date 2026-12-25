// Socket-level regression test for TV mode (big-screen spectator), for the
// normal online flow it must not disturb, and (sections I–M, round 2) for seat
// reclaim after a drop, party rooms that keep their code, late join, a TV
// re-attaching to a running series and the ping probe. No browser needed.
//
//   npm run build && (cd server && npm run build)      # once
//   node scripts/tv-socket-test.mjs                     # spawns its own server on a free port
//   node scripts/tv-socket-test.mjs http://host:port    # or test a server that is already running
//
// The spawned server runs with FORCE_GAME (default pirate-2, the shortest game)
// so a whole best-of-5 series, the rematch vote and the "everyone left" path
// finish in about a minute. Against an external server the series part can take
// up to 8 minutes (5 full-length games); TV_TEST_SERIES_MS sets the wait, default 500000.
// Sections I–M need a long game and short hold timers, so the script spawns a
// second server for them (FORCE_GAME=classic-1); against an external server the
// checks that depend on those timers are reported as SKIP.
//
// Exit code 0 = every check passed.

import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { io } from 'socket.io-client';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SERIES_MS = Number(process.env.TV_TEST_SERIES_MS ?? 500000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0, skipped = 0;
const skip = (name, why) => { skipped++; console.log(`SKIP  ${name}  — ${why}`); };
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

// --- server ------------------------------------------------------------------
let child = null;
const children = [];
const EXTERNAL = !!process.argv[2];
let URL_ = process.argv[2];
async function spawnServer(env) {
  const entry = join(ROOT, 'server', 'dist', 'index.js');
  const port = await freePort();
  const ch = spawn(process.execPath, [entry], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), 'tvtest-')), ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  children.push(ch);
  await new Promise((res, rej) => {
    ch.stdout.on('data', (d) => { if (String(d).includes('bash-arena server')) res(); });
    ch.on('exit', (c) => rej(new Error('server exited ' + c)));
    setTimeout(() => rej(new Error('server did not start')), 15000);
  });
  return `http://localhost:${port}`;
}
async function freePort() {
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); });
  });
}
if (!URL_) {
  const entry = join(ROOT, 'server', 'dist', 'index.js');
  if (!existsSync(entry)) { console.error('Build the server first: (cd server && npm run build)'); process.exit(2); }
  const port = await freePort();
  child = spawn(process.execPath, [entry], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), 'tvtest-')), FORCE_GAME: process.env.TV_TEST_GAME ?? 'pirate-2', BA_RESULTS_SEC: '8', BA_AFK_SEC: '0', BA_CARD_SEC: '2', BA_GAME_RESULT_SEC: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  URL_ = `http://localhost:${port}`;
  await new Promise((res, rej) => {
    child.stdout.on('data', (d) => { if (String(d).includes('bash-arena server')) res(); });
    child.on('exit', (c) => rej(new Error('server exited ' + c)));
    setTimeout(() => rej(new Error('server did not start')), 15000);
  });
}
console.log('testing', URL_);

// --- client helper -------------------------------------------------------------
const all = [];
function client(tag, { tv = false, url = URL_, token, sid, resume } = {}) {
  const s = io(url, { transports: ['websocket'], reconnection: false });
  const c = { tag, s, events: [], last: {}, counts: {}, ticks: [], acks: new Set(), me: null, firstStateAt: 0, t0: Date.now() };
  s.onAny((ev, msg) => {
    c.counts[ev] = (c.counts[ev] ?? 0) + 1;
    c.last[ev] = msg;
    if (ev === 'state') { c.ticks.push(msg.tick); c.acks.add(msg.ack); c.firstStateAt ||= Date.now(); }
    else c.events.push(ev);
  });
  c.ready = new Promise((res, rej) => {
    s.on('connect', () => s.emit('hello', tv ? { name: 'TV', tv: true } : { name: tag, token, sid, resume }, (w) => { c.me = w; res(w); }));
    s.on('connect_error', rej);
  });
  c.ask = (ev, ...args) => new Promise((res) => {
    const t = setTimeout(() => res('__timeout__'), 3000);
    s.emit(ev, ...args, (v) => { clearTimeout(t); res(v); });
  });
  c.waitFor = (ev, ms = 8000, pred = () => true) => new Promise((res) => {
    const t = setTimeout(() => { s.off(ev, h); res(null); }, ms);
    const h = (m) => { if (!pred(m)) return; clearTimeout(t); s.off(ev, h); res(m ?? true); };
    s.on(ev, h);
  });
  c.close = () => s.close();
  all.push(c);
  return c;
}
const names = (m) => (m?.players ?? []).map((p) => p.name).join(',');

try {
  // ===== A. TV lobby ===========================================================
  const tv = client('TV', { tv: true });
  const w = await tv.ready;
  check('A1 welcome announces the tv feature', Array.isArray(w.features) && w.features.includes('tv'));
  check('A2 TV gets a throwaway identity, not a player account', w.name === 'TV' && String(w.token).startsWith('tv-'));
  check('A3 localhost TV is told the LAN address for its QR (or none on a host without one)',
    w.lanUrl === undefined || /^http:\/\/\d+\.\d+\.\d+\.\d+:\d+$/.test(w.lanUrl), String(w.lanUrl));

  const upd0 = tv.waitFor('room:update');
  const code = await tv.ask('tv:create');
  check('A4 tv:create returns a 4-letter code', /^[A-Z]{4}$/.test(code), String(code));
  const u0 = await upd0;
  check('A5 TV lobby starts empty with tv:1', !!u0 && u0.players.length === 0 && u0.tv === 1 && u0.code === code);

  check('A6 a screen can never be seated (room:join)', (await tv.ask('room:join', code)) === null);
  check('A7 a screen cannot make a player room (room:create)', (await tv.ask('room:create')) === null);
  tv.s.emit('queue:join');
  await sleep(300);
  check('A8 a screen cannot enter quick play', !tv.counts['queue:update']);
  tv.s.emit('room:start');
  await sleep(200);
  check('A9 TV cannot start an empty room', !tv.counts['series:next']);

  const p1 = client('Sara'), p2 = client('Dad');
  await p1.ready; await p2.ready;
  check('A10 a player session cannot use tv:create', (await p1.ask('tv:create')) === null);
  let up = tv.waitFor('room:update');
  check('A11 phone 1 joins the TV room by code', (await p1.ask('room:join', code)) === code);
  let u = await up;
  check('A12 first phone in is the host', !!u && u.players.length === 1 && u.players[0].host === true && u.players[0].name === 'Sara');
  check('A13 TV is nobody in the list (no "you")', !!u && u.players.every((p) => !p.you));
  up = tv.waitFor('room:update');
  await p2.ask('room:join', code.toLowerCase());
  u = await up;
  check('A14 second phone joins (lower-case code ok), still one host', !!u && u.players.length === 2 && u.players.filter((p) => p.host).length === 1 && u.players[0].host);
  check('A15 invite joiners get different heroes', !!u && new Set(u.players.map((p) => p.heroKey)).size === 2, u?.players.map((p) => p.heroKey).join(','));
  check('A16 phones are told a TV is attached', p1.last['room:update']?.tv === 1 && p1.last['room:update'].players.some((p) => p.you));

  const p3 = client('Kid3'), p4 = client('Kid4'), p5 = client('Late5');
  await Promise.all([p3.ready, p4.ready, p5.ready]);
  await p3.ask('room:join', code);
  up = tv.waitFor('room:update', 3000, (m) => m.players.length === 4);
  await p4.ask('room:join', code);
  u = await up;
  check('A17 four phones seat, four different heroes', !!u && new Set(u.players.map((p) => p.heroKey)).size === 4, u?.players.map((p) => p.heroKey).join(','));
  check('A18 a fifth phone is refused (TV takes no seat, limit stays 4)', (await p5.ask('room:join', code)) === null);
  up = tv.waitFor('room:update', 3000, (m) => m.players.length === 2);
  p3.close(); p4.close(); p5.close();
  u = await up;
  check('A19 phones leaving updates the TV', !!u && names(u) === 'Sara,Dad');

  p2.s.emit('room:start');
  await sleep(300);
  check('A20 a non-host phone cannot start', !tv.counts['series:next']);

  // ===== B. match as a viewer ====================================================
  const sn = tv.waitFor('series:next');
  const msTv = tv.waitFor('match:start', 12000), msP1 = p1.waitFor('match:start', 12000), msP2 = p2.waitFor('match:start', 12000);
  p1.s.emit('room:start');
  const next = await sn;
  check('B1 host starts: TV gets series:next with both names', !!next && next.gameNum === 1 && next.players.filter((p) => !p.bot).length === 2);
  const [mt, m1, m2] = await Promise.all([msTv, msP1, msP2]);
  check('B2 TV gets match:start as a viewer (youSlot -1)', !!mt && mt.youSlot === -1, String(mt?.youSlot));
  check('B3 phones keep their seats (slots 0 and 1)', m1?.youSlot === 0 && m2?.youSlot === 1);
  check('B4 TV sees the same game and players as the phones', !!mt && !!m1 && mt.gameId === m1.gameId && JSON.stringify(mt.players) === JSON.stringify(m1.players));
  check('B5 the room keeps its code while the series runs (round 2: rooms last all evening)', (await p1.ask('room:join', code)) === code);

  tv.ticks.length = 0; p1.ticks.length = 0;
  // Things a screen must not be able to do.
  for (let i = 0; i < 20; i++) tv.s.emit('input', { seq: i + 1, ax: 1, ay: 1, ult: true, jump: true });
  tv.s.emit('reaction', '😂');
  tv.s.emit('rematch:vote');
  await sleep(1500);
  const tvTicks = new Set(tv.ticks);
  const lo = Math.max(tv.ticks[0], p1.ticks[0]), hi = Math.min(tv.ticks.at(-1), p1.ticks.at(-1));
  const inWin = (arr) => arr.filter((t) => t >= lo && t <= hi);
  check('B6 TV receives state at the player rate', tv.ticks.length >= 25 && Math.abs(inWin(tv.ticks).length - inWin(p1.ticks).length) <= 2, `tv ${tv.ticks.length} vs phone ${p1.ticks.length} in 1.5 s`);
  check('B7 exactly one state per tick for the TV (no duplicates)', tvTicks.size === tv.ticks.length);
  check('B8 same tick numbers as a player', inWin(p1.ticks).every((t) => tvTicks.has(t)));
  check('B9 viewer states carry ack 0', tv.acks.size === 1 && tv.acks.has(0));
  check('B10 TV reactions are ignored', !p1.counts['reaction:show']);
  const rs = tv.waitFor('reaction:show', 2000);
  p2.s.emit('reaction', 'GG');
  const r = await rs;
  check('B11 phone reactions reach the TV', !!r && r.slot === 1 && r.emoji === 'GG');

  // ===== C. series end + rematch without the TV =================================
  const t0 = Date.now();
  const end = await tv.waitFor('series:end', SERIES_MS);
  if (!end) {
    check('C1 series:end reaches the TV', false, `not within ${SERIES_MS} ms — run against a FORCE_GAME=pirate-2 server or raise TV_TEST_SERIES_MS`);
  } else {
    check('C1 series:end reaches the TV', true, `${Math.round((Date.now() - t0) / 1000)} s, ${tv.counts['match:end']} games`);
    check('C2 TV saw every match:end and intermission the phones saw',
      tv.counts['match:end'] === p1.counts['match:end'] && tv.counts['series:next'] === p1.counts['series:next'] && tv.counts['match:start'] === p1.counts['match:start'],
      `tv ${tv.counts['match:end']}/${tv.counts['series:next']} phone ${p1.counts['match:end']}/${p1.counts['series:next']}`);
    await sleep(200);
    tv.s.emit('rematch:vote');
    await sleep(300);
    check('C3 a TV vote does nothing', !p1.counts['rematch:update']);
    let ru = tv.waitFor('rematch:update');
    p1.s.emit('rematch:vote');
    let rm = await ru;
    check('C4 rematch needs only the 2 phones (TV not counted)', !!rm && rm.humanSlots.length === 2 && rm.votedSlots.length === 1, JSON.stringify(rm));
    const sn2tv = tv.waitFor('series:next', 5000), sn2p = p1.waitFor('series:next', 5000);
    p2.s.emit('rematch:vote');
    const [n2tv, n2p] = await Promise.all([sn2tv, sn2p]);
    check('C5 both phones voted: a new series starts without waiting for the TV', !!n2p && n2p.gameNum === 1);
    check('C6 the TV follows the rematch', !!n2tv && n2tv.gameNum === 1 && !tv.counts['tv:closed']);
    const ms2 = await tv.waitFor('match:start', 12000);
    check('C7 TV is still a viewer in the rematch', !!ms2 && ms2.youSlot === -1);

    // Everyone leaves: the series closes, the TV is told and can open a new lobby.
    const closed = tv.waitFor('tv:closed', 4000);
    p1.s.emit('series:leave');
    await sleep(200);
    check('C8 one phone leaving does not close the TV', !tv.counts['tv:closed']);
    p2.s.emit('series:leave');
    check('C9 all phones left: TV gets tv:closed', !!(await closed));
    await sleep(200);
    const lob = tv.last['room:update'];
    check('C9b and its room is a lobby again under the SAME code (round 2)', !!lob && lob.code === code && lob.phase === 'lobby' && lob.players.length === 0, JSON.stringify(lob));
    const code2 = await tv.ask('tv:create');
    check('C10 TV can open a fresh lobby', /^[A-Z]{4}$/.test(code2) && code2 !== code, String(code2));
    const before = tv.ticks.length;
    await sleep(400);
    check('C11 no more states after the series closed', tv.ticks.length === before);
  }
  tv.close(); p1.close(); p2.close();
  await sleep(200);

  // ===== D. TV starts with Enter; TV drops mid-match ============================
  {
    const tv2 = client('TV2', { tv: true }), a = client('Solo');
    await tv2.ready; await a.ready;
    const c2 = await tv2.ask('tv:create');
    await a.ask('room:join', c2);
    const sn3 = a.waitFor('series:next');
    tv2.s.emit('room:start');
    check('D1 the TV can start once a player is in (Enter on the TV)', !!(await sn3));
    await a.waitFor('match:start', 12000);
    await sleep(500);
    tv2.close();
    await sleep(300);
    a.ticks.length = 0;
    await sleep(1000);
    check('D2 TV disconnects mid-match: the match carries on for the phone', a.ticks.length >= 20, `${a.ticks.length} states in 1 s`);
    a.close();
  }

  // ===== E. TV leaves the lobby; players keep a normal party room ===============
  {
    const tv3 = client('TV3', { tv: true }), a = client('Ann'), b = client('Bob');
    await Promise.all([tv3.ready, a.ready, b.ready]);
    const c3 = await tv3.ask('tv:create');
    await a.ask('room:join', c3);
    const upA = a.waitFor('room:update', 3000, (m) => m.tv === 0);
    tv3.close();
    const ua = await upA;
    check('E1 TV leaves the lobby: room stays open, host unchanged', !!ua && ua.players.length === 1 && ua.players[0].host && ua.players[0].you);
    check('E2 friends can still join that code', (await b.ask('room:join', c3)) === c3);
    const sn4 = b.waitFor('series:next');
    a.s.emit('room:start');
    check('E3 and the host can start without any TV', !!(await sn4));
    a.close(); b.close();
  }

  // ===== F. host hand-over in a TV room; tv:join ================================
  {
    const tv4 = client('TV4', { tv: true }), a = client('Ann'), b = client('Bob');
    await Promise.all([tv4.ready, a.ready, b.ready]);
    const c4 = await tv4.ask('tv:create');
    await a.ask('room:join', c4);
    await b.ask('room:join', c4);
    let up4 = tv4.waitFor('room:update', 3000, (m) => m.players.length === 1);
    a.s.emit('room:leave');
    let u4 = await up4;
    check('F1 host leaves: the next phone becomes host', !!u4 && u4.players[0].name === 'Bob' && u4.players[0].host);
    up4 = tv4.waitFor('room:update', 3000, (m) => m.players.length === 0);
    b.s.emit('room:leave');
    check('F2 last phone leaves: the TV keeps its room and code', !!(await up4));
    up4 = tv4.waitFor('room:update', 3000, (m) => m.players.length === 1);
    check('F3 the same code still works', (await a.ask('room:join', c4)) === c4);
    u4 = await up4;
    check('F4 and that phone is the new host', !!u4 && u4.players[0].host && u4.players[0].name === 'Ann');

    // Phone-first: a player-made room, a TV attaches with the code.
    const host = client('PhoneHost'), tv5 = client('TV5', { tv: true }), tv6 = client('TV6', { tv: true }), tv7 = client('TV7', { tv: true });
    await Promise.all([host.ready, tv5.ready, tv6.ready, tv7.ready]);
    const pc = await host.ask('room:create');
    const hu = host.waitFor('room:update', 3000, (m) => m.tv === 1);
    const ack = await tv5.ask('tv:join', pc);
    check('F5 tv:join attaches a screen to a phone-made room', ack?.ok === true && ack.code === pc);
    const hu1 = await hu;
    check('F6 the phone host stays host, the screen is not a player', !!hu1 && hu1.players.length === 1 && hu1.players[0].host);
    check('F7 tv:join with a wrong code says not_found', (await tv6.ask('tv:join', 'ZZZZ9'))?.reason === 'not_found');
    await tv6.ask('tv:join', pc);
    check('F8 at most 2 screens per room', (await tv7.ask('tv:join', pc))?.reason === 'full');
    check('F9 a phone cannot use tv:join', (await a.ask('tv:join', pc))?.ok === false);
    for (const c of [tv4, a, b, host, tv5, tv6, tv7]) c.close();
  }

  // ===== G. regression: the normal online flow (no TV anywhere) =================
  {
    const h = client('Host'), g = client('Guest');
    await h.ready; await g.ready;
    const rc = await h.ask('room:create');
    check('G1 room:create works as before', /^[A-Z]{4}$/.test(rc));
    check('G2 room:join works as before', (await g.ask('room:join', rc)) === rc);
    await sleep(200);
    const ru = g.last['room:update'];
    check('G3 guest room:update: 2 players, host first, you flagged, no screens', !!ru && ru.players.length === 2 && ru.players[0].host && ru.players[1].you === true && ru.tv === 0);
    check('G4 the host keeps the hero they came with', ru?.players[0].heroKey === 'zip', ru?.players.map((p) => p.heroKey).join(','));
    h.s.emit('room:mode', '2v2');
    const mu = await g.waitFor('room:update', 2000, (m) => m.mode === '2v2');
    check('G5 host can still switch mode', !!mu);
    h.s.emit('room:mode', 'ffa');
    await g.waitFor('room:update', 2000, (m) => m.mode === 'ffa');
    g.events.length = 0;
    const gs = g.waitFor('match:start', 12000);
    h.s.emit('room:start');
    const gm = await gs;
    await sleep(600);
    // (round 2: a room:update with phase 'series' now precedes them — the room stays open)
    const order = g.events.filter((e) => e !== 'room:update').join(',');
    check('G6 guest event order is unchanged: series:next then match:start', order === 'series:next,match:start', g.events.join(','));
    check('G7 guest has seat 1 and receives its own acked state', gm?.youSlot === 1 && g.ticks.length > 10);
    for (let i = 1; i <= 15; i++) { g.s.emit('input', { seq: i, ax: 1, ay: 0 }); await sleep(33); }
    await sleep(300);
    check('G8 player input is still applied and acknowledged', [...g.acks].some((a) => a > 0), [...g.acks].slice(-3).join(','));
    check('G9 no TV events leak into a normal room', !g.counts['tv:closed'] && !h.counts['tv:closed']);
    h.close(); g.close();

    const q = client('Quick');
    await q.ready;
    const qu = q.waitFor('queue:update', 2000);
    const qs = q.waitFor('series:next', 9000);
    q.s.emit('queue:join');
    check('G10 quick play still queues', !!(await qu));
    check('G11 and bot-fills into a series', !!(await qs));
    q.close();
  }

  // ===== H. the TV never shows up as a player ===================================
  {
    const res = await fetch(`${URL_}/leaderboard`).then((r) => r.json()).catch(() => null);
    check('H1 leaderboard lists no TV', !!res && Array.isArray(res.rows) && !res.rows.some((r) => r.name === 'TV'), `${res?.rows?.length} rows`);
  }

  // ============================ ROUND 2 ============================================
  // A long game (Ring Rumble, 90 s) and short hold timers for the drop / late-join checks.
  const SLOW = EXTERNAL ? URL_ : await spawnServer({ FORCE_GAME: 'classic-1', BA_HOLD_SEC: '5', BA_RESULTS_SEC: '5', BA_ROOM_GRACE_SEC: '4', BA_AFK_SEC: '0' });
  const drive = (c, ms = 600) => (async () => { const n = Math.round(ms / 33); for (let i = 1; i <= n; i++) { c.s.emit('input', { seq: 1000 + i, ax: 0.2, ay: 0 }); await sleep(33); } })();

  // ===== I. seat reclaim: quick play, one player ================================
  {
    const a = client('Rita', { url: SLOW, sid: 'tab-rita' });
    const w = await a.ready;
    check('I1 welcome announces resume, rooms2 and ping', ['resume', 'rooms2', 'ping'].every((f) => w.features?.includes(f)), String(w.features));
    check('I2 a first sign-in is not "resumed"', w.resumed === undefined);
    const ms = a.waitFor('match:start', 14000);
    a.s.emit('queue:join');
    const m = await ms;
    await sleep(700);
    const tickAtDrop = a.ticks.at(-1);
    a.close(); // the connection drops mid-game (no series:leave)
    await sleep(1200);
    // Signing in WITHOUT asking to resume must not grab the seat.
    const other = client('Rita', { url: SLOW, token: w.token, sid: 'tab-other' });
    const wo = await other.ready;
    await sleep(300);
    check('I3 a sign-in that does not ask to resume gets no seat', wo.resumed === undefined && !other.counts['match:start'] && other.ticks.length === 0);
    other.close();
    const t0 = Date.now();
    const b = client('Rita', { url: SLOW, token: w.token, sid: 'tab-rita', resume: true });
    const msb = b.waitFor('match:start', 4000);
    const wb = await b.ready;
    const mb = await msb;
    check('I4 same token + resume: welcome says resumed', wb.resumed === true && wb.token === w.token);
    check('I5 the same seat in the same game comes back (match:start resume)', !!mb && mb.resume === true && mb.youSlot === m.youSlot && mb.gameId === m.gameId && m.gameNum === 1 && mb.gameNum === 1, JSON.stringify(mb && { r: mb.resume, s: mb.youSlot, n: mb.gameNum }));
    check('I6 the seat is a human seat again in the player list', !!mb && mb.players[m.youSlot].bot === false);
    await b.waitFor('state', 2000);
    const recover = b.firstStateAt - t0;
    check('I7 states flow again; recovery (connect → first state) under 1 s', b.firstStateAt > 0 && recover < 1000, `${recover} ms`);
    check('I8 the game went on while the player was away (a bot held the seat)', b.ticks[0] > tickAtDrop + 30, `tick ${tickAtDrop} → ${b.ticks[0]}`);
    await drive(b);
    await sleep(200);
    check('I9 the returning player controls the hero again (input acked)', [...b.acks].some((x) => x > 1000));
    // Leaving on purpose gives the seat up for good.
    b.s.emit('series:leave');
    await sleep(200);
    b.close();
    const c = client('Rita', { url: SLOW, token: w.token, sid: 'tab-rita', resume: true });
    const wc = await c.ready;
    check('I10 after a deliberate leave there is nothing to resume', wc.resumed === undefined);
    c.close();
  }

  // ===== J. seat reclaim in a party room; same-tab takeover; hold expiry ========
  {
    const h = client('Hana', { url: SLOW, sid: 'tab-h' }), g = client('Gus', { url: SLOW, sid: 'tab-g' });
    const [wh, wg] = await Promise.all([h.ready, g.ready]);
    const rc = await h.ask('room:create');
    await g.ask('room:join', rc);
    const hs = h.waitFor('match:start', 14000), gs = g.waitFor('match:start', 14000);
    const sn = h.waitFor('series:next');
    h.s.emit('room:start');
    const n1 = await sn;
    check('J1 series:next names the room it belongs to', n1?.room === rc);
    // Gus drops during the countdown and is back before the game starts.
    await sleep(800);
    g.close();
    await sleep(500);
    const g2 = client('Gus', { url: SLOW, token: wg.token, sid: 'tab-g', resume: true });
    const g2n = g2.waitFor('series:next', 3000);
    const wg2 = await g2.ready;
    const n2 = await g2n;
    check('J2 resume during the countdown: series:next again with the time left', wg2.resumed === true && !!n2 && n2.gameNum === 1 && n2.inSec >= 1 && n2.inSec <= 7, JSON.stringify(n2 && { inSec: n2.inSec }));
    const g2s = await g2.waitFor('match:start', 9000);
    await hs;
    check('J3 and then the game starts for the returned player in their old seat', !!g2s && g2s.youSlot === 1 && !g2s.resume);
    await sleep(300);
    const ru = h.last['room:update'];
    check('J4 the returned player is a member of the room again', !!ru && ru.players.length === 2 && ru.phase === 'series' && ru.players[0].host, JSON.stringify(ru?.players.map((p) => p.name)));

    // The host's tab reloads: a new connection with the same tab id while the old one is still open.
    h.ticks.length = 0;
    const hDown = new Promise((res) => h.s.on('disconnect', () => res(true)));
    const h2 = client('Hana', { url: SLOW, token: wh.token, sid: 'tab-h', resume: true });
    const h2s = h2.waitFor('match:start', 3000);
    const wh2 = await h2.ready;
    const mh2 = await h2s;
    check('J5 same tab signs in again: resumed straight into its seat', wh2.resumed === true && !!mh2 && mh2.youSlot === 0 && mh2.resume === true);
    check('J6 and the old connection of that tab is closed by the server', (await Promise.race([hDown, sleep(1500).then(() => false)])) === true);
    await sleep(300);
    const ru2 = g2.last['room:update'];
    check('J7 the host is still the host after coming back', !!ru2 && ru2.players.find((p) => p.name === 'Hana')?.host === true, JSON.stringify(ru2?.players));
    // A second tab of the same account (different tab id) is left alone.
    const tab2 = client('Hana', { url: SLOW, token: wh.token, sid: 'tab-h-2', resume: true });
    const wt = await tab2.ready;
    await sleep(300);
    check('J8 another tab of the same account neither steals the seat nor kicks the player', wt.resumed === undefined && h2.s.connected);
    tab2.close();

    // Everybody drops: the series waits BA_HOLD_SEC (5 s here) for someone to come back.
    if (EXTERNAL) skip('J9–J11 hold timer', 'needs the spawned server (BA_HOLD_SEC=5)');
    else {
      h2.close(); g2.close();
      await sleep(2500);
      const g3 = client('Gus', { url: SLOW, token: wg.token, sid: 'tab-g', resume: true });
      const g3s = g3.waitFor('match:start', 3000);
      const wg3 = await g3.ready;
      const m3 = await g3s;
      check('J9 everyone dropped for 2.5 s: the series is still there and the seat comes back', wg3.resumed === true && !!m3 && m3.youSlot === 1);
      check('J10 the absent host is shown as a bot meanwhile', !!m3 && m3.players[0].bot === true && m3.players[0].name === 'Hana');
      g3.close();
      await sleep(6500);
      const g4 = client('Gus', { url: SLOW, token: wg.token, sid: 'tab-g', resume: true });
      const wg4 = await g4.ready;
      check('J11 after the hold time with nobody connected the series is closed', wg4.resumed === undefined);
      await sleep(4500);
      check('J12 its room code is gone too once the grace time (4 s here) has passed', (await g4.ask('room:join', rc)) === null);
      g4.close();
    }
    for (const c of [h, g, g2, h2]) c.close();
  }

  // ===== K. late join into a bot seat; TV re-attaches to a running series =======
  {
    const tv = client('TVK', { tv: true, url: SLOW }), a = client('Ann', { url: SLOW }), b = client('Ben', { url: SLOW });
    await Promise.all([tv.ready, a.ready, b.ready]);
    const code = await tv.ask('tv:create');
    await a.ask('room:join', code);
    const as = a.waitFor('match:start', 14000);
    const sn = a.waitFor('series:next');
    a.s.emit('room:start');
    const n1 = await sn;
    check('K1 phones are told a TV is watching the series', n1?.tv === 1);
    // Ben joins during the countdown: seated at once.
    await sleep(600);
    const an = a.waitFor('series:next', 3000, (m) => m.players.filter((p) => !p.bot).length === 2);
    const bn = b.waitFor('series:next', 3000);
    check('K2 the code still works while the series runs (late join)', (await b.ask('room:join', code)) === code);
    const [an2, bn2] = await Promise.all([an, bn]);
    check('K3 joined during the countdown: seated right away, everyone is told', !!an2 && !!bn2 && bn2.players.filter((p) => !p.bot).map((p) => p.name).join() === 'Ann,Ben', names(bn2));
    check('K4 four different heroes after the late join', !!bn2 && new Set(bn2.players.map((p) => p.heroKey)).size === 4, bn2?.players.map((p) => p.heroKey).join());
    const bs = await b.waitFor('match:start', 9000);
    const am = await as;
    check('K5 the late joiner plays this very game in a former bot seat', !!bs && bs.youSlot === 1 && am?.players[1].name === 'Ben' && am.players[1].bot === false && bs.tv === 1);

    // Cy joins while the game is running: waits in the room.
    const c = client('Cy', { url: SLOW });
    await c.ready;
    await sleep(500);
    check('K6 joining mid-game is accepted', (await c.ask('room:join', code)) === code);
    await sleep(300);
    const cu = c.last['room:update'];
    check('K7 the mid-game joiner waits in the room (phase series, 3 members, no game yet)', !!cu && cu.phase === 'series' && cu.players.length === 3 && !c.counts['match:start'] && c.ticks.length === 0, JSON.stringify(cu && { phase: cu.phase, n: cu.players.length }));
    const d = client('Di', { url: SLOW }), e = client('Eve', { url: SLOW });
    await Promise.all([d.ready, e.ready]);
    await d.ask('room:join', code);
    check('K8 the room is full at 4 players, waiting ones included', (await e.ask('room:join', code)) === null);
    d.s.emit('room:leave'); e.close();

    // The TV reloads mid-game: a new screen attaches with the code.
    tv.close();
    await sleep(300);
    const tv2 = client('TVK2', { tv: true, url: SLOW });
    await tv2.ready;
    const t2s = tv2.waitFor('match:start', 3000);
    const t0 = Date.now();
    const ack = await tv2.ask('tv:join', code);
    const tm = await t2s;
    check('K9 tv:join on a running series: ok + live', ack?.ok === true && ack.live === true && ack.code === code, JSON.stringify(ack));
    check('K10 the TV is put straight into the running game as a viewer', !!tm && tm.youSlot === -1 && tm.resume === true && tm.players[1].name === 'Ben');
    await tv2.waitFor('state', 2000);
    check('K11 and receives states again within 1 s of asking', tv2.firstStateAt > 0 && tv2.firstStateAt - t0 < 1000 && tv2.acks.has(0), `${tv2.firstStateAt - t0} ms`);

    // Both seated phones drop: the TV keeps its picture (bots play) while the seats are held.
    a.close(); b.close();
    await sleep(400);
    tv2.ticks.length = 0;
    await sleep(1000);
    check('K12 no player connected: the TV still gets every tick', tv2.ticks.length >= 25 && new Set(tv2.ticks).size === tv2.ticks.length, `${tv2.ticks.length} states in 1 s`);
    for (const x of [tv2, c, d]) x.close();
  }

  // ===== L. the room returns to its lobby after a series (fast server) ==========
  {
    const tv = client('TVL', { tv: true }), a = client('Lea'), b = client('Max');
    await Promise.all([tv.ready, a.ready, b.ready]);
    const code = await tv.ask('tv:create');
    await a.ask('room:join', code);
    await b.ask('room:join', code);
    a.s.emit('room:start');
    const end = await a.waitFor('series:end', SERIES_MS);
    if (!end) check('L1 series:end', false, 'series did not finish in time');
    else {
      check('L1 series:end says the room returns to its lobby', end.room === code && end.lobbyInSec > 0, JSON.stringify({ room: end.room, in: end.lobbyInSec }));
      // A third friend arrives during the results: they are in for the next series.
      const c = client('Noa');
      await c.ready;
      check('L2 a friend can join by the same code during the results', (await c.ask('room:join', code)) === code);
      // A TV re-attaching during the results is shown the results.
      const tv2 = client('TVL2', { tv: true });
      await tv2.ready;
      const t2e = tv2.waitFor('series:end', 3000);
      const ack = await tv2.ask('tv:join', code);
      check('L3 a second screen attaching during the results gets series:end', ack?.ok === true && ack.live === true && !!(await t2e));
      const lobTv = tv.waitFor('room:update', 3000, (m) => m.phase === 'lobby');
      const lobB = b.waitFor('room:update', 3000, (m) => m.phase === 'lobby');
      a.s.emit('room:lobby');
      const [lt, lb] = await Promise.all([lobTv, lobB]);
      check('L4 room:lobby from a phone: everyone is back in the lobby, same code', !!lt && !!lb && lt.code === code && lb.code === code && lt.players.length === 3, JSON.stringify(lt && { n: lt.players.length, code: lt.code }));
      check('L5 the host is still the host and can change the mode', lb?.players[0].host === true && lb.players[0].name === 'Lea');
      const sn = tv.waitFor('series:next', 4000);
      const cs = c.waitFor('match:start', 12000);
      a.s.emit('room:start');
      const n = await sn;
      check('L6 START again: a new series in the same room, now with 3 players', !!n && n.gameNum === 1 && n.room === code && n.players.filter((p) => !p.bot).length === 3 && n.score.every((x) => x === 0), names(n));
      check('L7 the friend who joined during the results plays', !!(await cs));
      if (EXTERNAL) skip('L8 automatic return to the lobby', 'needs the spawned server (BA_RESULTS_SEC=8)');
      else {
        const end2 = await a.waitFor('series:end', SERIES_MS);
        const t0 = Date.now();
        const auto = await tv.waitFor('room:update', 12000, (m) => m.phase === 'lobby');
        const took = (Date.now() - t0) / 1000;
        check('L8 nobody presses anything: the room returns to its lobby by itself after the results time', !!end2 && !!auto && auto.code === code && took > 6 && took < 11, `${took.toFixed(1)} s`);
        // Phones and TV all vanish from the lobby for a moment (router blip): the code survives.
        for (const x of [tv, tv2, a, b, c]) x.close();
        await sleep(600);
        const tv3 = client('TVL3', { tv: true });
        await tv3.ready;
        const ack3 = await tv3.ask('tv:join', code);
        check('L9 everyone dropped out of the lobby: the code is kept, the TV re-attaches', ack3?.ok === true && ack3.live === false && ack3.code === code, JSON.stringify(ack3));
        tv3.close();
      }
      for (const x of [tv2, c]) x.close();
    }
    for (const x of [tv, a, b]) x.close();
  }

  // ===== M. ping probe ===========================================================
  {
    const a = client('Pia');
    await a.ready;
    const t0 = Date.now();
    const r = await a.ask('net:ping', t0);
    check('M1 net:ping is answered through its ack', typeof r === 'number' && Date.now() - t0 < 500, `${Date.now() - t0} ms`);
    for (let i = 0; i < 40; i++) a.s.emit('net:ping', 1, () => {});
    await sleep(200);
    check('M2 a ping flood is rate-limited, the socket survives', a.s.connected && (await a.ask('room:create')) !== '__timeout__');
    a.close();
  }

  // ===== N. coming back WITHOUT asking for the seat (gave up, then returns) ======
  {
    const h = client('Nora'), g = client('Nils');
    const wh = await h.ready, wg = await g.ready;
    const rc = await h.ask('room:create');
    await g.ask('room:join', rc);
    const gs = g.waitFor('match:start', 12000);
    h.s.emit('room:start');
    const m0 = await gs;
    await sleep(500);
    g.close();
    await sleep(400);
    // No `resume` in the hello: the phone gave up waiting, now its owner types the room code again.
    const g2 = client('Nils', { token: wg.token });
    const wg2 = await g2.ready;
    check('N1 a hello without `resume` does not put the player back by itself', wg2.resumed !== true && !g2.counts['match:start']);
    const g2s = g2.waitFor('match:start', 3000);
    const joined = await g2.ask('room:join', rc);
    const m2 = await g2s;
    check('N2 joining the room by its code hands the held seat back at once (mid-game)', joined === rc && !!m2 && m2.resume === true && m2.youSlot === m0.youSlot, JSON.stringify({ joined, slot: m2?.youSlot }));
    const t0 = g2.ticks.length;
    await sleep(400);
    check('N3 and states flow again for that player', g2.ticks.length > t0 + 5);
    // The host drops, gives up, and starts Quick Play instead: the old seat must not pull them back later.
    h.close();
    await sleep(300);
    const h2 = client('Nora', { token: wh.token });
    await h2.ready;
    const qn = h2.waitFor('series:next', 9000);
    h2.s.emit('queue:join');
    const n = await qn;
    check('N4 the same account can start a Quick Play series while a seat is still held elsewhere', !!n && !n.room);
    h2.close();
    await sleep(300);
    const h3 = client('Nora', { token: wh.token, resume: true });
    const h3n = h3.waitFor('series:next', 3000);
    const wh3 = await h3.ready;
    const n3 = await h3n;
    check('N5 a later resume returns to the NEW series, not the abandoned seat', wh3.resumed === true && !!n3 && !n3.room && n3.youSlot === 0, JSON.stringify(n3 && { room: n3.room, youSlot: n3.youSlot }));
    h3.s.emit('series:leave');
    g2.s.emit('series:leave');
    await sleep(200);
    h3.close(); g2.close();
  }
} catch (e) {
  check('test run completed without an exception', false, e?.stack ?? String(e));
} finally {
  for (const c of all) c.close();
  if (child) child.kill();
  for (const ch of children) ch.kill();
}

console.log(`\n${pass} passed, ${fail} failed${skipped ? `, ${skipped} skipped` : ''}`);
process.exit(fail ? 1 : 0);
