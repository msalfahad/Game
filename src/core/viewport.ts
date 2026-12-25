import { DEBUG } from './storage';

// One place that knows how big the game REALLY is on this device.
//
// Phones lie about their size: `100vh` on iOS Safari is the screen with the
// toolbars hidden, the address bar slides in and out, the notch / Dynamic
// Island and the home indicator cover part of the page, an installed web app
// has no bars at all, and the on-screen keyboard shrinks the visible area
// without telling the layout. This module measures the visible area from
// `visualViewport`, publishes it as CSS variables that the stylesheet's
// "MOBILE FIT" block reads, and tells the engine when it changes.
//
//   --app-w / --app-h   visible size in px (CSS falls back to 100dvh / 100vh)
//   --vv-bottom         px of the layout viewport hidden below the visible area
//   --safe-t/-r/-b/-l   safe-area insets; only written by the ?debug=1&safe= hook,
//                       otherwise the stylesheet's env(safe-area-inset-*) apply
//   --fit (per screen)  1 … 0.5: how far a menu had to shrink its art, gaps and
//                       type so that everything is on screen without scrolling
//
// It also switches off the browser gestures a game must not have (pinch and
// double-tap zoom, rubber-band scrolling, pull-to-refresh, long-press menu).

export interface Insets { top: number; right: number; bottom: number; left: number }

export interface ViewportState {
  /** Visible width / height in CSS px: the size of the canvas and of every menu. */
  w: number;
  h: number;
  /** Notch / status bar / home indicator, in px. */
  safe: Insets;
  portrait: boolean;
  /** A tablet-sized touch screen: bigger HUD, menus and buttons. */
  tablet: boolean;
  /** Launched from the home screen (no browser bars). */
  standalone: boolean;
}

/** Media query shared with the stylesheet's tablet rules. */
const TABLET_MQ = '(min-width: 700px) and (min-height: 600px) and (pointer: coarse)';
/** A menu may shrink its art and type down to this factor before it is allowed to scroll. */
const FIT_MIN = 0.5;

/**
 * The visible size for per-frame code (bird flocks, the hockey drag, the "YOU"
 * marker). Reading `innerWidth` in the game loop makes a phone bring style and
 * layout up to date every frame; this is only written when the size changes.
 * Clamped to 1 so an aspect ratio can never become NaN or Infinity.
 */
export const view = { w: Math.max(1, innerWidth || 0), h: Math.max(1, innerHeight || 0), aspect: 1 };
view.aspect = view.w / view.h;
addEventListener('resize', () => {
  if (started) return; // measure() keeps it up to date from then on
  view.w = Math.max(1, innerWidth || 0);
  view.h = Math.max(1, innerHeight || 0);
  view.aspect = view.w / view.h;
});

const state: ViewportState = {
  w: innerWidth, h: innerHeight,
  safe: { top: 0, right: 0, bottom: 0, left: 0 },
  portrait: innerHeight >= innerWidth, tablet: false, standalone: false,
};
export const viewport: Readonly<ViewportState> = state;

const listeners = new Set<() => void>();
/** Call `fn` whenever the visible size, the orientation or the safe area changes. */
export function onViewportChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let started = false;
let probe: HTMLElement | null = null;
let debugSafe: Insets | null = null;
let notifying = false;

const isTextField = (el: Element | null): boolean =>
  !!el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(range|checkbox|radio|button|submit)$/i.test((el as HTMLInputElement).type)) ||
    (el as HTMLElement).isContentEditable === true);

function isStandalone(): boolean {
  try {
    return matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches ||
      (navigator as unknown as { standalone?: boolean }).standalone === true;
  } catch {
    return false;
  }
}

function readSafe(): Insets {
  if (debugSafe) return debugSafe;
  if (!probe) return { top: 0, right: 0, bottom: 0, left: 0 };
  const cs = getComputedStyle(probe);
  const px = (v: string) => Math.max(0, Math.round(parseFloat(v) || 0));
  return { top: px(cs.paddingTop), right: px(cs.paddingRight), bottom: px(cs.paddingBottom), left: px(cs.paddingLeft) };
}

