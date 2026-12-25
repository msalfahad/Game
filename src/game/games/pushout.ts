import * as THREE from 'three';
import { artMesh, cactusGeo, sweeperGeo } from '../art/objects';
import type { GameModule, MatchContext } from '../context';
import { later } from '../context';
import type { Player } from '../player';
import { HITBOX_RADIUS } from '../player';
import { setupRoster, localMove, botMove, collidePlayers, tickRoster, localJump, rankBy } from '../freeroam';
import { fireUltimate, botMaybeUltimate, tickDecoys } from '../ultimates';
import { Powerups } from '../powerups';
import { matchTime } from '../../core/tuning';
import { SFX } from '../../core/audio';
import { setScore, markDead } from '../../ui/hud';

// PUSHOUT — shove rivals off a shrinking circular platform (Ring Rumble,
// Tree Top Tumble, Cactus Chaos, Gear Bash). Edge mods: a cactus ring that
// bounces and stings, or rotating gear arms that sweep players toward the rim.

// Clock (s). The ring reaches its smallest size when it runs out.
const PUSHOUT_TIME = 75;
// Bots turn back for the middle once they are this far out (share of the ring).
const BOT_RECENTRE = 0.78;
// Gear Bash: a spinning bar carries you at this many times its own speed at
// your distance from the hub (never slower than GEAR_MIN).
const GEAR_CARRY = 1.1;
const GEAR_MIN = 12;
// Loophole fixes (round 3).
// 1. Gear Bash: the bars skipped anyone within 1 unit of the hub, so standing on
//    the hub was safe from the only hazard. The hub is a solid post now: nobody
//    can stand inside GEAR_HUB of the centre, and the bars reach right up to it.
const GEAR_HUB = 2.6;
// 2. Bots only ever charged the rival nearest the RIM, so a player who walked to
//    the middle and stood there was never touched: 20 Ring Rumble matches, not
//    one life lost, 14 wins. A rival who has sat inside CAMP_ZONE of the ring
//    for more than CAMP_AFTER seconds now draws the bots (up to CAMP_PULL on the
//    target score, the same scale as the rim term), so holding the middle is a
//    fight (Ring Rumble: 14/20 wins -> 7/30).
const CAMP_ZONE = 0.3;
const CAMP_AFTER = 3;
const CAMP_PULL = 1.8;

export class PushoutGame implements GameModule {
  readonly stickMode = 'float' as const;
  title = 'Pushout';
  objective = 'Shove rivals off the shrinking ring · 3 lives';

  private ctx!: MatchContext;
  private timeLeft = 90;
  private duration = 90;
  private ringR = 30;
  private cacti: THREE.Mesh[] = [];
  private gears: THREE.Mesh[] = [];
  private gearAngle = 0;
  private gearSpin = 0.6; // rad/s
  private powerups!: Powerups;
  private finished = false;
  /** Seconds each hero has stayed in the middle of the ring without leaving. */
  private campT: number[] = [];
  /** Which hero each bot is charging right now (-1 = heading back to the middle). Read by the QA check. */
  private chasing: number[] = [];

  init(ctx: MatchContext) {
    this.ctx = ctx;
    this.title = ctx.game.name;
    this.finished = false;
    this.duration = this.timeLeft = matchTime(PUSHOUT_TIME);
    this.ringR = ctx.halfSize;
    this.cacti = [];
    this.gears = [];
    this.campT = ctx.players.map(() => 0);

    setupRoster(ctx, 3, 0.5);
    // Circle spawn positions.
    ctx.players.forEach((p, i) => {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      p.x = Math.cos(a) * ctx.halfSize * 0.5;
      p.z = Math.sin(a) * ctx.halfSize * 0.5;
    });

    const edge = ctx.game.mods?.edge;
    if (edge === 'cacti') {
      for (let i = 0; i < 8; i++) {
        const cactus = artMesh(cactusGeo(1.6, 6));
        cactus.castShadow = true;
        ctx.scene.add(cactus);
        this.cacti.push(cactus);
      }
    } else if (edge === 'gears') {
      for (let i = 0; i < 2; i++) {
        const bar = artMesh(sweeperGeo(ctx.halfSize * 0.92, 1.6, 2.2));
        bar.castShadow = true;
        ctx.scene.add(bar);
        this.gears.push(bar);
      }
      // The axle the bars turn on: a solid post (see GEAR_HUB).
      const hub = new THREE.Mesh(
        new THREE.CylinderGeometry(GEAR_HUB - 0.9, GEAR_HUB - 0.5, 3.2, 14),
        new THREE.MeshStandardMaterial({ color: 0x59626e, metalness: 0.6, roughness: 0.45, emissive: 0x1a2a33 }),
      );
      hub.position.y = 1.6;
      hub.castShadow = true;
      ctx.scene.add(hub);
    }

    this.powerups = new Powerups(ctx, ['speed', 'shield', 'giant'], () => this.leader());
  }

