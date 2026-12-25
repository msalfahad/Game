import * as THREE from 'three';
import { HITBOX_RADIUS, type Player } from '../game/player';
import { faceIcon, attachFaces } from './portrait';
import { tr, t } from '../data/i18n';
import { prefs, haptic } from '../core/prefs';
import { abilityOf, hasJump, howTo, controlLine, isTouchDevice, POWER_SPEC, type AbilitySpec } from '../data/howto';
import { markPlayers } from '../game/cbmarks';
import type { Input } from '../core/input';
import { view } from '../core/viewport';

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
  // The clock only writes when its value changes; a new HUD starts from "unknown".
  shownClock = -1;
  if (!on) {
    setControls(null); hideClimbMap(); hideIntro();
    // A knockout taunt bubble (2.3 s) used to stay over the menu after ✕.
    clearTimeout(tauntTimer);
    document.getElementById('taunt')?.classList.remove('show');
  }
}

// --- The round action button + JUMP button --------------------------------------
// One labelled button in the bottom corner says what it does in THIS game
// (POWER, THROW, JUMP …). A ring around it fills while the power recharges, it
// pulses when ready, and it is greyed out with "NOT USED" in games without a
// button. JUMP sits above it in games where jumping avoids something. Both are
// plain DOM over the canvas: `.ctl` scales with the "large buttons" setting,
// `.ctlR` swaps side in left-handed mode (styles.css, CONTROLS block).

abilityHintEl.className = 'ctl ctlR abOff';
abilityHintEl.setAttribute('data-nostick', '');
abilityHintEl.innerHTML = '<span class="abFace"><span class="abIc"></span><span class="abLb"></span></span>';
const abIc = abilityHintEl.querySelector('.abIc') as HTMLElement;
const abLb = abilityHintEl.querySelector('.abLb') as HTMLElement;
const jumpBtnEl = document.createElement('div');
jumpBtnEl.id = 'jumpBtn';
jumpBtnEl.className = 'ctl ctlR';
jumpBtnEl.setAttribute('data-nostick', '');
jumpBtnEl.style.display = 'none';
jumpBtnEl.innerHTML = '<span class="abFace"><span class="abIc">⤴</span><span class="abLb"></span></span>';
abilityHintEl.after(jumpBtnEl);

let hudInput: Input | null = null;
/** main.ts hands over the input object once, so the buttons can queue presses. */
export function bindInput(input: Input) {
  hudInput = input;
}
const flash = (el: HTMLElement) => {
  el.classList.add('abDown');
  setTimeout(() => el.classList.remove('abDown'), 130);
};
abilityHintEl.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  if (abSpec === 'none' || abSpec === 'own') return;
  hudInput?.pressAbility();
  flash(abilityHintEl);
  haptic(12);
});
jumpBtnEl.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  hudInput?.pressJump();
  flash(jumpBtnEl);
  haptic(10);
});

let abSpec: AbilitySpec = 'own';
let abIcon = '';
let cdMax = 0;
let cdShown = -1;
let cdSecs = '';

/** Put a word + icon on the action button, grey it out ('none') or hide it ('own'). */
export function setAbility(spec: AbilitySpec) {
  abSpec = spec;
  cdMax = 0;
  cdShown = -1;
  cdSecs = '';
  abilityHintEl.style.display = spec === 'own' ? 'none' : 'flex';
  abilityHintEl.classList.toggle('abNone', spec === 'none');
  abilityHintEl.classList.remove('ready', 'armed');
  abilityHintEl.style.setProperty('--cd', '1');
  if (spec === 'own') return;
  abIcon = spec === 'none' ? '🚫' : spec.icon;
  abIc.textContent = abIcon;
  abLb.textContent = spec === 'none' ? t('NOT USED') : t(spec.label);
  abilityHintEl.classList.toggle('abLong', abLb.textContent.length > 7);
}
/** Change only the word (Crate Brawl: THROW with a crate in hand, POWER without). */
export function setAbilityLabel(spec: { label: string; icon: string }) {
  if (abSpec === 'own' || abSpec === 'none' || abSpec.label === spec.label) return;
  abSpec = spec;
  abIcon = spec.icon;
  abLb.textContent = t(spec.label);
  abilityHintEl.classList.toggle('abLong', abLb.textContent.length > 7);
  if (!cdSecs) abIc.textContent = abIcon;
}
export function setJumpButton(on: boolean) {
  jumpBtnEl.style.display = on ? 'flex' : 'none';
  (jumpBtnEl.querySelector('.abLb') as HTMLElement).textContent = t('JUMP');
}
/**
 * Set up the shared buttons for a game (null = no match on screen). A game that
 * draws its own buttons simply gets none of these.
 */
