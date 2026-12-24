import type { Player } from '../game/player';
import { faceIcon, attachFaces } from './portrait';

// In-match HUD (SPEC section 12): corner player panels (head + score/status),
// top-center timer + objective, banner callouts, and the ability hint.

const headsEl = document.getElementById('hudHeads')!;
const clockEl = document.getElementById('clock')!;
const objectiveEl = document.getElementById('objective')!;
const bannerEl = document.getElementById('banner')!;
const abilityHintEl = document.getElementById('abilityHint')!;
let bannerTimer = 0;

export function showHud(on: boolean) {
  for (const el of [headsEl, clockEl, objectiveEl]) el.classList.toggle('hidden', !on);
  document.getElementById('mute')!.classList.toggle('hidden', !on);
  document.getElementById('quit')!.classList.toggle('hidden', !on);
  abilityHintEl.style.display = on ? 'block' : 'none';
  if (!on) { hideClimbMap(); hideIntro(); }
}

// --- Match intro: 3-2-1-GO digits, control ribbon, "YOU" marker ---------------
// Small DOM overlays the match drives during the first seconds of a game so a
// new player learns the controls and finds their hero before anything moves.

function introEl(id: string): HTMLElement {
  let e = document.getElementById(id);
  if (!e) {
    e = document.createElement('div');
    e.id = id;
    document.body.appendChild(e);
  }
  return e;
}

/** Big centre-screen countdown digit ("3", "2", "1") or the GO call. */
export function showCount(text: string, go = false) {
  const e = introEl('countNum');
  e.textContent = text;
  e.className = go ? 'go' : '';
  // Restart the pop-in animation for every new digit.
  e.style.animation = 'none';
  void e.offsetWidth;
  e.style.animation = '';
  e.style.display = 'block';
}
export function hideCount() {
  const e = document.getElementById('countNum');
  if (e) e.style.display = 'none';
}

/**
 * Control ribbon ("👆 Drag anywhere to run…"). It sits just above whatever
 * buttons the current game put on screen, so it never covers a control: the
 * lowest free slot is measured from the live DOM instead of hard-coded.
 */
export function showHowLine(icon: string, text: string) {
  const e = introEl('howLine');
  e.innerHTML = '';
  const ic = document.createElement('span');
  ic.className = 'hi';
  ic.textContent = icon;
  const tx = document.createElement('span');
  tx.textContent = text;
  e.append(ic, tx);
  e.style.display = 'flex';
  e.style.opacity = '1';
  placeHowLine();
}
export function placeHowLine() {
  const e = document.getElementById('howLine');
  if (!e || e.style.display === 'none') return;
  const r = e.getBoundingClientRect();
  let top = innerHeight - 12; // lowest allowed bottom edge of the ribbon
  const blockers = Array.from(document.querySelectorAll<HTMLElement>('body > div[id$="UI"] button, #abilityHint'));
  for (const b of blockers) {
    const br = b.getBoundingClientRect();
    if (br.width === 0 || br.height === 0) continue; // hidden button
    if (br.top < innerHeight * 0.45) continue; // not a bottom control
    if (br.right < r.left || br.left > r.right) continue; // beside the ribbon
    top = Math.min(top, br.top - 10);
  }
  e.style.bottom = Math.max(12, innerHeight - top) + 'px';
}
addEventListener('resize', placeHowLine);
export function hideHowLine(fade = false) {
  const e = document.getElementById('howLine');
  if (!e) return;
  if (fade) e.style.opacity = '0';
  else e.style.display = 'none';
}

/** "YOU ▼" marker above the local hero, at screen position (x, y) in px. */
export function setYouMark(x: number, y: number) {
  const e = introEl('youMark');
  if (!e.firstChild) e.innerHTML = '<span>YOU<br>▼</span>';
  e.style.display = 'block';
  // Keep the whole word on screen when the hero stands at the edge.
  const cx = Math.max(30, Math.min(innerWidth - 30, x));
  e.style.transform = `translate(${Math.round(cx)}px, ${Math.round(Math.max(40, y))}px) translate(-50%, -100%)`;
}
export function hideYouMark() {
  const e = document.getElementById('youMark');
  if (e) e.style.display = 'none';
}

export function hideIntro() {
  hideCount();
  hideHowLine();
  hideYouMark();
  document.body.classList.remove('counting');
}

// --- Climb minimap -----------------------------------------------------------
// A vertical race track on the right edge: one dot per climber (their color),
// YOUR dot is bigger with a white ring, the summit flag sits at the top. Shows
// at a glance who leads and who's breathing down your neck.

let climbMapEl: HTMLElement | null = null;
let climbDots: HTMLElement[] = [];

export function showClimbMap(cols: string[], youIndex: number) {
  hideClimbMap();
  const el = document.createElement('div');
  el.id = 'climbMap';
  el.style.cssText =
    'position:fixed;right:12px;top:50%;transform:translateY(-50%);width:16px;height:46vh;' +
    'background:rgba(10,18,48,.6);border:2px solid rgba(154,223,255,.4);border-radius:10px;' +
    'z-index:40;pointer-events:none;';
  const flag = document.createElement('div');
  flag.textContent = '🏔️';
  flag.style.cssText = 'position:absolute;top:-26px;left:50%;transform:translateX(-50%);font-size:17px;line-height:1;';
  el.appendChild(flag);
  climbDots = cols.map((c, i) => {
    const you = i === youIndex;
    const s = you ? 15 : 10;
    const d = document.createElement('div');
    d.style.cssText =
      `position:absolute;left:50%;width:${s}px;height:${s}px;margin-left:${-s / 2}px;` +
      `border-radius:50%;background:${c};bottom:1%;transition:bottom .15s linear;` +
      (you ? 'border:2px solid #fff;box-shadow:0 0 8px #fff;z-index:2;' : 'opacity:.92;');
    el.appendChild(d);
    return d;
  });
  document.body.appendChild(el);
  climbMapEl = el;
}

