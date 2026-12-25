// A picture that fails to load once — a blip on mobile data, or the site being
// updated at that very second — used to stay broken until the page was
// reloaded: iPhone draws a "?" box in its place (a hero went missing from the
// home screen that way). Try it again twice, a little later each time; if it
// still will not come, hide it so no "?" box is ever shown.
//
// Pictures with their own fallback (img[data-fb], see portrait.ts) are left to it.
const TRIES = 2;

export function retryBrokenImages(root: Document = document) {
  root.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || img.dataset.fb) return;
    const src = img.getAttribute('src') ?? '';
    if (!src || src.startsWith('data:') || src.startsWith('blob:')) return;
    const n = Number(img.dataset.retry ?? 0);
    if (n >= TRIES) { img.style.visibility = 'hidden'; return; }
    img.dataset.retry = String(n + 1);
    const clean = src.replace(/([?&])retry=\d+(&|$)/, (_m, a: string, b: string) => (b ? a : '')).replace(/[?&]$/, '');
    setTimeout(() => {
      if (!img.isConnected) return;
      // A changed address makes the browser (and the offline cache) really ask again.
      img.src = clean + (clean.includes('?') ? '&' : '?') + 'retry=' + (n + 1);
    }, 700 * (n + 1));
  }, true); // `error` does not bubble: listen on the way down
  root.addEventListener('load', (e) => {
    const img = e.target;
    if (img instanceof HTMLImageElement && img.dataset.retry) img.style.visibility = '';
  }, true);
}
