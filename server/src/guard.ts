import type { InputMsg } from './protocol.js';
import { recordTick } from './metrics.js';

// Server hardening helpers. Nothing a client sends may crash the process or
// corrupt a match, so every payload is checked here before it reaches a sim:
//  - cleanInput: turns an untrusted 'input' payload into a safe InputMsg,
//  - Bucket: per-socket token-bucket rate limit,
//  - guardedInterval: a sim tick that cannot take the process down,
//  - tieOrder / coinFlip: fair tie-breaks (no "lowest seat always wins").

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Validate a raw 'input' payload. Returns null for anything that is not a
 * plain object. Axes must be finite numbers (anything else counts as 0), are
 * clamped to -1..1 and then to a unit circle, so a keyboard diagonal (1,1) is
 * no faster than a touch stick. One-shot flags must be the literal `true`.
 */
export function cleanInput(raw: unknown): InputMsg | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  let ax = finite(m.ax) ? Math.max(-1, Math.min(1, m.ax)) : 0;
  let ay = finite(m.ay) ? Math.max(-1, Math.min(1, m.ay)) : 0;
  const len = Math.hypot(ax, ay);
  if (len > 1) { ax /= len; ay /= len; }
  const out: InputMsg = {
    seq: finite(m.seq) ? Math.max(0, Math.min(0x7fffffff, Math.floor(m.seq))) : 0,
    ax, ay,
    jump: m.jump === true,
    ult: m.ult === true,
  };
  if (finite(m.pos)) out.pos = Math.max(0, Math.min(1, m.pos));
  return out;
}

/** Room codes are exactly four letters A–Z; anything else is not a code. */
export function cleanRoomCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 16) return null;
  const code = raw.trim().toUpperCase();
  return /^[A-Z]{4}$/.test(code) ? code : null;
}

/** Short free text shown to other players: strip anything HTML could use. */
export function cleanShortText(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  return raw.slice(0, max * 4).replace(/[<>&"'`\\\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

/** Token bucket: `burst` events at once, refilled at `perSec`. */
export class Bucket {
  private tokens: number;
  private at = Date.now();
  constructor(private burst: number, private perSec: number) { this.tokens = burst; }
  take(): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.at) / 1000) * this.perSec);
    this.at = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/**
 * setInterval for a simulation tick. An exception in one match's tick is
 * logged and handed to `onCrash` (which ends that one match) instead of
 * escaping to the process and killing every other room.
 */
export function guardedInterval(step: () => void, onCrash: () => void, ms: number): ReturnType<typeof setInterval> {
  let crashed = false;
  return setInterval(() => {
    if (crashed) return;
    try {
      const t0 = performance.now();
      step();
      recordTick(performance.now() - t0); // tick time for /health and the load tests
    } catch (e) {
      crashed = true;
      console.error('[sim] tick threw — ending this match only:', e);
      try { onCrash(); } catch (e2) { console.error('[sim] could not end the crashed match cleanly:', e2); }
    }
  }, ms);
}

/** Random rank per slot, drawn once per match, used only to break exact ties. */
export function tieOrder(n: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** Winner of a two-team comparison; an exact tie is a coin flip, not "blue". */
export function teamWinner(score0: number, score1: number): 0 | 1 {
  if (score0 === score1) return Math.random() < 0.5 ? 0 : 1;
  return score0 > score1 ? 0 : 1;
}
