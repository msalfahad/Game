// Shared helpers for the online browser tests (tv-browser-test.mjs,
// reconnect-browser-test.mjs): one headless Chromium, several isolated
// contexts (a TV and phones), and a tiny TCP proxy that can cut or stall a
// device's connection on demand.
//
// Needs playwright-core (and, for the QR check only, sharp + jsqr). They are
// looked up in $QA_MODULES/node_modules, in the repo, and in the sandbox tool
// folders; the QR check is skipped when sharp / jsqr are not installed.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url);
const ROOTS = [
  process.env.QA_MODULES && path.join(process.env.QA_MODULES, 'x.js'),
  here,
  '/tmp/claude-0/s/691903547355/scratchpad/tools/x.js',
  '/tmp/claude-0/s/691903547355/scratchpad/agent5/x.js',
].filter(Boolean);
export function optional(name) {
  for (const r of ROOTS) { try { return createRequire(r)(name); } catch { /* next */ } }
  return null;
}
const pw = optional('playwright-core') ?? optional('playwright');
if (!pw) throw new Error('playwright-core not found. Run `npm i --no-save playwright-core`, or set QA_MODULES to a folder that contains node_modules/playwright-core.');
export const sharp = optional('sharp');
export const jsQR = optional('jsqr');

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
export const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
let fails = 0, passes = 0, skips = 0;
export function check(name, ok, detail = '') { if (ok) passes++; else fails++; log(ok ? 'PASS' : 'FAIL', name, detail ? '— ' + detail : ''); }
export function skip(name, why) { skips++; log('SKIP', name, '— ' + why); }
export function finish() {
  log(`${passes} passed, ${fails} failed${skips ? `, ${skips} skipped` : ''}`);
  process.exit(fails ? 1 : 0);
}

export async function launch() {
  const exe = process.env.QA_CHROMIUM ?? (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  return pw.chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--no-proxy-server'] });
}

export const errors = [];
/** A device: its own storage, viewport and (answering) name prompt. */
export async function device(browser, tag, w, h) {
  const c = await browser.newContext({ viewport: { width: w, height: h }, serviceWorkers: 'block' });
  const p = await c.newPage();
  p.on('pageerror', (e) => { errors.push(`${tag}: ${String(e).slice(0, 300)}`); log('[PAGEERROR]', tag, String(e).slice(0, 300)); });
  p.on('dialog', (d) => d.accept(tag));
  // Every game-state message this device RECEIVES, straight off its websocket:
  // server tick -> the positions in it. Read outside the page, so it is complete
  // even while the page itself is stalled by a busy machine.
  const wire = new Map();
  let lastTick = -1;
  p.on('websocket', (ws) => ws.on('framereceived', (f) => {
    const s = typeof f.payload === 'string' ? f.payload : '';
    if (!s.startsWith('42["state"')) return;
    try {
      const m = JSON.parse(s.slice(2))[1];
      if (m.tick < lastTick - 5) wire.clear(); // ticks start over with each game
      lastTick = m.tick;
      wire.set(m.tick, JSON.stringify(m.hockey ? [m.hockey.pos, m.hockey.balls] : m.players.map((q) => [q[0], q[1], q[2]])));
    } catch { /* not a state frame after all */ }
  }));
  return { c, p, tag, wire };
}
export const vis = (p, id) => p.evaluate((i) => { const e = document.getElementById(i); return !!e && !e.classList.contains('hidden'); }, id).catch(() => false);
export async function waitVis(p, id, ms) { const end = Date.now() + ms; while (Date.now() < end) { if (await vis(p, id)) return true; await sleep(150); } return false; }
/** Poll `fn` in the page until it returns something truthy; resolves that value (or null on timeout). */
export async function waitFor(p, fn, ms, arg) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await p.evaluate(fn, arg).catch(() => null);
    if (v) return v;
    await sleep(100);
  }
  return null;
}
export const netDebug = (p) => p.evaluate(() => window.__ONLINE_DEBUG?.().net ?? null).catch(() => null);

export async function decodeQr(pngBuf) {
  if (!sharp || !jsQR) return undefined;
  const { data, info } = await sharp(pngBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), info.width, info.height)?.data ?? null;
}

/**
 * TCP proxy in front of the game server, to break one device's connection:
 *   cut()    — close every connection and refuse new ones (Wi-Fi gone),
 *   stall()  — keep the connections open but carry nothing (a locked phone:
 *              the server only notices through its ping timeout),
 *   lag(ms)  — delay every packet by ms each way (a slow mobile link),
 *   open()   — back to normal.
 */