export function setControls(gameId: string | null) {
  if (!gameId || document.documentElement.classList.contains('tv')) {
    abilityHintEl.style.display = 'none';
    jumpBtnEl.style.display = 'none';
    abSpec = 'own';
    return;
  }
  setAbility(abilityOf(gameId));
  setJumpButton(hasJump(gameId));
}
export { POWER_SPEC };

/**
 * Per-frame state of the action button. `cd` = seconds until the power is back
 * (0 = ready): the ring fills as it counts down and the icon shows the seconds.
 */
export function setAbilityHint(state: 'armed' | 'ready' | '', cd = 0) {
  if (abSpec === 'own' || abSpec === 'none') return;
  const ready = state === 'ready' && cd <= 0;
  abilityHintEl.classList.toggle('ready', ready);
  abilityHintEl.classList.toggle('armed', state === 'armed');
  if (cd > cdMax) cdMax = cd; // a new cooldown just started
  if (cd <= 0) cdMax = 0;
  const frac = cd > 0 && cdMax > 0 ? Math.round((1 - cd / cdMax) * 40) / 40 : 1;
  if (frac !== cdShown) {
    cdShown = frac;
    abilityHintEl.style.setProperty('--cd', String(frac));
  }
  const secs = cd > 0.05 ? String(Math.ceil(cd)) : '';
  if (secs !== cdSecs) {
    cdSecs = secs;
    abIc.textContent = secs || abIcon;
    abilityHintEl.classList.toggle('abWait', !!secs);
  }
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
  e.textContent = tr(text);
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
  const blockers = Array.from(document.querySelectorAll<HTMLElement>('body > div[id$="UI"] button, #abilityHint, #jumpBtn'));
  // Upright the ribbon sits in the bottom corner beside the thumb buttons
  // (styles.css): first make room for a wide button stack, so it is not
  // lifted over the near edge of the board.
  e.style.left = e.style.right = '';
  if (innerHeight > innerWidth) {
    const lefty = document.documentElement.classList.contains('lefty');
    let edge = lefty ? 0 : innerWidth;
    for (const b of blockers) {
      const br = b.getBoundingClientRect();
      if (br.width === 0 || br.height === 0 || br.top < innerHeight * 0.45) continue;
      if (lefty ? br.right < innerWidth * 0.5 : br.left > innerWidth * 0.5) edge = lefty ? Math.max(edge, br.right) : Math.min(edge, br.left);
    }
    const now = e.getBoundingClientRect();
    if (lefty ? edge > now.left - 8 && now.right - edge - 8 >= 170 : edge < now.right + 8 && edge - 8 - now.left >= 170) {
      if (lefty) e.style.left = edge + 8 + 'px'; else e.style.right = innerWidth - edge + 8 + 'px';
    }
  }
  const r = e.getBoundingClientRect();
  let top = innerHeight - 12; // lowest allowed bottom edge of the ribbon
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
  if (e.dataset.lang !== prefs.lang) {
    e.dataset.lang = prefs.lang;
    e.innerHTML = '<span></span>';
    e.firstElementChild!.append(t('YOU'), document.createElement('br'), '▼');
  }
  // Keep the whole word on screen when the hero stands at the edge.
  const cx = Math.round(Math.max(30, Math.min(view.w - 30, x))), cy = Math.round(Math.max(40, y));
  // Called every frame of the intro: write the style only when the marker moved a whole pixel.
  if (cx === youX && cy === youY && e.style.display === 'block') return;
  youX = cx; youY = cy;
  e.style.display = 'block';
  e.style.transform = `translate(${cx}px, ${cy}px) translate(-50%, -100%)`;
}
let youX = -1, youY = -1;
export function hideYouMark() {
  if (youX === -1 && youY === -1) return; // already hidden (called every frame while the hero is off screen)
  youX = youY = -1;
  const e = document.getElementById('youMark');
  if (e) e.style.display = 'none';
}

