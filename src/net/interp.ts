import { TICK_RATE } from './protocol';

const TICK_MS = 1000 / TICK_RATE;
const MIN_MS = TICK_MS * 1.5; // always keep >1 snapshot of buffer to lerp across
const MAX_MS = 180;

/**
 * Adaptive interpolation delay. Remote entities are drawn this many ms in the
 * past so there are always two snapshots to blend between. A clean connection
 * needs only ~1.5 ticks (50ms at 30Hz); a jittery one needs more or remote
 * players stutter. Tracks how irregularly snapshots arrive and sizes the
 * buffer to match, easing toward the target so it never visibly jumps.
 */
export class InterpDelay {
  private ms = 100;
  private jitter = 10;
  private last = 0;

  /** Call once per received snapshot. */
  onSnapshot(now = performance.now()) {
    if (this.last) {
      const dev = Math.abs(now - this.last - TICK_MS);
      this.jitter = this.jitter * 0.9 + Math.min(dev, 200) * 0.1;
      const target = Math.max(MIN_MS, Math.min(MAX_MS, TICK_MS + this.jitter * 2.5));
      this.ms += (target - this.ms) * 0.06;
    }
    this.last = now;
  }

  get delay(): number {
    return this.ms;
  }
}

/**
 * Movement axes as the server accepts them: finite, and no longer than a unit
 * vector. A keyboard diagonal is (1,1) = length 1.41; the server normalises
 * it (so keys are not 41% faster than a touch stick), and the client must
 * send and predict with the same vector or the local hero would rubber-band.
 */
export function unitAxes(ax: number, ay: number): [number, number] {
  let x = Number.isFinite(ax) ? Math.max(-1, Math.min(1, ax)) : 0;
  let y = Number.isFinite(ay) ? Math.max(-1, Math.min(1, ay)) : 0;
  const len = Math.hypot(x, y);
  if (len > 1) { x /= len; y /= len; }
  return [x, y];
}

/** One received snapshot, stamped with the server tick it describes. */
export interface TimedSnap<M> { tick: number; at: number; msg: M; }

/**
 * Snapshot buffer that interpolates on the SERVER's tick timeline instead of
 * on arrival times. Snapshots reach a phone in bunches (Wi-Fi, a slow frame,
 * a busy main thread); blending by arrival time turns every bunch into a
 * speed-up / slow-down of the other heroes. Each snapshot carries its tick, so
 * the buffer learns how local time maps to server ticks (from the packets that
 * took the fastest path) and draws the world a steady `delay` behind that —
 * the motion is even however unevenly the packets arrive. The same mapping
 * gives every device the same picture for the same instant (the TV and the
 * phones agree), and gives local prediction a clock that cannot drift from
 * the server's.
 */
export class SnapBuffer<M> {
  readonly snaps: TimedSnap<M>[] = [];
  private lag = new InterpDelay();
  private offs: number[] = []; // recent (arrival time − tick × tick length)
  private offset = NaN; // local time at which tick 0 "happened", for a packet on the fastest path
  /** The fractional server tick drawn by the last sample() (tests / debug). */
  renderTick = 0;

  reset() {
    this.snaps.length = 0;
    this.offs.length = 0;
    this.offset = NaN;
    this.renderTick = 0;
  }

  push(tick: number, msg: M, now = performance.now()) {
    const last = this.snaps[this.snaps.length - 1];
    if (last && tick <= last.tick) {
      if (tick > last.tick - 5) return; // duplicate / out of order
      this.reset(); // ticks started over: a new game on the same controller
    }
    this.snaps.push({ tick, at: now, msg });
    if (this.snaps.length > 40) this.snaps.shift();
    this.lag.onSnapshot(now);
    this.offs.push(now - tick * TICK_MS);
    if (this.offs.length > 24) this.offs.shift();
    const min = Math.min(...this.offs);
    // Follow the fastest recent packet; ease toward it so the timeline never steps.
    this.offset = Number.isNaN(this.offset) || Math.abs(min - this.offset) > 250 ? min : this.offset + (min - this.offset) * 0.1;
  }

  get newest(): TimedSnap<M> | undefined {
    return this.snaps[this.snaps.length - 1];
  }

  /** Estimated server tick "now" (fractional); NaN before the first snapshot. */
  tickNow(now = performance.now()): number {
    return (now - this.offset) / TICK_MS;
  }

  /** How far behind the newest server state remote things are drawn, in ms. */
  get delayMs(): number {
    return this.lag.delay;
  }

  /** The two snapshots to blend for this frame and the blend factor. Null before the first snapshot. */
  sample(now = performance.now()): { a: M; b: M; t: number } | null {
    const n = this.snaps.length;
    if (n === 0) return null;
    const first = this.snaps[0], last = this.snaps[n - 1];
    const rt = Math.max(first.tick, Math.min(last.tick, this.tickNow(now) - this.lag.delay / TICK_MS));
    this.renderTick = rt;
    let i = n - 1;
    while (i > 0 && this.snaps[i - 1].tick >= rt) i--;
    const a = this.snaps[Math.max(0, i - 1)], b = this.snaps[i];
    const t = b.tick > a.tick ? Math.max(0, Math.min(1, (rt - a.tick) / (b.tick - a.tick))) : 1;
    return { a: a.msg, b: b.msg, t };
  }
}
