import { store } from './storage';

// Player preferences from the SETTINGS screen. Saved on the device; each one is
// applied as a class / attribute on <html> so plain CSS can react to it:
//   html.btn-big   larger in-match buttons
//   html.lefty     buttons on the left, the ability corner mirrored
//   html.cb        colour-blind markers (a shape per player as well as a colour)
//   html[lang=ar][dir=rtl]   Arabic, right-to-left menus

export type Lang = 'en' | 'ar';

export interface Prefs {
  lang: Lang;
  /** Large in-match buttons. */
  big: boolean;
  /** Left-handed: buttons on the left, stick thumb on the right. */
  lefty: boolean;
  /** Colour-blind player markers. */
  cb: boolean;
  /** Buzz on hits and knockouts (Android; iOS Safari has no vibration API). */
  vibrate: boolean;
}

function browserLang(): Lang {
  try {
    const list = navigator.languages?.length ? navigator.languages : [navigator.language];
    return /^ar\b/i.test(list[0] ?? '') ? 'ar' : 'en';
  } catch {
    return 'en';
  }
}

const saved = store.get('lang');
export const prefs: Prefs = {
  lang: saved === 'ar' || saved === 'en' ? saved : browserLang(),
  big: store.get('btnBig') === '1',
  lefty: store.get('lefty') === '1',
  cb: store.get('cbMarks') === '1',
  vibrate: store.get('vibrate') !== '0',
};

const KEYS: Record<keyof Prefs, string> = { lang: 'lang', big: 'btnBig', lefty: 'lefty', cb: 'cbMarks', vibrate: 'vibrate' };
const listeners: (() => void)[] = [];

/** Run `fn` after any preference changes (language switch re-renders text). */
export function onPrefsChange(fn: () => void) {
  listeners.push(fn);
}

export function applyPrefs() {
  const h = document.documentElement;
  h.classList.toggle('btn-big', prefs.big);
  h.classList.toggle('lefty', prefs.lefty);
  h.classList.toggle('cb', prefs.cb);
  h.lang = prefs.lang;
  h.dir = prefs.lang === 'ar' ? 'rtl' : 'ltr';
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  if (prefs[key] === value) return;
  prefs[key] = value;
  store.set(KEYS[key], typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
  applyPrefs();
  for (const fn of listeners) fn();
}

export function canVibrate(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
}

let lastBuzz = 0;
/** Short buzz (ms or a pattern). Throttled so a burst of hits is one buzz, not a drone. */
export function haptic(pattern: number | number[]) {
  if (!prefs.vibrate || !canVibrate()) return;
  const now = Date.now();
  if (now - lastBuzz < 90) return;
  lastBuzz = now;
  try { navigator.vibrate(pattern); } catch { /* blocked by the browser — ignore */ }
}

applyPrefs();
