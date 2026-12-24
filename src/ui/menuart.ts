import { heroByKey, heroImg, type Hero } from '../data/characters';

// Menu brand art built from what the game already ships: the logo is pure
// CSS + inline SVG (no image, no extra font), the title backdrop reuses the
// neon arena key art and the hero illustrations, and the confetti is a few
// dozen CSS-animated flakes. Everything here animates with transform/opacity
// only, so the compositor does the work and a phone stays cool on the menu.

/** One logo letter = two stacked glyphs: a fat navy outline and the gradient face. */
function letter(ch: string, i: number): string {
  return `<span class="lg" style="--i:${i}"><i class="lo">${ch}</i><i class="lf">${ch}</i></span>`;
}
function word(text: string, offset: number): string {
  return [...text].map((c, i) => letter(c, i + offset)).join('');
}

const BOLT =
  '<svg class="lbolt" viewBox="0 0 64 104" aria-hidden="true">' +
  '<defs><linearGradient id="lboltG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#EFFFFF"/><stop offset=".45" stop-color="#2EF2FF"/><stop offset="1" stop-color="#1493E8"/></linearGradient></defs>' +
  '<polygon points="40,4 6,58 27,58 17,100 58,40 36,40 48,4" fill="#10143A" stroke="#10143A" stroke-width="12" stroke-linejoin="round"/>' +
  '<polygon points="40,4 6,58 27,58 17,100 58,40 36,40 48,4" fill="url(#lboltG)"/>' +
  '</svg>';

/** The BASH ARENA logo (goes inside the title's <h1>). */
export function logoHtml(): string {
  return `<span class="lw lw1">${word('BASH', 0)}</span>${BOLT}<span class="lw lw2">${word('ARENA', 4)}</span>`;
}

/** Small one-line logo for sub-screens. */
export function miniLogoHtml(): string {
  return `<span class="miniLogo" aria-hidden="true">${word('BASH', 0)}<em></em>${word('ARENA', 4)}</span>`;
}

// Heroes of the title key art, back row first: [hero key, CSS class].
const CAST: [string, string][] = [['luna', 'taH1'], ['ollie', 'taH5'], ['zip', 'taH2'], ['pix', 'taH4'], ['slam', 'taH3']];

/** Fixed backdrop layers of the title screen (behind every button). */
export function titleBackdropHtml(): string {
  let sparks = '';
  for (let i = 0; i < 12; i++) {
    const x = (i * 37 + 11) % 100, d = 5 + ((i * 7) % 6), delay = -((i * 13) % 10), s = 3 + ((i * 5) % 4);
    sparks += `<i class="taSpark" style="left:${x}%;width:${s}px;height:${s}px;animation-duration:${d}s;animation-delay:${delay}s"></i>`;
  }
  return (
    '<div class="titleArt" aria-hidden="true">' +
    `<div class="taBgWrap"><div class="taBg" style="background-image:url('maps/classic.webp')"></div></div>` +
    '<div class="taTint"></div>' +
    sparks +
    '</div>'
  );
}

/** The in-flow hero line-up that stands behind the logo. */
export function titleCastHtml(): string {
  const imgs = CAST.map(([key, cls]) => {
    const h: Hero = heroByKey(key);
    return `<span class="taH ${cls}"><img src="${heroImg(h)}" alt="" draggable="false"></span>`;
  }).join('');
  return `<div class="titleCast" aria-hidden="true"><div class="taRays"></div>${imgs}</div>`;
}

/**
 * Parallax: the backdrop, the cast and the logo shift by different amounts as
 * a finger or the mouse moves over the title. Writes two CSS variables at most
 * once per frame; with no input the CSS drift animations keep it alive.
 */
export function mountTitleParallax(title: HTMLElement) {
  let px = 0, py = 0, queued = false;
  const apply = () => {
    queued = false;
    title.style.setProperty('--px', px.toFixed(3));
    title.style.setProperty('--py', py.toFixed(3));
  };
  title.addEventListener('pointermove', (e) => {
    px = (e.clientX / Math.max(1, innerWidth)) * 2 - 1;
    py = (e.clientY / Math.max(1, innerHeight)) * 2 - 1;
    if (!queued) { queued = true; requestAnimationFrame(apply); }
  }, { passive: true });
}

/**
 * Confetti shower inside `host` (an absolutely positioned, pointer-events:none
 * box). `colors` are CSS colours — pass the winner's colour first. The flakes
 * are plain elements animated with transforms; they are removed when done.
 */
export function confetti(host: HTMLElement, colors: string[], n = 46) {
  let html = '';
  for (let i = 0; i < n; i++) {
    const left = Math.random() * 100;
    const w = 6 + Math.random() * 6, h = w * (0.45 + Math.random() * 0.5);
    const dur = 2.3 + Math.random() * 1.8, delay = Math.random() * 1.1;
    const dx = (Math.random() - 0.5) * 160, rot = (Math.random() < 0.5 ? -1 : 1) * (360 + Math.random() * 720);
    html += `<i style="left:${left.toFixed(1)}%;width:${w.toFixed(0)}px;height:${h.toFixed(0)}px;background:${colors[i % colors.length]};` +
      `--dx:${dx.toFixed(0)}px;--rot:${rot.toFixed(0)}deg;animation-duration:${dur.toFixed(2)}s;animation-delay:${delay.toFixed(2)}s;` +
      `${i % 5 === 0 ? 'border-radius:50%;' : ''}"></i>`;
  }
  host.innerHTML = html;
  clearTimeout((host as any).__confT);
  (host as any).__confT = setTimeout(() => { host.innerHTML = ''; }, 9000);
}
