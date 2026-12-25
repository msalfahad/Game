import * as THREE from 'three';
import type { Engine } from '../core/engine';
import type { Input } from '../core/input';
import { SFX } from '../core/audio';
import { Player, HITBOX_RADIUS } from '../game/player';
import { buildWorld, type World } from '../game/world';
import { victoryWalk } from '../game/victorywalk';
import { danceOf } from '../data/cosmetics';
import { FAMILY_GRADE } from '../core/postfx';
import { decorateRink, sealStrip, type RinkDeco } from '../game/rinkdeco';
import { gameById, familyById } from '../data/maps';
import { makeHockeyBall, rollHockeyBall, styleHockeyBall } from '../game/hockeyball';
import { heroByKey, speedMult } from '../data/characters';
import * as HUD from '../ui/hud';
import { net } from './client';
import { SnapBuffer } from './interp';
import { RealClock } from './predict';
import { bannerNames } from './names';
import { INPUT_RATE, type MatchEndMsg, type MatchStartMsg, type StateMsg } from './protocol';
import { tvZoom } from '../ui/tv';
import { fxBurst, fxTick } from '../game/burstfx';

// Online hockey (Ice Hockey Brawl / Lava Hockey). The local paddle is driven
// 1:1 by drag/keys and sent as an absolute wall position; the server rate-
// limits it and owns pucks, deflections and points. Remote paddles and pucks
// are interpolated between snapshots.

const HALF = 30 * 0.48;

interface Snap {
  pos: number[];
  balls: [number, number, number, number][];
}

export class OnlineHockey {
  private engine: Engine;
  private input: Input;
  private world!: World;
  private players: Player[] = [];
  private youSlot = 0;
  // TV mode: youSlot is -1 — a viewer with no paddle and no input.
  private spectator = false;
  private localPos = 0.5;
  private buf = new SnapBuffer<Snap>();
  private names: string[] = []; // banner label per slot: the player's name, or the hero for a bot
  private clock = new RealClock();
  /** Paddle positions sent but not yet confirmed, to compare the server's answer with what was asked. */
  private sent: { seq: number; pos: number }[] = [];
  private ballMeshes: THREE.Mesh[] = [];
  private familyId = 'frost';
  private seq = 0;
  private ultQueued = false;
  private inputTimer = 0;
  private running = false;
  private deco!: RinkDeco;
  private onFinish: (end: MatchEndMsg, youSlot: number) => void;

  constructor(engine: Engine, input: Input, onFinish: (end: MatchEndMsg, youSlot: number) => void) {
    this.engine = engine;
    this.input = input;
    this.onFinish = onFinish;
  }

  start(msg: MatchStartMsg) {
    const game = gameById(msg.gameId);
    const family = familyById(game.familyId);
    this.familyId = family.id;
    this.youSlot = msg.youSlot;
    this.spectator = msg.youSlot < 0;
    this.localPos = 0.5;
    this.names = bannerNames(msg.players);
    this.buf.reset();
    this.clock = new RealClock();
    this.sent = [];
    this.seq = 0;
    this.ballMeshes = [];

    this.engine.clearScene();
    this.world = buildWorld(this.engine.scene, family, game, HALF);
    // Room around the rink for the corner posts and the paddles (the camera
    // fits that to the screen itself, upright or on its side).
    this.engine.camera.frame(HALF, this.spectator ? tvZoom(1.2) : 1.2);
    this.engine.post.setGrade(FAMILY_GRADE[family.id] ?? {});

    const sides = ['bottom', 'top', 'left', 'right'] as const;
    this.players = msg.players.map((pi) => {
      const p = new Player(heroByKey(pi.heroKey), pi.slot === msg.youSlot, pi.slot, 0);
      p.dance = danceOf(pi.heroKey, pi.dance);
      p.side = sides[pi.slot];
      p.pos = 0.5;
      p.pts = 10;
      p.buildRider(this.engine.scene);
      return p;
    });
    this.placePaddles();
    // Corner posts, corner serve pads and per-player goal strips.
    this.deco = decorateRink(this.engine.scene, HALF, this.players.map((p) => p.hero.col));

    HUD.makeHeads(this.players, 10);
    HUD.showHud(true);
    HUD.setObjective(`${game.name} · ONLINE · guard your wall · 10 pts · 0 = OUT`);
    HUD.beginOnline(game.id, this.players, { spectator: this.spectator, teams: false });
    if (!this.spectator) {
      this.input.setEnabled(true);
      this.input.setMode('hidden');
    }

    net.cb.onState = (m) => this.onState(m);
    net.cb.onMatchEnd = (m) => this.end(m);
    // Re-connected into this same game: forget what was buffered before the gap.
    net.cb.onResync = () => { this.buf.reset(); this.sent = []; };

    this.running = true;
    // Test / debug hook; `.net` says which server tick is on screen and what was received.
    (window as any).__ONLINE_DEBUG = () => Object.assign(
      this.players.map((p) => ({ slot: p.index, pos: Math.round(p.pos * 100) / 100, pts: p.pts, dead: p.dead })),
      {
        net: {
          renderTick: this.buf.renderTick, newestTick: this.buf.newest?.tick ?? 0, delayMs: Math.round(this.buf.delayMs), youSlot: this.youSlot,
          pos: this.players.map((p) => [p.pos, 0]),
          snaps: this.buf.snaps.map((sn) => ({ tick: sn.tick, pos: sn.msg.pos.map((v, i) => [i, v, 0]) })),
        },
      },
    );
    SFX.unlock();
    SFX.start();
    if (!msg.resume) HUD.banner(game.name + '!', '#' + new THREE.Color(family.theme.trim).getHexString());
    this.engine.start((dt, elapsed) => this.tick(dt, elapsed));
  }