export function hideIntro() {
  hideCount();
  hideHowLine();
  hideYouMark();
  onlineIntroT = 0;
  onlineGoT = 0;
  document.body.classList.remove('counting');
}

const markV = new THREE.Vector3();
/** Keep the "YOU ▼" marker over a hero (hidden while it is dead or off screen). */
export function trackYou(cam: THREE.Camera, you: Player) {
  const v = markV;
  you.group.getWorldPosition(v);
  v.y += HITBOX_RADIUS * 2.15 * 0.9; // just above the hero's head
  v.project(cam);
  if (you.dead || !you.group.visible || v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05) hideYouMark();
  else setYouMark((v.x * 0.5 + 0.5) * view.w, (-v.y * 0.5 + 0.5) * view.h);
}

// --- Online match intro ----------------------------------------------------------
// Online the countdown is the SERVER's: the series intermission counts 3-2-1 on
// every phone (src/ui/online.ts), the match message is the GO. Nothing is frozen
// on the client, so all phones stay in step. From GO the same control ribbon and
// YOU marker as offline stay up for a few seconds.
const ONLINE_INTRO = 4.5;
const ONLINE_GO = 0.8;
let onlineIntroT = 0;
let onlineGoT = 0;

let onPrev = { lives: 0, dead: false, freeze: 0 };
/**
 * Online match start (all three online controllers call this once, after
 * showHud): the action / JUMP buttons, the short rule line, colour-blind
 * shapes, and — from the server's start message — GO!, the control ribbon and
 * the YOU marker. A TV viewer gets the rule line and shapes only.
 */
export function beginOnline(gameId: string, players: Player[], opts: { spectator: boolean; teams: boolean }) {
  const rule = howTo(gameId).rule;
  if (rule) setObjective(opts.teams ? `${tr(rule)} · 2 v 2` : rule);
  markPlayers(players);
  if (opts.spectator) return;
  setControls(gameId);
  const you = players.find((p) => p.you);
  onPrev = { lives: you?.lives ?? 0, dead: !!you?.dead, freeze: 0 };
  onlineIntroT = ONLINE_INTRO;
  onlineGoT = ONLINE_GO;
  showCount('GO!', true);
  showHowLine(isTouchDevice() ? '👆' : '⌨️', controlLine(gameId));
}
/** Per frame online: intro timers + the YOU marker, and a buzz when you are hit / knocked out. */
export function tickOnline(dt: number, cam: THREE.Camera, you: Player | undefined) {
  if (you) {
    if ((you.dead && !onPrev.dead) || you.lives < onPrev.lives) haptic([70, 40, 110]);
    else if (you.freezeT > 0 && onPrev.freeze <= 0) haptic(35);
    onPrev.lives = you.lives; onPrev.dead = you.dead; onPrev.freeze = you.freezeT;
  }
  if (onlineGoT > 0) {
    onlineGoT -= dt;
    if (onlineGoT <= 0) hideCount();
  }
  if (onlineIntroT <= 0) return;
  onlineIntroT -= dt;
  if (onlineIntroT <= 0) {
    hideHowLine(true);
    hideYouMark();
  } else if (you) trackYou(cam, you);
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
      `border-radius:50%;background:${c};bottom:1%;transition:transform .15s linear;will-change:transform;` +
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
  // Called every frame. The dots used to animate `bottom`, which re-ran layout
  // on every frame of the match (4 ms of a throttled frame); they now slide
  // with a transform, which the compositor moves without layout, and the style
  // is only written when a dot moves half a pixel.
  if (climbH < 0 || climbViewH !== view.h) { climbViewH = view.h; climbH = climbMapEl.clientHeight; }
  for (let i = 0; i < progress.length; i++) {
    const d = climbDots[i];
    if (!d) continue;
    const y = Math.round(Math.max(0, Math.min(1, progress[i])) * 0.92 * climbH * 2) / 2;
    if (y !== climbPos[i]) { climbPos[i] = y; d.style.transform = `translateY(${-y}px)`; }
    if (dead?.[i] && !climbDead[i]) { climbDead[i] = true; d.style.opacity = '0.25'; }
  }
}
let climbPos: number[] = [];
let climbDead: boolean[] = [];
let climbH = -1, climbViewH = 0;