/** progress: 0 (start) .. 1 (summit) per player; dead climbers fade. */
export function updateClimbMap(progress: number[], dead?: boolean[]) {
  if (!climbMapEl) return;
  progress.forEach((t, i) => {
    const d = climbDots[i];
    if (!d) return;
    d.style.bottom = Math.max(0, Math.min(1, t)) * 92 + 1 + '%';
    if (dead?.[i]) d.style.opacity = '0.25';
  });
}

export function hideClimbMap() {
  climbMapEl?.remove();
  climbMapEl = null;
  climbDots = [];
}

export function makeHeads(players: Player[], initialScore: string | number) {
  headsEl.innerHTML = '';
  for (const p of players) {
    const d = document.createElement('div');
    d.className = 'head' + (p.you ? ' you' : '');
    d.style.borderColor = p.you ? '#FFD23F' : p.hero.col + '99';
    // Face icon ringed in the player's colour (not the full-body art squeezed small).
    d.innerHTML = `${faceIcon(p.hero)}<div class="sc">${initialScore}</div>`;
    d.style.setProperty('--pc', p.hero.col);
    headsEl.appendChild(d);
    p.headEl = d;
    p.scoreEl = d.querySelector('.sc');
  }
  attachFaces(headsEl);
}

// Score-card pop: the number punches up and the whole card bumps whenever a
// score or a life changes. Web Animations (compositor only, no layout), and at
// most one pop per card every 160 ms so a fast-ticking score cannot thrash.
const POP_KEYS: Keyframe[] = [
  { transform: 'scale(1)' }, { transform: 'scale(1.55)', color: '#fff', offset: 0.3 }, { transform: 'scale(1)' },
];
const BUMP_KEYS: Keyframe[] = [
  { transform: 'translateY(0) scale(1)' }, { transform: 'translateY(3px) scale(1.1)', offset: 0.3 }, { transform: 'translateY(0) scale(1)' },
];
const lastPop = new WeakMap<HTMLElement, number>();
function popCard(p: Player, down: boolean) {
  const sc = p.scoreEl, card = p.headEl;
  if (!sc || !card || typeof sc.animate !== 'function') return;
  const now = performance.now();
  if (now - (lastPop.get(card) ?? -1e9) < 160) return;
  lastPop.set(card, now);
  sc.animate(POP_KEYS, { duration: 320, easing: 'cubic-bezier(.2,1.5,.4,1)' });
  card.animate(BUMP_KEYS, { duration: 300, easing: 'ease-out' });
  // Losing a point or a life: the card flashes red as well.
  if (down) card.animate([{ boxShadow: '0 0 0 3px #FF4D4D, 0 0 16px 4px #FF4D4D' }, { boxShadow: '0 0 0 0 rgba(255,77,77,0)' }], { duration: 420, easing: 'ease-out' });
}

export function setScore(p: Player, text: string | number) {
  const el = p.scoreEl;
  if (!el) return;
  const t = String(text);
  if (el.textContent === t) return;
  const before = parseFloat(el.textContent ?? ''), after = parseFloat(t);
  el.textContent = t;
  popCard(p, after < before);
}

export function markDead(p: Player) {
  const card = p.headEl;
  if (!card || card.classList.contains('dead')) return;
  card.classList.add('dead');
  if (typeof card.animate === 'function') {
    card.animate([
      { transform: 'translateX(0) rotate(0)' }, { transform: 'translateX(-5px) rotate(-6deg)' }, { transform: 'translateX(5px) rotate(5deg)' },
      { transform: 'translateX(-3px) rotate(-3deg)' }, { transform: 'translateX(0) rotate(0)' },
    ], { duration: 380, easing: 'ease-out' });
  }
}

export function setClock(secondsLeft: number) {
  const s = Math.max(0, secondsLeft);
  const mm = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  clockEl.textContent = `${mm}:${String(ss).padStart(2, '0')}`;
}

export function setObjective(text: string) {
  objectiveEl.textContent = text;
}

/** `ms` = how long it stays up; 0 keeps it up until the next banner / hideBanner(). */
export function banner(text: string, col = '#FFD23F', ms = 900) {
  if (!text) return;
  bannerEl.textContent = text;
  bannerEl.style.color = col;
  bannerEl.style.opacity = '1';
  clearTimeout(bannerTimer);
  if (ms > 0) bannerTimer = window.setTimeout(() => (bannerEl.style.opacity = '0'), ms);
}
export function hideBanner() {
  clearTimeout(bannerTimer);
  bannerEl.style.opacity = '0';
}

let tauntTimer = 0;
/** Comic speech bubble with a hero's one-liner (knockout trash talk etc). */
export function taunt(heroName: string, text: string, col: string) {
  let el = document.getElementById('taunt');
  if (!el) {
    el = document.createElement('div');
    el.id = 'taunt';
    document.body.appendChild(el);
  }
  el.innerHTML = '';
  const who = document.createElement('b');
  who.textContent = heroName.toUpperCase();
  who.style.color = col;
  el.append(who, ' ', document.createTextNode(text));
  el.className = 'show';
  clearTimeout(tauntTimer);
  tauntTimer = window.setTimeout(() => el!.classList.remove('show'), 2300);
}

export function setAbilityHint(state: 'armed' | 'ready' | '') {
  abilityHintEl.className = state;
}
