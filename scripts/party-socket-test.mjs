// Socket-level test of the PARTY (round 4): 5 different mini-games for 4 seats,
// points by finishing place, a podium by total points, AFK seats going to bots,
// PLAY AGAIN, the single-game pick of a room's host, XP by place. No browser.
//
//   npm run build && (cd server && npm run build)      # once
//   node scripts/party-socket-test.mjs                  # everything (about 9 minutes: three real 5-game parties)
//   node scripts/party-socket-test.mjs fast             # skips the full-length parties (about 2 minutes)
//
// It spawns its own servers on free ports. Exit code 0 = every check passed.

import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import { io } from 'socket.io-client';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FAST = process.argv.includes('fast');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const entry = join(ROOT, 'server', 'dist', 'index.js');
if (!existsSync(entry)) { console.error('Build the server first: (cd server && npm run build)'); process.exit(2); }
const P = await import(pathToFileURL(join(ROOT, 'server', 'dist', 'protocol.js')).href);

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

const children = [];
async function freePort() {
  return new Promise((res) => { const s = createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
}
async function spawnServer(env = {}) {
  const port = await freePort();
  const ch = spawn(process.execPath, [entry], {
    cwd: ROOT, env: { ...process.env, PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), 'partytest-')), ...env }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  children.push(ch);
  await new Promise((res, rej) => {
    ch.stdout.on('data', (d) => { if (String(d).includes('bash-arena server')) res(); });
    ch.on('exit', (c) => rej(new Error('server exited ' + c)));
    setTimeout(() => rej(new Error('server did not start')), 15000);
  });
  return `http://localhost:${port}`;
}

const all = [];
function client(url, tag, { token, sid, resume } = {}) {
  const s = io(url, { transports: ['websocket'], reconnection: false });
  const c = { tag, s, log: [], last: {}, counts: {}, states: 0, me: null, play: null };
  s.onAny((ev, msg) => {
    c.counts[ev] = (c.counts[ev] ?? 0) + 1;
    c.last[ev] = msg;
    if (ev === 'state') c.states++;
    else c.log.push([ev, msg]);
  });
  c.ready = new Promise((res, rej) => {
    s.on('connect', () => s.emit('hello', { name: tag, token, sid, resume }, (w) => { c.me = w; res(w); }));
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
  /** Behave like a player at the controls: stick, buttons and (hockey) a moving paddle. */
  c.startPlaying = () => {
    let seq = 0, a = Math.random() * 6.28;
    c.play = setInterval(() => {
      if (!s.connected) return;
      a += (Math.random() - 0.5) * 1.2;
      s.emit('input', { seq: ++seq, ax: Math.cos(a), ay: Math.sin(a), pos: 0.5 + Math.sin(seq / 9) * 0.4, jump: Math.random() < 0.05, ult: Math.random() < 0.03 });
    }, 100);
  };
  c.stopPlaying = () => { clearInterval(c.play); c.play = null; };
  c.close = () => { c.stopPlaying(); s.close(); };
  all.push(c);
  return c;
}
const of = (c, ev) => c.log.filter(([e]) => e === ev).map(([, m]) => m);

// ===== 0. the rules themselves (pure functions shared by client and server) =====
{
  check('R1 points are 10 / 6 / 3 / 1', JSON.stringify(P.PARTY_POINTS) === '[10,6,3,1]' && P.partyPoints(0) === 10 && P.partyPoints(3) === 1 && P.partyPoints(7) === 0);
  check('R2 a party is 5 games, at most 2 per world', P.PARTY_GAMES === 5 && P.PARTY_MAX_PER_WORLD === 2);
  const pool = ['frost-1', 'frost-2', 'frost-3', 'frost-4', 'inferno-1', 'inferno-3', 'mech-1', 'mech-2', 'classic-1', 'classic-2', 'classic-3'];
  let bad = 0;
  for (let i = 0; i < 2000; i++) {
    const g = P.pickPartyGames(pool);
    const worlds = {};
    for (const id of g) worlds[P.worldOf(id)] = (worlds[P.worldOf(id)] ?? 0) + 1;
    if (g.length !== 5 || new Set(g).size !== 5 || Math.max(...Object.values(worlds)) > 2) bad++;
  }
  check('R3 2000 draws: always 5 different games, never 3 from one world', bad === 0, `${bad} bad draws`);
  const seen = new Set();
  for (let i = 0; i < 400; i++) for (const id of P.pickPartyGames(pool)) seen.add(id);
  check('R4 every game of the pool can come up', seen.size === pool.length, `${seen.size}/${pool.length}`);
  const tiny = P.pickPartyGames(['frost-1', 'frost-2', 'frost-3']);
  check('R5 a pool too small for the rules still gives 5 games (limits relaxed)', tiny.length === 5 && new Set(tiny).size === 3, tiny.join(','));
  check('R6 order: most points first', P.rankParty([10, 30, 20, 5], [0, 0, 0, 0], [0, 1, 2, 3]).join() === '1,2,0,3');
  check('R7 tie on points: more 1st places wins', P.rankParty([20, 20, 9, 1], [1, 2, 0, 0], [0, 1, 2, 3]).join() === '1,0,2,3');
  check('R8 tie on points and 1st places: the better finish in the LAST game wins', P.rankParty([20, 20, 9, 1], [1, 1, 0, 0], [3, 1, 0, 2]).join() === '1,0,2,3');
  check('R9 three-way tie resolved by the last game', P.rankParty([16, 16, 16, 2], [1, 1, 1, 0], [2, 3, 0, 1]).join() === '2,0,1,3');
  check('R10 the same rule ranks 2 teams', P.rankParty([42, 38], [3, 2], [1, 0]).join() === '0,1' && P.rankParty([40, 40], [2, 2], [1, 0]).join() === '1,0');
}

/** Follow one party to its podium and check everything a player sees on the way. */
async function followParty(tag, humans, viewer, expectGames = 5, maxMs = 12 * 60 * 1000) {
  const end = await viewer.waitFor('series:end', maxMs);
  check(`${tag} the party reaches its podium`, !!end);
  if (!end) return null;
  const cards = of(viewer, 'series:next'), results = of(viewer, 'party:result'), starts = of(viewer, 'match:start').filter((m) => !m.resume);
  check(`${tag} all ${expectGames} games were played (cards / games / results)`, cards.length === expectGames && starts.length === expectGames && results.length === expectGames,
    `${cards.length} cards, ${starts.length} games, ${results.length} results`);
  check(`${tag} cards are numbered 1..${expectGames} of ${expectGames}`, cards.every((m, i) => m.gameNum === i + 1 && m.ofN === expectGames));
  const ids = cards.map((m) => m.nextGameId);
  const worlds = {};
  for (const id of ids) worlds[P.worldOf(id)] = (worlds[P.worldOf(id)] ?? 0) + 1;
  check(`${tag} no game repeats, at most 2 per world`, new Set(ids).size === ids.length && Math.max(...Object.values(worlds)) <= 2, ids.join(' '));
  check(`${tag} each game played is the one on its card`, starts.every((m, i) => m.gameId === ids[i]), starts.map((m) => m.gameId).join(' '));
  // Points: every game pays 10+6+3+1 by place; totals on the next card and on the podium add up.
  const total = [0, 0, 0, 0], firsts = [0, 0, 0, 0];
  let okPay = true, okTotals = true, okCards = cards[0].points?.join() === '0,0,0,0';
  results.forEach((r, i) => {
    if (r.ranking.map((x) => x.pts).join() !== '10,6,3,1' || new Set(r.ranking.map((x) => x.slot)).size !== 4) okPay = false;
    r.ranking.forEach((x, place) => { total[x.slot] += x.pts; if (place === 0) firsts[x.slot]++; });
    if (r.points.join() !== total.join()) okTotals = false;
    if (i + 1 < cards.length && cards[i + 1].points?.join() !== total.join()) okCards = false;
    if (r.last !== (i === results.length - 1) || r.gameNum !== i + 1) okPay = false;
  });
  check(`${tag} every game pays 10 / 6 / 3 / 1 by finishing place`, okPay, results.map((r) => r.ranking.map((x) => `${x.slot}:${x.pts}`).join(' ')).join(' | '));
  check(`${tag} running totals after each game are right, and the next card shows them`, okTotals && okCards);
  check(`${tag} podium totals = the sum of the game points (${20 * expectGames} in all)`, end.points.join() === total.join() && total.reduce((a, b) => a + b, 0) === 20 * expectGames, `${end.points.join()} vs ${total.join()}`);
  const lastOrder = results.at(-1).ranking.map((x) => x.slot);
  const want = P.rankParty(total, firsts, lastOrder);
  check(`${tag} podium order: points, then 1st places, then the last game`, end.standings.map((x) => x.slot).join() === want.join(), `${end.standings.map((x) => `${x.slot}(${x.points})`).join(' ')} want ${want.join()}`);
  check(`${tag} podium rows carry points and games won`, end.standings.every((x) => x.points === total[x.slot] && x.wins === firsts[x.slot]) && end.games === expectGames);
  const nHum = end.players.filter((p) => !p.bot).length;
  check(`${tag} seats: ${humans.length} human(s), ${4 - humans.length} bot(s)`, nHum === humans.length, `${nHum} humans`);
  // (the other players' podium message is the same server tick, but another socket: give it a moment)
  for (let i = 0; i < 30 && humans.some((h) => !h.last['series:end']); i++) await sleep(100);
  for (const h of humans) check(`${tag} ${h.tag} got the same results as the others`, of(h, 'party:result').length === expectGames && JSON.stringify(h.last['series:end']?.standings) === JSON.stringify(end.standings));
  return { end, total, firsts, want };
}

// ===== 1. full-length parties with 1, 2 and 4 humans, real games =================
async function sectionA() {
  const url = await spawnServer({ BA_RESULTS_SEC: '6' });
  console.log('      full-length parties on', url, '(real games, no FORCE_GAME — about 8 minutes)');
  const solo = client(url, 'Solo');
  const duo = [client(url, 'DuoA'), client(url, 'DuoB')];
  const quad = [client(url, 'Q1'), client(url, 'Q2'), client(url, 'Q3'), client(url, 'Q4')];
  await Promise.all([solo, ...duo, ...quad].map((c) => c.ready));
  check('A0 the server announces the party feature', solo.me.features.includes('party'));
  for (const c of [solo, ...duo, ...quad]) c.startPlaying();
  // 1 human: the PLAY queue (bots fill after the short wait).
  const t0 = Date.now();
  solo.s.emit('queue:join');
  const first = await solo.waitFor('series:next', 9000);
  check('A1 PLAY with nobody else around: a party starts with 3 bots after the short wait', !!first && first.players.filter((p) => p.bot).length === 3, `${Date.now() - t0} ms`);
  // 2 and 4 humans: private rooms on RANDOM = the same 5-game party.
  const rc2 = await duo[0].ask('room:create');
  await duo[1].ask('room:join', rc2);
  duo[0].s.emit('room:start');
  const rc4 = await quad[0].ask('room:create');
  for (const c of quad.slice(1)) await c.ask('room:join', rc4);
  quad[0].s.emit('room:start');
  const [r1, r2, r4] = await Promise.all([followParty('A-solo', [solo], solo), followParty('A-duo', duo, duo[0]), followParty('A-quad', quad, quad[0])]);
  console.log(`      (three full parties took ${Math.round((Date.now() - t0) / 1000)} s)`);
  // XP and the leaderboard win: first place only; everyone gets XP by place.
  if (r1 && r2 && r4) {
    await sleep(300);
    const seats = [[solo, r1], [duo[0], r2], [duo[1], r2], ...quad.map((c) => [c, r4])];
    for (const [c, r] of seats) {
      const slot = of(c, 'match:start')[0].youSlot;
      const place = r.want.indexOf(slot);
      const row = r.end.standings.find((x) => x.slot === slot);
      const again = client(url, c.tag, { token: c.me.token });
      const w = await again.ready;
      const wantXp = r.total[slot] + P.PARTY_XP[place];
      check(`A-xp ${c.tag}: place ${place + 1} → ${wantXp} XP (points + place bonus), 1 party, ${place === 0 ? 'a win' : 'no win'}`,
        w.xp === wantXp && row.xp === wantXp && w.games === 1 && w.wins === (place === 0 ? 1 : 0), `xp ${w.xp} row ${row.xp} games ${w.games} wins ${w.wins}`);
      again.close();
    }
    const board = await (await fetch(url + '/leaderboard')).json();
    const winners = seats.filter(([c, r]) => r.want[0] === of(c, 'match:start')[0].youSlot).map(([c]) => c.tag);
    check('A-board the leaderboard counts a party win for first place only', board.rows.length === 7 && board.rows.every((x) => x.wins === (winners.includes(x.name) ? 1 : 0) && x.games === 1), JSON.stringify(board.rows.map((x) => [x.name, x.wins])));
  }
  for (const c of [solo, ...duo, ...quad]) c.close();
}

// ===== B. AFK in a game: no input while alive → warning, then a bot takes the seat =====
// Gem Grab (nobody is ever knocked out), idle limit 5 s. The host picks that one game.
async function sectionB(gem) {
  const a = client(gem, 'Awake'), z = client(gem, 'Sleepy');
  await Promise.all([a.ready, z.ready]);
  const rc = await a.ask('room:create');
  await z.ask('room:join', rc);
  a.startPlaying(); // Sleepy never touches the controls
  a.s.emit('room:game', 'classic-2');
  await sleep(150);
  a.s.emit('room:start');
  const card1 = await z.waitFor('series:next');
  check('B1 nobody is flagged on the first card', !!card1 && (card1.afk ?? []).length === 0);
  const ms = await z.waitFor('match:start', 6000);
  const tStart = Date.now();
  const zs = ms.youSlot;
  const warn = await z.waitFor('afk:warn', 12000);
  const warnAt = (Date.now() - tStart) / 1000;
  check('B2 the idle player first gets an "are you still there?" warning', !!warn && warn.sec >= 1, `${warnAt.toFixed(1)} s into the game, ${warn?.sec} s left`);
  const gone = await z.waitFor('afk:removed', 12000);
  const idleFor = (Date.now() - tStart) / 1000;
  check('B3 then is removed for being idle (limit 5 s here, after the 3 s start grace)', !!gone && gone.reason === 'idle' && idleFor > 7 && idleFor < 10.5, `${idleFor.toFixed(1)} s after the game started`);
  await sleep(300);
  const su = of(a, 'seat:update').find((m) => m.kind === 'afk');
  check('B4 the other player is told: a bot plays that seat "for Sleepy"', !!su && su.slot === zs && su.name === 'Sleepy' && su.players[zs].bot === true && su.players[zs].forName === 'Sleepy' && !su.players[zs].away, JSON.stringify(su?.players[zs]));
  check('B5 the awake player is never warned or removed', !a.counts['afk:warn'] && !a.counts['afk:removed']);
  const before = z.states;
  await sleep(600);
  check('B6 the removed player gets no more game states', z.states === before && before > 0);
  const back = client(gem, 'Sleepy', { token: z.me.token, resume: true });
  const w = await back.ready;
  check('B7 the seat is not held for an AFK player (no resume)', !w.resumed);
  const end = await a.waitFor('series:end', 90000);
  const res = of(a, 'party:result')[0];
  check('B8 the game and the party carry on to the podium with the bot', !!end && !!res && res.ranking.find((x) => x.slot === zs).name !== 'Sleepy');
  check('B9 the bot kept the seat and its points', !!end && end.points[zs] === res.ranking.find((x) => x.slot === zs).pts && end.players[zs].bot && end.players[zs].forName === 'Sleepy', `${end?.points[zs]} pts`);
  check('B10 the removed player is not sent the podium', !z.counts['series:end'] && !z.counts['party:result']);
  const again = client(gem, 'Sleepy', { token: z.me.token });
  const w2 = await again.ready;
  check('B11 a removed player gets no points, no place bonus and no party on the record', w2.xp === 0 && w2.games === 0 && w2.wins === 0, `xp ${w2.xp} games ${w2.games}`);
  const up = a.last['room:update'];
  check('B12 and is out of the party room too', !!up && up.players.length === 1 && up.players[0].name === 'Awake', JSON.stringify(up?.players.map((p) => p.name)));
  for (const c of [a, z, back, again]) c.close();
}

// ===== C. a fully idle game → the question on the next card ===========================
// The in-game limit is very long on this server, so only the card rule can fire.
async function sectionC(slow) {
  const a = client(slow, 'Awake'), z = client(slow, 'Sleepy'), y = client(slow, 'Dozy');
  await Promise.all([a.ready, z.ready, y.ready]);
  const rc = await a.ask('room:create');
  await z.ask('room:join', rc);
  await y.ask('room:join', rc);
  a.startPlaying();
  a.s.emit('room:start');
  const card2 = await z.waitFor('series:next', 120000, (m) => m.gameNum === 2);
  const zs = of(z, 'match:start')[0].youSlot, ys = of(y, 'match:start')[0].youSlot, as = of(a, 'match:start')[0].youSlot;
  check('C1 after a game without any input, the next card asks those players (and only those)', !!card2 && card2.afk.includes(zs) && card2.afk.includes(ys) && !card2.afk.includes(as), JSON.stringify(card2?.afk));
  y.s.emit('afk:here'); // Dozy taps "I am here"
  const gone = await z.waitFor('afk:removed', 6000);
  check('C2 no answer before the countdown ends: removed, a bot takes over', !!gone && gone.reason === 'noconfirm');
  const m2 = await y.waitFor('match:start', 4000);
  check('C3 the player who tapped "I am here" plays on; the other seat is a bot "playing for Sleepy"', !!m2 && !y.counts['afk:removed'] && m2.players[ys].bot === false && m2.players[zs].bot === true && m2.players[zs].forName === 'Sleepy');
  y.startPlaying();
  const card3 = await a.waitFor('series:next', 120000, (m) => m.gameNum === 3);
  check('C4 once they play, they are not asked again', !!card3 && card3.afk.length === 0, JSON.stringify(card3?.afk));
  check('C5 the bot seat keeps collecting points in the following games', !!card3 && card3.points[zs] >= 2, JSON.stringify(card3?.points));
  for (const c of [a, z, y]) c.close();
}

// ===== D. a dropped connection is not AFK: the seat is held, then the idle rule applies again =====
async function sectionD(gem) {
  const a = client(gem, 'Wide'), d = client(gem, 'Dropper', { sid: 'tab-d' });
  await Promise.all([a.ready, d.ready]);
  const rc = await a.ask('room:create');
  await d.ask('room:join', rc);
  a.startPlaying(); d.startPlaying();
  a.s.emit('room:start');
  const ms = await d.waitFor('match:start', 8000);
  const ds = ms.youSlot;
  await sleep(800);
  const away = a.waitFor('seat:update', 4000, (m) => m.kind === 'away');
  d.close(); // the phone locks / loses its network
  const aw = await away;
  check('D1 a drop: the seat is held, shown as a bot playing for the player', !!aw && aw.players[ds].bot && aw.players[ds].away === true && aw.players[ds].forName === 'Dropper');
  // Away for longer than the idle limit (5 s + grace), then back within the same game.
  await sleep(12000);
  check('D2 being disconnected for longer than the idle limit is NOT an AFK removal', !of(a, 'seat:update').some((m) => m.kind === 'afk'));
  const d2 = client(gem, 'Dropper', { token: d.me.token, sid: 'tab-d', resume: true });
  const backMsg = a.waitFor('seat:update', 5000, (m) => m.kind === 'back');
  const w = await d2.ready;
  const t1 = Date.now();
  check('D3 the same account gets its seat back (the existing reconnect window)', w.resumed === true);
  const bk = await backMsg;
  check('D4 the others are told the player is back', !!bk && bk.players[ds].bot === false && !bk.players[ds].forName, JSON.stringify(bk?.players[ds]));
  // Back, but now really idle: the normal AFK rule applies from a fresh clock.
  const gone = await d2.waitFor('afk:removed', 20000);
  const took = (Date.now() - t1) / 1000;
  check('D5 back in the seat but idle: removed after a FRESH 5 s (not at once)', !!gone && gone.reason === 'idle' && took > 4 && took < 7.5, `${took.toFixed(1)} s after the return`);
  const d3 = client(gem, 'Dropper', { token: d.me.token, sid: 'tab-d', resume: true });
  const w3 = await d3.ready;
  check('D6 after an AFK removal the seat is no longer held', !w3.resumed);
  for (const c of [a, d2, d3]) c.close();
}

// ===== E. PLAY AGAIN ===================================================================
async function sectionE(fast) {
  const a = client(fast, 'Ann'), b = client(fast, 'Bob');
  await Promise.all([a.ready, b.ready]);
  a.s.emit('queue:join'); b.s.emit('queue:join');
  const c1 = await a.waitFor('series:next', 9000);
  check('E1 two players pressing PLAY land in the same party', !!c1 && c1.players.filter((p) => !p.bot).map((p) => p.name).sort().join() === 'Ann,Bob');
  const e1 = await a.waitFor('series:end', 420000);
  await sleep(200);
  a.s.emit('rematch:vote');
  const ru = await b.waitFor('rematch:update', 3000, (m) => m.votedSlots.length === 1);
  check('E2 one tap on PLAY AGAIN: 1 of 2', !!e1 && !!ru && ru.humanSlots.length === 2);
  const na = a.waitFor('series:next', 5000), nb = b.waitFor('series:next', 5000);
  b.s.emit('rematch:vote');
  const [n1, n2] = await Promise.all([na, nb]);
  check('E3 everyone tapped: a NEW party with the same players starts at game 1 with 0 points', !!n1 && !!n2 && n1.gameNum === 1 && n1.points.join() === '0,0,0,0' && n1.players.filter((p) => !p.bot).map((p) => p.name).sort().join() === 'Ann,Bob');
  const e2 = await a.waitFor('series:end', 420000);
  await sleep(200);
  // Only Ann taps; Bob has walked away from his phone.
  const t0 = Date.now();
  a.s.emit('rematch:vote');
  const closed = b.waitFor('series:closed', 8000);
  const n3 = await a.waitFor('series:next', 8000);
  check('E4 only one taps: after a short wait that player gets a new party (bots fill)', !!e2 && !!n3 && n3.gameNum === 1 && n3.players.filter((p) => !p.bot).length === 1 && n3.players.find((p) => !p.bot).name === 'Ann', `${((Date.now() - t0) / 1000).toFixed(1)} s (wait set to 3 s here, 15 s by default)`);
  check('E5 the player who did not answer is told the party moved on', !!(await closed));
  a.close(); b.close();
}

// ===== F. a room's host picks ONE game instead of the party =============================
async function sectionF(fast) {
  const h = client(fast, 'Host'), g = client(fast, 'Guest');
  await Promise.all([h.ready, g.ready]);
  const rc = await h.ask('room:create');
  await g.ask('room:join', rc);
  h.s.emit('room:game', 'classic-2');
  await sleep(150);
  h.s.emit('room:start');
  const card = await g.waitFor('series:next');
  check('F1 a picked game is a 1-game party of exactly that game', !!card && card.ofN === 1 && card.nextGameId === 'classic-2');
  const end = await g.waitFor('series:end', 120000);
  check('F2 it ends with a podium after that one game', !!end && end.games === 1 && of(g, 'party:result').length === 1 && of(g, 'party:result')[0].last === true);
  await sleep(200);
  const again = client(fast, 'Host', { token: h.me.token });
  const w = await again.ready;
  check('F3 a single picked game pays XP but is not a ranked party', w.xp > 0 && w.games === 0 && w.wins === 0, `xp ${w.xp} games ${w.games}`);
  const lob = await g.waitFor('room:update', 9000, (m) => m.phase === 'lobby');
  check('F4 the room is a lobby again afterwards, same code, same pick', !!lob && lob.code === rc && lob.gameId === 'classic-2');
  for (const c of [h, g, again]) c.close();
}

// ===== G. 2 v 2 rooms use the same points per TEAM ======================================
async function sectionG(fast) {
  const h = client(fast, 'Tee'), g = client(fast, 'Vee');
  await Promise.all([h.ready, g.ready]);
  const rc = await h.ask('room:create');
  await g.ask('room:join', rc);
  h.s.emit('room:mode', '2v2');
  await sleep(150);
  h.s.emit('room:start');
  const end = await g.waitFor('series:end', 420000);
  const rs = of(g, 'party:result');
  const t = [0, 0];
  for (const r of rs) if (r.winnerTeam === 0 || r.winnerTeam === 1) { t[r.winnerTeam] += 10; t[1 - r.winnerTeam] += 6; }
  check('G1 2 v 2: all 5 games, 10 points to the winning team and 6 to the other', !!end && rs.length === 5 && end.points.join() === t.join(), `${end?.points.join()} vs ${t.join()}`);
  check('G2 2 v 2: the team with more points wins the party, its two players listed first', !!end && (t[0] === t[1] || end.winnerTeam === (t[0] > t[1] ? 0 : 1)) && end.standings.slice(0, 2).every((x) => x.team === end.winnerTeam), `winner ${end?.winnerTeam}`);
  h.close(); g.close();
}

// ===== H. the winner dance travels with the seat ==========================================
// A phone sends the dance its hero wears together with the hero. Every phone and the TV must
// show the SAME dance, so the server passes it on with the seats — after checking it against
// its own short list: an id it does not know (and every bot) means "the hero's own dance".
async function sectionH(fast) {
  const a = client(fast, 'Dana'), b = client(fast, 'Eli'), o = client(fast, 'Old');
  await Promise.all([a.ready, b.ready, o.ready]);
  a.s.emit('hero', 'zip', P.DANCE_IDS[0]);
  b.s.emit('hero', 'luna', 'no-such-dance');
  o.s.emit('hero', 'rolo'); // a phone with an older build sends no dance at all
  await sleep(150);
  const code = await a.ask('room:create');
  await b.ask('room:join', code);
  await o.ask('room:join', code);
  const starts = [a.waitFor('match:start', 20000), b.waitFor('match:start', 20000)];
  const cards = [a.waitFor('series:next', 9000), b.waitFor('series:next', 9000)];
  a.s.emit('room:start');
  const [ca, cb] = await Promise.all(cards);
  const seat = (m, name) => m?.players.find((p) => p.name === name);
  check('H1 a known dance id is passed on with the seat, the same to both phones', seat(ca, 'Dana')?.dance === P.DANCE_IDS[0] && seat(cb, 'Dana')?.dance === P.DANCE_IDS[0], JSON.stringify(ca?.players.map((p) => [p.name, p.heroKey, p.dance ?? null])));
  check('H2 an unknown dance id is dropped (the hero\'s own dance is used)', !!seat(ca, 'Eli') && seat(ca, 'Eli').dance === undefined && seat(ca, 'Eli').heroKey === 'luna');
  check('H3 no dance sent (older phone) and bots: the hero\'s own dance', !!seat(ca, 'Old') && seat(ca, 'Old').dance === undefined && ca.players.filter((p) => p.bot).every((p) => p.dance === undefined) && ca.players.length === 4);
  const [ma, mb] = await Promise.all(starts);
  check('H4 the game itself starts with the same dances', seat(ma, 'Dana')?.dance === P.DANCE_IDS[0] && seat(mb, 'Dana')?.dance === P.DANCE_IDS[0] && seat(mb, 'Eli')?.dance === undefined);
  check('H5 the server\'s list is the four earned dances', P.DANCE_IDS.length === 4 && new Set(P.DANCE_IDS).size === 4);
  a.close(); b.close(); o.close();
}

try {
  // Three small servers for the scenario sections, all running side by side:
  //  gem  — Gem Grab (nobody is knocked out), idle limit 5 s
  //  slow — Sinking Ship, idle limit far away (only the card rule can fire)
  //  fast — Sinking Ship with the AFK watch off: idle fake players make the shortest possible parties
  const common = { BA_CARD_SEC: '2', BA_GAME_RESULT_SEC: '1', BA_RESULTS_SEC: '6' };
  const [gem, slow, fast] = await Promise.all([
    spawnServer({ ...common, FORCE_GAME: 'classic-2', BA_AFK_SEC: '5' }),
    spawnServer({ ...common, FORCE_GAME: 'pirate-2', BA_CARD_SEC: '3', BA_AFK_SEC: '300' }),
    spawnServer({ ...common, FORCE_GAME: 'pirate-2', BA_AFK_SEC: '0', BA_REMATCH_WAIT_SEC: '3' }),
  ]);
  const guard = (name, p) => p.catch((e) => { fail++; console.log(`FAIL  section ${name} threw:`, e); });
  await Promise.all([
    FAST ? null : guard('A', sectionA()),
    guard('B', sectionB(gem)), guard('C', sectionC(slow)), guard('D', sectionD(gem)),
    guard('E', sectionE(fast)), guard('F', sectionF(fast)), guard('G', sectionG(fast)), guard('H', sectionH(fast)),
  ]);
} catch (e) {
  fail++;
  console.log('FAIL  the test itself threw:', e);
} finally {
  for (const c of all) c.close();
  for (const ch of children) ch.kill();
}
console.log(`\n${fail ? 'FAIL' : 'PASS'}  party-socket-test: ${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
