// Per-frame HUD code calls these instead of writing the DOM directly.
//
// A game's `updateUI()` runs every frame, but what it shows (a cooldown in
// whole seconds, a row of hearts, a lit button) changes a few times a second at
// most. Writing `innerHTML` / `textContent` anyway rebuilds the nodes and makes
// the browser redo style and layout on every frame — on a throttled phone core
// that was 1 to 4 ms of each 16 ms frame. These setters remember the last value
// per element and touch the DOM only when it really changes.
//
// Only use them for elements nothing else writes to, or the memory goes stale.

const last = new WeakMap<Element, Record<string, string>>();

function changed(el: Element, key: string, v: string): boolean {
  let m = last.get(el);
  if (!m) last.set(el, (m = {}));
  if (m[key] === v) return false;
  m[key] = v;
  return true;
}

export function setText(el: Element | null | undefined, v: string) {
  if (el && changed(el, '#text', v)) el.textContent = v;
}

export function setHTML(el: Element | null | undefined, v: string) {
  if (el && changed(el, '#html', v)) el.innerHTML = v;
}

/** `prop` is the camelCase style name, e.g. 'opacity', 'boxShadow'. */
export function setCss(el: HTMLElement | null | undefined, prop: string, v: string) {
  if (el && changed(el, prop, v)) (el.style as unknown as Record<string, string>)[prop] = v;
}

/** A 0..1 fraction as a CSS percentage in half-percent steps (a bar a few
 *  hundred pixels wide cannot show less), so a creeping value is not a new
 *  layout on every frame. */
export function pct(frac: number): string {
  return Math.round(Math.max(0, Math.min(1, frac)) * 200) / 2 + '%';
}
