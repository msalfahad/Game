// Preload for server-soak.mjs:  node --expose-gc --import ./scripts/qa/soak-preload.mjs server/dist/index.js
// Measures the server from the inside WITHOUT touching its code: how long every
// timer callback runs (the 30 Hz sim ticks are setInterval callbacks), event-loop
// delay, heap after a forced GC, live timers, and everything written to
// console.error / console.warn. Prints one "[soak] {json}" line per second.
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

const loop = monitorEventLoopDelay({ resolution: 5 });
loop.enable();
const buckets = new Map(); // interval ms -> callback durations in this window
const live = new Set();
const errors = [];
const realSetInterval = globalThis.setInterval, realClearInterval = globalThis.clearInterval;
globalThis.setInterval = (fn, ms, ...args) => {
  const key = Math.round(ms ?? 0);
  const wrapped = (...a) => {
    const t0 = performance.now();
    try { return fn(...a); } finally {
      let b = buckets.get(key); if (!b) buckets.set(key, (b = []));
      b.push(performance.now() - t0);
    }
  };
  const h = realSetInterval(wrapped, ms, ...args);
  live.add(h);
  return h;
};
globalThis.clearInterval = (h) => { live.delete(h); return realClearInterval(h); };
for (const k of ['error', 'warn']) {
  const o = console[k].bind(console);
  console[k] = (...a) => { errors.push(`[${k}] ` + a.map((x) => (x instanceof Error ? x.stack : typeof x === 'string' ? x : JSON.stringify(x))).join(' ').slice(0, 400)); return o(...a); };
}
process.on('uncaughtExceptionMonitor', (e) => errors.push('[uncaught] ' + String(e?.stack ?? e).slice(0, 400)));

const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);
let wantGc = false;
process.on('SIGUSR2', () => { wantGc = true; });
realSetInterval(() => {
  if (wantGc && globalThis.gc) { globalThis.gc(); globalThis.gc(); }
  const timers = {};
  for (const [ms, arr] of buckets) {
    arr.sort((x, y) => x - y);
    timers[ms] = { n: arr.length, p50: +pct(arr, 0.5).toFixed(3), p95: +pct(arr, 0.95).toFixed(3), max: +(arr[arr.length - 1] ?? 0).toFixed(3), sum: +arr.reduce((x, y) => x + y, 0).toFixed(2) };
  }
  buckets.clear();
  const res = process.getActiveResourcesInfo();
  const m = process.memoryUsage();
  const cpu = process.cpuUsage();
  console.log('[soak] ' + JSON.stringify({
    t: Date.now(), gc: wantGc, timers, intervals: live.size,
    timeouts: res.filter((r) => r === 'Timeout').length, handles: res.length,
    loopP50: +(loop.percentile(50) / 1e6).toFixed(2), loopP99: +(loop.percentile(99) / 1e6).toFixed(2), loopMax: +(loop.max / 1e6).toFixed(2),
    heapMB: +(m.heapUsed / 1048576).toFixed(2), rssMB: +(m.rss / 1048576).toFixed(1), cpuMs: Math.round((cpu.user + cpu.system) / 1000),
    errors: errors.splice(0),
  }));
  wantGc = false;
  loop.reset();
}, 1000).unref();
