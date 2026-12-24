// Load and soak test: N simulated phones in full party rooms of 4, playing
// best-of-5 series with random input, against a running server.
//
//   node scripts/load/loadtest.mjs --url http://localhost:3033 --clients 40 --minutes 3
//   node scripts/load/loadtest.mjs --clients 200 --minutes 5            # starts its own server
//   node scripts/load/loadtest.mjs --clients 40 --minutes 20 --drain 90 # soak + memory check
//
// Options
//   --url URL        server to test (default: start server/dist/index.js on a free port)
//   --clients N      simulated phones, in rooms of 4 (default 40 = 10 full rooms)
//   --minutes M      how long to keep playing (default 3)
//   --ramp S         seconds over which rooms are opened (default 10)
//   --drain S        after the run, close every client and watch memory for S seconds (default 20)
//   --humans K       humans per room, 1-4; the rest are server bots (default 4)
//   --gc-cmd CMD     shell command run 10 s into the drain to make the server collect
//                    garbage (see gc-on-signal.mjs), e.g. "docker kill -s USR2 game"
//   --out FILE       write the full report as JSON
//   --label TEXT     name shown in the report
//
// What it reports
//   server (from GET /health every 5 s): tick time mean / p95 / max, event-loop
//     lag, CPU, memory over time, traffic;
//   clients: snapshots per second, gaps between snapshots (stutter), stalls
//     (gap > 250 ms), skipped ticks, input→ack time, kilobytes per second per
//     phone, errors and disconnects.
// Exit code 0 when there were no errors, no stalls and no unexpected disconnects.

import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { Bot, getJson, mean, pct, r1, r2, sleep, startServer } from './lib.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : def;
};
const CLIENTS = Number(arg('clients', 40));
const MINUTES = Number(arg('minutes', 3));
const RAMP_S = Number(arg('ramp', 10));
const DRAIN_S = Number(arg('drain', 20));
const HUMANS = Math.max(1, Math.min(4, Number(arg('humans', 4))));
const OUT = arg('out', '');
const GC_CMD = arg('gc-cmd', '');
const LABEL = arg('label', `${CLIENTS} clients`);

let srv = null;
let URL_ = arg('url', '');
if (!URL_) {
  // More sockets than the default per-address limit come from this one machine.
  srv = await startServer({ env: { MAX_CONN_PER_IP: '100000', MAX_CONNECTIONS: '100000' } });
  URL_ = srv.url;
}
URL_ = URL_.replace(/\/$/, '');
const ROOMS = Math.ceil(CLIENTS / HUMANS);
console.log(`load test "${LABEL}": ${CLIENTS} clients in ${ROOMS} rooms of ${HUMANS}, ${MINUTES} min, against ${URL_}`);

const selfLag = monitorEventLoopDelay({ resolution: 10 });
selfLag.enable();

// --- server sampling ---------------------------------------------------------------
const samples = [];
const t0 = Date.now();
const health = async () => (await getJson(`${URL_}/health`).catch(() => ({ body: null }))).body;
const base = await health();
if (!base) { console.error('The server does not answer GET /health — is it running a current build?'); process.exit(2); }
console.log(`server ${base.version} (${base.commit}) ${base.node}; before the test: rss ${base.memory.rssMb} MB, heap ${base.memory.heapMb} MB`);
let healthFails = 0;
const sampler = setInterval(async () => {
  const h = await health();
  if (!h) { healthFails++; return; }
  samples.push({ t: Math.round((Date.now() - t0) / 1000), sockets: h.sockets, games: h.games, series: h.series, ...h.tick, lagMean: h.loopLag.meanMs, lagP95: h.loopLag.p95Ms, lagMax: h.loopLag.maxMs, cpu: h.cpuPct, rss: h.memory.rssMb, heap: h.memory.heapMb, outKbps: h.traffic.outKbps, inKbps: h.traffic.inKbps });
}, 5000);

// --- clients -------------------------------------------------------------------------
const bots = [];
let stop = false;
let roomErrors = 0;
let seriesDone = 0;

async function runRoom(idx) {
  const n = Math.min(HUMANS, CLIENTS - idx * HUMANS);
  if (n <= 0) return;
  const crew = Array.from({ length: n }, (_, i) => new Bot(URL_, `L${idx}_${i}`));
  bots.push(...crew);
  try {
    await Promise.all(crew.map((c) => c.ready));
    const code = await crew[0].ask('room:create');
    if (typeof code !== 'string' || code.length !== 4) throw new Error('room:create answered ' + code);
    for (const c of crew.slice(1)) {
      const ok = await c.ask('room:join', code);
      if (ok !== code) throw new Error('room:join answered ' + ok);
    }
    crew[0].s.emit('room:start');
    // Every series that ends: all humans vote for a rematch, which starts the next one.
    for (const c of crew) {
      c.s.on('series:end', () => {
        if (c === crew[0]) seriesDone++;
        if (!stop) setTimeout(() => c.s.emit('rematch:vote'), 500 + Math.random() * 1500);
      });
    }
  } catch (e) {
    roomErrors++;
    console.error(`room ${idx}: ${e.message}`);
  }
}

