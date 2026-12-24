// Shared helpers for the server smoke test and the load / soak tools.
// No browser: plain socket.io clients that speak the game's wire protocol
// (server/src/protocol.ts).

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function freePort() {
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); });
  });
}

/**
 * Start the built server (server/dist/index.js) on a free port with a fresh
 * data folder. Resolves once it is listening. `lines` collects its output.
 */
export async function startServer({ env = {}, nodeArgs = [], port, dataDir, quiet = true } = {}) {
  const entry = join(ROOT, 'server', 'dist', 'index.js');
  if (!existsSync(entry)) throw new Error('Build the server first: (cd server && npm ci && npm run build)');
  port ??= await freePort();
  dataDir ??= mkdtempSync(join(tmpdir(), 'ba-load-'));
  const child = spawn(process.execPath, [...nodeArgs, entry], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const lines = [];
  let exit = null;
  const exited = new Promise((res) => child.on('exit', (code, signal) => { exit = { code, signal }; res(exit); }));
  const onData = (d) => {
    for (const l of String(d).split('\n')) {
      if (!l) continue;
      lines.push(l);
      if (!quiet) console.log('  [server] ' + l);
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  const url = `http://localhost:${port}`;
  const t0 = Date.now();
  for (;;) {
    if (exit) throw new Error(`server exited (${exit.code}) before listening:\n${lines.join('\n')}`);
    if (lines.some((l) => l.includes('bash-arena server on'))) break;
    if (Date.now() - t0 > 15000) { child.kill('SIGKILL'); throw new Error('server did not start within 15 s:\n' + lines.join('\n')); }
    await sleep(50);
  }
  return { url, port, dataDir, child, lines, exited, pid: child.pid, get exit() { return exit; } };
}

export async function getJson(url, opts = {}) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(opts.timeoutMs ?? 5000) });
  let body = null;
  try { body = await res.json(); } catch { /* not json */ }
  return { status: res.status, headers: res.headers, body };
}

// Online games that use the hockey paddle input (`pos`) instead of a stick.
const HOCKEY = new Set(['frost-1', 'inferno-1']);
const INPUT_MS = 1000 / 30;

/**
 * A simulated phone. It signs in, joins what it is told to, and during a match
 * sends 30 inputs a second: a stick that picks a new random direction a couple
 * of times a second, with random jumps and ability presses.
 */
export class Bot {
  constructor(url, name, { origin, token, transports = ['websocket'], forceNew = true } = {}) {
    this.name = name;
    this.s = io(url, {
      transports, reconnection: false, forceNew, timeout: 15000,
      extraHeaders: origin ? { Origin: origin } : undefined,
    });
    this.me = null;
    this.slot = -1;
    this.gameId = '';
    this.playing = false;
    this.stat = {
      states: 0, bytes: 0, msgs: 0, // received
      inputs: 0, // sent
      gaps: [], // ms between consecutive snapshots during a match
      stalls: 0, // gaps over 250 ms
      maxGap: 0,
      ackMs: [], // ms from sending an input to the snapshot that acknowledges it (sampled)
      matches: 0, series: 0, errors: [], disconnects: 0, tickSkips: 0,
    };
    this.counts = {};
    this.last = {};
    this.seq = 0;
    this.sentAt = new Map();
    this.lastStateAt = 0;
    this.lastTick = -1;
    this.timer = null;
    this.ax = 0; this.ay = 0; this.pos = 0.5; this.holdUntil = 0;

    const s = this.s;
    this.ready = new Promise((res, rej) => {
      s.on('connect', () => {
        // Count bytes of every packet on the wire (payload, like the server's own counter).
        s.io.engine.on('packet', (p) => { this.stat.msgs++; this.stat.bytes += typeof p.data === 'string' ? p.data.length : 1; });
        s.emit('hello', { name, token }, (w) => { this.me = w; res(w); });
      });
      s.on('connect_error', (e) => { this.stat.errors.push('connect_error: ' + e.message); rej(e); });
    });
    this.ready.catch(() => {});
    s.onAny((ev, msg) => { if (ev !== 'state') { this.counts[ev] = (this.counts[ev] ?? 0) + 1; this.last[ev] = msg; } });
    s.on('match:start', (m) => { this.slot = m.youSlot; this.gameId = m.gameId; this.startPlaying(); });
    s.on('match:end', () => { this.stat.matches++; this.stopPlaying(); });
    s.on('series:end', () => { this.stat.series++; });
    s.on('state', (m) => this.onState(m));
    s.on('disconnect', (reason) => { this.stat.disconnects++; this.lastDisconnect = reason; this.stopPlaying(); });
  }

  onState(m) {
    const now = performance.now();
    const st = this.stat;
    st.states++;
    if (this.playing && this.lastStateAt) {
      const gap = now - this.lastStateAt;
      if (st.gaps.length < 20000) st.gaps.push(gap);
      if (gap > st.maxGap) st.maxGap = gap;
      if (gap > 250) st.stalls++;
      if (this.lastTick >= 0 && m.tick > this.lastTick + 1) st.tickSkips += m.tick - this.lastTick - 1;
    }
    this.lastStateAt = now;
    this.lastTick = m.tick;
    const sent = this.sentAt.get(m.ack);
    if (sent !== undefined) {
      if (st.ackMs.length < 20000) st.ackMs.push(now - sent);
      for (const k of this.sentAt.keys()) { if (k <= m.ack) this.sentAt.delete(k); else break; }
    }
  }

  startPlaying() {
    this.stopPlaying();
    this.playing = true;
    this.lastStateAt = 0;
    this.lastTick = -1;
    this.sentAt.clear();
    if (this.slot < 0) return; // a viewer sends nothing
    this.timer = setInterval(() => {
      const now = performance.now();
      if (now > this.holdUntil) {
        this.holdUntil = now + 250 + Math.random() * 900;
        const a = Math.random() * Math.PI * 2;
        const mag = Math.random() < 0.15 ? 0 : 1;
        this.ax = Math.cos(a) * mag; this.ay = Math.sin(a) * mag;
        this.pos = Math.random();
      }
      const msg = { seq: ++this.seq, ax: this.ax, ay: this.ay };
      if (HOCKEY.has(this.gameId)) msg.pos = this.pos;
      if (Math.random() < 0.03) msg.jump = true;
      if (Math.random() < 0.01) msg.ult = true;
      if (this.seq % 8 === 0) this.sentAt.set(this.seq, now); // sample 1 in 8 for input→ack time
      this.s.emit('input', msg);
      this.stat.inputs++;
    }, INPUT_MS);
  }

  stopPlaying() {
    this.playing = false;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  ask(ev, ...args) {
    return new Promise((res) => {
      const t = setTimeout(() => res('__timeout__'), 5000);
      this.s.emit(ev, ...args, (v) => { clearTimeout(t); res(v); });
    });
  }

  waitFor(ev, ms = 8000, pred = () => true) {
    return new Promise((res) => {
      const t = setTimeout(() => { this.s.off(ev, h); res(null); }, ms);
      const h = (m) => { if (!pred(m)) return; clearTimeout(t); this.s.off(ev, h); res(m ?? true); };
      this.s.on(ev, h);
    });
  }

  close() { this.stopPlaying(); this.s.close(); }
}

export function pct(arr, p) {
  if (arr.length === 0) return 0;
  const s = Float64Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
}
export const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
export const r1 = (n) => Math.round(n * 10) / 10;
export const r2 = (n) => Math.round(n * 100) / 100;