  private edgePos(p: Player): [number, number] {
    const P = (p.pos - 0.5) * 2 * HALF;
    if (p.side === 'bottom') return [P, HALF];
    if (p.side === 'top') return [P, -HALF];
    if (p.side === 'left') return [-HALF, P];
    return [HALF, P];
  }

  private placePaddles() {
    for (const p of this.players) {
      if (p.dead) {
        p.group.visible = false;
        continue;
      }
      const [x, z] = this.edgePos(p);
      // Keep p.x/p.z in sync so the walk-frame animation sees the movement.
      p.x = x; p.z = z;
      p.group.position.set(x, 0, z);
      p.setArmedGlow(p.armed);
    }
  }

  private onState(m: StateMsg) {
    if (!m.hockey) return;
    this.buf.push(m.tick, { pos: m.hockey.pos, balls: m.hockey.balls });
    HUD.setClock(m.timeLeft);

    m.hockey.pts.forEach((pts, slot) => {
      const p = this.players[slot];
      if (!p) return;
      if (p.pts !== pts) {
        p.pts = pts;
        HUD.setScore(p, Math.max(pts, 0));
      }
      if (!p.dead && pts <= 0) {
        p.dead = true;
        HUD.markDead(p);
        sealStrip(this.deco, slot);
      }
    });

    // Reconcile own paddle with the server's `ack`. The server's answer is for
    // the position sent as input `ack`, so it is compared with THAT position —
    // not with where the finger is now (comparing with "now" dragged the paddle
    // back by the round trip on every snapshot). They only differ when the
    // server limited the move (speed cap, wall); then the paddle is eased over.
    const serverPos = m.hockey.pos[this.youSlot];
    if (typeof serverPos === 'number') {
      while (this.sent.length && this.sent[0].seq < m.ack) this.sent.shift();
      const asked = this.sent[0]?.seq === m.ack ? this.sent[0].pos : undefined;
      if (asked === undefined) {
        // Nothing confirmed yet (match start / just re-connected): follow the server gently.
        if (m.ack === 0 && Math.abs(serverPos - this.localPos) > 0.2) this.localPos = serverPos;
      } else {
        const err = serverPos - asked;
        if (Math.abs(err) > 0.2) this.localPos = serverPos;
        else if (Math.abs(err) > 0.004) this.localPos += err * 0.35;
      }
    }

    for (const ev of m.events) {
      const p = this.players[ev.slot];
      if (!p) continue;
      const [x, z] = this.edgePos(p);
      if (ev.t === 'goal') {
        SFX.goal();
        this.burst(x, z, p.hero.col, 22);
        this.engine.camera.shake(2.5);
        HUD.banner(p.you ? 'YOU GOT SCORED ON!' : 'GOAL ON ' + this.names[ev.slot] + '!', p.hero.col);
      } else if (ev.t === 'out') {
        SFX.out();
        HUD.banner(p.you ? 'YOU ARE OUT!' : this.names[ev.slot] + ' IS OUT!', '#FF4D4D');
      } else if (ev.t === 'power') {
        p.armed = true;
        if (p.you) {
          SFX.power();
          HUD.banner(p.hero.ultName.toUpperCase() + ' ARMED!', p.hero.col);
        }
      } else if (ev.t === 'ult') {
        p.armed = false;
        SFX.power();
        this.engine.camera.shake(3);
        HUD.banner('POWER SHOT!', '#FF4D4D');
      }
    }
  }

