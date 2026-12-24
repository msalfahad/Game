import { TICK_RATE } from './protocol';

// Client-side prediction of YOUR hero, with server reconciliation.
//
// The server is authoritative and answers every state with `ack`: the number of
// the last input it had applied when it took that snapshot. The predictor
//  1. runs the same movement step as the server at the same fixed 30 Hz, one
//     step per input it sends, and remembers the inputs the server has not
//     confirmed yet;
//  2. on every state rewinds to the server's position + velocity and re-plays
//     the unconfirmed inputs on top — so the hero reacts to the stick at once
//     (no waiting for the round trip) yet always ends up exactly where the
//     server will put it, including shoves and hits it could not foresee;
//  3. hides each correction behind a short visual offset that eases to zero,
//     so a 2 cm fix is invisible and a big one (respawn, blink) just snaps.
//
// Steps follow the server's tick clock (SnapBuffer.tickNow), not the frame
// rate and not the engine's slow-motion time: the hero keeps its normal speed
// during a KO slow-mo and at 20 FPS, and the two clocks cannot drift apart.

const STEP = 1 / TICK_RATE;
const SNAP_DIST = 5; // a correction this large is a teleport (respawn, blink): do not smooth it
const SMOOTH_RATE = 10; // 1/s — a correction is ~63% gone after 100 ms

export interface Body { x: number; z: number; vx: number; vz: number; }
type StepFn = (b: Body, ax: number, ay: number, dt: number) => void;

export class Predictor {
  /** Number of the last input generated (sent to the server as InputMsg.seq). */
  seq = 0;
  private pending: { seq: number; ax: number; ay: number }[] = [];
  private body: Body = { x: 0, z: 0, vx: 0, vz: 0 };
  private frac = 0; // seconds into the next step (drawn as a partial step)
  private base = NaN; // server tick that corresponds to seq 0
  private lead = NaN; // smoothed (server tick − acked seq): constant on a steady link
  private ox = 0;
  private oz = 0;
  private ax = 0;
  private ay = 0;
  /** Size of the last correction in world units (tests / debug). */
  lastError = 0;
  /** Inputs sent but not yet confirmed (≈ round trip in ticks). */
  get unacked(): number { return this.pending.length; }

  constructor(private step: StepFn) {}

  /** Start (or restart) from a known position, e.g. the spawn point or after a re-connect. */
  reset(x: number, z: number) {
    this.body = { x, z, vx: 0, vz: 0 };
    this.pending = [];
    this.seq = 0;
    this.frac = 0;
    this.base = NaN;
    this.lead = NaN;
    this.ox = this.oz = 0;
  }

  /**
   * Once per frame. `realDt` = real seconds since the last frame; `tickNow` =
   * the estimated server tick (NaN before the first snapshot). `send(seq)` is
   * called once for every 30 Hz step taken, with the axes given here.
   */
  advance(realDt: number, tickNow: number, ax: number, ay: number, send: (seq: number) => void) {
    this.ax = ax;
    this.ay = ay;
    let steps: number;
    if (Number.isNaN(tickNow)) {
      this.frac += Math.min(realDt, 0.25);
      steps = Math.floor(this.frac / STEP);
      this.frac -= steps * STEP;
    } else {
      // Lock the step counter to the server's tick clock (re-lock after a stall).
      if (Number.isNaN(this.base) || Math.abs(tickNow - this.base - this.seq) > 12) this.base = tickNow - this.seq - this.frac / STEP;
      const target = tickNow - this.base;
      steps = Math.max(0, Math.floor(target) - this.seq);
      this.frac = Math.max(0, Math.min(1, target - Math.floor(target))) * STEP;
    }
    for (let i = 0; i < Math.min(steps, 8); i++) {
      this.seq++;
      this.pending.push({ seq: this.seq, ax, ay });
      if (this.pending.length > 120) this.pending.shift();
      send(this.seq);
      this.step(this.body, ax, ay, STEP);
    }
    const k = Math.exp(-Math.min(realDt, 0.25) * SMOOTH_RATE);
    this.ox *= k;
    this.oz *= k;
  }

  /** The server's truth for this hero at its tick `tick`, after it applied input `ack`. */
  reconcile(tick: number, ack: number, x: number, z: number, vx: number, vz: number) {
    while (this.pending.length && this.pending[0].seq <= ack) this.pending.shift();
    // (tick − ack) is constant while one input arrives per server tick. It is one
    // higher for a tick the server ran without a fresh input (it re-used the last
    // one, so it is already a step ahead of `ack`), one lower when two arrived
    // together. Replaying exactly "pending" would wobble by a step each time
    // packets bunch up; compensating by that difference keeps the hero steady.
    let adjust = 0;
    if (ack > 0) {
      const d = tick - ack;
      this.lead = Number.isNaN(this.lead) || Math.abs(d - this.lead) > 8 ? d : this.lead + (d - this.lead) * 0.04;
      adjust = Math.max(-4, Math.min(4, Math.round(this.lead - d)));
    }
    const beforeX = this.body.x, beforeZ = this.body.z;
    const b: Body = { x, z, vx, vz };
    const head = this.pending[0] ?? { ax: this.ax, ay: this.ay };
    for (let i = 0; i < adjust; i++) this.step(b, head.ax, head.ay, STEP);
    let skip = Math.max(0, -adjust);
    for (const p of this.pending) {
      if (skip > 0) { skip--; continue; }
      this.step(b, p.ax, p.ay, STEP);
    }
    this.body = b;
    const ex = beforeX - b.x, ez = beforeZ - b.z;
    this.lastError = Math.hypot(ex, ez);
    if (this.lastError > SNAP_DIST) { this.ox = this.oz = 0; return; }
    this.ox += ex;
    this.oz += ez;
    const o = Math.hypot(this.ox, this.oz);
    if (o > SNAP_DIST) { this.ox = this.oz = 0; }
  }

  /** Where to draw the hero this frame (prediction + the easing offset). */
  view(out: Body) {
    const b: Body = { ...this.body };
    if (this.frac > 0) this.step(b, this.ax, this.ay, this.frac);
    out.x = b.x + this.ox;
    out.z = b.z + this.oz;
    out.vx = b.vx;
    out.vz = b.vz;
  }
}

/** Real seconds between frames, independent of the engine's slow-motion and 50 ms cap. */
export class RealClock {
  private last = 0;
  tick(now = performance.now()): number {
    const dt = this.last ? Math.min(0.25, Math.max(0, (now - this.last) / 1000)) : 0;
    this.last = now;
    return dt;
  }
}
