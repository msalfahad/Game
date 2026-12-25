import * as THREE from 'three';
import { PICKUP_COLOR, animatePickup, makePickup, pickupBadge } from './art/pickups';
import type { MatchContext } from './context';
import type { Player } from './player';
import { HITBOX_RADIUS } from './player';
import { SFX } from '../core/audio';
import { prefs } from '../core/prefs';
import { TUNING } from '../core/tuning';

// Power-up economy (SPEC section 7, subset): timed pickups spawning roughly
// every 20s with ANTI-SNOWBALL placement — items never spawn nearest the
// leader; we pick the candidate spot farthest from whoever is winning.
//
// Every kind has its own shape, icon badge and ring colour (art/pickups.ts),
// and the hero who takes one wears the same badge while the effect lasts.

export type PowerupKind = 'speed' | 'shield' | 'giant' | 'magnet' | 'heal';

interface Item {
  m: THREE.Group;
  x: number;
  z: number;
  kind: PowerupKind;
}

/** The badge a hero wears while an effect is on (or for a moment after an instant one). */
interface Worn {
  p: Player;
  kind: PowerupKind;
  s: THREE.Sprite;
  age: number;
  /** Seconds left of an instant effect's pop-up; timed effects read the hero's own timer. */
  left: number;
}

const LABEL: Record<PowerupKind, string> = {
  speed: 'SPEED BOOST', shield: 'SHIELD', giant: 'GIANT FORM', magnet: 'MAGNET', heal: 'HEALING ORB',
};
const DURATION = 6;
const WORN_SIZE = 3.4;
/** Where the worn badges sit: beside the head, alternating right / left, so the name tag above stays clear. */
const WORN_SLOTS: [number, number][] = [[-0.6, 0.5], [1.6, 0.5], [-1.65, 0.5], [2.65, 0.5]];

export class Powerups {
  private ctx: MatchContext;
  private kinds: PowerupKind[];
  private leaderOf: () => Player | null;
  private items: Item[] = [];
  private worn: Worn[] = [];
  private t: number;

  /** magnet pull is exposed for collect-mechanics; seconds remaining per player index. */
  magnetT: number[] = [0, 0, 0, 0];

  constructor(ctx: MatchContext, kinds: PowerupKind[], leaderOf: () => Player | null) {
    this.ctx = ctx;
    this.kinds = kinds;
    this.leaderOf = leaderOf;
    this.t = this.interval() * 0.6; // first spawn arrives a bit early
  }

  private interval(): number {
    const s = TUNING.powerupScale;
    return s <= 0 ? Infinity : 20 / s;
  }

  tick(dt: number) {
    this.t -= dt;
    if (this.t <= 0) {
      this.t = this.interval() * (0.8 + Math.random() * 0.4);
      this.spawn();
    }
    for (let i = 0; i < this.magnetT.length; i++) this.magnetT[i] = Math.max(0, this.magnetT[i] - dt);

    this.items = this.items.filter((it) => {
      animatePickup(it.m, dt);
      for (const p of this.ctx.players) {
        if (p.dead) continue;
        if (Math.hypot(p.x - it.x, p.z - it.z) < HITBOX_RADIUS + 1.8) {
          this.apply(p, it.kind);
          // Geometry, textures and materials are shared by every pick-up of the kind: nothing to free.
          this.ctx.scene.remove(it.m);
          return false;
        }
      }
      return true;
    });
    this.tickWorn(dt);
  }

  private apply(p: Player, kind: PowerupKind) {
    switch (kind) {
      case 'speed': p.speedT = Math.max(p.speedT, DURATION); break;
      case 'shield': p.shieldT = Math.max(p.shieldT, DURATION); break;
      case 'giant': p.giantT = Math.max(p.giantT, DURATION); break;
      case 'magnet': this.magnetT[p.index] = DURATION; break;
      case 'heal': p.hp = Math.min(100, p.hp + 20); break;
    }
    SFX.power();
    const col = '#' + PICKUP_COLOR[kind].toString(16).padStart(6, '0');
    this.ctx.fx.burst(p.x, p.z, col, 12);
    this.ctx.fx.banner(p.you ? LABEL[kind] + '!' : '', col);
    if (p.you && kind === 'heal') this.ctx.setScore(p, Math.round(p.hp));
    this.wear(p, kind);
  }

  // --- the badge over the hero ------------------------------------------------------
  /** Seconds the effect has left on this hero (0 = over). */
  private left(w: Worn): number {
    switch (w.kind) {
      case 'speed': return w.p.speedT;
      case 'shield': return w.p.shieldT; // a game may break the shield early: the badge goes with it
      case 'giant': return w.p.giantT;
      case 'magnet': return this.magnetT[w.p.index];
      default: return w.left;
    }
  }

  private wear(p: Player, kind: PowerupKind) {
    let w = this.worn.find((x) => x.p === p && x.kind === kind);
    if (!w) {
      const s = pickupBadge(kind, WORN_SIZE);
      s.renderOrder = 21;
      p.group.add(s);
      w = { p, kind, s, age: 0, left: 0 };
      this.worn.push(w);
    }
    w.age = 0;
    w.left = 1.6;
  }

  private tickWorn(dt: number) {
    if (!this.worn.length) return;
    const slotOf = new Map<Player, number>();
    this.worn = this.worn.filter((w) => {
      w.age += dt;
      w.left = Math.max(0, w.left - dt);
      const left = this.left(w);
      if (left <= 0 || w.p.dead) {
        w.p.group.remove(w.s);
        return false;
      }
      const slot = slotOf.get(w.p) ?? 0;
      slotOf.set(w.p, slot + 1);
      const [cx, cy] = WORN_SLOTS[slot % WORN_SLOTS.length];
      w.s.center.set(cx, cy);
      // With the colour-blind shapes on, the player's shape floats over the head: stay level with the head either way.
      w.s.position.y = HITBOX_RADIUS * 2.15 + (prefs.cb ? 0.2 : 0.6);
      // Pop in, then blink through the last second and a half so the end never comes as a surprise.
      const pop = Math.min(1, w.age / 0.25);
      const blink = left < 1.5 && Math.sin(left * 16) < -0.2 ? 0.55 : 1;
      // The hero group grows in giant form; keep the badge the same size on screen.
      w.s.scale.setScalar((WORN_SIZE * pop * (1 + 0.25 * Math.sin(pop * Math.PI)) * blink) / w.p.group.scale.x);
      return true;
    });
  }

  private spawn() {
    const kind = this.kinds[Math.floor(Math.random() * this.kinds.length)];
    // Anti-snowball: sample 8 candidate spots, take the farthest from the leader.
    const leader = this.leaderOf();
    let bx = 0, bz = 0, best = -1;
    for (let i = 0; i < 8; i++) {
      const x = (Math.random() - 0.5) * this.ctx.halfSize * 1.6;
      const z = (Math.random() - 0.5) * this.ctx.halfSize * 1.6;
      const d = leader ? Math.hypot(x - leader.x, z - leader.z) : Math.random();
      if (d > best) { best = d; bx = x; bz = z; }
    }
    this.drop(kind, bx, bz);
  }

  /** Put a pick-up of `kind` on the floor at (x, z). */
  drop(kind: PowerupKind, x: number, z: number) {
    // No cast shadow: a small floating object throws a hard, blocky shadow blob
    // onto the ground. It glows and has its ring, so it reads fine without one.
    const m = makePickup(kind);
    m.position.set(x, 0, z);
    this.ctx.scene.add(m);
    this.items.push({ m, x, z, kind });
  }
}
