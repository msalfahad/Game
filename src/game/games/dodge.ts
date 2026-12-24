import * as THREE from 'three';
import { artMesh, crusherGeo, logGeo } from '../art/objects';
import type { GameModule, MatchContext } from '../context';
import type { Player } from '../player';
import { HITBOX_RADIUS } from '../player';
import { setupRoster, localMove, botMove, botStick, collidePlayers, tickRoster, localJump, rankBy } from '../freeroam';
import { tryJump } from '../physics';
import { fireUltimate, botMaybeUltimate, tickDecoys } from '../ultimates';
import { Powerups } from '../powerups';
import { matchTime } from '../../core/tuning';
import { SFX } from '../../core/audio';
import { setScore, markDead } from '../../ui/hud';

// DODGE — survive the arena itself (Rolling Logs, Laser Dodge, Wind Gauntlet,
// Conveyor Chaos). Four flavors of core threat; 3 lives; survive the clock or
// be the last basher standing. Jump over logs/lasers; fight the wind/belts.

type Hz = 'logs' | 'lasers' | 'wind' | 'conveyor';

// Wind Gauntlet: push of the gale in units/s² at the start, and how much it
// gains by the end. A hero accelerates at about 36, so the opening wind is a
// nuisance and the closing gusts (x1.0 at their peak, x0.4 in a lull) are
// stronger than anyone can walk against: you have to be upwind when they hit.
// The old 10 -> 24 never beat a walking player, so every match ended with four
// players on 3 lives. KEEP IN SYNC with server freesim.ts.
const WIND_START = 20;
const WIND_RAMP = 55;
// Rolling Logs: a log that catches you rolls you along with it for LOG_CARRY
// seconds at LOG_DRAG of its own speed, then passes over; you stay winded for
// LOG_STUN after each frame of contact. KEEP IN SYNC with server freesim.ts.
const LOG_CARRY = 0.8;
const LOG_DRAG = 0.85;
const LOG_STUN = 0.2;
// Chance a bot commits to hopping a log: this + cap x 0.5 (72 / 80 / 88 / 95 %).
const LOG_HOP_BASE = 0.47;

interface Log { m: THREE.Mesh; x: number; z: number; vx: number; vz: number; }

/** Length of a beam from the hub to the arena wall it points at (square floor). */
export function beamReach(half: number, angle: number): number {
  return (half - 0.5) / Math.max(Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle)));
}

export class DodgeGame implements GameModule {
  readonly stickMode = 'float' as const;
  title = 'Dodge';
  objective = 'Survive the arena · 3 lives';

  private ctx!: MatchContext;
  private hz: Hz = 'logs';
  private logs: Log[] = [];
  private logT = 1.5;
  private beams: THREE.Mesh[] = [];
  private beamPivots: THREE.Group[] = [];
  private beamAngles = [0, Math.PI];
  private windAngle = 0;
  private beltDir = 1;
  private beltT = 8;
  private timeLeft = 75;
  private duration = 75;
  private powerups!: Powerups;
  private finished = false;
  private jumpBtn?: HTMLButtonElement;