/** Measure the visible area. Returns true when something changed. */
function measure(): boolean {
  const root = document.documentElement;
  const vv = window.visualViewport;
  const layoutH = root.clientHeight || innerHeight;
  let w = Math.round(innerWidth);
  let h = Math.round(innerHeight);
  let hiddenBelow = 0;
  if (vv && vv.scale > 1.02) {
    // Pinch-zoomed (accessibility zoom, or a browser that ignored us): the
    // visual viewport is a magnifier now, not the size of the page. Keep the
    // last good measurement.
    w = state.w;
    h = state.h;
  } else if (vv) {
    const keyboard = isTextField(document.activeElement) && vv.height < layoutH - 80;
    if (keyboard) {
      // The on-screen keyboard is up. Do not squash the menu into the strip
      // above it: the browser pans the page to the field by itself.
      h = Math.max(state.h, Math.round(layoutH));
    } else {
      w = Math.round(vv.width);
      h = Math.round(vv.height);
      hiddenBelow = Math.max(0, Math.round(layoutH - vv.offsetTop - vv.height));
      if (hiddenBelow < 2) hiddenBelow = 0;
    }
  }
  if (w < 50 || h < 50) return false; // a tab that is being torn down / not laid out yet
  const safe = readSafe();
  let tablet = false;
  try { tablet = matchMedia(TABLET_MQ).matches; } catch { /* old browser: phone layout */ }
  const standalone = isStandalone();
  const changed = w !== state.w || h !== state.h || tablet !== state.tablet || standalone !== state.standalone ||
    safe.top !== state.safe.top || safe.right !== state.safe.right || safe.bottom !== state.safe.bottom || safe.left !== state.safe.left;
  state.w = w;
  state.h = h;
  view.w = Math.max(1, w);
  view.h = Math.max(1, h);
  view.aspect = view.w / view.h;
  state.safe = safe;
  state.portrait = h >= w;
  state.tablet = tablet;
  state.standalone = standalone;
  root.style.setProperty('--app-w', w + 'px');
  root.style.setProperty('--app-h', h + 'px');
  root.style.setProperty('--vv-bottom', hiddenBelow + 'px');
  root.classList.toggle('portrait', state.portrait);
  root.classList.toggle('landscape', !state.portrait);
  root.classList.toggle('standalone', standalone);
  return changed;
}

function update(fromNativeResize = false) {
  const changed = measure();
  if (!changed) return;
  for (const fn of listeners) fn();
  fitNow();
  // Code elsewhere listens to the window's own `resize` (score ribbon, hero
  // select, backgrounds). When only the visual viewport moved (toolbars, a
  // late iOS rotation) the browser sends none, so pass the news on.
  if (!fromNativeResize && !notifying) {
    notifying = true;
    try { dispatchEvent(new Event('resize')); } finally { notifying = false; }
  }
}

/**
 * The part of the canvas a match can use for the arena: what is left between
 * the score HUD on top and the thumbs at the bottom, inside the safe area.
 * Returned as the px to keep clear on each side.
 */
export function matchInsets(): Insets {
  const root = document.documentElement;
  const { w, h, safe, tablet } = state;
  // The big screen has no thumbs: only its scoreboard row and the caption at the bottom.
  if (root.classList.contains('tv')) return { top: Math.round(h * 0.13), right: 0, bottom: Math.round(h * 0.08), left: 0 };
  const hud = tablet ? 1.4 : 1;
  // Phones on their side show the HUD as one row in the two top corners and
  // the buttons in the bottom corners: the middle of the screen is free.
  const compact = w > h && h <= 480;
  // 128 = the score row (6 + 58, or taller: see watchHud) + the clock and the objective under it.
  const top = compact ? 34 : 6 * hud + Math.max(58 * hud, headsH * 1.09 + 1) + 64 * hud;
  const bottom = compact ? 6 : w > h ? 24 : 104 * (tablet ? 1.25 : 1);
  return { top: safe.top + top, right: safe.right, bottom: safe.bottom + bottom, left: safe.left };
}

/** Height of the score-card row in px (0 while it is hidden). */
let headsH = 0;

/**
 * Re-run everything that depends on the viewport even though its size did not
 * change — for a switch that changes how the same screen is drawn (TV mode caps
 * the canvas resolution). A plain `resize` event is not enough: update() skips
 * its listeners when the measured size is the same.
 */
export function refreshViewport() {
  measure();
  for (const fn of listeners) fn();
  fitNow();
}

/**
 * The score cards are not always the same height (long scores such as "32M",
 * lives, laps), and the clock hangs right under them: publish the real height
 * of the row as --heads-h so the clock and the objective move down with it.
 */
function watchHud() {
  const heads = document.getElementById('hudHeads');
  if (!heads || typeof ResizeObserver === 'undefined') return;
  new ResizeObserver(() => {
    const h = Math.ceil(heads.getBoundingClientRect().height);
    if (h === headsH) return;
    headsH = h;
    document.documentElement.style.setProperty('--heads-h', h + 'px');
  }).observe(heads);
}

/**
 * The thumb buttons on screen right now (every control carries the class
 * `ctl`), in CSS px. The camera keeps the board out from under them.
 */
