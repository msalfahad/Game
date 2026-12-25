import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

// Cheap always-on measurements for /health, the periodic log line and the load
// tests in scripts/load: how long each simulation tick takes, how late the
// event loop runs, CPU, memory and traffic. Everything is summarised in 5 s
// windows; nothing here allocates per tick.

// --- one-line structured logs ---------------------------------------------------
// `2026-12-24T22:30:00.123Z INFO  series.start players=3 mode=ffa`
// One event per line, so the host's log viewer can be read and searched.
type Fields = Record<string, unknown>;
function fmt(v: unknown): string {
  if (v instanceof Error) return JSON.stringify(v.stack ? v.stack.split('\n').slice(0, 6).map((s) => s.trim()).join(' | ') : v.message);
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toFixed(2);
  if (typeof v === 'string') return /^[\w.:/@+-]+$/.test(v) ? v : JSON.stringify(v);
  if (v === undefined) return '-';
  return JSON.stringify(v);
}
function line(level: string, event: string, fields?: Fields): string {
  let s = `${new Date().toISOString()} ${level.padEnd(5)} ${event}`;
  if (fields) for (const k in fields) s += ` ${k}=${fmt(fields[k])}`;
  return s;
}
export const log = {
  info: (event: string, fields?: Fields) => console.log(line('INFO', event, fields)),
  warn: (event: string, fields?: Fields) => console.warn(line('WARN', event, fields)),
  error: (event: string, fields?: Fields) => console.error(line('ERROR', event, fields)),
};

// --- counters -------------------------------------------------------------------
export const counters = {
  uncaught: 0, // uncaught exceptions the process survived
  rejections: 0, // unhandled promise rejections
  refusedOrigin: 0, // connections refused: web site not on the allow-list
  refusedFull: 0, // connections refused: instance or IP at its limit
  connections: 0, // sockets accepted since start
};

// --- tick time --------------------------------------------------------------------
const WINDOW_MS = 5000;
const MAX_SAMPLES = 16384; // per window; beyond that every n-th tick is kept
const samples = new Float32Array(MAX_SAMPLES);
let nTicks = 0; // ticks in the current window
let sumTick = 0;
let maxTick = 0;
let overruns = 0; // ticks that took longer than their 33 ms slot
let bytesOut = 0, msgsOut = 0, bytesIn = 0, msgsIn = 0;

/** Record one simulation step (called by guardedInterval for every tick of every game). */
export function recordTick(ms: number) {
  if (nTicks < MAX_SAMPLES) samples[nTicks] = ms;
  else samples[(nTicks * 7919) % MAX_SAMPLES] = ms; // keep a spread of the overflow
  nTicks++;
  sumTick += ms;
  if (ms > maxTick) maxTick = ms;
  if (ms > 33.4) overruns++;
}
export function recordOut(bytes: number) { bytesOut += bytes; msgsOut++; }
export function recordIn(bytes: number) { bytesIn += bytes; msgsIn++; }

export interface Window {
  /** Simulation ticks in the window: count per second and duration in ms. */
  tick: { perSec: number; meanMs: number; p95Ms: number; maxMs: number; overruns: number };
  /** How late timers fire (ms). Over ~15 ms players start to see stutter. */
  loopLag: { meanMs: number; p95Ms: number; maxMs: number };
  /** Share of ONE cpu core this process used (100 = a whole core). */
  cpuPct: number;
  rssMb: number;
  heapMb: number;
  outKbps: number; // socket payload sent, kilobits per second
  outMsgsPerSec: number;
  inKbps: number;
  inMsgsPerSec: number;
}

const empty: Window = {
  tick: { perSec: 0, meanMs: 0, p95Ms: 0, maxMs: 0, overruns: 0 },
  loopLag: { meanMs: 0, p95Ms: 0, maxMs: 0 },
  cpuPct: 0, rssMb: 0, heapMb: 0, outKbps: 0, outMsgsPerSec: 0, inKbps: 0, inMsgsPerSec: 0,
};
let last: Window = empty;
/** Worst values of the last minute (12 windows), so a spike is still visible a little later. */
const recent: Window[] = [];
let totalOverruns = 0;

const r2 = (n: number) => Math.round(n * 100) / 100;
const lag = monitorEventLoopDelay({ resolution: 10 });
let cpuAt = process.cpuUsage();
let windowAt = performance.now();

function roll() {
  const now = performance.now();
  const sec = Math.max(0.001, (now - windowAt) / 1000);
  windowAt = now;
  const kept = Math.min(nTicks, MAX_SAMPLES);
  let p95 = 0;
  if (kept > 0) {
    const sorted = samples.subarray(0, kept).slice().sort();
    p95 = sorted[Math.min(kept - 1, Math.floor(kept * 0.95))];
  }
  const cpu = process.cpuUsage(cpuAt);
  cpuAt = process.cpuUsage();
  const mem = process.memoryUsage();
  // monitorEventLoopDelay reports the timer interval it observed (resolution +
  // delay), in nanoseconds: subtract the 10 ms resolution to get the lateness.
  const lagMs = (ns: number) => Math.max(0, ns / 1e6 - 10);
  last = {
    tick: { perSec: r2(nTicks / sec), meanMs: r2(nTicks ? sumTick / nTicks : 0), p95Ms: r2(p95), maxMs: r2(maxTick), overruns },
    loopLag: lag.count > 0 ? { meanMs: r2(lagMs(lag.mean)), p95Ms: r2(lagMs(lag.percentile(95))), maxMs: r2(lagMs(lag.max)) } : empty.loopLag,
    cpuPct: r2(((cpu.user + cpu.system) / 1e6 / sec) * 100),
    rssMb: r2(mem.rss / 1048576),
    heapMb: r2(mem.heapUsed / 1048576),
    outKbps: r2((bytesOut * 8) / 1000 / sec),
    outMsgsPerSec: r2(msgsOut / sec),
    inKbps: r2((bytesIn * 8) / 1000 / sec),
    inMsgsPerSec: r2(msgsIn / sec),
  };
  totalOverruns += overruns;
  recent.push(last);
  if (recent.length > 12) recent.shift();
  nTicks = 0; sumTick = 0; maxTick = 0; overruns = 0;
  bytesOut = 0; msgsOut = 0; bytesIn = 0; msgsIn = 0;
  lag.reset();
}

let started = false;
export function startMetrics() {
  if (started) return;
  started = true;
  lag.enable();
  setInterval(roll, WINDOW_MS).unref();
}

/** The last finished 5 s window plus the worst of the last minute. */
export function snapshot(): { last5s: Window; worst60s: { tickMaxMs: number; tickP95Ms: number; loopLagMaxMs: number; loopLagP95Ms: number; cpuPct: number }; tickOverrunsTotal: number } {
  const worst = (f: (w: Window) => number) => recent.reduce((m, w) => Math.max(m, f(w)), 0);
  return {
    last5s: last,
    worst60s: {
      tickMaxMs: worst((w) => w.tick.maxMs),
      tickP95Ms: worst((w) => w.tick.p95Ms),
      loopLagMaxMs: worst((w) => w.loopLag.maxMs),
      loopLagP95Ms: worst((w) => w.loopLag.p95Ms),
      cpuPct: worst((w) => w.cpuPct),
    },
    tickOverrunsTotal: totalOverruns + overruns,
  };
}
