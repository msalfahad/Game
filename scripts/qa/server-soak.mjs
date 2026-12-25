// Server soak: many matches of every online game, back to back and in
// parallel rooms, against a server this script starts itself (free port, own
// data folder, scripts/qa/soak-preload.mjs loaded for the measurements).
// No browser.
//
//   (cd server && npm run build)
//   node scripts/qa/server-soak.mjs [--rooms=20] [--series-min=9] [--skip-series] [--latency]
//
// Phase A  every online game once, all in parallel party rooms (1 human + 3 bots,
//          the human mashes random input). Each must start, stream ~30 snapshots/s
//          with only finite numbers, and end by itself — not instantly, not by the
//          watchdog. Snapshot size per game is measured here.
// Phase B  `rooms` parallel rooms with 1-4 humans each play a whole best-of-5
//          series (five games back to back). Some humans drop or leave at a random
//          moment. Server tick time, event-loop delay and snapshot rate are measured.
// Phase C  everyone disconnects: timers, intervals and heap must return to the
//          idle baseline (nothing left running, no room kept alive).
//
// FAIL on: an exception or watchdog line in the server log, a game that never
// starts / never ends / ends in under 3 s, a non-finite number in a snapshot,
// snapshot rate under 25/s, a tick over 33 ms at p95, timers or intervals left
// after everyone left, heap growth over 8 MB.
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { checker } from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const { io } = createRequire(join(ROOT, 'x.js'))('socket.io-client');
const argv = process.argv.slice(2);
const opt = (k, d) => { const a = argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : d; };
const ROOMS = Number(opt('rooms', 20)), SERIES_MIN = Number(opt('series-min', 9));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = process.env.QA_OUT ?? join(tmpdir(), 'bash-arena-qa');
mkdirSync(join(OUT, 'soak'), { recursive: true });
const c = checker('server-soak');

