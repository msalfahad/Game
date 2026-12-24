// Safe key/value storage. `localStorage` THROWS in several real situations
// (Safari with cookies blocked, some in-app browsers, sandboxed/cross-site
// iframes, a full quota) — and one uncaught throw during boot used to leave
// the game stuck on "LOADING ARENA…". Every read/write goes through here: a
// failure falls back to an in-memory map, so the game still boots and plays,
// it just forgets the setting when the page is closed.

const mem = new Map<string, string>();

function ls(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // access itself is blocked (SecurityError)
  }
}

export const store = {
  get(key: string): string | null {
    try {
      const v = ls()?.getItem(key);
      if (v !== null && v !== undefined) return v;
    } catch { /* blocked — use memory */ }
    return mem.get(key) ?? null;
  },
  set(key: string, value: string): void {
    mem.set(key, value);
    try {
      ls()?.setItem(key, value);
    } catch { /* blocked or full — memory copy still works this session */ }
  },
  remove(key: string): void {
    mem.delete(key);
    try {
      ls()?.removeItem(key);
    } catch { /* blocked */ }
  },
};

/**
 * Developer mode: `?debug=1` in the URL. Gates the FPS badge, the live TUNING
 * panel and the `__ba` test handle so none of them reach normal players.
 */
export const DEBUG: boolean = (() => {
  try {
    return new URLSearchParams(location.search).get('debug') === '1';
  } catch {
    return false;
  }
})();