export function matchBlocks(): { x0: number; y0: number; x1: number; y1: number }[] {
  const out: { x0: number; y0: number; x1: number; y1: number }[] = [];
  if (document.documentElement.classList.contains('tv')) return out;
  for (const el of document.querySelectorAll<HTMLElement>('.ctl')) {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.bottom < state.h * 0.35) continue;
    if (getComputedStyle(el).visibility === 'hidden') continue;
    out.push({ x0: r.left, y0: r.top, x1: r.right, y1: r.bottom });
  }
  return out;
}

// --- Menus that always fit ------------------------------------------------------
// A menu screen is a column (or two columns on a wide screen) that must show
// everything without scrolling, whatever buttons it has today, in any language.
// The stylesheet sizes art, gaps and headline type with `--fit`; here the
// largest `--fit` that fits is found by measuring. Only if a screen still does
// not fit at the smallest size does it get `.fitScroll` (it scrolls rather than
// hiding a button).

const visibleScreens = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('#screens .screen:not(.hidden)'));

/**
 * What does not fit right now: 'screen' = the column is taller than the screen,
 * 'list' = only a scrolling list inside it is longer than its panel.
 * Measured from layout boxes (offsetTop / offsetHeight), so entrance
 * animations and decorative art that hangs out of its box do not count.
 */
function overflow(s: HTMLElement): 'screen' | 'list' | null {
  const padBottom = parseFloat(getComputedStyle(s).paddingBottom) || 0;
  const limit = s.clientHeight - padBottom + 2; // offsetTop / offsetHeight are whole pixels
  let list = false;
  for (const c of Array.from(s.children) as HTMLElement[]) {
    const cs = getComputedStyle(c);
    if (cs.display === 'none' || cs.position === 'absolute' || cs.position === 'fixed') continue;
    if (c.offsetTop + c.offsetHeight > limit) return 'screen';
    if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && c.scrollHeight > c.clientHeight + 1) list = true;
  }
  return list ? 'list' : null;
}

function fitScreen(s: HTMLElement) {
  if (s.dataset.nofit !== undefined || s.classList.contains('tvScreen')) return; // the TV screens size themselves by the screen (section 12 of the CSS)
  const set = (v: number) => {
    s.style.setProperty('--fit', String(v));
    s.classList.toggle('tight', v < 0.86);
    s.classList.toggle('tighter', v < 0.68);
  };
  s.classList.remove('fitScroll');
  set(1);
  if (!overflow(s)) return;
  set(FIT_MIN);
  const atMin = overflow(s);
  if (atMin === 'screen') { s.classList.add('fitScroll'); return; }
  // A list that is too long whatever we do (settings, leaderboard) scrolls in
  // its panel: then only the rest of the screen has to fit.
  const bad = (o: 'screen' | 'list' | null) => (atMin === 'list' ? o === 'screen' : o !== null);
  set(1);
  if (!bad(overflow(s))) return;
  let lo = FIT_MIN, hi = 1; // lo fits, hi does not
  for (let i = 0; i < 5; i++) {
    const mid = (lo + hi) / 2;
    set(mid);
    if (bad(overflow(s))) hi = mid; else lo = mid;
  }
  set(Math.floor(lo * 100) / 100);
}

let observer: MutationObserver | null = null;
let fitting = false;
/** Re-fit the menu that is showing (called automatically; cheap when nothing is on screen). */
export function fitNow() {
  if (fitting) return;
  fitting = true;
  try {
    for (const s of visibleScreens()) fitScreen(s);
  } finally {
    observer?.takeRecords(); // our own class / style writes are not news
    fitting = false;
  }
}

function watchScreens() {
  // Only the menus are watched (#screens): the in-match HUD changes every frame
  // and must not pay for this.
  const start = () => {
    const root = document.getElementById('screens');
    if (!root) return;
    observer = new MutationObserver(() => fitNow());
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
    fitNow();
  };
  if (document.getElementById('screens')) start(); else addEventListener('DOMContentLoaded', start, { once: true });
  // Late pictures and the web fonts change the height of what is on screen.
  document.addEventListener('load', (e) => { if ((e.target as Element)?.tagName === 'IMG') fitNow(); }, true);
  try { document.fonts?.ready.then(() => fitNow()).catch(() => {}); } catch { /* no font loading API */ }
}

// --- Browser gestures a game must not have ---------------------------------------

