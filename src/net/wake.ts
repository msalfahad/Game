// Connecting to the game server when it may be asleep.
//
// A free host (Render's free plan) stops the server after 15 quiet minutes and
// needs up to a minute to start it again on the next visit. The player must
// see what is happening, how long it has taken, and — after a real failure —
// why, with a way to try again. This file holds the status text, the failure
// types and the "is it awake yet?" probe; Net.connect() in client.ts drives it.

export type ConnectPhase = 'connecting' | 'waking' | 'signing-in';

export interface ConnectStatus {
  phase: ConnectPhase;
  /** Whole seconds since the attempt began. */
  elapsedSec: number;
  /** 0..1, how far through the usual wake-up time (for a progress bar). */
  progress: number;
  /** Big line, e.g. "WAKING THE SERVER…". */
  title: string;
  /** Small friendly line under it. */
  detail: string;
}

export type ConnectFailure =
  | 'cancelled' // the player pressed CANCEL
  | 'no-answer' // nothing answered before the deadline: server off, wrong address, or no internet
  | 'blocked' // the server is awake but the game connection could not be made (network blocks it)
  | 'refused' // the server does not accept this web site (ALLOWED_ORIGINS)
  | 'full'; // the server is at its player limit

export class ConnectError extends Error {
  constructor(public kind: ConnectFailure, message: string, public detail = '') {
    super(message);
    this.name = 'ConnectError';
  }
}

/** A sleeping free server is usually back within this time. */
export const WAKE_EXPECT_MS = 60000;
/** After this long without a connection the attempt fails with a clear error. */
export const CONNECT_DEADLINE_MS = 90000;
/** Awake but no game connection for this long = something in between blocks it. */
export const BLOCKED_AFTER_MS = 25000;

export function connectStatus(elapsedMs: number, awake: boolean, signingIn: boolean): ConnectStatus {
  const elapsedSec = Math.floor(elapsedMs / 1000);
  if (signingIn || awake) {
    return { phase: 'signing-in', elapsedSec, progress: 1, title: 'ALMOST THERE…', detail: 'The server is awake — signing you in.' };
  }
  if (elapsedMs < 4000) {
    return { phase: 'connecting', elapsedSec, progress: elapsedMs / WAKE_EXPECT_MS, title: 'CONNECTING…', detail: 'Finding the game server…' };
  }
  const late = elapsedMs > WAKE_EXPECT_MS;
  return {
    phase: 'waking',
    elapsedSec,
    // Never shows "full" before the server really answers.
    progress: Math.min(0.95, elapsedMs / WAKE_EXPECT_MS),
    title: 'WAKING THE SERVER…',
    detail: late
      ? `Still starting — a few more seconds. (${elapsedSec} s)`
      : `It sleeps when nobody is playing. Waking it takes up to a minute — ${elapsedSec} s so far.`,
  };
}

/** The error for a connection the server itself turned down (server/src/lifecycle.ts). */
export function refusalError(code: string): ConnectError {
  if (code === 'origin_not_allowed') {
    return new ConnectError('refused', 'This web site is not allowed to use that game server.',
      'Server owner: add this site\'s address to ALLOWED_ORIGINS on the server.');
  }
  if (code === 'server_full' || code === 'too_many_connections') {
    return new ConnectError('full', 'The game server is full right now.', 'Try again in a few minutes.');
  }
  return new ConnectError('blocked', 'The game server refused the connection.', code);
}
export const noAnswerError = () => new ConnectError('no-answer', 'The game server did not answer.',
  'It may be switched off, or your internet dropped. You can still PLAY against bots.');
export const blockedError = () => new ConnectError('blocked', 'The game server is awake, but the game connection could not be made.',
  'This network may block it — try mobile data or another Wi-Fi.');

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((res) => {
  const t = setTimeout(res, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true });
});

/**
 * Ask the server "are you up?" until it says yes. A sleeping host holds the
 * request (or answers with an error page) while it starts, so the moment this
 * resolves is the moment the server is ready. Resolves false when aborted.
 * Uses /healthz: tiny, readable from any site, and never cached by the
 * service worker.
 */
export async function probeUntilAwake(serverUrl: string, signal: AbortSignal): Promise<boolean> {
  let wait = 1000;
  while (!signal.aborted) {
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const t = setTimeout(onAbort, 25000);
    try {
      const res = await fetch(`${serverUrl.replace(/\/$/, '')}/healthz`, { cache: 'no-store', signal: ctl.signal });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { ok?: boolean } | null;
        if (body && body.ok === true) return true;
      }
    } catch { /* not up yet, or no internet: try again */ }
    clearTimeout(t);
    signal.removeEventListener('abort', onAbort);
    await sleep(wait, signal);
    wait = Math.min(5000, wait * 1.6);
  }
  return false;
}

/**
 * One request that wakes a sleeping host and is not waited for. PLAY uses it
 * when it gives up on the server after a moment and starts the party offline.
 */
export function nudgeAwake(serverUrl: string) {
  void fetch(`${serverUrl.replace(/\/$/, '')}/healthz`, { cache: 'no-store', keepalive: true }).catch(() => { /* still off */ });
}
