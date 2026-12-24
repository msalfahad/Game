import { store } from '../core/storage';
import { prefs } from '../core/prefs';
import { t } from '../data/i18n';
import type { Input, StickMode } from '../core/input';
import type { AbilitySpec } from '../data/howto';

// First-run coach. The very first match on a device opens with three steps on
// the REAL controls, while the 3-2-1 waits:
//   1. drag here to move      (ends as soon as the player actually drags)
//   2. tap here to <action>   (ends when they tap the highlighted button)
//   3. watch this bar         (scores, time and the rule line)
// NEXT / SKIP are always there, each step also moves on by itself after a few
// seconds, and it is never shown again (SETTINGS > SHOW THE TIPS AGAIN resets it).

const KEY = 'coachDone';
const STEP_MAX = 7; // seconds before a step moves on by itself

export function coachWanted(): boolean {
  return store.get(KEY) !== '1' && !document.documentElement.classList.contains('tv');
}
export function resetCoach() {
  store.remove(KEY);
}

interface Step {
  title: string;
  text: string;
  /** Screen rectangle to spotlight. */
  rect: () => DOMRect | null;
  round?: boolean;
  thumb?: 'circle' | 'slide';
  /** Step finishes early when this returns true. */
  done?: () => boolean;
  /** Where the text box goes. */
  box: 'top' | 'bottom';
}

const visible = (el: Element | null): el is HTMLElement => !!el && (el as HTMLElement).getClientRects().length > 0;
const unionRect = (els: (Element | null)[]): DOMRect | null => {
  let r: DOMRect | null = null;
  for (const el of els) {
    if (!visible(el)) continue;
    const b = el.getBoundingClientRect();
    if (!r) r = new DOMRect(b.x, b.y, b.width, b.height);
    else {
      const x = Math.min(r.x, b.x), y = Math.min(r.y, b.y);
      r = new DOMRect(x, y, Math.max(r.right, b.right) - x, Math.max(r.bottom, b.bottom) - y);
    }
  }
  return r;
};

export class Coach {
  private root: HTMLElement;
  private ring: HTMLElement;
  private thumb: HTMLElement;
  private steps: Step[] = [];
  private i = 0;
  private stepT = 0;
  private moveT = 0;
  private tapped = false;
  private closed = false;
  private actionEl: HTMLElement | null = null;

