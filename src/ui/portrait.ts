import { heroByKey, heroImg, heroPortrait, type Hero } from '../data/characters';

// Photoreal portrait <img> for menu screens, falling back to the original
// sprite when the HD art isn't available (e.g. the single-file build).

export function portraitImg(h: Hero): string {
  // lazy: three hidden hero grids are built at boot, and must not download 220 kB before the title is usable.
  return `<img src="${heroPortrait(h)}" data-fb="${h.key}" loading="lazy" decoding="async">`;
}

/** Attach the heroImg() fallback to every portrait img inside `scope`. */
export function attachPortraitFallback(scope: HTMLElement) {
  scope.querySelectorAll('img[data-fb]').forEach((el) => {
    const img = el as HTMLImageElement;
    img.onerror = () => {
      img.onerror = null;
      img.src = heroImg(heroByKey(img.dataset.fb!));
    };
  });
}

// --- face icons ---------------------------------------------------------------
// A hero's FACE, cropped from the 3D render (public/chars/render/<key>.webp,
// 1024x1280), for small round icons: HUD score cards, result rows. A full-body
// picture squeezed into 34 px is an unreadable blob; a face is not.
// [centre x, top y, square size] of the head in render pixels, per hero.
const FACE: Record<string, [number, number, number]> = {
  zip: [505, 95, 300], rax: [511, 75, 300], luna: [505, 75, 310], ollie: [512, 68, 300],
  slam: [511, 90, 290], rolo: [511, 205, 300], pix: [512, 150, 300], brutus: [545, 165, 320],
};
const RENDER_W = 1024, RENDER_H = 1280;
const renderMissing: Record<string, boolean> = {};

function faceCss(h: Hero): string {
  const f = FACE[h.key];
  if (!f || renderMissing[h.key]) return `background-image:url('${heroImg(h)}');background-size:150% auto;background-position:50% 8%`;
  const [cx, top, size] = f;
  const x = ((cx - size / 2) / (RENDER_W - size)) * 100;
  const y = (top / (RENDER_H - size)) * 100;
  return `background-image:url('${heroPortrait(h)}');background-size:${((RENDER_W / size) * 100).toFixed(1)}% auto;background-position:${x.toFixed(1)}% ${y.toFixed(1)}%`;
}

/** Round face icon markup: `<span class="face">`, ringed in the hero's colour. Call attachFaces() on the container afterwards. */
export function faceIcon(h: Hero, cls = 'face'): string {
  return `<span class="${cls}" data-face="${h.key}" style="${faceCss(h)};border-color:${h.col}"></span>`;
}

/** Builds without the render art (single-file preview): fall back to the sprite crop. */
export function attachFaces(scope: HTMLElement) {
  scope.querySelectorAll<HTMLElement>('[data-face]').forEach((el) => {
    const key = el.dataset.face!;
    if (!FACE[key] || renderMissing[key] !== undefined) return;
    const probe = new Image();
    probe.onload = () => { renderMissing[key] = false; };
    probe.onerror = () => {
      renderMissing[key] = true;
      const h = heroByKey(key);
      document.querySelectorAll<HTMLElement>(`[data-face="${key}"]`).forEach((e) => { e.style.cssText = `${faceCss(h)};border-color:${h.col}`; });
    };
    probe.src = heroPortrait(heroByKey(key));
  });
}
