import * as THREE from 'three';
import { floorTileMaterial, tileGeo } from '../art/objects';
import type { GameModule, MatchContext } from '../context';
import { later } from '../context';
import type { Player } from '../player';
import { setupRoster, localMove, botMove, botStick, collidePlayers, tickRoster, localJump, rankBy } from '../freeroam';
import { tryJump } from '../physics';
import { fireUltimate, botMaybeUltimate, tickDecoys } from '../ultimates';
import { Powerups } from '../powerups';
import { matchTime } from '../../core/tuning';
import { SFX } from '../../core/audio';
import { setScore, markDead } from '../../ui/hud';

// BREAKTILES — the floor gives way beneath you (Slip & Slide, Floor Is Lava,
// Shifting Sands, Poison Pond, Falling Platform, Sinking Ship). Tiles crack
// when stood on, then fall; a decay pattern eats the arena from outside in
// ('ring'), from one side ('side' — the sinking ship's bow), or tiles sink and
// later resurface ('respawn' — shifting sands). 3 lives; last basher standing.

const N = 11;
// A stepped-on deck tile holds this long before it drops. At 0.8 s a normal bot
// (and most first-time players) could not even cross one tile in time and every
// match was over in 5-8 s of a 90 s clock. Four players also eat the 121 tiles
// at about one per second each, so the hold time is what sets the match length.
const CRACK_TIME = 2.0;
const RESPAWN_INVULN = 1.6; // outlasts the crack timer so a respawn is a real second chance

interface Tile {
  m: THREE.Mesh;
  gx: number;
  gy: number;
  alive: boolean;
  crack: number; // -1 = untouched, else countdown to falling
  respawnT: number;
  fallY: number;
}

export class BreakTilesGame implements GameModule {
  readonly stickMode = 'float' as const;
  title = 'Break Tiles';
  objective = 'The floor falls away · 3 lives · last one standing';

  private ctx!: MatchContext;
  private tiles: Tile[] = [];
  private tileMats: THREE.MeshStandardMaterial[] = [];
  private step = 1;
  private timeLeft = 90;
  private duration = 90;
  private decayT = 0;
  private powerups!: Powerups;
  private finished = false;

  init(ctx: MatchContext) {
    this.ctx = ctx;
    this.title = ctx.game.name;
    this.finished = false;
    this.duration = this.timeLeft = matchTime(90);
    const half = ctx.halfSize;
    this.step = (half * 2) / N;

    // The themed world floor hides; the tile grid becomes the ground.
    ctx.world.floorMesh.visible = false;

    const trim = ctx.family.theme.trim;
    this.tiles = [];
    const pond = !!ctx.game.mods?.pond;
    // Bevelled tiles that carry the family's floor picture (deck planks on the
    // sinking ship), so the grid reads as that floor cut into pieces. Same
    // footprint and height as the plain boxes they replace.
    const tile = tileGeo(this.step * 0.94, 1.2, this.step * 0.94);
    const floorMap = (ctx.world.floorMesh.material as THREE.MeshStandardMaterial).map ?? null;
    // Four materials for the whole board (two shades, calm and cracking)
    // instead of one per tile: consecutive draws with the same material skip
    // the whole uniform upload.
    this.tileMats = [0, 1, 2, 3].map((k) => floorTileMaterial(floorMap, {
      color: floorMap ? (k % 2 ? 0xd8d2cc : 0xbcb6b0) : 0x556080 + (k % 2) * 0x0a0a14,
      roughness: 0.8,
      emissive: trim,
      emissiveIntensity: k >= 2 ? 0.25 : 0.04,
    }));
    for (let gy = 0; gy < N; gy++) {
      for (let gx = 0; gx < N; gx++) {
        const inPond = pond && Math.abs(gx - (N - 1) / 2) <= 1 && Math.abs(gy - (N - 1) / 2) <= 1;
        const m = new THREE.Mesh(tile, this.tileMats[(gx + gy) % 2]);
        m.position.set(-half + this.step * (gx + 0.5), -0.6, -half + this.step * (gy + 0.5));
        m.receiveShadow = true;
        if (inPond) m.visible = false;
        ctx.scene.add(m);
        this.tiles.push({ m, gx, gy, alive: !inPond, crack: -1, respawnT: 0, fallY: 0 });
      }
    }

    setupRoster(ctx, 3, 0.4);
    this.powerups = new Powerups(ctx, ['speed', 'shield', 'giant'], () => this.leader());
  }

  private leader(): Player | null {
    const alive = this.ctx.players.filter((p) => !p.dead);
    return alive.sort((a, b) => b.lives - a.lives)[0] ?? null;
  }