for (let i = 0; i < ROOMS; i++) {
  void runRoom(i);
  await sleep((RAMP_S * 1000) / ROOMS);
}

const endAt = t0 + MINUTES * 60000;
let lastLine = 0;
while (Date.now() < endAt) {
  await sleep(1000);
  if (Date.now() - lastLine >= 30000 && samples.length) {
    lastLine = Date.now();
    const s = samples.at(-1);
    console.log(`  t=${String(s.t).padStart(4)}s sockets ${s.sockets} games ${s.games} | tick mean ${s.meanMs} p95 ${s.p95Ms} max ${s.maxMs} ms | lag p95 ${s.lagP95} max ${s.lagMax} ms | cpu ${s.cpu}% rss ${s.rss} MB heap ${s.heap} MB | out ${Math.round(s.outKbps)} kbit/s`);
  }
}
stop = true;
const playSec = (Date.now() - t0) / 1000;
const busy = samples.filter((s) => s.games > 0);

// --- drain: everyone leaves; does memory come back? ------------------------------------
const unexpected = bots.filter((b) => b.stat.disconnects > 0).length;
for (const b of bots) b.close();
const drain = [];
for (let s = 0; s < DRAIN_S; s += 5) {
  await sleep(5000);
  if (GC_CMD && s === 5) { try { execSync(GC_CMD, { stdio: 'ignore' }); } catch (e) { console.error('gc-cmd failed:', e.message); } }
  const h = await health();
  if (h) drain.push({ t: s + 5, sockets: h.sockets, players: h.players, series: h.series, games: h.games, rss: h.memory.rssMb, heap: h.memory.heapMb });
}
clearInterval(sampler);
const after = await health();

// --- report -----------------------------------------------------------------------------
const all = (f) => bots.flatMap(f);
const gaps = all((b) => b.stat.gaps);
const acks = all((b) => b.stat.ackMs);
const sum = (f) => bots.reduce((a, b) => a + f(b), 0);
const perClientKBs = bots.map((b) => b.stat.bytes / 1024 / playSec);
const col = (k) => busy.map((s) => s[k]);
const report = {
  label: LABEL, url: URL_, clients: CLIENTS, rooms: ROOMS, humansPerRoom: HUMANS, minutes: r2(playSec / 60),
  server: {
    version: base.version, commit: base.commit, node: base.node,
    tickMs: { mean: r2(mean(col('meanMs'))), p95: r2(pct(col('p95Ms'), 0.5)), p95Worst: r2(Math.max(0, ...col('p95Ms'))), max: r2(Math.max(0, ...col('maxMs'))) },
    ticksPerSec: r1(mean(col('perSec'))),
    tickOverruns: (after?.tickOverrunsTotal ?? 0) - (base.tickOverrunsTotal ?? 0),
    loopLagMs: { mean: r2(mean(col('lagMean'))), p95: r2(pct(col('lagP95'), 0.5)), p95Worst: r2(Math.max(0, ...col('lagP95'))), max: r2(Math.max(0, ...col('lagMax'))) },
    cpuPct: { mean: r1(mean(col('cpu'))), max: r1(Math.max(0, ...col('cpu'))) },
    rssMb: { before: base.memory.rssMb, mean: r1(mean(col('rss'))), max: r1(Math.max(0, ...col('rss'))), afterDrain: after?.memory.rssMb },
    heapMb: { before: base.memory.heapMb, mean: r1(mean(col('heap'))), max: r1(Math.max(0, ...col('heap'))), afterDrain: after?.memory.heapMb },
    outKbps: { mean: r1(mean(col('outKbps'))), max: r1(Math.max(0, ...col('outKbps'))) },
    maxGames: Math.max(0, ...samples.map((s) => s.games)),
    errors: after ? { uncaught: after.errors.uncaught - base.errors.uncaught, rejections: after.errors.rejections - base.errors.rejections, refused: after.errors.refusedFull - base.errors.refusedFull } : null,
    healthFails,
    leftAfterDrain: after ? { sockets: after.sockets, players: after.players, series: after.series, games: after.games, rooms: after.rooms } : null,
  },
  clientSide: {
    seriesFinished: seriesDone, matchesFinished: sum((b) => b.stat.matches),
    snapshotsPerSecPerClientInMatch: r1(1000 / (mean(gaps) || 1)),
    snapshotGapMs: { mean: r1(mean(gaps)), p95: r1(pct(gaps, 0.95)), p99: r1(pct(gaps, 0.99)), max: r1(Math.max(0, ...bots.map((b) => b.stat.maxGap))) },
    stallsOver250ms: sum((b) => b.stat.stalls),
    skippedTicks: sum((b) => b.stat.tickSkips),
    inputToAckMs: { p50: r1(pct(acks, 0.5)), p95: r1(pct(acks, 0.95)), max: r1(pct(acks, 1)) },
    kBPerSecPerClient: { mean: r2(mean(perClientKBs)), max: r2(Math.max(0, ...perClientKBs)) },
    inputsSent: sum((b) => b.stat.inputs), snapshotsReceived: sum((b) => b.stat.states),
    errors: all((b) => b.stat.errors).slice(0, 20), errorCount: sum((b) => b.stat.errors.length) + roomErrors,
    unexpectedDisconnects: unexpected,
    // If the generator itself runs late, client-side gaps are its fault, not the server's.
    generatorLoopLagMs: { p95: r1(Math.max(0, selfLag.percentile(95) / 1e6 - 10)), max: r1(Math.max(0, selfLag.max / 1e6 - 10)) },
  },
  timeline: samples,
  drain,
};

