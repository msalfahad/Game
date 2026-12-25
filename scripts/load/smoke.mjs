// Server smoke test: "would this build work in production?" in about 20 s.
// Runs in CI on every push (.github/workflows/server-check.yml) and by hand:
//
//   (cd server && npm ci && npm run build)      # once
//   node scripts/load/smoke.mjs                 # starts its own server on a free port
//   node scripts/load/smoke.mjs https://your-server.onrender.com   # or checks a live one
//
// Against a live server only the read-only checks run (no restart, no data
// folder), and the sign-in + quick-play check plays for a few seconds as
// "SmokeTest". Exit code 0 = every check passed.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Bot, ROOT, getJson, sleep, startServer } from './lib.mjs';

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

const external = process.argv[2];
const bots = [];
let srv = null;
const PAGES = 'https://msalfahad.github.io';

try {
  if (!external) srv = await startServer({ env: { NODE_ENV: 'production', TRUST_PROXY: '1', SHUTDOWN_GRACE_MS: '400' } });
  const URL_ = (external ?? srv.url).replace(/\/$/, '');
  console.log('testing', URL_);

  // ===== 1. HTTP routes ==========================================================
  const hz = await getJson(`${URL_}/healthz`);
  check('1.1 /healthz answers 200 {ok:true}', hz.status === 200 && hz.body?.ok === true, `status ${hz.status}`);
  const h = await getJson(`${URL_}/health`, { headers: { Origin: PAGES } });
  const b = h.body ?? {};
  check('1.2 /health answers 200 with ok:true', h.status === 200 && b.ok === true, `status ${h.status}`);
  check('1.3 /health reports version, commit, node and uptime', typeof b.version === 'string' && typeof b.commit === 'string' && /^v\d+/.test(b.node ?? '') && typeof b.uptimeSec === 'number', `${b.version} ${b.commit} ${b.node}`);
  check('1.4 /health reports rooms, players, tick time, loop lag and memory',
    ['sockets', 'players', 'rooms', 'series', 'games'].every((k) => typeof b[k] === 'number') &&
    typeof b.tick?.p95Ms === 'number' && typeof b.loopLag?.p95Ms === 'number' && b.memory?.rssMb > 10, `rss ${b.memory?.rssMb} MB`);
  check('1.5 /health can be read by the GitHub Pages site (CORS) and is never cached',
    h.headers.get('access-control-allow-origin') === '*' && /no-store/.test(h.headers.get('cache-control') ?? ''));
  const lb = await getJson(`${URL_}/leaderboard`, { headers: { Origin: PAGES } });
  check('1.6 /leaderboard answers with rows, readable cross-origin', lb.status === 200 && Array.isArray(lb.body?.rows) && lb.headers.get('access-control-allow-origin') === '*');
  const who = await getJson(`${URL_}/health?whoami=1`, { headers: { 'X-Forwarded-For': '203.0.113.9, 198.51.100.7' } });
  if (!external) check('1.7 TRUST_PROXY=1 believes exactly one proxy hop for the client address', who.body?.yourIp === '198.51.100.7', String(who.body?.yourIp));
  const hasClient = existsSync(join(ROOT, 'dist', 'index.html'));
  if (hasClient || external) {
    const page = await fetch(`${URL_}/`, { headers: { 'Accept-Encoding': 'br, gzip' } });
    const html = await page.text();
    check('1.8 / serves the game page, never cached', page.status === 200 && /<title>[^<]*Bash Arena/i.test(html) && /no-cache/.test(page.headers.get('cache-control') ?? ''), `status ${page.status}`);
    const asset = /assets\/[\w.-]+\.js/.exec(html)?.[0];
    if (asset) {
      const js = await fetch(`${URL_}/${asset}`, { headers: { 'Accept-Encoding': 'br, gzip' } });
      await js.arrayBuffer();
      check('1.9 the game script is served compressed with a one-year cache', js.status === 200 && /immutable/.test(js.headers.get('cache-control') ?? '') && ['br', 'gzip'].includes(js.headers.get('content-encoding')), `${js.headers.get('content-encoding')}`);
    }
  } else {
    console.log('SKIP  1.8-1.9 client files (dist/ not built — server-only check)');
  }
  const missing = await fetch(`${URL_}/no-such-file.txt`);
  check('1.10 a missing file is a 404, not a crash', missing.status === 404);

  // ===== 2. socket handshake from allowed and foreign web sites ====================
  const poll = await fetch(`${URL_}/socket.io/?EIO=4&transport=polling`, { headers: { Origin: PAGES } });
  await poll.text();
  check('2.1 polling handshake from the GitHub Pages site gets its CORS header', poll.status === 200 && poll.headers.get('access-control-allow-origin') === PAGES, String(poll.headers.get('access-control-allow-origin')));
  if (!external) {
    const evilPoll = await fetch(`${URL_}/socket.io/?EIO=4&transport=polling`, { headers: { Origin: 'https://evil.example' } });
    await evilPoll.text();
    check('2.2 polling handshake from a foreign site gets no CORS header', !evilPoll.headers.get('access-control-allow-origin'));
    const evil = new Bot(URL_, 'Evil', { origin: 'https://evil.example' }); bots.push(evil);
    const err = await evil.ready.then(() => null, (e) => e);
    check('2.3 a WebSocket from a foreign site is refused with a readable reason', err?.message === 'origin_not_allowed', String(err?.message));
    const same = new Bot(URL_, 'SameHost', { origin: URL_.replace('localhost', '127.0.0.1') }); bots.push(same);
    check('2.4 the game served by the server itself / localhost may connect', !!(await same.ready.catch(() => null)));
    same.close();
  }
  for (const transports of [['websocket'], ['polling']]) {
    const c = new Bot(URL_, 'Smoke' + transports[0], { origin: PAGES, transports }); bots.push(c);
    const w = await c.ready.catch(() => null);
    check(`2.5 sign-in over ${transports[0]} from the GitHub Pages site`, !!w && typeof w.token === 'string' && typeof w.name === 'string', w ? w.name : c.stat.errors.join('; '));
    c.close();
  }

  if (!external) {
    // Connection limits: a full instance says so instead of slowing everyone down.
    const small = await startServer({ env: { MAX_CONNECTIONS: '3', SHUTDOWN_GRACE_MS: '0' } });
    const crowd = [1, 2, 3, 4].map((i) => new Bot(small.url, 'Crowd' + i)); bots.push(...crowd);
    const got = await Promise.all(crowd.map((x) => x.ready.then(() => 'ok', (e) => e.message)));
    check('2.6 MAX_CONNECTIONS=3 and four phones arrive together: three get in, one is told "server_full"',
      got.filter((r) => r === 'ok').length === 3 && got.filter((r) => r === 'server_full').length === 1, got.join(','));
    for (const x of crowd) x.close();
    small.child.kill('SIGTERM');
    await small.exited;
  }

  // ===== 3. a quick-play match really runs ==========================================
  const p = new Bot(URL_, 'SmokeTest', { origin: PAGES }); bots.push(p);
  await p.ready;
  const next = p.waitFor('series:next', 12000);
  const start = p.waitFor('match:start', 20000);
  p.s.emit('queue:join');
  const n = await next;
  check('3.1 quick play: a lone player is given a series within seconds (bots fill)', !!n && n.gameNum === 1 && n.players.length === 4, n ? `${n.nextGameId}, ${n.players.filter((x) => x.bot).length} bots` : 'no series:next');
  const ms = await start;
  check('3.2 the first game starts after the countdown', !!ms && ms.youSlot === 0, ms ? ms.gameId : 'no match:start');
  await sleep(3000);
  const st = p.stat;
  check('3.3 snapshots arrive at ~30 per second', st.states >= 70 && st.states <= 110, `${st.states} in 3 s`);
  check('3.4 no snapshot gap over 250 ms, no skipped tick', st.stalls === 0 && st.tickSkips === 0, `max gap ${Math.round(st.maxGap)} ms, skipped ${st.tickSkips}`);
  check('3.5 the server acknowledges this player\'s inputs', st.ackMs.length >= 5, `${st.ackMs.length} acks, median ${Math.round([...st.ackMs].sort((a, b) => a - b)[st.ackMs.length >> 1] ?? 0)} ms`);
  const h2 = (await getJson(`${URL_}/health`)).body ?? {};
  if (!external) {
    check('3.6 /health counts the player and the running game', h2.players === 1 && h2.series === 1 && h2.games === 1, `players ${h2.players} series ${h2.series} games ${h2.games}`);
    await sleep(5200); // one full 5 s metrics window with the match in it
    const h3 = (await getJson(`${URL_}/health`)).body ?? {};
    check('3.7 /health measures tick time while a game runs', h3.tick?.perSec > 20 && h3.tick?.maxMs > 0 && h3.tick?.maxMs < 33, `${h3.tick?.perSec}/s mean ${h3.tick?.meanMs} ms p95 ${h3.tick?.p95Ms} ms max ${h3.tick?.maxMs} ms`);
    check('3.8 /health measures traffic', h3.traffic?.outKbps > 1 && h3.traffic?.inMsgsPerSec > 20, `out ${h3.traffic?.outKbps} kbit/s, in ${h3.traffic?.inMsgsPerSec} msg/s`);
  }

  // ===== 4. graceful stop (own server only) ==========================================
  if (srv) {
    const told = p.waitFor('server:shutdown', 4000);
    const dropped = new Promise((res) => p.s.once('disconnect', (reason) => res(reason)));
    const t0 = Date.now();
    srv.child.kill('SIGTERM');
    const msg = await told;
    check('4.1 SIGTERM: players are told the server is restarting', !!msg && msg.reason === 'restart', JSON.stringify(msg));
    const reason = await Promise.race([dropped, sleep(5000).then(() => 'none')]);
    check('4.2 then the socket is closed in the way that makes clients reconnect', reason === 'transport close', String(reason));
    const ex = await Promise.race([srv.exited, sleep(8000).then(() => null)]);
    check('4.3 the process exits cleanly (code 0) within a few seconds', !!ex && ex.code === 0, ex ? `code ${ex.code} after ${Date.now() - t0} ms` : 'still running after 8 s');
    check('4.4 the log is one line per event (start + stopping + stopped)', ['server.start', 'server.stopping', 'server.stopped'].every((ev) => srv.lines.some((l) => /^\d{4}-\d\d-\d\dT[\d:.]+Z (INFO|WARN|ERROR)\s+\S+/.test(l) && l.includes(ev))));

    // ===== 5. scores survive a restart when DATA_DIR is a real disk ====================
    // (Uses the shortest game, five times: about 3 minutes.)
    if (process.env.SMOKE_SKIP_PERSIST !== '1') {
      // A result is recorded when a PARTY ends (5 games), so play one through: short cards,
      // and no AFK rule (this bot sends no input).
      const a = await startServer({ env: { FORCE_GAME: 'pirate-2', SHUTDOWN_GRACE_MS: '200', BA_CARD_SEC: '1', BA_GAME_RESULT_SEC: '1', BA_AFK_SEC: '0' } });
      const q = new Bot(a.url, 'Keeper'); bots.push(q);
      const w1 = await q.ready;
      const ended = q.waitFor('series:end', 420000);
      q.s.emit('queue:join');
      const end = await ended;
      check('5.1 a full party (5 games) finishes', !!end, end ? `${q.stat.states} snapshots` : 'no series:end within 420 s');
      a.child.kill('SIGTERM');
      await a.exited;
      const file = join(a.dataDir, 'accounts.json');
      const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
      check('5.2 the result is on disk after SIGTERM', saved.some((x) => x.token === w1.token && x.games === 1), `${saved.length} account(s)`);
      const b2 = await startServer({ dataDir: a.dataDir, env: { SHUTDOWN_GRACE_MS: '0' } });
      const q2 = new Bot(b2.url, 'Keeper', { token: w1.token }); bots.push(q2);
      const w2 = await q2.ready;
      check('5.3 after a restart on the same disk the phone gets its account back', w2.id === w1.id && w2.games === 1, `games ${w2.games}`);
      b2.child.kill('SIGTERM');
      await b2.exited;
    }
  }
} catch (e) {
  check('smoke test ran to the end', false, String(e?.stack ?? e));
} finally {
  for (const c of bots) c.close();
  if (srv && !srv.exit) srv.child.kill('SIGKILL');
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