  private tileAt(x: number, z: number): Tile | null {
    const half = this.ctx.halfSize;
    const gx = Math.floor((x + half) / this.step);
    const gy = Math.floor((z + half) / this.step);
    if (gx < 0 || gy < 0 || gx >= N || gy >= N) return null;
    return this.tiles[gy * N + gx];
  }

  ability() {
    fireUltimate(this.ctx, this.ctx.players[0]);
  }
  jump() {
    localJump(this.ctx);
  }

  /** The glowing twins are only on a tile while it cracks, so the scene sweep can miss them. */
  dispose() {
    for (const m of this.tileMats) m.dispose();
  }

  tick(dt: number, elapsed: number) {
    if (this.finished) return;
    const ctx = this.ctx;
    this.timeLeft -= dt;
    ctx.setClock(this.timeLeft);
    const prog = 1 - this.timeLeft / this.duration;
    ctx.hazards.setProgress(prog);
    ctx.hazards.tick(dt, ctx.players);
    this.powerups.tick(dt);
    tickDecoys(ctx, dt);
    if (this.timeLeft <= 0) return this.doFinish();

    localMove(ctx, dt);
    for (const p of ctx.players.slice(1)) {
      if (p.dead) continue;
      this.moveBot(p, dt);
      botMaybeUltimate(ctx, p, dt);
    }
    collidePlayers(ctx);

    this.tickTiles(dt, prog);
    this.checkFalls();
    tickRoster(ctx, dt, elapsed);
  }

