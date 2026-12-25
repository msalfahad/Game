import * as THREE from 'three';
import { tileGeo } from '../art/objects';
import type { GameModule, MatchContext } from '../context';
import { setupRoster, localMove, botMove, botStick, collidePlayers, tickRoster, localJump, rankBy } from '../freeroam';
import { matchTime } from '../../core/tuning';
import { SFX } from '../../core/audio';
import { setScore } from '../../ui/hud';

// PAINT — claim floor tiles in your color; most tiles when the clock ends
// (Paint Panic). Ability = paint bomb: claims a 3x3 splash around you.

const PN = 9;
const BOT_PACE_BASE = 0.56;
const BOT_PACE_CAP = 0.42;
// A bot only throws its paint bomb when at least this many of the 9 tiles are not its own.
const BOT_BOMB_MIN = 5;

interface PTile { m: THREE.Mesh; owner: number; }

export class PaintGame implements GameModule {
  readonly stickMode = 'float' as const;
  title = 'Paint Panic';
  objective = 'Claim tiles in your color · most tiles wins';

  private ctx!: MatchContext;
  private tiles: PTile[] = [];
  private paintMats: THREE.MeshStandardMaterial[] = [];
  private spareMats: THREE.MeshStandardMaterial[] = [];

  /** A material no tile wears any more is not found by the scene sweep. */
  dispose() {
    for (const m of [...this.paintMats, ...this.spareMats]) m?.dispose();
  }
  private timeLeft = 60;
  private finished = false;

  init(ctx: MatchContext) {
    this.ctx = ctx;
    this.title = ctx.game.name;
    this.finished = false;
    this.timeLeft = matchTime(60);
    this.tiles = [];
    const half = ctx.halfSize;
    const step = (half * 2) / PN;
    ctx.world.floorMesh.visible = false;
    // One geometry and six materials for the whole board (two blank shades and
    // one per painter) instead of a geometry and a material per tile: tiles of
    // one colour are drawn back to back without re-sending any uniform.
    const geo = tileGeo(step * 0.94, 0.6, step * 0.94);
    const blank = [0x2a3152, 0x333a5c].map((color) => new THREE.MeshStandardMaterial({ color, roughness: 0.7, vertexColors: true }));
    this.paintMats = [];
    this.spareMats = blank;
    for (let gy = 0; gy < PN; gy++) {
      for (let gx = 0; gx < PN; gx++) {
        // Bevelled glass tile (same footprint and height as the old box); the
        // vertex shading multiplies whatever colour a player paints it.
        const m = new THREE.Mesh(geo, blank[(gx + gy) % 2]);
        m.position.set(-half + step * (gx + 0.5), 0.3, -half + step * (gy + 0.5));
        m.receiveShadow = true;
        ctx.scene.add(m);
        this.tiles.push({ m, owner: -1 });
      }
    }
    setupRoster(ctx, 0, 0.5);
  }

  private idxAt(x: number, z: number): number {
    const half = this.ctx.halfSize;
    const step = (half * 2) / PN;
    const gx = Math.floor((x + half) / step);
    const gy = Math.floor((z + half) / step);
    return gx >= 0 && gy >= 0 && gx < PN && gy < PN ? gy * PN + gx : -1;
  }

  private claim(idx: number, pi: number): boolean {
    if (idx < 0 || this.tiles[idx].owner === pi) return false;
    this.tiles[idx].owner = pi;
    // One shared material per painter (made the first time they claim a tile).
    let mat = this.paintMats[pi];
    if (!mat) {
      mat = this.paintMats[pi] = new THREE.MeshStandardMaterial({ roughness: 0.7, vertexColors: true, emissiveIntensity: 0.25 });
      mat.color.setStyle(this.ctx.players[pi].hero.col);
      mat.emissive.setStyle(this.ctx.players[pi].hero.col);
    }
    this.tiles[idx].m.material = mat;
    return true;
  }

