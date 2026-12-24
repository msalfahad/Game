// Graphics quality tiers: which one a device starts on, remembering the
// player's choice, and the automatic downgrade when the frame rate stays low.

export type Tier = 'low' | 'medium' | 'high' | 'ultra';
const ORDER: Tier[] = ['low', 'medium', 'high', 'ultra'];
const KEY = 'ba-quality';

const isTier = (v: unknown): v is Tier => typeof v === 'string' && (ORDER as string[]).includes(v);

// The tier in effect right now. The engine keeps it current; code that picks
// asset detail (hero models) reads it without needing the engine.
let liveTier: Tier = 'medium';
export function setLiveTier(tier: Tier) {
  liveTier = tier;
}
/**
 * Folder of the hero models to use. Low and Medium (every mid-range phone)
 * get the light versions in models/lod/ — about 7,500 triangles and a 512²
 * texture instead of 31,000 and 1024², which is the bulk of every frame; so
 * does anything that asks for `light` (the hero-select preview). High and
 * Ultra keep the full models. Built by scripts/dev/make-hero-lod.mjs.
 */
export function heroModelDir(light = false): string {
  return light || liveTier === 'low' || liveTier === 'medium' ? 'models/lod/' : 'models/';
}

/** The tier the player picked on an earlier visit, if any. */
export function loadSavedTier(): Tier | null {
  try {
    const v = localStorage.getItem(KEY);
    return isTier(v) ? v : null;
  } catch {
    return null;
  }
}
export function saveTier(tier: Tier) {
  try { localStorage.setItem(KEY, tier); } catch { /* private mode */ }
}

// A tier the governor had to drop to is remembered for a few days, so a weak
// phone does not stutter through the first seconds of every session again.
// It expires (a one-off slowdown should not stick forever) and is cleared as
// soon as the player picks a tier by hand.
const AUTO_KEY = 'ba-quality-auto';
const AUTO_TTL_MS = 3 * 24 * 3600 * 1000;
export function loadAutoTier(): Tier | null {
  try {
    const [tier, at] = (localStorage.getItem(AUTO_KEY) ?? '').split('@');
    return isTier(tier) && Date.now() - Number(at) < AUTO_TTL_MS ? tier : null;
  } catch {
    return null;
  }
}
export function saveAutoTier(tier: Tier | null) {
  try {
    if (tier) localStorage.setItem(AUTO_KEY, `${tier}@${Date.now()}`);
    else localStorage.removeItem(AUTO_KEY);
  } catch { /* private mode */ }
}
/** The lower of two tiers. */
export function lowerOf(a: Tier, b: Tier | null): Tier {
  return b && ORDER.indexOf(b) < ORDER.indexOf(a) ? b : a;
}

/**
 * First-visit default. Desktops start on High. Phones start on High only when
 * they look strong (many cores and plenty of memory); otherwise Medium — the
 * governor below lowers it further if even that is too heavy.
 */
export function defaultTier(mobile: boolean): Tier {
  if (!mobile) return 'high';
  const cores = navigator.hardwareConcurrency ?? 4;
  const memGb = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 4;
  return cores >= 8 && memGb >= 6 ? 'high' : 'medium';
}

export function stepDown(tier: Tier): Tier | null {
  const i = ORDER.indexOf(tier);
  return i > 0 ? ORDER[i - 1] : null;
}

/** Keep the title-screen quality <select> showing the tier actually in effect. */
export function syncQualityUI(tier: Tier) {
  const sel = document.getElementById('qualitySel') as HTMLSelectElement | null;
  if (sel && sel.value !== tier) sel.value = tier;
}

const LOW_FPS = 45; // below this the game visibly stutters on a 60 Hz screen
const WINDOW_MS = 1000; // frame rate is judged over one-second windows…
const LOW_WINDOWS = 4; // …and must be low for this many in a row (a 2–3 s hitch is not enough)
const WARMUP_MS = 2500; // ignore match start-up (shader compiles, asset uploads)
const CAPPED_FPS = 25; // a steady rate at or above this that a downgrade did not improve = a capped device
const GAP_MS = 1000; // a frame this long is a tab switch, not a slow GPU
// Share of the frame interval spent inside our own JavaScript (game logic +
// three.js preparing the frame) above which the frame rate is the CPU's
// doing. A tier only changes GPU work — resolution, bloom, shadow-map size.
// Measured on an emulated mid-range phone (4x CPU slowdown, scripts/qa/phone.mjs):
// the prop-heavy arenas need 18–32 ms of CPU per frame on Low, Medium and
// High alike, so lowering the tier there only loses looks.
const CPU_BOUND_SHARE = 0.6;
const HELPED = 1.05; // a downgrade must buy at least 5 % more frames to be kept
const FUTILE_LIMIT = 2; // downgrades that did not help before the governor stops trying this session