  private freshNeighbors(t: Tile): number {
    let n = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const gx = t.gx + dx, gy = t.gy + dy;
      if (gx < 0 || gy < 0 || gx >= N || gy >= N) continue;
      const q = this.tiles[gy * N + gx];
      if (q.alive && q.crack < 0) n++;
    }
    return n;
  }

  /**
   * Bot: play the deck like a person does — stand on a plank until it is about
   * to give way, then step to a fresh one next door (the one with the most
   * fresh planks around it), hopping a one-plank hole when there is no other
   * way. Difficulty sets how early the bot moves off (reaction) and how often
   * it misjudges the next plank (aim error).
   */
  private moveBot(p: Player, dt: number) {
    const ctx = this.ctx;
    const cur = this.tileAt(p.x, p.z);
    // Getting off a plank from a standstill takes about 0.75 s at a normal
    // bot's pace (it has to accelerate first); add the bot's reaction delay.
    const leaveAt = 6.4 / (14 * botStick(ctx) * 0.66) + ctx.diff.lapse * 0.6;
    const curOk = !!cur && cur.alive && (cur.crack < 0 || cur.crack > leaveAt);
    const tgt = this.tileAt(p.tx, p.tz);
    const tgtOk = !!tgt && tgt.alive && tgt !== cur && (tgt.crack < 0 || tgt.crack > 0.5);
    p.retarget -= dt;
    if (curOk) {
      // Waiting it out on a sound plank: drift to its middle.
      p.tx = cur!.m.position.x; p.tz = cur!.m.position.z;
    } else if (!tgtOk || p.retarget <= 0) {
      p.retarget = 0.25 + ctx.diff.lapse * 0.5 + Math.random() * 0.3;
      let best: Tile | null = null, bs = -Infinity;
      for (const t of this.tiles) {
        if (!t.alive || t.crack >= 0 || t === cur) continue;
        const cx = t.m.position.x, cz = t.m.position.z;
        const d = Math.hypot(cx - p.x, cz - p.z);
        if (d > this.step * 3.2) continue;
        // A plank already claimed by someone closer is a bad bet.
        let crowd = 0;
        for (const q of ctx.players) if (q !== p && !q.dead && Math.hypot(q.x - cx, q.z - cz) < this.step * 0.8) crowd++;
        // Cutting a corner clips (and cracks) the planks on either side of it.
        const diagonal = !!cur && t.gx !== cur.gx && t.gy !== cur.gy;
        const s = this.freshNeighbors(t) * 0.7
          - (d / this.step) * 1.4
          - (diagonal ? 1.2 : 0)
          - (Math.hypot(cx, cz) / ctx.halfSize) * 0.8
          - crowd * 1.5
          + Math.random() * (0.3 + ctx.diff.err * 3);
        if (s > bs) { bs = s; best = t; }
      }
      if (best) { p.tx = best.m.position.x; p.tz = best.m.position.z; }
      else if (curOk) { p.tx = cur!.m.position.x; p.tz = cur!.m.position.z; }
      else {
        // Nothing fresh within reach: head for the nearest plank that still exists.
        let near: Tile | null = null, nd = Infinity;
        for (const t of this.tiles) {
          if (!t.alive || t === cur) continue;
          const d = Math.hypot(t.m.position.x - p.x, t.m.position.z - p.z);
          if (d < nd) { nd = d; near = t; }
        }
        p.tx = near ? near.m.position.x : 0; p.tz = near ? near.m.position.z : 0;
      }
    }
    botMove(ctx, p, p.tx, p.tz, dt);
    // Hop a hole (or a plank about to go) that lies between the bot and its target.
    const dx = p.tx - p.x, dz = p.tz - p.z, L = Math.hypot(dx, dz);
    if (p.grounded && L > this.step * 0.7) {
      const ahead = this.tileAt(p.x + (dx / L) * this.step * 0.55, p.z + (dz / L) * this.step * 0.55);
      if ((!ahead || !ahead.alive || (ahead.crack >= 0 && ahead.crack < 0.25)) && Math.random() < dt * (3 + ctx.diff.cap * 9)) tryJump(p);
    }
  }

  private tickTiles(dt: number, prog: number) {
    const mods = this.ctx.game.mods ?? {};
    const respawnMode = mods.decay === 'respawn';

    // Stepping cracks tiles.
    for (const p of this.ctx.players) {
      if (p.dead || p.y > 0.5) continue;
      const t = this.tileAt(p.x, p.z);
      if (t && t.alive && t.crack < 0) {
        t.crack = respawnMode ? 0.55 : CRACK_TIME;
        SFX.crack();
      }
    }

    // Ambient decay eats the arena as the match escalates.
    this.decayT -= dt;
    if (this.decayT <= 0 && prog > 0.15) {
      this.decayT = Math.max(0.5, 1.6 - prog * 1.2);
      const candidates = this.tiles.filter((t) => t.alive && t.crack < 0);
      if (candidates.length > 8) {
        let pick: Tile | null = null;
        if (mods.decay === 'side') {
          // Sinking ship: lowest gy (the bow) goes first.
          candidates.sort((a, b) => a.gy - b.gy || Math.random() - 0.5);
          pick = candidates[Math.floor(Math.random() * Math.min(8, candidates.length))];
        } else {
          // Ring: outermost first.
          const c = (N - 1) / 2;
          candidates.sort((a, b) => Math.max(Math.abs(b.gx - c), Math.abs(b.gy - c)) - Math.max(Math.abs(a.gx - c), Math.abs(a.gy - c)));
          pick = candidates[Math.floor(Math.random() * Math.min(6, candidates.length))];
        }
        if (pick) pick.crack = 0.7;
      }
    }

    for (const t of this.tiles) {
      if (t.alive && t.crack >= 0) {
        t.crack -= dt;
        // Cracking shake.
        t.m.position.y = -0.6 + Math.sin(t.crack * 40) * 0.12;
        t.m.material = this.tileMats[2 + ((t.gx + t.gy) % 2)];
        if (t.crack <= 0) {
          t.alive = false;
          t.fallY = 0;
          t.respawnT = respawnMode ? 3 : Infinity;
        }
      } else if (!t.alive && t.m.visible) {
        t.fallY += dt * 24;
        t.m.position.y = -0.6 - t.fallY;
        if (t.fallY > 26) t.m.visible = false;
        if (t.respawnT !== Infinity) {
          t.respawnT -= dt;
          if (t.respawnT <= 0) this.reviveTile(t);
        }
      } else if (!t.alive && t.respawnT !== Infinity) {
        t.respawnT -= dt;
        if (t.respawnT <= 0) this.reviveTile(t);
      }
    }
  }

  private reviveTile(t: Tile) {
    t.alive = true;
    t.crack = -1;
    t.fallY = 0;
    t.m.visible = true;
    t.m.position.y = -0.6;
    t.m.material = this.tileMats[(t.gx + t.gy) % 2];
  }

  private checkFalls() {
    const ctx = this.ctx;
    for (const p of ctx.players) {
      if (p.dead || p.invulnT > 0 || p.y > 0.5) continue;
      const t = this.tileAt(p.x, p.z);
      if (t && t.alive) continue;
      // No tile underfoot: down you go.
      p.lives--;
      setScore(p, Math.max(p.lives, 0));
      SFX.fall();
      ctx.fx.burst(p.x, p.z, p.hero.col, 18);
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
        // Respawn on a safe tile near the center.
        const safe = this.tiles.filter((t2) => t2.alive && t2.crack < 0);
        safe.sort((a, b) => Math.hypot(a.m.position.x, a.m.position.z) - Math.hypot(b.m.position.x, b.m.position.z));
        const spot = safe[Math.floor(Math.random() * Math.min(8, safe.length))] ?? safe[0];
        p.x = spot ? spot.m.position.x : 0;
        p.z = spot ? spot.m.position.z : 0;
        p.vx = 0; p.vz = 0;
        p.invulnT = RESPAWN_INVULN;
        p.tx = p.x; p.tz = p.z; p.retarget = 0.3;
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