const s = report.server, c = report.clientSide;
console.log(`
=== ${LABEL}: ${CLIENTS} clients, ${ROOMS} rooms, ${report.minutes} min ===
server tick time   mean ${s.tickMs.mean} ms   p95 ${s.tickMs.p95} ms (worst 5 s window ${s.tickMs.p95Worst})   max ${s.tickMs.max} ms   ticks/s ${s.ticksPerSec}   overruns(>33ms) ${s.tickOverruns}
event-loop lag     mean ${s.loopLagMs.mean} ms   p95 ${s.loopLagMs.p95} ms (worst window ${s.loopLagMs.p95Worst})   max ${s.loopLagMs.max} ms
cpu (one core=100) mean ${s.cpuPct.mean}%   max ${s.cpuPct.max}%
memory rss         before ${s.rssMb.before} MB   mean ${s.rssMb.mean}   max ${s.rssMb.max}   after everyone left ${s.rssMb.afterDrain} MB
memory heap        before ${s.heapMb.before} MB   mean ${s.heapMb.mean}   max ${s.heapMb.max}   after everyone left ${s.heapMb.afterDrain} MB
traffic out        mean ${s.outKbps.mean} kbit/s total   = ${r2(s.outKbps.mean / 8 / Math.max(1, CLIENTS))} kB/s per client (server count)
client: download   ${c.kBPerSecPerClient.mean} kB/s per client averaged over the run (max ${c.kBPerSecPerClient.max})
client: snapshots  ${c.snapshotsPerSecPerClientInMatch}/s in a match   gap mean ${c.snapshotGapMs.mean} ms  p95 ${c.snapshotGapMs.p95}  p99 ${c.snapshotGapMs.p99}  max ${c.snapshotGapMs.max} ms
client: stalls >250 ms ${c.stallsOver250ms}   skipped ticks ${c.skippedTicks}   input→ack p50 ${c.inputToAckMs.p50} ms  p95 ${c.inputToAckMs.p95}  max ${c.inputToAckMs.max}
played             ${c.matchesFinished / HUMANS | 0} games, ${c.seriesFinished} series finished, peak ${s.maxGames} games at once
errors             client ${c.errorCount}   unexpected disconnects ${c.unexpectedDisconnects}   server uncaught ${s.errors?.uncaught} / refused ${s.errors?.refused}   health polls failed ${healthFails}
after drain        ${JSON.stringify(s.leftAfterDrain)}
generator lag      p95 ${c.generatorLoopLagMs.p95} ms  max ${c.generatorLoopLagMs.max} ms (client-side gaps are only trustworthy when this is small)
`);
if (OUT) { writeFileSync(OUT, JSON.stringify(report, null, 1)); console.log('report written to', OUT); }

if (srv) { srv.child.kill('SIGTERM'); await srv.exited; }
const bad = c.errorCount > 0 || c.unexpectedDisconnects > 0 || c.stallsOver250ms > 0 || (s.errors?.uncaught ?? 0) > 0 ||
  (s.leftAfterDrain && (s.leftAfterDrain.sockets > 0 || s.leftAfterDrain.series > 0 || s.leftAfterDrain.games > 0));
process.exit(bad ? 1 : 0);