export async function proxyTo(targetPort) {
  const pairs = new Set();
  let mode = 'open';
  let lagMs = 0;
  // Equal timeouts fire in the order they were set, so the byte order is kept.
  const pass = (to, d) => { if (mode !== 'open') return; if (lagMs > 0) setTimeout(() => { if (mode === 'open' && !to.destroyed) to.write(d); }, lagMs); else to.write(d); };
  const srv = net.createServer((c) => {
    if (mode === 'cut') { c.destroy(); return; }
    const u = net.connect(targetPort, '127.0.0.1');
    const pair = { c, u };
    pairs.add(pair);
    const end = () => { pairs.delete(pair); c.destroy(); u.destroy(); };
    c.on('error', end); u.on('error', end); c.on('close', end); u.on('close', end);
    c.on('data', (d) => pass(u, d));
    u.on('data', (d) => pass(c, d));
  });
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  return {
    url: `http://localhost:${srv.address().port}`,
    /** Delay everything by `ms` in each direction (round trip = 2 x ms). */
    lag(ms) { lagMs = ms; },
    cut() { mode = 'cut'; for (const { c, u } of pairs) { c.destroy(); u.destroy(); } },
    stall() { mode = 'stall'; },
    open() {
      // What was swallowed during a stall is gone for good, so the old
      // connections cannot be trusted: drop them, new ones work at once.
      if (mode === 'stall') for (const { c, u } of pairs) { c.destroy(); u.destroy(); }
      mode = 'open';
    },
    close() { for (const { c, u } of pairs) { c.destroy(); u.destroy(); } srv.close(); },
  };
}

/**
 * Do several devices show the same game? Robust against slow frames and
 * capture timing, because nothing is compared "at the same moment":
 *  1. every server tick two devices both received (device.wire, taken off the
 *     websocket) must carry identical positions;
 *  2. what a device draws must be exactly its own snapshots interpolated at
 *     the tick it says it is drawing — so its picture is server state at a
 *     known tick. Your own hero (predicted) and knocked-out heroes are left out.
 * Usage: const w = sameGameWatch([tv, phoneA]); await w.read(); ... w.result()
 * (the first device is compared with each of the others).
 */
export function sameGameWatch(devs) {
  const self = []; // deviations of the reads that could be verified
  let maxGap = 0;
  const from = Math.max(...devs.map((d) => Math.max(-1, ...d.wire.keys()))); // only ticks from here on
  return {
    async read() {
      const ds = await Promise.all(devs.map((d) => netDebug(d.p)));
      for (const d of ds) {
        const e = d ? selfError(d) : null;
        if (e !== null) self.push(e);
      }
      const rts = ds.filter((d) => d && d.renderTick > 0).map((d) => d.renderTick);
      if (rts.length > 1) maxGap = Math.max(maxGap, Math.max(...rts) - Math.min(...rts));
    },
    result() {
      let common = 0, wireDiff = 0;
      for (let i = 1; i < devs.length; i++) {
        for (const [tick, pos] of devs[i].wire) {
          const o = devs[0].wire.get(tick);
          if (tick <= from || o === undefined) continue;
          common++;
          if (o !== pos) wireDiff++;
        }
      }
      return { common, wireDiff, selfReads: self.length, selfWorst: self.length ? Math.max(...self) : NaN, maxGapTicks: maxGap };
    },
  };
}

/** How far the drawn remote heroes are from "own snapshots at renderTick"; null when that tick already left the buffer. */
function selfError(d) {
  const snaps = d.snaps, rt = d.renderTick;
  if (snaps.length < 2 || !(rt >= snaps[0].tick && rt <= snaps[snaps.length - 1].tick)) return null;
  let i = snaps.length - 1;
  while (i > 0 && snaps[i - 1].tick >= rt) i--;
  const a = snaps[Math.max(0, i - 1)], b = snaps[i];
  const t = b.tick > a.tick ? Math.max(0, Math.min(1, (rt - a.tick) / (b.tick - a.tick))) : 1;
  let worst = 0;
  for (const pb of b.pos) {
    const slot = pb[0];
    if (slot === d.youSlot || d.dead?.[slot]) continue;
    const pa = a.pos.find((q) => q[0] === slot) ?? pb;
    const shown = d.pos[slot];
    if (shown) worst = Math.max(worst, Math.hypot(shown[0] - (pa[1] + (pb[1] - pa[1]) * t), shown[1] - (pa[2] + (pb[2] - pa[2]) * t)));
  }
  return worst;
}