  private leader(): Player | null {
    const alive = this.ctx.players.filter((p) => !p.dead);
    return alive.sort((a, b) => b.lives - a.lives)[0] ?? null;
  }

  ability() {
    fireUltimate(this.ctx, this.ctx.players[0]);
  }
  jump() {
    localJump(this.ctx);
  }

  tick(dt: number, elapsed: number) {
    if (this.finished) return;
    const ctx = this.ctx;
    this.timeLeft -= dt;
    ctx.setClock(this.timeLeft);
    if (this.timeLeft <= 0) return this.doFinish();
    const prog = 1 - this.timeLeft / this.duration;
    ctx.hazards.setProgress(prog);
    ctx.hazards.tick(dt, ctx.players);
    this.powerups.tick(dt);
    tickDecoys(ctx, dt);

    // Ring shrinks to 45% over the match.
    this.ringR = ctx.halfSize * (1 - prog * 0.55);
    const s = this.ringR / ctx.halfSize;
    ctx.world.floorMesh.scale.setScalar(s);
    if (ctx.world.ringMesh) ctx.world.ringMesh.scale.set(s, s, 1);

    localMove(ctx, dt, { noClamp: true });
    for (const q of ctx.players) {
      const mid = !q.dead && Math.hypot(q.x, q.z) < this.ringR * CAMP_ZONE;
      this.campT[q.index] = mid ? this.campT[q.index] + dt : 0;
    }
    for (const p of ctx.players.slice(1)) {
      if (p.dead) continue;
      p.retarget -= dt;
      if (p.retarget <= 0) {
        p.retarget = ctx.diff.lapse + Math.random() * ctx.diff.lapse;
        const edgeDist = Math.hypot(p.x, p.z);
        if (edgeDist > this.ringR * BOT_RECENTRE) {
          p.tx = 0; p.tz = 0; // recover toward center
          this.chasing[p.index] = -1;
        } else {
          // Pick a fight worth having: usually the rival who is nearest the rim
          // and close by, and charge them from the INSIDE so the bump sends them
          // outward. (Bots used to run at a random rival from any side, which
          // shoved people back to the middle as often as off the ring — three
          // bots could circle for 90 s without anyone losing a life.) The weaker
          // the bot, the more often it still just picks someone at random.
          const foes = ctx.players.filter((q) => q !== p && !q.dead && q.invulnT <= 0);
          let t = foes[Math.floor(Math.random() * foes.length)];
          if (t && Math.random() < ctx.diff.cap) {
            let best = -Infinity;
            for (const q of foes) {
              const camp = Math.min(1, Math.max(0, this.campT[q.index] - CAMP_AFTER) / 3) * CAMP_PULL;
              const s = Math.hypot(q.x, q.z) / this.ringR * 1.6 - Math.hypot(q.x - p.x, q.z - p.z) / this.ringR + camp + Math.random() * 0.5;
              if (s > best) { best = s; t = q; }
            }
          }
          this.chasing[p.index] = t ? t.index : -1;
          const rq = t ? Math.hypot(t.x, t.z) || 1 : 1;
          const inside = t ? Math.min(3, rq * 0.5) * ctx.diff.cap : 0;
          p.tx = t ? t.x - (t.x / rq) * inside + (Math.random() - 0.5) * ctx.diff.err * 20 : 0;
          p.tz = t ? t.z - (t.z / rq) * inside + (Math.random() - 0.5) * ctx.diff.err * 20 : 0;
        }
      }
      botMove(ctx, p, p.tx, p.tz, dt, { noClamp: true });
      botMaybeUltimate(ctx, p, dt);
    }
    collidePlayers(ctx);
    if (this.gears.length) this.keepOffHub();
    this.tickEdgeMods(dt);
    this.checkFalls();
    tickRoster(ctx, dt, elapsed);
  }

