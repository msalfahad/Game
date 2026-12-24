import { prefs, onPrefsChange } from '../core/prefs';
import { AR, AR_RULES } from './i18n-ar';

// Language layer. English is the source text everywhere in the code; Arabic is
// looked up from it, so a string that has no translation yet simply stays
// English instead of breaking.
//
//   t('PLAY')            explicit lookup (code that builds its own text)
//   tr(text)             the same, for text that reaches a "sink" such as the
//                        banner or the rule line (decorations like emoji, "!"
//                        and arrows are kept; hero names are slotted in by the
//                        pattern rules in i18n-ar.ts)
//   watchDom(root)       translates menu text as it is put on screen, so the
//                        menu templates stay plain English and other screens
//                        need no changes to be translated.

export function isAr(): boolean {
  return prefs.lang === 'ar';
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

const dict = new Map<string, string>();
for (const [k, v] of Object.entries(AR)) dict.set(norm(k), v);

const cache = new Map<string, string>();

// In a right-to-left line "back" points right and "next" points left.
const FLIP: Record<string, string> = { '◀': '▶', '▶': '◀', '←': '→', '→': '←' };
const flip = (s: string) => s.replace(/[◀▶←→]/g, (c) => FLIP[c]);

function lookup(core: string): string | null {
  const hit = dict.get(norm(core));
  if (hit !== undefined) return hit;
  // "🌐 PLAY ONLINE", "NEXT ▶", "YOU ARE OUT!" — translate the words, keep the rest.
  const d = /^([^A-Za-z0-9(+]*)([\s\S]*?)([^A-Za-z0-9)%]*)$/.exec(core)!;
  const pre = flip(d[1]), post = flip(d[3]).replace('?', '؟');
  if (!d[2]) return null;
  if (d[1] || d[3]) {
    const inner = dict.get(norm(d[2]));
    if (inner !== undefined) return pre + inner + post;
  }
  for (const [re, fn] of AR_RULES) {
    const m = re.exec(d[2]);
    if (m) return pre + fn(m, tr) + post;
  }
  return null;
}

/** Translate UI text into the current language (English in, English out when there is no entry). */
export function tr(text: string): string {
  if (prefs.lang !== 'ar' || !text) return text;
  const c = cache.get(text);
  if (c !== undefined) return c;
  let out = text;
  if (/[A-Za-z]/.test(text)) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
    const hit = lookup(m[2]);
    if (hit !== null) out = m[1] + hit + m[3];
  }
  if (cache.size > 800) cache.clear();
  cache.set(text, out);
  return out;
}
export const t = tr;

/** Arabic for a text if there is one, else null (used to pick optional extras). */
export function arOf(text: string): string | null {
  return dict.get(norm(text)) ?? null;
}

// --- DOM translation ----------------------------------------------------------
// Each translated text node remembers its English, so the language can be
// switched live in both directions.
const original = new WeakMap<Node, string>();
const applied = new WeakMap<Node, string>();
const roots: Node[] = [];

function translateText(n: Node) {
  const now = n.nodeValue ?? '';
  // Our own write, or text we already handled: keep the stored English.
  const src = applied.get(n) === now ? original.get(n)! : now;
  const out = tr(src);
  if (out !== src) {
    original.set(n, src);
    applied.set(n, out);
    if (now !== out) n.nodeValue = out;
  } else if (now !== src) {
    n.nodeValue = src; // back to English
  }
}
function translateAttrs(el: Element) {
  const p = el as HTMLInputElement;
  if (!('placeholder' in p) || !p.placeholder) return;
  const src = el.getAttribute('data-ph') ?? p.placeholder;
  el.setAttribute('data-ph', src);
  const out = tr(src);
  if (p.placeholder !== out) p.placeholder = out;
}
function walk(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) { translateText(root); return; }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  if (el.closest('[data-noi18n]')) return;
  translateAttrs(el);
  el.querySelectorAll('input[placeholder]').forEach(translateAttrs);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('[data-noi18n], script, style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = w.nextNode(); n; n = w.nextNode()) translateText(n);
}

/** Keep everything under `root` in the current language, now and as it changes. */
export function watchDom(root: Node) {
  roots.push(root);
  walk(root);
  new MutationObserver((list) => {
    // English mode: nothing was ever replaced, so there is nothing to do.
    if (prefs.lang !== 'ar') return;
    for (const m of list) {
      if (m.type === 'characterData') translateText(m.target);
      else m.addedNodes.forEach(walk);
    }
  }).observe(root, { childList: true, subtree: true, characterData: true });
}

onPrefsChange(() => {
  cache.clear();
  for (const r of roots) walk(r);
});
