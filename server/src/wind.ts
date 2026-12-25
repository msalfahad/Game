// Wind Gauntlet's wind, as a pure function of (seed, seconds into the match).
//
// The wind is a calm breeze broken by GUSTS. A gust is announced WIND_WARN
// seconds ahead, blows in one fixed direction, and carries every hero downwind
// faster than anyone can walk (about 9 u/s): the skill is to read the arrow in
// the calm, get to the side the wind comes FROM, and lean into it. Gusts grow
// longer and stronger through the match and the calm between them shrinks.
//
// Nothing here is random at run time: the whole match follows from `seed`, so
// the server, every phone and the TV draw the same arrow at the same moment
// from the match clock alone.
//
// KEEP IN SYNC with src/game/windmodel.ts (the client's copy) — the two files
// must stay identical below this line (scripts/qa/wind-model.mjs compares their output).

/** Seconds into the match when the first gust hits. */
export const WIND_FIRST = 6;
/** Seconds of warning before every gust. */
export const WIND_WARN = 1.1;
/** Seconds the arrow takes to swing to the next gust's direction after a gust. */
export const WIND_SWING = 0.7;
/** Carry speed of the breeze between gusts (units/s). A hero walks at about 9. */
export const WIND_BREEZE = 1.2;
/** Gust length in seconds, at the start and at the end of the match. */
export const WIND_GUST_LEN: readonly [number, number] = [1.6, 3.2];
/** Quiet time between two gusts (the warning is its last part), start and end of the match. */
export const WIND_CALM_LEN: readonly [number, number] = [4.6, 3.4];
/** Carry speed at the peak of a gust (units/s), start and end of the match. */
export const WIND_PEAK: readonly [number, number] = [11, 28.5];
/**
 * How the strength grows with match progress p (0..1): p ^ WIND_CURVE, so most
 * of the growth is in the first half — but held back over the first quarter
 * (see windGrowth), so the opening gusts teach the game instead of ending it.
 */
export const WIND_CURVE = 0.7;
const RAMP_IN = 0.35;
const RAMP_OUT = 0.5;
/** Each gust turns this far from the one before it (degrees, either way). */
const TURN_MIN = 60;
const TURN_MAX = 180;

export interface Gust {
  start: number;
  end: number;
  /** Direction the gust blows TOWARDS: x = cos(angle), z = sin(angle). */
  angle: number;
  /** Carry speed at its peak (units/s). */
  peak: number;
}

export interface WindState {
  /** Direction the wind blows towards right now (radians). */
  angle: number;
  /** How fast it carries a hero (units/s) and the same as a vector. */
  carry: number;
  cx: number;
  cz: number;
  /** 0 = calm, 1 = warning (a gust is about to hit), 2 = gust. */
  phase: 0 | 1 | 2;
  /** 0..1 — how hard the gust is blowing right now (0 outside a gust). */
  k: number;
  /** 0..1 — strength of the current / next gust against the strongest one possible. */
  power: number;
  /** Seconds until the next gust starts (0 during a gust, Infinity after the last one). */
  toGust: number;
  /** Index of the gust that is blowing or comes next (-1 after the last one). */
  idx: number;
  /** Direction of that gust (the arrow settles on it during the calm). */
  next: number;
}

export function newWindState(): WindState {
  return { angle: 0, carry: 0, cx: 0, cz: 0, phase: 0, k: 0, power: 0, toGust: Infinity, idx: -1, next: 0 };
}