  private tick(dt: number, elapsed: number) {
    if (!this.running) return;
    this.input.pollGamepad();
    if (this.input.takeAbility()) this.ultQueued = true;

    // Real seconds, not the engine's `dt` (slow-motion / 50 ms cap): the paddle
    // and the input stream keep the server's pace at any frame rate.
    const real = this.clock.tick();
    // Local paddle: 1:1 drag plus keys, clamped like the server does.
    const you: Player | undefined = this.players[this.youSlot];
    if (you && !you.dead) {
      if (this.input.hockeyDX !== 0) {
        this.localPos += this.input.hockeyDX / (innerWidth * 0.75);
        this.input.hockeyDX = 0;
      } else {
        const axis = you.side === 'left' || you.side === 'right' ? this.input.ay : this.input.ax;
        this.localPos += axis * (0.85 + speedMult(you.hero) * 1.1) * real;
      }
      const R = HITBOX_RADIUS / HALF / 2 + 0.02;
      this.localPos = Math.max(R, Math.min(1 - R, this.localPos));
      you.pos = this.localPos;
    }

    this.inputTimer -= real;
    if (!this.spectator && this.inputTimer <= 0) {
      this.inputTimer = Math.max(this.inputTimer + 1 / INPUT_RATE, 0);
      this.seq++;
      net.sendInput({ seq: this.seq, ax: 0, ay: 0, pos: this.localPos, ult: this.ultQueued || undefined });
      this.sent.push({ seq: this.seq, pos: this.localPos });
      if (this.sent.length > 120) this.sent.shift();
      this.ultQueued = false;
    }

    this.interpolate();
    this.placePaddles();
    this.players.forEach((p, i) => {
      if (!p.dead) p.bob(elapsed, i + p.pos * 6);
    });
    HUD.setAbilityHint(!you ? '' : you.armed ? 'armed' : you.dead || you.cd > 0 ? '' : 'ready', you?.cd ?? 0);
    HUD.tickOnline(dt, this.engine.camera.cam, you);
    this.world.tick(dt);
    this.tickParts(dt);
  }

  /** Remote paddles + pucks rendered ~120ms behind, lerped between snapshots. */
  private interpolate() {
    const smp = this.buf.sample();
    if (!smp) return;
    const { a, b, t } = smp;

    this.players.forEach((p, slot) => {
      if (slot === this.youSlot || p.dead) return;
      const pa = a.pos[slot] ?? 0.5;
      const pb = b.pos[slot] ?? 0.5;
      p.pos = pa + (pb - pa) * t;
    });

    // Pucks: match mesh count to snapshot, then lerp.
    const n = b.balls.length;
    while (this.ballMeshes.length < n) {
      const m = makeHockeyBall(this.familyId);
      m.castShadow = true;
      this.engine.scene.add(m);
      this.ballMeshes.push(m);
    }
    while (this.ballMeshes.length > n) {
      const m = this.ballMeshes.pop()!;
      this.engine.scene.remove(m);
    }
    for (let i = 0; i < n; i++) {
      const ba = a.balls[i] ?? b.balls[i];
      const bb = b.balls[i];
      const mesh = this.ballMeshes[i];
      const px = mesh.position.x, pz = mesh.position.z;
      mesh.position.set(
        ba[0] + (bb[0] - ba[0]) * t,
        Math.max(ba[2] + (bb[2] - ba[2]) * t, 1.4),
        ba[1] + (bb[1] - ba[1]) * t,
      );
      // No velocity in the snapshot: roll by this frame's movement instead.
      rollHockeyBall(mesh, mesh.position.x - px, mesh.position.z - pz, 1);
      styleHockeyBall(mesh, !!bb[3]);
    }
  }

  private burst(x: number, z: number, col: string, n: number) {
    fxBurst(this.engine.scene, x, z, col, n);
  }

  private tickParts(dt: number) {
    fxTick(dt);
  }

  private end(m: MatchEndMsg) {
    if (!this.running) return;
    this.running = false;
    net.cb.onResync = undefined; // this game is over: a re-connect must not revive it
    this.engine.stop();
    this.input.setEnabled(false);
    HUD.showHud(false);
    const won = this.spectator || m.ranking[0]?.slot === this.youSlot; // a TV always cheers the winner
    if (won) SFX.win();
    else SFX.lose();
    // Finishing-order parade before the results screen.
    const ranked = m.ranking.map((r) => this.players[r.slot]).filter(Boolean);
    const labels = m.ranking.map((r) => `${r.lives} ${m.scoreLabel}`);
    victoryWalk(this.engine, ranked, labels, { z: HALF * 0.3 }, () => this.onFinish(m, this.youSlot));
  }

  stop() {
    this.running = false;
    this.engine.stop();
    this.input.setEnabled(false);
    HUD.showHud(false);
    net.cb.onState = undefined;
    net.cb.onMatchEnd = undefined;
    net.cb.onResync = undefined;
  }
}