// ---- the online catalog, read from the built server (ids + durations)
const catalogSrc = readFileSync(join(ROOT, 'server', 'src', 'catalog.ts'), 'utf8');
const CATALOG = [...catalogSrc.matchAll(/^\s*g\('([\w-]+)',\s*'(\w+)',\s*(\d+)/gm)].map((m) => ({ id: m[1], mechanic: m[2], duration: Number(m[3]) }));

// ---- server
const entry = join(ROOT, 'server', 'dist', 'index.js');
if (!existsSync(entry)) { console.error('Build the server first: (cd server && npm run build)'); process.exit(2); }
const port = await new Promise((res) => { const s = createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const stats = [], serverLog = [];
const child = spawn(process.execPath, ['--expose-gc', '--import', join(HERE, 'soak-preload.mjs'), entry], {
  cwd: ROOT, env: { ...process.env, PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), 'soak-')) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let up; const ready = new Promise((r) => { up = r; });
let carry = '';
child.stdout.on('data', (d) => {
  carry += String(d);
  const lines = carry.split('\n'); carry = lines.pop();
  for (const l of lines) {
    if (l.startsWith('[soak] ')) { try { stats.push(JSON.parse(l.slice(7))); } catch { /* partial */ } } else { serverLog.push(l); if (l.includes('bash-arena server')) up(); }
  }
});
child.stderr.on('data', (d) => serverLog.push(...String(d).split('\n').filter(Boolean).map((l) => 'ERR ' + l)));
let exited = null;
child.on('exit', (code, sig) => { exited = { code, sig }; });
await Promise.race([ready, sleep(15000)]);
const URL_ = `http://localhost:${port}`;
console.log(`server pid ${child.pid} on ${URL_}, ${CATALOG.length} online games`);

// ---- client
const clients = new Set();
function client(name) {
  const s = io(URL_, { transports: ['websocket'], reconnection: false });
  const cl = { name, s, states: 0, bytes: 0, maxBytes: 0, bad: [], start: null, end: null, startAt: 0, endAt: 0, firstStateAt: 0, lastStateAt: 0, gaps: [], series: null, seriesEnd: null, games: [], input: null, seq: 0 };
  const finite = (v, path) => {
    if (typeof v === 'number') { if (!Number.isFinite(v)) cl.bad.push(path); } else if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) finite(v[i], `${path}[${i}]`); } else if (v && typeof v === 'object') { for (const k in v) finite(v[k], `${path}.${k}`); } else if (v === null) cl.bad.push(path + '=null');
  };
  s.on('state', (m) => {
    const now = Date.now();
    cl.states++;
    if (!cl.firstStateAt) cl.firstStateAt = now; else cl.gaps.push(now - cl.lastStateAt);
    cl.lastStateAt = now;
    if (cl.states % 8 === 0) { const n = JSON.stringify(m).length; cl.bytes += n; cl.sized = (cl.sized ?? 0) + 1; if (n > cl.maxBytes) cl.maxBytes = n; }
    if (cl.states % 5 === 0 && cl.bad.length < 5) finite(m, 'state');
  });
  s.on('match:start', (m) => { cl.start = m; cl.startAt = Date.now(); cl.end = null; cl.states = 0; cl.bytes = 0; cl.sized = 0; cl.maxBytes = 0; cl.firstStateAt = 0; cl.gaps = []; });
  s.on('match:end', (m) => {
    cl.end = m; cl.endAt = Date.now();
    const secs = (cl.endAt - cl.startAt) / 1000;
    const g = cl.gaps.slice().sort((a, b) => a - b);
    cl.games.push({ gameId: cl.start?.gameId, secs, rate: cl.states / Math.max(0.1, (cl.lastStateAt - cl.firstStateAt) / 1000), bytes: cl.sized ? cl.bytes / cl.sized : 0, maxBytes: cl.maxBytes, gapP99: g[Math.floor(g.length * 0.99)] ?? 0, gapMax: g[g.length - 1] ?? 0, ranking: m?.ranking?.length });
    finite(m, 'match:end');
  });
  s.on('series:next', (m) => { cl.series = m; });
  s.on('series:end', (m) => { cl.seriesEnd = m; finite(m, 'series:end'); });
  cl.ready = new Promise((res, rej) => { s.on('connect', () => s.emit('hello', { name }, (w) => res(w))); s.on('connect_error', rej); });
  cl.ask = (ev, ...args) => new Promise((res) => { const t = setTimeout(() => res('__timeout__'), 4000); s.emit(ev, ...args, (v) => { clearTimeout(t); res(v); }); });
  // A thumb that never rests: new direction a few times per second, ability + jump spam, at 30 Hz.
  let ax = 0, ay = 0, pos = 0.5;
  cl.input = setInterval(() => {
    if (!cl.start || cl.end) return;
    if (Math.random() < 0.12) { const a = Math.random() * 6.283; const m = Math.random() < 0.15 ? 0 : 1; ax = Math.cos(a) * m; ay = Math.sin(a) * m; pos = Math.random(); }
    s.emit('input', { seq: ++cl.seq, ax, ay, pos, jump: Math.random() < 0.08, ult: Math.random() < 0.1 });
  }, 33);
  cl.close = () => { clearInterval(cl.input); s.close(); clients.delete(cl); };
  clients.add(cl);
  return cl;
}
const until = async (fn, ms, step = 100) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(step); } return !!fn(); };
const serverErrors = () => stats.flatMap((s) => s.errors ?? []);
const tickStats = (from, to) => {
  const win = stats.filter((s) => s.t >= from && s.t <= to);
  const t33 = win.map((s) => s.timers?.['33']).filter(Boolean);
  const n = t33.reduce((a, b) => a + b.n, 0);
  return {
    seconds: win.length, ticks: n,
    tickMeanMs: n ? t33.reduce((a, b) => a + b.sum, 0) / n : 0,
    tickP95Ms: Math.max(0, ...t33.map((b) => b.p95)), tickMaxMs: Math.max(0, ...t33.map((b) => b.max)),
    busyPct: win.length ? (win.reduce((a, s) => a + Object.values(s.timers ?? {}).reduce((x, b) => x + b.sum, 0), 0) / (win.length * 1000)) * 100 : 0,
    loopP99Ms: Math.max(0, ...win.map((s) => s.loopP99)), loopMaxMs: Math.max(0, ...win.map((s) => s.loopMax)),
    maxIntervals: Math.max(0, ...win.map((s) => s.intervals)), heapMaxMB: Math.max(0, ...win.map((s) => s.heapMB)), rssMaxMB: Math.max(0, ...win.map((s) => s.rssMB)),
  };
};
const gcNow = async () => { child.kill('SIGUSR2'); await sleep(2300); return stats[stats.length - 1]; };