export type Verdict = 'down' | 'undo' | null;

/**
 * Watches real frame times while a match runs. frame() answers 'down' when
 * the frame rate has been under LOW_FPS for LOW_WINDOWS consecutive seconds
 * and the GPU side is the likely cause — the engine then drops one tier.
 * Two windows later it checks that the drop bought frames. If not (a capped
 * or CPU-bound device, e.g. a 30 FPS battery saver) it answers 'undo': the
 * engine restores the tier, and the governor leaves this match alone; after
 * FUTILE_LIMIT such attempts it stops for the session. It never raises the
 * tier above what it started the match with.
 */
export class QualityGovernor {
  private warm = 0;
  private accMs = 0;
  private busyMs = 0;
  private frames = 0;
  private lowRun = 0;
  private fpsBeforeDrop = 0;
  private settleWindows = 0;
  private locked = false; // for the session
  private matchLocked = false; // until the next match starts
  private futile = 0;
  private drops = 0;
  private undos = 0;
  private cpuBoundWindows = 0;
  lastFps = 60;
  lastCpuShare = 0;
  /** Off under browser automation (tests render in software at a few FPS) unless forced with ?autoq=1. */
  private active =
    new URLSearchParams(location.search).get('autoq') === '1' ||
    (!(navigator as unknown as { webdriver?: boolean }).webdriver && new URLSearchParams(location.search).get('autoq') !== '0');

  /** The player chose a tier by hand: start judging afresh. */
  reset() {
    this.locked = false;
    this.futile = 0;
    this.fpsBeforeDrop = 0;
    this.resume();
  }

  /** A match (re)started: skip its warm-up before measuring. */
  resume() {
    this.warm = WARMUP_MS;
    this.accMs = 0;
    this.busyMs = 0;
    this.frames = 0;
    this.lowRun = 0;
    this.matchLocked = false;
    // A drop still being judged when the last match ended is simply kept.
    this.fpsBeforeDrop = 0;
  }

  /**
   * Feed one frame: the time since the previous frame and how much of it our
   * own code used. `canDrop` is false on the lowest tier.
   */
  frame(frameMs: number, busyMs = 0, canDrop = true): Verdict {
    if (!this.active || this.locked || this.matchLocked) return null;
    if (document.hidden || frameMs > GAP_MS) { this.accMs = 0; this.busyMs = 0; this.frames = 0; this.lowRun = 0; return null; }
    if (this.warm > 0) { this.warm -= frameMs; return null; }
    this.accMs += frameMs;
    this.busyMs += busyMs;
    this.frames++;
    if (this.accMs < WINDOW_MS) return null;
    const fps = (this.frames * 1000) / this.accMs;
    const cpuShare = this.busyMs / this.accMs;
    this.lastFps = fps;
    this.lastCpuShare = cpuShare;
    this.accMs = 0;
    this.busyMs = 0;
    this.frames = 0;
    // After a downgrade, give it two windows, then check that it actually helped.
    if (this.fpsBeforeDrop > 0) {
      if (++this.settleWindows < 2) return null;
      const before = this.fpsBeforeDrop;
      this.fpsBeforeDrop = 0;
      // …unless it is so slow that looks no longer matter: then keep lowering.
      if (fps < before * HELPED && fps >= CAPPED_FPS) {
        this.matchLocked = true;
        if (++this.futile >= FUTILE_LIMIT) this.locked = true;
        this.undos++;
        return 'undo';
      }
    }
    if (fps < LOW_FPS && cpuShare >= CPU_BOUND_SHARE) {
      // Slow, but because of our own CPU work: no tier makes that faster.
      this.cpuBoundWindows++;
      this.lowRun = 0;
      return null;
    }
    this.lowRun = fps < LOW_FPS ? this.lowRun + 1 : 0;
    if (this.lowRun < LOW_WINDOWS || !canDrop) return null;
    this.lowRun = 0;
    this.fpsBeforeDrop = fps;
    this.settleWindows = 0;
    this.drops++;
    this.warm = 500; // the resize itself costs a frame or two
    return 'down';
  }

  debug() {
    return {
      active: this.active, locked: this.locked || this.matchLocked, drops: this.drops, undos: this.undos,
      cpuBoundWindows: this.cpuBoundWindows, lastFps: Math.round(this.lastFps), lastCpuShare: +this.lastCpuShare.toFixed(2),
    };
  }
}