  private tickEdgeMods(dt: number) {
    const ctx = this.ctx;
    // Cacti sit just inside the rim and sting on contact.
    this.cacti.forEach((c, i) => {
      const a = (i / this.cacti.length) * Math.PI * 2 + performance.now() / 9000;
      const r = this.ringR * 0.9;
      c.position.set(Math.cos(a) * r, 1, Math.sin(a) * r);
      for (const p of ctx.players) {
        if (p.dead || p.invulnT > 0) continue;
        const d = Math.hypot(p.x - c.position.x, p.z - c.position.z);
        if (d < HITBOX_RADIUS + 1.6) {
          const nx = (p.x - c.position.x) / (d || 1), nz = (p.z - c.position.z) / (d || 1);
          // Bounce inward-ish, sting freeze.
          p.vx = nx * 26 - (p.x / this.ringR) * 14;
          p.vz = nz * 26 - (p.z / this.ringR) * 14;
          p.freezeT = Math.max(p.freezeT, 0.25);
          SFX.hit();
          ctx.fx.burst(p.x, p.z, '#3E8A44', 8);
          if (p.you) ctx.fx.banner('OUCH!', '#3E8A44');
        }
      }
    });

    // Gear arms rotate around the center and sweep players outward.
    if (this.gears.length) {
      this.gearSpin = 0.6 + (1 - this.timeLeft / this.duration) * 0.5;
      this.gearAngle += dt * this.gearSpin;
      this.gears.forEach((bar, i) => {
        const a = this.gearAngle + i * Math.PI;
        const mid = this.ringR * 0.48;
        bar.position.set(Math.cos(a) * mid, 1, Math.sin(a) * mid);
        bar.rotation.y = -a;
        bar.scale.x = this.ringR / this.ctx.halfSize;
        for (const p of ctx.players) {
          if (p.dead) continue;
          // Distance from bar's long axis.
          const relX = p.x - 0, relZ = p.z - 0;
          const r = Math.hypot(relX, relZ);
          if (r > this.ringR) continue;
          // (The hub itself is solid now — see GEAR_HUB — so nobody is at r < 1.)
          let diff = Math.atan2(relZ, relX) - a;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          if (p.y > 2.2) continue; // jumpable
          if (Math.abs(diff) > Math.PI / 2) continue;
          const perp = Math.abs(Math.sin(diff)) * r;
          if (perp < 2.6) {
            // Push perpendicular to the bar, in its sweep direction.
            const sweepX = -Math.sin(a), sweepZ = Math.cos(a);
            // The bar sweeps you along at a bit more than its own speed. This
            // used to add 400 u/s² for every frame of contact and rely on the
            // speed limit to throw the surplus away.
            const want = Math.max(GEAR_MIN, this.gearSpin * r * GEAR_CARRY);
            const along = p.vx * sweepX + p.vz * sweepZ;
            if (along < want) {
              const add = Math.min(want - along, 400 * dt);
              p.vx += sweepX * add;
              p.vz += sweepZ * add;
            }
          }
        }
      });
    }
  }

  /** Gear Bash: the hub is a solid post — slide anyone inside it back out. */
  private keepOffHub() {
    for (const p of this.ctx.players) {
      if (p.dead) continue;
      const r = Math.hypot(p.x, p.z);
      if (r >= GEAR_HUB) continue;
      // Dead centre has no direction: use the way the hero is facing.
      const nx = r > 0.01 ? p.x / r : (p.face.x || 1), nz = r > 0.01 ? p.z / r : p.face.z;
      const L = Math.hypot(nx, nz) || 1;
      p.x = (nx / L) * GEAR_HUB;
      p.z = (nz / L) * GEAR_HUB;
      const inward = p.vx * (nx / L) + p.vz * (nz / L);
      if (inward < 0) { p.vx -= inward * (nx / L); p.vz -= inward * (nz / L); } // no pushing through it
    }
  }

  private checkFalls() {
    const ctx = this.ctx;
    for (const p of ctx.players) {
      if (p.dead || p.invulnT > 0) continue;
      if (Math.hypot(p.x, p.z) <= this.ringR) continue;
      p.lives--;
      setScore(p, Math.max(p.lives, 0));
      SFX.fall();
      ctx.fx.burst(p.x, p.z, p.hero.col, 20);
      ctx.fx.shake(2);
      ctx.fx.banner(p.you ? 'YOU FELL!' : p.hero.name + ' FELL!', p.hero.col);
      if (p.lives <= 0) {
        p.dead = true;
        markDead(p);
        SFX.out();
        ctx.fx.banner(p.you ? 'YOU ARE OUT!' : p.hero.name + ' IS OUT!', '#FF4D4D');
        const alive = ctx.players.filter((q) => !q.dead);
        if (p.you || alive.length <= 1) later(ctx, 900, () => this.doFinish());
      } else {
        p.x = (Math.random() - 0.5) * this.ringR * 0.4;
        p.z = (Math.random() - 0.5) * this.ringR * 0.4;
        p.vx = 0; p.vz = 0;
        p.invulnT = 1;
      }
    }
  }

  private doFinish() {
    if (this.finished) return;
    this.finished = true;
    this.ctx.players.forEach((p) => ((p as any)._res = p.dead ? 'OUT' : Math.max(p.lives, 0) + ' lives'));
    this.ctx.finish(rankBy(this.ctx, (p) => (p.dead ? -1 : p.lives)), 'Last basher standing wins.');
  }
}