try {
  await sleep(1500);
  const idle = await gcNow();
  c.ok(!!idle, 'the server is up and reports its vital signs', idle ? `heap ${idle.heapMB} MB, ${idle.intervals} intervals, ${idle.timeouts} timers` : serverLog.slice(-3).join(' | '));

  // ===== A. every online game once, in parallel ================================
  const tA = Date.now();
  const A = [];
  for (const g of CATALOG) {
    const cl = client('soak_' + g.id.replace('-', ''));
    await cl.ready;
    const code = await cl.ask('room:create');
    cl.s.emit('room:game', g.id);
    await sleep(40);
    cl.s.emit('room:start');
    A.push({ g, cl, code });
  }
  const longest = Math.max(...CATALOG.map((g) => g.duration));
  await until(() => A.every((r) => r.cl.games.length >= 1), (longest + 5 + 30) * 1000, 500);
  const perGame = [];
  for (const { g, cl } of A) {
    const r = cl.games[0];
    const picked = cl.games[0]?.gameId === g.id;
    c.ok(!!r && picked && r.secs >= 3 && r.secs <= g.duration + 19, `A ${g.id.padEnd(10)} ${g.mechanic.padEnd(10)} starts, runs and ends by itself`,
      r ? `${r.secs.toFixed(1)} s of ${g.duration} s${picked ? '' : ' (server played ' + r.gameId + ')'}, ${r.rate.toFixed(1)} snapshots/s, ${Math.round(r.bytes)} bytes each (max ${r.maxBytes}), ${(r.bytes * r.rate / 1024).toFixed(1)} KB/s per player` : cl.start ? 'never ended' : 'never started');
    if (r) {
      c.ok(r.rate >= 25, `A ${g.id.padEnd(10)} snapshot rate at least 25/s`, `${r.rate.toFixed(1)}/s, longest gap ${r.gapMax} ms, p99 ${r.gapP99} ms`);
      perGame.push({ id: g.id, mechanic: g.mechanic, secs: +r.secs.toFixed(1), duration: g.duration, rate: +r.rate.toFixed(1), bytes: Math.round(r.bytes), maxBytes: r.maxBytes, kbps: +(r.bytes * r.rate / 1024).toFixed(1), gapMax: r.gapMax });
    }
    c.ok(cl.bad.length === 0, `A ${g.id.padEnd(10)} every number in its snapshots is finite`, cl.bad.slice(0, 3).join(', '));
  }
  const sA = tickStats(tA + 8000, tA + 60000);
  console.log(`      phase A (${CATALOG.length} rooms in parallel): tick mean ${sA.tickMeanMs.toFixed(3)} ms, p95 ${sA.tickP95Ms} ms, max ${sA.tickMaxMs} ms, sims use ${sA.busyPct.toFixed(1)}% of one core, loop delay p99 ${sA.loopP99Ms} ms`);
  for (const { cl } of A) cl.close();
  await sleep(1500);

  // ===== B. parallel rooms, whole series, humans come and go ====================
  if (!argv.includes('--skip-series')) {
    const tB = Date.now();
    const rooms = [];
    for (let i = 0; i < ROOMS; i++) {
      const humans = 1 + (i % 4);
      const host = client(`r${i}h0`); await host.ready;
      const members = [host];
      let code = null;
      if (i % 5 === 4) { host.s.emit('queue:join'); } // quick play (bots fill after 5 s — may also merge with another queued room)
      else {
        code = await host.ask('room:create');
        for (let k = 1; k < humans; k++) { const m = client(`r${i}h${k}`); await m.ready; await m.ask('room:join', code); members.push(m); }
        if (i % 3 === 0 && humans === 4) host.s.emit('room:mode', '2v2');
        await sleep(30);
        host.s.emit('room:start');
      }
      rooms.push({ i, members, code });
    }
    // Chaos: a third of the rooms lose a human at a random stage (drop, or a polite series:leave).
    const chaos = [];
    for (const r of rooms) {
      if (r.i % 3 !== 1) continue;
      const who = r.members[r.members.length - 1];
      const at = 4000 + Math.random() * 150000;
      chaos.push(sleep(at).then(() => { if (Math.random() < 0.5) who.close(); else { who.s.emit('series:leave'); who.left = true; } r.leftAt = at; }));
    }
    const alive = () => rooms.flatMap((r) => r.members).filter((m) => clients.has(m) && !m.left);
    const done = await until(() => alive().every((m) => m.seriesEnd), SERIES_MIN * 60000, 1000);
    const sB = tickStats(tB + 10000, Date.now());
    const games = rooms.flatMap((r) => r.members.flatMap((m) => m.games));
    const finished = alive().filter((m) => m.seriesEnd).length;
    c.ok(done, `B ${ROOMS} parallel rooms: every series reached its end screen`, `${finished}/${alive().length} players saw series:end, ${games.length} game results received, ${Math.round((Date.now() - tB) / 1000)} s`);
    const short = games.filter((g) => g.secs < 3), slow = games.filter((g) => g.rate < 25);
    c.ok(short.length === 0, 'B no game ended in under 3 s', short.slice(0, 5).map((g) => `${g.gameId} ${g.secs.toFixed(1)}s`).join(', '));
    c.ok(slow.length === 0, 'B every game streamed at least 25 snapshots/s to every player', slow.slice(0, 5).map((g) => `${g.gameId} ${g.rate.toFixed(1)}/s`).join(', '));
    const bad = rooms.flatMap((r) => r.members.flatMap((m) => m.bad));
    c.ok(bad.length === 0, 'B every number in every snapshot is finite', bad.slice(0, 4).join(', '));
    c.ok(sB.tickP95Ms <= 33.3, `B server tick p95 stays under one tick (33.3 ms) with ${ROOMS} rooms`, `tick mean ${sB.tickMeanMs.toFixed(3)} ms, p95 ${sB.tickP95Ms} ms, max ${sB.tickMaxMs} ms; all timers use ${sB.busyPct.toFixed(1)}% of one core; loop delay p99 ${sB.loopP99Ms} ms, max ${sB.loopMaxMs} ms; heap max ${sB.heapMaxMB} MB, rss max ${sB.rssMaxMB} MB`);
    const gaps = games.map((g) => g.gapMax).sort((a, b) => a - b);
    console.log(`      snapshot gaps seen by clients: median of per-game longest gap ${gaps[gaps.length >> 1]} ms, worst ${gaps[gaps.length - 1]} ms`);
    await Promise.race([Promise.all(chaos), sleep(100)]);
    writeFileSync(join(OUT, 'soak', 'series.json'), JSON.stringify({ sB, games }, null, 1));
  }

  // ===== C. everyone leaves: nothing may keep running ==========================
  for (const cl of [...clients]) cl.close();
  await sleep(4000);
  const after = await gcNow();
  c.ok(after.intervals <= idle.intervals, 'C no sim / watchdog interval is left after everyone disconnected', `${after.intervals} intervals now, ${idle.intervals} when idle`);
  c.ok(after.timeouts <= idle.timeouts + 2, 'C no room timer is left after everyone disconnected', `${after.timeouts} timers now, ${idle.timeouts} when idle`);
  c.ok(after.heapMB - idle.heapMB < 8, 'C heap returns to the idle level (no rooms or sims kept alive)', `${idle.heapMB} MB idle -> ${after.heapMB} MB after`);
  const errs = serverErrors();
  c.ok(errs.length === 0 && !serverLog.some((l) => l.startsWith('ERR ')), 'the server log has no exception, watchdog or guard line', [...new Set(errs)].slice(0, 4).join(' | ').slice(0, 500) || serverLog.filter((l) => l.startsWith('ERR ')).slice(0, 3).join(' | '));
  c.ok(exited === null, 'the server process is still running', JSON.stringify(exited));
  writeFileSync(join(OUT, 'soak', 'games.json'), JSON.stringify({ perGame, idle, after, sA }, null, 1));
  console.log('\nSnapshot size per game (1 human + 3 bots):');
  for (const g of perGame.sort((a, b) => b.kbps - a.kbps)) console.log(`  ${g.id.padEnd(10)} ${g.mechanic.padEnd(10)} ${String(g.bytes).padStart(5)} B avg  ${String(g.maxBytes).padStart(5)} B max  ${String(g.rate).padStart(5)}/s  ${String(g.kbps).padStart(6)} KB/s  ran ${g.secs}/${g.duration} s`);
} catch (e) {
  c.ok(false, 'soak script ran to the end', String(e.stack || e).slice(0, 400));
} finally {
  for (const cl of [...clients]) cl.close();
  child.kill('SIGTERM');
}
c.done();
setTimeout(() => process.exit(process.exitCode ?? 0), 500);