  private bomb(pi: number) {
    const p = this.ctx.players[pi];
    if (p.cd > 0 || p.dead) return;
    p.cd = 8;
    const half = this.ctx.halfSize;
    const step = (half * 2) / PN;
    const gx = Math.floor((p.x + half) / step);
    const gy = Math.floor((p.z + half) / step);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (gx + dx >= 0 && gx + dx < PN && gy + dy >= 0 && gy + dy < PN) {
          this.claim((gy + dy) * PN + (gx + dx), pi);
        }
      }
    }
    SFX.power();
    this.ctx.fx.burst(p.x, p.z, p.hero.col, 24);
    this.ctx.fx.shake(1.5);
    this.ctx.fx.banner(p.you ? 'PAINT BOMB!' : '', p.hero.col);
  }

  ability() {
    this.bomb(0);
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

    localMove(ctx, dt);
    // Covering ground is a foot race: bot running pace is set against the
    // player's (83 / 90 / 96 / 100 % by difficulty), as in the collecting games.
    const stick = botStick(ctx);
    const botPace = Math.min(1, BOT_PACE_BASE + ctx.diff.cap * BOT_PACE_CAP) * (stick > 0.9 ? 1 : 1.15) / stick;
    for (const p of ctx.players.slice(1)) {
      const pi = ctx.players.indexOf(p);
      p.retarget -= dt;
      const half = ctx.halfSize, step = (half * 2) / PN;
      // Look again when the think timer runs out, or as soon as the tile being
      // walked to has been painted in this bot's colour.
      if (p.retarget <= 0 || this.tiles[this.idxAt(p.tx, p.tz)]?.owner === pi) {
        p.retarget = ctx.diff.lapse * 1.3 + Math.random() * ctx.diff.lapse;
        // Walk to the best tile that is not ours yet: near, roughly straight
        // ahead (turning costs time) and — for better bots — one that takes a
        // tile off the current leader. Bots used to head for a random spot on
        // the floor and pick a new one every half second, so they wandered in
        // circles and a player who walked about at random won every match.
        const counts = ctx.players.map((_, i) => this.tiles.filter((t) => t.owner === i).length);
        const vL = Math.hypot(p.vx, p.vz);
        let best = -1, bs = Infinity;
        for (let i = 0; i < this.tiles.length; i++) {
          const o = this.tiles[i].owner;
          if (o === pi) continue;
          const cx = -half + ((i % PN) + 0.5) * step, cz = -half + (Math.floor(i / PN) + 0.5) * step;
          const dx = cx - p.x, dz = cz - p.z, d = Math.hypot(dx, dz);
          let sc = d / step;
          if (vL > 2 && d > 0.1) sc += (1 - (dx * p.vx + dz * p.vz) / (d * vL)) * 0.6;
          if (o != null && o >= 0 && o !== pi && counts[o] >= counts[pi]) sc -= 0.8 * ctx.diff.cap;
          sc += Math.random() * ctx.diff.err * 12;
          if (sc < bs) { bs = sc; best = i; }
        }
        if (best >= 0) {
          p.tx = -half + ((best % PN) + 0.5) * step;
          p.tz = -half + (Math.floor(best / PN) + 0.5) * step;
        } else { p.tx = 0; p.tz = 0; }
        // Paint bomb: thrown where it pays (enough of the 3x3 around the bot is
        // not its own colour). Chance per look: 0.1 + cap x 0.4, every difficulty.
        if (p.cd <= 0 && Math.random() < 0.1 + ctx.diff.cap * 0.4) {
          const gx = Math.floor((p.x + half) / step), gy = Math.floor((p.z + half) / step);
          let gain = 0;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const x = gx + dx, y = gy + dy;
            if (x >= 0 && y >= 0 && x < PN && y < PN && this.tiles[y * PN + x].owner !== pi) gain++;
          }
          if (gain >= BOT_BOMB_MIN) this.bomb(pi);
        }
      }
      botMove(ctx, p, p.tx, p.tz, dt, { speedMul: botPace });
    }
    collidePlayers(ctx);

    ctx.players.forEach((p, pi) => {
      if (this.claim(this.idxAt(p.x, p.z), pi)) SFX.tick();
    });
    ctx.players.forEach((p, pi) => setScore(p, this.tiles.filter((t) => t.owner === pi).length));

    tickRoster(ctx, dt, elapsed);
  }

  private doFinish() {
    if (this.finished) return;
    this.finished = true;
    const counts = this.ctx.players.map((_, pi) => this.tiles.filter((t) => t.owner === pi).length);
    this.ctx.players.forEach((p, pi) => ((p as any)._res = counts[pi] + ' tiles'));
    this.ctx.finish(rankBy(this.ctx, (p) => counts[this.ctx.players.indexOf(p)]), 'Most tiles painted wins.');
  }
}
