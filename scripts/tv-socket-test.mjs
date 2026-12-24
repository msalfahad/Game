// Socket-level regression test for TV mode (big-screen spectator) and for the
// normal online flow it must not disturb. No browser needed.
//
//   npm run build && (cd server && npm run build)      # once
//   node scripts/tv-socket-test.mjs                     # spawns its own server on a free port
//   node scripts/tv-socket-test.mjs http://host:port    # or test a server that is already running
//
// The spawned server runs with FORCE_GAME (default pirate-2, the shortest game)
// so a whole best-of-5 series, the rematch vote and the "everyone left" path
// finish in about a minute. Against an external server the series part can take
// up to 8 minutes (5 full-length games); TV_TEST_SERIES_MS sets the wait, default 500000.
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

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

// --- server ------------------------------------------------------------------
let child = null;
let URL_ = process.argv[2];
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
    env: { ...process.env, PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), 'tvtest-')), FORCE_GAME: process.env.TV_TEST_GAME ?? 'pirate-2' },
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
function client(tag, { tv = false } = {}) {
  const s = io(URL_, { transports: ['websocket'], reconnection: false });
  const c = { tag, s, events: [], last: {}, counts: {}, ticks: [], acks: new Set(), me: null };
  s.onAny((ev, msg) => {
    c.counts[ev] = (c.counts[ev] ?? 0) + 1;
    c.last[ev] = msg;
    if (ev === 'state') { c.ticks.push(msg.tick); c.acks.add(msg.ack); }
    else c.events.push(ev);
  });
  c.ready = new Promise((res, rej) => {
    s.on('connect', () => s.emit('hello', tv ? { name: 'TV', tv: true } : { name: tag }, (w) => { c.me = w; res(w); }));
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
  check('B5 the room code is consumed at start (unchanged behaviour)', (await p1.ask('room:join', code)) === null);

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
    check('G6 guest event order is unchanged: series:next then match:start', g.events.join(',') === 'series:next,match:start', g.events.join(','));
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
} catch (e) {
  check('test run completed without an exception', false, e?.stack ?? String(e));
} finally {
  for (const c of all) c.close();
  if (child) child.kill();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