export function hideClimbMap() {
  climbMapEl?.remove();
  climbMapEl = null;
  climbDots = [];
  climbPos = [];
  climbDead = [];
  climbH = -1;
}

/** Colour-blind markers: one shape per player slot, on the score card and over the hero. */
export const CB_SHAPES = ['●', '▲', '■', '◆'];

export function makeHeads(players: Player[], initialScore: string | number) {
  headsEl.innerHTML = '';
  for (const p of players) {
    const d = document.createElement('div');
    d.className = 'head' + (p.you ? ' you' : '');
    d.style.borderColor = p.you ? '#FFD23F' : p.hero.col + '99';
    // Face icon ringed in the player's colour (not the full-body art squeezed small).
    d.innerHTML = `${faceIcon(p.hero)}<div class="sc${isLongScore(String(initialScore)) ? ' long' : ''}">${initialScore}</div><i class="cbTag">${CB_SHAPES[p.index % 4]}</i>`;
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

/** Five letters, or three wide symbols (❤❤❤): too wide for a score tile at full size. */
const isLongScore = (s: string) => s.length >= 5 || /[\u2600-\u27BF\uD800-\uDBFF].{2,}/.test(s);
export function setScore(p: Player, text: string | number) {
  const el = p.scoreEl;
  if (!el) return;
  const s = String(text);
  if (el.textContent === s) return;
  const before = parseFloat(el.textContent ?? ''), after = parseFloat(s);
  el.textContent = s;
  // Words ("Lap 2", "🥢 GUARD") are wider than numbers: print them smaller so the
  // four tiles never grow under the ✕ / 🔊 buttons on a phone.
  el.classList.toggle('long', isLongScore(s));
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

/** Whole seconds the clock shows now (-1 = unknown). Games call setClock every frame. */
let shownClock = -1;
export function setClock(secondsLeft: number) {
  const whole = Math.floor(Math.max(0, secondsLeft));
  if (whole === shownClock) return; // 59 of 60 frames: nothing to do, no string, no DOM
  shownClock = whole;
  const ss = whole % 60;
  clockEl.textContent = `${Math.floor(whole / 60)}:${ss < 10 ? '0' : ''}${ss}`;
}

export function setObjective(text: string) {
  const s = tr(text);
  if (objectiveEl.textContent !== s) objectiveEl.textContent = s;
}

/** `ms` = how long it stays up; 0 keeps it up until the next banner / hideBanner(). */
export function banner(text: string, col = '#FFD23F', ms = 900) {
  if (!text) return;
  bannerEl.textContent = tr(text);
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
  el.append(who, ' ', document.createTextNode(tr(text)));
  el.className = 'show';
  clearTimeout(tauntTimer);
  tauntTimer = window.setTimeout(() => el!.classList.remove('show'), 2300);
}