  init(ctx: MatchContext) {
    this.ctx = ctx;
    this.title = ctx.game.name;
    this.finished = false;
    this.hz = (ctx.game.mods?.hz as Hz) ?? 'logs';
    this.duration = this.timeLeft = matchTime(75);
    this.logs = [];
    this.logT = 1.5;
    this.beams = [];
    this.beamPivots = [];
    this.beamAngles = [Math.random() * 6, Math.random() * 6 + Math.PI];
    this.beltDir = 1;
    this.beltT = 8;

    setupRoster(ctx, 3, 0.45);

    if (this.hz === 'lasers') {
      for (let i = 0; i < 2; i++) {
        const beam = new THREE.Mesh(
          new THREE.BoxGeometry(ctx.halfSize * 0.95, 0.45, 0.45),
          new THREE.MeshBasicMaterial({ color: 0xff3040 }),
        );
        beam.position.x = ctx.halfSize * 0.5;
        const pivot = new THREE.Group();
        pivot.position.y = 1.3;
        pivot.add(beam);
        ctx.scene.add(pivot);
        this.beams.push(beam);
        this.beamPivots.push(pivot);
      }
    }
    if (this.hz === 'conveyor') {
      // Crusher walls on ±x.
      for (const sx of [-1, 1]) {
        const wall = artMesh(crusherGeo(2.5, 6, ctx.halfSize * 2));
        wall.position.set(sx * (ctx.halfSize - 1.2), 3, 0);
        ctx.scene.add(wall);
      }
    }

    if (this.hz === 'logs') this.buildGroveFloor();

    this.powerups = new Powerups(ctx, ['speed', 'shield'], () => this.leader());

    // Touch JUMP button — the ability corner-tap owns the bottom-right 150px,
    // so hop over logs/lasers with a dedicated button stacked ABOVE it (kept
    // clear of that zone) and marked data-nostick so it never spawns a stick.
    document.getElementById('dodgeUI')?.remove();
    this.jumpBtn = undefined;
    if (this.hz === 'logs' || this.hz === 'lasers') {
      const ui = document.createElement('div');
      ui.id = 'dodgeUI';
      ui.style.cssText = 'position:fixed;inset:0;z-index:8;pointer-events:none;font-family:Bungee,system-ui,sans-serif;';
      ui.innerHTML = `
        <button id="djJump" data-nostick style="position:fixed;right:20px;bottom:150px;pointer-events:auto;
          width:88px;height:88px;border-radius:50%;border:none;font-size:15px;font-weight:900;letter-spacing:1px;
          color:#12142e;background:#7CF07C;cursor:pointer;box-shadow:0 5px 0 rgba(0,0,0,.35);
          touch-action:none;user-select:none;">⤴<br>JUMP</button>`;
      document.body.appendChild(ui);
      this.jumpBtn = ui.querySelector('#djJump')!;
      const hop = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        localJump(this.ctx);
        this.jumpBtn!.style.filter = 'brightness(1.25)';
        setTimeout(() => this.jumpBtn && (this.jumpBtn.style.filter = ''), 120);
      };
      this.jumpBtn.addEventListener('pointerdown', hop);
    }
  }

  private leader(): Player | null {
    const alive = this.ctx.players.filter((p) => !p.dead);
    return alive.sort((a, b) => b.lives - a.lives)[0] ?? null;
  }

  private openEdges(): boolean {
    return this.hz === 'logs' || this.hz === 'wind';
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
    if (this.timeLeft <= 0) return this.doFinish('Survived the clock!');
    const prog = 1 - this.timeLeft / this.duration;
    ctx.hazards.setProgress(prog);
    ctx.hazards.tick(dt, ctx.players);
    this.powerups.tick(dt);
    tickDecoys(ctx, dt);

    const open = this.openEdges();
    localMove(ctx, dt, { noClamp: open });
    for (const p of ctx.players.slice(1)) {
      if (p.dead) continue;
      p.retarget -= dt;
      if (p.retarget <= 0) {
        p.retarget = ctx.diff.lapse * 1.5 + Math.random() * ctx.diff.lapse;
        if (this.hz === 'lasers') {
          // A beam crawls near the hub (a hop cannot outlast it there) and
          // whips past further out, so bots hold a ring in the outer half and
          // shuffle along it instead of bunching in the middle.
          const a = Math.atan2(p.z, p.x) + (Math.random() - 0.5) * 1.2;
          const r = ctx.halfSize * (0.55 + Math.random() * 0.25);
          p.tx = Math.cos(a) * r;
          p.tz = Math.sin(a) * r;
        } else {
          // Dodge bots drift toward center with a random offset; better bots
          // stay more central where they can react.
          const spread = (1.1 - ctx.diff.cap) * ctx.halfSize;
          p.tx = (Math.random() - 0.5) * spread;
          p.tz = (Math.random() - 0.5) * spread;
          if (this.hz === 'wind') {
            // Stand UPWIND of the middle, so a gust has the whole floor to
            // push you across before the edge. Better bots lean further.
            const lean = ctx.halfSize * 0.45 * ctx.diff.cap;
            p.tx -= Math.cos(this.windAngle) * lean;
            p.tz -= Math.sin(this.windAngle) * lean;
          }
        }
      }
      // Against the gale it is leg strength that counts, so wind bots push as
      // hard as a player can (95 / 100 / 100 % by difficulty) instead of at
      // the generic bot stick (75 / 85 / 94 %), which the wind simply beat.
      const windLegs = this.hz === 'wind' ? Math.min(1, 0.82 + ctx.diff.cap * 0.27) / botStick(ctx) : 1;
      botMove(ctx, p, p.tx, p.tz, dt, { noClamp: open, speedMul: windLegs });
      botMaybeUltimate(ctx, p, dt);
    }
    collidePlayers(ctx);

    this.tickThreat(dt, prog, elapsed);
    this.checkDeaths();

    // Survival time doubles as the tiebreaker score.
    for (const p of ctx.players) if (!p.dead) p.score += dt;

    tickRoster(ctx, dt, elapsed);
  }

  /** A themed FOREST-GROVE floor unique to Rolling Logs: mossy grass with
   *  fallen tree-ring log cross-sections scattered through it (drawn to a
   *  canvas), laid over the default arena floor, ringed by a mossy log border. */
  private buildGroveFloor() {
    const ctx = this.ctx;
    const H = ctx.halfSize;
    const c = document.createElement('canvas'); c.width = c.height = 512;
    const g = c.getContext('2d')!;
    // Grass base with a soft radial lift toward the middle.
    const grad = g.createRadialGradient(256, 256, 40, 256, 256, 300);
    grad.addColorStop(0, '#4a8a3c'); grad.addColorStop(1, '#2f5f2c');
    g.fillStyle = grad; g.fillRect(0, 0, 512, 512);
    // Moss patches.
    for (let i = 0; i < 16; i++) {
      const x = Math.random() * 512, y = Math.random() * 512, r = 18 + Math.random() * 34;
      g.fillStyle = i % 2 ? 'rgba(40,95,45,0.5)' : 'rgba(96,150,60,0.4)';
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    // Grass speckle.
    for (let i = 0; i < 2600; i++) {
      const x = Math.random() * 512, y = Math.random() * 512, r = 1 + Math.random() * 2.4;
      g.fillStyle = Math.random() < 0.5 ? 'rgba(28,72,28,0.5)' : 'rgba(130,180,80,0.4)';
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    // Fallen-log cross-sections (concentric tree rings) embedded in the ground.
    for (let i = 0; i < 8; i++) {
      const x = 50 + Math.random() * 412, y = 50 + Math.random() * 412, R = 15 + Math.random() * 16;
      g.fillStyle = '#8a6238'; g.beginPath(); g.arc(x, y, R, 0, Math.PI * 2); g.fill();
      for (let k = R; k > 2; k -= 2.6) {
        g.strokeStyle = (Math.round(k) % 2) ? '#6f4a28' : '#a37b46'; g.lineWidth = 1.6;
        g.beginPath(); g.arc(x, y, k, 0, Math.PI * 2); g.stroke();
      }
      g.fillStyle = '#5f3f22'; g.beginPath(); g.arc(x, y, 2.4, 0, Math.PI * 2); g.fill();
    }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(2, 2);
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(H * 2 + 6, H * 2 + 6),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 1 }),
    );
    floor.rotation.x = -Math.PI / 2; floor.position.y = 0.03; floor.receiveShadow = true;
    ctx.scene.add(floor);
  }

  /** Roll one log across the grove. Speed ramps with progress: a normal roll
   *  early (≈16), a fast sweep late (≈38). */
  private spawnLog(prog: number) {
    const ctx = this.ctx;
    const axis = Math.random() < 0.5;
    const off = ctx.halfSize + 5;
    const t = (Math.random() - 0.5) * ctx.halfSize * 1.5;
    const sp = 16 + prog * 22;
    const m = artMesh(logGeo(1.6, ctx.halfSize * 1.1));
    m.rotation.z = axis ? 0 : Math.PI / 2;
    m.rotation.x = axis ? Math.PI / 2 : 0;
    m.castShadow = true;
    ctx.scene.add(m);
    const dir = Math.random() < 0.5 ? 1 : -1;
    this.logs.push(
      axis
        ? { m, x: -off * dir, z: t, vx: sp * dir, vz: 0 }
        : { m, x: t, z: -off * dir, vx: 0, vz: sp * dir },
    );
  }

  private tickThreat(dt: number, prog: number, _elapsed: number) {
    const ctx = this.ctx;
    if (this.hz === 'logs') {
      this.logT -= dt;
      if (this.logT <= 0) {
        // Starts calm & slow, then ramps HARD: logs come much more often and a
        // second log joins later in the round, so the grove fills up and the
        // pace turns frantic near the end.
        this.logT = Math.max(0.42, 2.6 - prog * 2.15);
        this.spawnLog(prog);
        if (prog > 0.45 && Math.random() < prog * 0.7) this.spawnLog(prog);
      }
      this.logs = this.logs.filter((l) => {
        l.x += l.vx * dt;
        l.z += l.vz * dt;
        l.m.position.set(l.x, 1.6, l.z);
        l.m.rotateOnWorldAxis(new THREE.Vector3(l.vz !== 0 ? 1 : 0, 0, l.vx !== 0 ? -1 : 0), dt * 4);
        for (const p of ctx.players) {
          if (p.dead || p.invulnT > 0 || p.y > 2.6) continue;
          const along = l.vx !== 0 ? Math.abs(p.z - l.z) : Math.abs(p.x - l.x);
          const across = l.vx !== 0 ? Math.abs(p.x - l.x) : Math.abs(p.z - l.z);
          // Bots hop imminent logs — commit a per-log dodge roll (skill scales
          // with difficulty) once, then leap just before the log arrives. A slow
          // log takes longer to pass than one hop lasts, so a bot that is still
          // over it on the way down hops again in the air (as a player must).
          if (!p.you && p.freezeT <= 0 && along < ctx.halfSize * 0.55) {
            const toward = l.vx !== 0 ? (p.x - l.x) * l.vx : (p.z - l.z) * l.vz;
            const reach = HITBOX_RADIUS + 1.6;
            const dec = ((l as any)._dec ??= {}) as Record<number, boolean>;
            if (toward > 0 && across < reach + 8 && dec[p.index] === undefined) {
              dec[p.index] = Math.random() < LOG_HOP_BASE + ctx.diff.cap * 0.5;
            }
            if (dec[p.index]) {
              const eta = (across - reach) / (Math.hypot(l.vx, l.vz) || 1);
              if (p.grounded) { if (toward > 0 && eta < 0.14) tryJump(p); }
              else if (across < reach + 0.5 && p.vy < 0 && p.y < 5) tryJump(p);
            }
          }
          if (across < HITBOX_RADIUS + 1.6 && along < ctx.halfSize * 0.55) {
            // A log rolls you along for LOG_CARRY seconds, then goes over you.
            // The shove used to be re-applied on every frame of contact for as
            // long as the log touched you (only the speed limit kept it sane),
            // so the slow opening logs rode a player all the way off the edge
            // while the fast late ones barely moved anyone.
            const carry = ((l as any)._carry ??= []) as number[];
            const left = carry[p.index] ?? LOG_CARRY;
            if (left <= 0) continue;
            carry[p.index] = left - dt;
            p.vx = l.vx * LOG_DRAG;
            p.vz = l.vz * LOG_DRAG;
            p.freezeT = Math.max(p.freezeT, LOG_STUN);
            if (left < LOG_CARRY) continue; // sound + sparks on first contact only
            SFX.bump();
            ctx.fx.burst(p.x, p.z, '#C98A3F', 8);
          }
        }
        if (Math.abs(l.x) > ctx.halfSize + 8 || Math.abs(l.z) > ctx.halfSize + 8) {
          ctx.scene.remove(l.m);
          return false;
        }
        return true;
      });
    } else if (this.hz === 'lasers') {
      this.beamPivots.forEach((pivot, i) => {
        const w = (0.7 + prog * 0.8) * (i === 0 ? 1 : -0.8); // beam turn rate (rad/s)
        this.beamAngles[i] += dt * w;
        pivot.rotation.y = this.beamAngles[i];
        // Loophole fix: the beam was a fixed 0.95 x half long, and anyone further
        // than `half` from the hub was skipped — but the floor is SQUARE, so all
        // four corners were out of reach for the whole match (walk into a corner,
        // never get zapped: 6 wins out of 6). The beam now always ends at the
        // wall it points at, so it sweeps every spot a hero can stand on.
        const reach = beamReach(ctx.halfSize, this.beamAngles[i]);
        this.beams[i].scale.x = reach / (ctx.halfSize * 0.95);
        this.beams[i].position.x = reach / 2;
        for (const p of ctx.players) {
          if (p.dead) continue;
          const r = Math.hypot(p.x, p.z);
          // Standing ON the hub (r < 1) was skipped as well, a second safe spot:
          // both beams start there, so it counts as inside the beam.
          let diff = r < 1 ? 0 : Math.atan2(p.z, p.x) - -this.beamAngles[i];
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          // Bots hop the beam like they hop logs: one committed call per pass
          // (skill scales with difficulty), then a jump timed so the beam goes
          // by underneath. They used to never jump here and were all out in
          // 9-16 s, which let an idle player win.
          if (!p.you && p.freezeT <= 0) {
            const halfWidth = Math.asin(Math.min(1, 1.8 / r));
            const eta = (-diff * Math.sign(w) - halfWidth) / Math.abs(w); // s until the beam's edge arrives
            const dec = ((p as any)._lzDec ??= []) as (boolean | undefined)[];
            if (eta > 0.8 || eta < -0.3) dec[i] = undefined;
            else {
              if (dec[i] === undefined) dec[i] = Math.random() < 0.55 + ctx.diff.cap * 0.4;
              // Clear of the beam 0.15-0.6 s after take-off; if the second beam
              // arrives while still coming down from the first hop, double-jump it.
              if (dec[i] && eta < 0.22 && (p.grounded || (p.vy < 0 && p.y < 3))) tryJump(p);
            }
          }
          if (p.invulnT > 0 || p.y > 2.4) continue;
          if (Math.abs(diff) > Math.PI / 2) continue;
          const perp = Math.abs(Math.sin(diff)) * r;
          const now = performance.now() / 1000;
          if (perp < 1.5 && now - ((p as any)._lz ?? 0) > 0.8) {
            (p as any)._lz = now;
            this.hurt(p, 'ZAPPED!');
          }
        }
      });
    } else if (this.hz === 'wind') {
      // Gale rotates slowly; strength ramps. Fight it or be blown off.
      this.windAngle += dt * 0.25;
      const strength = WIND_START + prog * WIND_RAMP;
      const gust = 0.7 + 0.3 * Math.sin(this.windAngle * 3.1);
      for (const p of ctx.players) {
        if (p.dead) continue;
        p.vx += Math.cos(this.windAngle) * strength * gust * dt;
        p.vz += Math.sin(this.windAngle) * strength * gust * dt;
      }
    } else if (this.hz === 'conveyor') {
      this.beltT -= dt;
      if (this.beltT <= 0) {
        this.beltT = 8;
        this.beltDir *= -1;
        ctx.fx.banner('BELTS REVERSED!', '#2EF2FF');
        SFX.crack();
      }
      const push = (8 + prog * 8) * this.beltDir;
      for (const p of ctx.players) {
        if (p.dead) continue;
        p.vx += push * dt * 2.4;
        // Crusher strike zone.
        if (Math.abs(p.x) > ctx.halfSize - 3.4 && p.invulnT <= 0) {
          this.hurt(p, 'CRUSHED!');
          p.x = 0;
          p.z = 0;
          p.vx = 0;
          p.vz = 0;
          p.invulnT = 1;
        }
      }
    }
  }

  private hurt(p: Player, msg: string) {
    if (p.shieldT > 0) {
      p.shieldT = 0;
      this.ctx.fx.banner(p.you ? 'SHIELD BROKE!' : '', p.hero.col);
      return;
    }
    p.lives--;
    setScore(p, Math.max(p.lives, 0));
    this.ctx.fx.burst(p.x, p.z, p.hero.col, 16);
    this.ctx.fx.shake(2);
    SFX.fall();
    if (p.you) this.ctx.fx.banner(msg, '#FF4D4D');
    if (p.lives <= 0) this.eliminate(p);
    else p.invulnT = 1;
  }

  private eliminate(p: Player) {
    p.dead = true;
    markDead(p);
    SFX.out();
    this.ctx.fx.banner(p.you ? 'YOU ARE OUT!' : p.hero.name + ' IS OUT!', '#FF4D4D');
    const alive = this.ctx.players.filter((q) => !q.dead);
    if (p.you || alive.length <= 1) setTimeout(() => this.doFinish('Last basher standing wins.'), 900);
  }

  private checkDeaths() {
    if (!this.openEdges()) return;
    const ctx = this.ctx;
    for (const p of ctx.players) {
      if (p.dead || p.invulnT > 0) continue;
      if (Math.abs(p.x) > ctx.halfSize + 1 || Math.abs(p.z) > ctx.halfSize + 1) {
        p.lives--;
        setScore(p, Math.max(p.lives, 0));
        SFX.fall();
        ctx.fx.burst(p.x, p.z, p.hero.col, 18);
        ctx.fx.banner(p.you ? 'YOU FELL!' : p.hero.name + ' FELL!', p.hero.col);
        if (p.lives <= 0) this.eliminate(p);
        else {
          p.x = (Math.random() - 0.5) * ctx.halfSize * 0.4;
          p.z = (Math.random() - 0.5) * ctx.halfSize * 0.4;
          p.vx = 0;
          p.vz = 0;
          p.invulnT = 1;
        }
      }
    }
  }

  private doFinish(sub: string) {
    if (this.finished) return;
    this.finished = true;
    document.getElementById('dodgeUI')?.remove();
    this.jumpBtn = undefined;
    this.ctx.players.forEach((p) => ((p as any)._res = p.dead ? 'OUT' : `${Math.max(p.lives, 0)} lives · ${Math.round(p.score)}s`));
    this.ctx.finish(rankBy(this.ctx, (p) => (p.dead ? p.score * 0.001 - 10 : p.lives * 1000 + p.score)), sub);
  }
}