/** True when a touch on `el` may scroll something: a real list that is longer than its panel. */
function canScroll(el: Element | null): boolean {
  for (let n = el as HTMLElement | null; n && n !== document.body; n = n.parentElement) {
    if (n.tagName === 'INPUT' && (n as HTMLInputElement).type === 'range') return true;
    if (n.tagName === 'SELECT' || n.tagName === 'TEXTAREA') return true;
    const oy = getComputedStyle(n).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) return true;
  }
  return false;
}

function lockGestures() {
  // iOS ignores user-scalable=no: two fingers still zoom the page unless the
  // gesture is refused here. (touch-action in the stylesheet covers Android
  // and newer iOS; this is the belt to those braces.)
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
  }
  document.addEventListener('touchmove', (e) => {
    const te = e as TouchEvent;
    // Two fingers = pinch. One finger on something that cannot scroll would
    // rubber-band the whole page (and pull-to-refresh on Android).
    if (te.touches.length > 1 || !canScroll(te.target as Element)) { if (e.cancelable) e.preventDefault(); }
  }, { passive: false });
  document.addEventListener('dblclick', (e) => e.preventDefault());
  // Long-press: no "save image / copy / look up" sheet over the game.
  document.addEventListener('contextmenu', (e) => { if (!isTextField(e.target as Element)) e.preventDefault(); });
  document.addEventListener('selectstart', (e) => { if (!isTextField(e.target as Element)) e.preventDefault(); });
  document.addEventListener('dragstart', (e) => e.preventDefault());
  // Nothing in the game scrolls sideways. If a screen or a list was moved sideways anyway (a
  // focus jump, a script, an old browser's rubber band over art that is wider than the phone),
  // put it back at once. Text fields scroll their own text and are left alone.
  document.addEventListener('scroll', (e) => {
    const t = e.target;
    if (t instanceof HTMLElement && t.scrollLeft !== 0 && !isTextField(t)) t.scrollLeft = 0;
  }, true);
  // After the keyboard closes iOS can leave the page panned up: put it back.
  document.addEventListener('focusout', (e) => {
    if (!isTextField(e.target as Element)) return;
    setTimeout(() => { try { scrollTo(0, 0); } catch { /* ignore */ } update(); }, 60);
  });
}

function readDebugSafe() {
  // ?debug=1&safe=top,bottom,left,right — pretend the device has a notch / home
  // indicator (desktop browsers cannot produce real env(safe-area-inset-*)).
  if (!DEBUG) return;
  const apply = (t: number, b: number, l: number, r: number) => {
    debugSafe = { top: t || 0, bottom: b || 0, left: l || 0, right: r || 0 };
    const root = document.documentElement;
    root.style.setProperty('--safe-t', debugSafe.top + 'px');
    root.style.setProperty('--safe-b', debugSafe.bottom + 'px');
    root.style.setProperty('--safe-l', debugSafe.left + 'px');
    root.style.setProperty('--safe-r', debugSafe.right + 'px');
  };
  try {
    const q = new URLSearchParams(location.search).get('safe');
    if (q) { const [t, b, l, r] = q.split(',').map((n) => Number(n) || 0); apply(t, b, l, r); }
  } catch { /* no query */ }
  const g = globalThis as Record<string, unknown>;
  g.__setSafe = (t = 0, b = 0, l = 0, r = 0) => { apply(t as number, b as number, l as number, r as number); update(); };
  g.__VIEWPORT_DEBUG = () => ({ ...state, safe: { ...state.safe }, insets: matchInsets() });
}

/** Start measuring. Safe to call more than once; the engine calls it before it sizes the canvas. */
export function initViewport() {
  if (started) return;
  started = true;
  readDebugSafe();
  // An invisible box whose padding is the safe area: the only reliable way to
  // read env(safe-area-inset-*) as numbers.
  probe = document.createElement('div');
  probe.id = 'safeProbe';
  probe.setAttribute('aria-hidden', 'true');
  (document.body ?? document.documentElement).appendChild(probe);
  measure();

  const onNative = () => update(true);
  addEventListener('resize', onNative);
  window.visualViewport?.addEventListener('resize', () => update());
  window.visualViewport?.addEventListener('scroll', () => update());
  // iOS reports the old size for a moment after a rotation (longer in an
  // installed app), and the toolbars settle after that: look again.
  const settle = () => { for (const ms of [60, 250, 600, 1200]) setTimeout(() => update(), ms); };
  addEventListener('orientationchange', settle);
  try { screen.orientation?.addEventListener('change', settle); } catch { /* not supported */ }
  addEventListener('pageshow', settle);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) settle(); });
  try {
    const mq = matchMedia('(display-mode: standalone)');
    mq.addEventListener?.('change', () => update());
  } catch { /* old browser */ }

  lockGestures();
  watchScreens();
  watchHud();
}