/** Integer hash -> 0..1 (the same bits in every JavaScript engine, unlike Math.sin). */
function hash01(seed: number, i: number): number {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(i + 1, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

const mix = (r: readonly [number, number], k: number) => r[0] + (r[1] - r[0]) * k;
const smooth = (x: number) => { const k = x <= 0 ? 0 : x >= 1 ? 1 : x; return k * k * (3 - 2 * k); };

/** 0..1 — how far the wind has grown at match progress p (0..1). */
export function windGrowth(p: number): number {
  const k = p <= 0 ? 0 : p >= 1 ? 1 : p;
  return Math.pow(k, WIND_CURVE) * (0.35 + 0.65 * smooth((k - 0.1) / 0.3));
}

/** Every gust of a match of `duration` seconds. */
export function windSchedule(seed: number, duration: number): Gust[] {
  const out: Gust[] = [];
  let angle = hash01(seed, 0) * Math.PI * 2;
  let t = WIND_FIRST;
  for (let i = 0; t < duration - 1 && i < 64; i++) {
    const prog = windGrowth(t / Math.max(1, duration));
    if (i > 0) {
      const turn = (TURN_MIN + (TURN_MAX - TURN_MIN) * hash01(seed, i)) * (Math.PI / 180);
      angle += hash01(seed, i + 1000) < 0.5 ? -turn : turn;
    }
    const len = mix(WIND_GUST_LEN, prog);
    out.push({ start: t, end: t + len, angle, peak: mix(WIND_PEAK, prog) });
    t += len + mix(WIND_CALM_LEN, prog);
  }
  return out;
}

/** The wind `t` seconds into the match. Fills and returns `out`. */
export function windAt(gusts: readonly Gust[], t: number, out: WindState): WindState {
  let i = 0;
  while (i < gusts.length && gusts[i].end <= t) i++;
  const g = i < gusts.length ? gusts[i] : null;
  const prev = i > 0 ? gusts[i - 1] : null;
  out.k = 0;
  out.carry = WIND_BREEZE;
  if (!g) {
    // After the last gust: the breeze keeps its direction.
    out.angle = out.next = prev ? prev.angle : 0;
    out.phase = 0;
    out.power = 0;
    out.toGust = Infinity;
    out.idx = -1;
  } else {
    out.idx = i;
    out.next = g.angle;
    out.power = g.peak / WIND_PEAK[1];
    if (t >= g.start) {
      out.angle = g.angle;
      out.phase = 2;
      out.toGust = 0;
      out.k = smooth((t - g.start) / RAMP_IN) * smooth((g.end - t) / RAMP_OUT);
      out.carry = WIND_BREEZE + (g.peak - WIND_BREEZE) * out.k;
    } else {
      out.angle = prev ? prev.angle + (g.angle - prev.angle) * smooth((t - prev.end) / WIND_SWING) : g.angle;
      out.toGust = g.start - t;
      out.phase = out.toGust <= WIND_WARN ? 1 : 0;
    }
  }
  out.cx = Math.cos(out.angle) * out.carry;
  out.cz = Math.sin(out.angle) * out.carry;
  return out;
}

/**
 * How far a hero standing at (x, z) can be carried along `angle` before it
 * leaves a square island of half-size `half` (the fall line is one unit past
 * the edge). Bots use it to judge whether a spot is safe for the next gust.
 */
export function windRunway(x: number, z: number, angle: number, half: number): number {
  const dx = Math.cos(angle), dz = Math.sin(angle), lim = half + 1;
  const tx = Math.abs(dx) < 1e-6 ? Infinity : ((dx > 0 ? lim : -lim) - x) / dx;
  const tz = Math.abs(dz) < 1e-6 ? Infinity : ((dz > 0 ? lim : -lim) - z) / dz;
  return Math.max(0, Math.min(tx, tz));
}

// --- bots ---------------------------------------------------------------------
// A bot plays the gauntlet the way a person does: when the arrow swings to the
// next gust it takes a moment to notice, picks a spot on the side the wind
// will come from, walks there in the calm and leans into the gust. Sometimes
// it MISJUDGES — stops well short of the upwind side, misreads the arrow by a
// quarter turn, or reads it backwards and waits on the wrong side — and the
// weaker the bot, the more often: that is how a bot gets blown off.

export interface WindBot {
  /** The gust this bot has planned for (-2 = none yet). */
  idx: number;
  /** Seconds until it reacts to the new arrow. */
  wait: number;
  planned: boolean;
  /** How far upwind of the centre it wants to stand / how far to the side (shares of the half-size). */
  reach: number;
  side: number;
  /** Error in reading the arrow (radians; 0 unless it misjudged). */
  err: number;
  /** Where it is walking to. */
  tx: number;
  tz: number;
}

export function newWindBot(): WindBot {
  return { idx: -2, wait: 0, planned: true, reach: 0, side: 0, err: 0, tx: 0, tz: 0 };
}

/** Chance per gust that a bot of this skill (difficulty cap: 0.5 easy, 0.66 normal, 0.82 hard, 0.95 expert) misjudges it. */
export function windBotMiss(skill: number): number {
  return Math.max(0.03, 0.38 - 0.33 * skill);
}

/**
 * One thinking step for a bot standing at (x, z). `lapse` is its reaction time
 * in seconds, `rnd` a 0..1 random source. Leaves the point to walk to in
 * b.tx / b.tz.
 */
export function windBotThink(
  b: WindBot, x: number, z: number, w: WindState, half: number, skill: number, lapse: number, dt: number, rnd: () => number,
): void {
  const edge = half - 6; // not right on the rim: a bump or a blast there is a fall
  const clamp = (v: number, m: number) => (v < -m ? -m : v > m ? m : v);
  if (w.idx !== b.idx) {
    b.idx = w.idx;
    if (w.idx >= 0) {
      b.wait = lapse * (1 + rnd());
      b.planned = false;
      // 0 = judged it right; else which mistake: 1 stops short, 2 wrong side, 3 misreads the arrow.
      const kind = rnd() < windBotMiss(skill) ? 1 + Math.floor(rnd() * 3) : 0;
      const far = 0.6 + 0.2 * skill + rnd() * 0.14;
      b.reach = kind === 1 ? 0.05 + rnd() * 0.3 : kind === 2 ? -(0.1 + rnd() * 0.35) : far;
      b.side = (rnd() * 2 - 1) * 0.45;
      b.err = kind === 3 ? (rnd() < 0.5 ? -1 : 1) * (0.9 + rnd() * 0.9) : 0;
    }
  }
  if (!b.planned && w.phase !== 2) {
    b.wait -= dt;
    if (b.wait <= 0) {
      b.planned = true;
      const a = w.next + b.err;
      const ux = -Math.cos(a), uz = -Math.sin(a);
      b.tx = clamp((ux * b.reach - uz * b.side) * half, edge);
      b.tz = clamp((uz * b.reach + ux * b.side) * half, edge);
    }
  }
  if (w.phase === 2) {
    // In the gust: lean straight into it from wherever it stands (never over the upwind edge).
    b.tx = clamp(x - Math.cos(w.angle) * 12, edge + 1);
    b.tz = clamp(z - Math.sin(w.angle) * 12, edge + 1);
  }
}