  constructor(private input: Input, stick: StickMode, ability: AbilitySpec, private onDone: () => void) {
    this.root = document.createElement('div');
    this.root.id = 'coach';
    this.root.setAttribute('data-noi18n', '');
    this.root.innerHTML =
      '<div id="coachRing"></div><div id="coachThumb"></div>' +
      '<div id="coachBox" data-nostick><div id="coachStep"></div><div id="coachTitle"></div><div id="coachText"></div>' +
      '<div id="coachBtns"><button id="coachSkip"></button><button id="coachNext"></button></div></div>';
    document.body.appendChild(this.root);
    document.body.classList.add('coaching');
    this.ring = this.root.querySelector('#coachRing')!;
    this.thumb = this.root.querySelector('#coachThumb')!;
    this.root.querySelector('#coachSkip')!.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.finish(); });
    this.root.querySelector('#coachNext')!.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.next(); });
    addEventListener('pointerdown', this.onTap, true);
    addEventListener('resize', this.place);

    // 1 — move. The stick appears under the thumb, so show WHERE a thumb goes.
    if (stick !== 'none') {
      const side = () => {
        const w = Math.min(innerWidth * 0.5, 230), h = Math.min(innerHeight * 0.28, 220);
        const x = prefs.lefty ? innerWidth - w - 12 : 12;
        return new DOMRect(x, innerHeight - h - 16, w, h);
      };
      this.steps.push(stick === 'hidden'
        ? { title: 'SLIDE HERE TO MOVE', text: 'Put your thumb here and slide it left and right. Try it now!', rect: () => new DOMRect(16, innerHeight - 190, innerWidth - 32, 150), thumb: 'slide', done: () => this.moveT > 0.35, box: 'top' }
        : { title: 'DRAG HERE TO MOVE', text: 'Put your thumb down and drag. A stick appears under it. Try it now!', rect: side, thumb: 'circle', done: () => this.moveT > 0.35, box: 'top' });
    }
    // 2 — the action: the round button, or this game's own main button.
    const own = Array.from(document.querySelectorAll<HTMLElement>('body > div[id$="UI"] button')).filter(visible)
      .sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0] ?? null;
    const shared = document.getElementById('abilityHint');
    const target = ability !== 'own' && ability !== 'none' && visible(shared) ? shared : own;
    if (target) {
      this.actionEl = target;
      const word = (target === shared && typeof ability === 'object' ? t(ability.label) : (target.textContent ?? '').replace(/[^\p{L}\s!]/gu, '').trim()) || t('PLAY');
      const isShared = target === shared;
      this.steps.push({
        title: t('TAP HERE: {x}').replace('{x}', word),
        text: isShared ? t('This round button is your action. The ring around it fills up — when it glows, it is ready again.') : t('This is your main button in this game. Tap it now to try!'),
        rect: () => target.getBoundingClientRect(),
        round: getComputedStyle(target).borderRadius.includes('%'),
        done: () => this.tapped,
        box: 'top',
      });
    }
    // 3 — the bar at the top.
    this.steps.push({
      title: 'WATCH THIS BAR',
      text: 'Everyone\'s score is at the top — yours has the gold frame. Under it: the time left and what to do.',
      rect: () => unionRect([document.getElementById('hudHeads'), document.getElementById('clock'), document.getElementById('objective')]),
      box: 'bottom',
    });
    this.show();
  }

  private onTap = (e: Event) => {
    const el = e.target as HTMLElement | null;
    if (this.actionEl && el && (el === this.actionEl || this.actionEl.contains(el))) this.tapped = true;
  };

  private place = () => {
    if (this.closed) return;
    const s = this.steps[this.i];
    const r = s.rect() ?? new DOMRect(innerWidth / 2 - 60, innerHeight / 2 - 60, 120, 120);
    const pad = s.round ? 8 : 6;
    const st = this.ring.style;
    st.left = r.x - pad + 'px'; st.top = r.y - pad + 'px'; st.width = r.width + pad * 2 + 'px'; st.height = r.height + pad * 2 + 'px';
    this.ring.classList.toggle('round', !!s.round);
    this.thumb.style.display = s.thumb ? 'block' : 'none';
    this.thumb.className = s.thumb === 'slide' ? 'slide' : '';
    this.thumb.style.left = r.x + r.width / 2 - 29 + 'px';
    this.thumb.style.top = r.y + r.height / 2 - 29 + 'px';
    const box = this.root.querySelector('#coachBox') as HTMLElement;
    // The box takes the half of the screen the spotlight is not in.
    if (s.box === 'top') { box.style.top = Math.max(150, Math.min(r.y - box.offsetHeight - 26, innerHeight * 0.34)) + 'px'; box.style.bottom = ''; }
    else { box.style.top = Math.min(innerHeight - box.offsetHeight - 20, r.bottom + 26) + 'px'; box.style.bottom = ''; }
  };

  private show() {
    const s = this.steps[this.i];
    const q = (id: string) => this.root.querySelector('#' + id) as HTMLElement;
    q('coachStep').textContent = `${this.i + 1} / ${this.steps.length}`;
    q('coachTitle').textContent = t(s.title);
    q('coachText').textContent = t(s.text);
    q('coachSkip').textContent = t('SKIP');
    q('coachNext').textContent = this.i === this.steps.length - 1 ? t('GOT IT!') : t('NEXT ▶');
    this.stepT = 0;
    this.moveT = 0;
    this.tapped = false;
    this.place();
  }

  private next() {
    if (this.closed) return;
    if (this.i >= this.steps.length - 1) { this.finish(); return; }
    this.i++;
    this.show();
  }

  /** Called every frame by the match while the countdown is held. */
  tick(dt: number) {
    if (this.closed) return;
    const s = this.steps[this.i];
    this.stepT += dt;
    if (Math.hypot(this.input.ax, this.input.ay) > 0.3 || Math.abs(this.input.hockeyDX) > 2) this.moveT += dt;
    if (this.stepT > STEP_MAX || (this.stepT > 0.5 && s.done?.())) this.next();
    else if (this.stepT < 0.6) this.place(); // buttons may still be settling in
  }

  private finish() {
    if (this.closed) return;
    store.set(KEY, '1');
    this.close();
    this.onDone();
  }

  /** Remove without marking it seen (match quit before the coach was finished). */
  close() {
    this.closed = true;
    document.body.classList.remove('coaching');
    removeEventListener('pointerdown', this.onTap, true);
    removeEventListener('resize', this.place);
    this.root.remove();
  }
}
