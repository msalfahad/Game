import { softSpeedLimit } from '../game/physics';
import * as THREE from 'three';
import type { Engine } from '../core/engine';
import type { Input } from '../core/input';
import { SFX } from '../core/audio';
import { Player } from '../game/player';
import { buildWorld, type World } from '../game/world';
import { victoryWalk, teamWinners } from '../game/victorywalk';
import { danceOf } from '../data/cosmetics';
import { FAMILY_GRADE } from '../core/postfx';
import { gameById, familyById } from '../data/maps';
import { heroByKey, speedMult } from '../data/characters';
import * as HUD from '../ui/hud';
import { koTaunt } from '../game/taunt';
import { characterVoice } from '../core/voice-barks';
import { net } from './client';
import { SnapBuffer, unitAxes } from './interp';
import { Predictor, RealClock, type Body } from './predict';
import { bannerNames, tvTaunt } from './names';
import { type MatchEndMsg, type MatchStartMsg, type StateMsg } from './protocol';
import { tvZoom } from '../ui/tv';
import { fxBurst, fxTick } from '../game/burstfx';

// Online pushout match: the server is authoritative; this controller
//  - sends the local input at 30Hz, one packet per prediction step,
//  - PREDICTS the local hero with the same movement math (mirrors
//    server/src/sim.ts) and reconciles it with the server's `ack` — rewind to
//    the server state, replay the unconfirmed inputs (src/net/predict.ts),
//  - INTERPOLATES remote heroes an adaptive ~50-120ms behind the newest
//    snapshot, on the server's tick timeline (src/net/interp.ts SnapBuffer),
//  - plays events (ults / falls / outs) and the ring shrink.

const BASE_SPEED = 14;
const JUMP_V = 22;
const GRAVITY = 60;

export class OnlineMatch {
  private engine: Engine;
  private input: Input;
  private world!: World;
  private players: Player[] = [];
  private youSlot = 0;
  // TV mode: youSlot is -1 — a viewer with no hero, no input and no prediction.
  private spectator = false;
  private humans = new Set<number>();
  private ring = 30;
  private half = 30;
  private buf = new SnapBuffer<StateMsg>();
  private names: string[] = []; // banner label per slot: the player's name, or the hero for a bot
  private jumpQueued = false;
  private ultQueued = false;
  private predictJump = false; // jump press not yet shown by local prediction
  private ax = 0; // this frame's movement axes, unit-clamped like the server does
  private ay = 0;
  private clock = new RealClock();
  private view: Body = { x: 0, z: 0, vx: 0, vz: 0 };
  /** Mirror of the server's movement step (server/src/sim.ts move()) for the local hero. */
  private pred = new Predictor((b, ax, ay, dt) => {
    const p = this.players[this.youSlot];
    if (!p) return;
    const top = BASE_SPEED * speedMult(p.hero);
    const accel = top * 2.6;
    const sp0 = Math.hypot(b.vx, b.vz);
    if (p.freezeT <= 0) {
      b.vx += ax * accel * dt;
      b.vz += ay * accel * dt;
    }
    const retain = Math.pow(0.02, dt);
    b.vx *= retain;
    b.vz *= retain;
    // Soft speed limit — KEEP IN SYNC with physics.ts softSpeedLimit + server sim.ts.
    const lim = softSpeedLimit(top, sp0, dt);
    const sp = Math.hypot(b.vx, b.vz);
    if (sp > lim) {
      b.vx *= lim / sp;
      b.vz *= lim / sp;
    }
    b.x += b.vx * dt;
    b.z += b.vz * dt;
  });
  private running = false;
  private onFinish: (end: MatchEndMsg, youSlot: number) => void;

  constructor(engine: Engine, input: Input, onFinish: (end: MatchEndMsg, youSlot: number) => void) {
    this.engine = engine;
    this.input = input;
    this.onFinish = onFinish;
  }

  start(msg: MatchStartMsg) {
    const game = gameById(msg.gameId);
    const family = familyById(game.familyId);
    this.youSlot = msg.youSlot;
    this.spectator = msg.youSlot < 0;
    this.humans = new Set(msg.players.filter((pi) => !pi.bot).map((pi) => pi.slot));
    this.names = bannerNames(msg.players);
    this.half = 30;
    this.ring = 30;
    this.buf.reset();
    this.clock = new RealClock();

    this.engine.clearScene();
    this.world = buildWorld(this.engine.scene, family, game, this.half);
    this.engine.camera.frame(this.half, this.spectator ? tvZoom(1.0) : 1.0, { shape: game.shape });
    this.engine.post.setGrade(FAMILY_GRADE[family.id] ?? {});

    const is2v2 = msg.mode === '2v2';
    const TEAM_COLS = [0x4dc3ff, 0xff4d4d];
    this.players = msg.players.map((pi) => {
      const p = new Player(heroByKey(pi.heroKey), pi.slot === msg.youSlot, pi.slot, (pi.team % 2) as 0 | 1);
      p.dance = danceOf(pi.heroKey, pi.dance);
      const a = is2v2
        ? (pi.team === 0 ? Math.PI * 0.75 : -Math.PI * 0.25) + (pi.slot % 2) * (Math.PI / 5)
        : (pi.slot * Math.PI) / 2 + Math.PI / 4;
      p.x = Math.cos(a) * this.half * 0.5;
      p.z = Math.sin(a) * this.half * 0.5;
      p.lives = 3;
      p.buildRider(this.engine.scene);
      if (is2v2) {
        // Team colors on the ring + glow so sides read instantly.
        (p.ring.material as THREE.MeshBasicMaterial).color.setHex(TEAM_COLS[pi.team]);
        (p.glow.material as THREE.MeshBasicMaterial).color.setHex(TEAM_COLS[pi.team]);
      }
      return p;
    });

    HUD.makeHeads(this.players, 3);
    if (is2v2) {
      for (const p of this.players) {
        if (p.headEl) p.headEl.style.borderColor = '#' + TEAM_COLS[p.team].toString(16).padStart(6, '0');
      }
    }
    HUD.showHud(true);
    HUD.setObjective(is2v2 ? `${game.name} · 2 VS 2 · knock the other team off!` : `${game.name} · ONLINE · shove them off!`);
    HUD.beginOnline(game.id, this.players, { spectator: this.spectator, teams: is2v2 });
    if (!this.spectator) {
      this.input.setEnabled(true);
      this.input.setMode('float');
    }

    const me = this.players[this.youSlot];
    this.pred.reset(me?.x ?? 0, me?.z ?? 0);
    net.cb.onState = (m) => this.onState(m);
    net.cb.onMatchEnd = (m) => this.end(m);
    // Re-connected into this same game: forget what was buffered before the gap.
    net.cb.onResync = () => { this.buf.reset(); const y = this.players[this.youSlot]; this.pred.reset(y?.x ?? 0, y?.z ?? 0); };

    this.running = true;
    // Debug/testing hook: current player positions as plain data. `.net` (non-
    // enumerable-safe extra) says which server tick is on screen and what was
    // received, so a test can compare two devices tick for tick.
    (window as any).__ONLINE_DEBUG = () => Object.assign(
      this.players.map((p) => ({ slot: p.index, team: p.team, x: Math.round(p.x * 10) / 10, z: Math.round(p.z * 10) / 10, dead: p.dead })),
      { net: this.netDebug() },
    );
    SFX.unlock();
    SFX.start();
    if (!msg.resume) HUD.banner(game.name + '!', '#' + new THREE.Color(family.theme.trim).getHexString());
    this.engine.start((dt, elapsed) => this.tick(dt, elapsed));
  }

  /** Test / debug data: the tick on screen, exact rendered positions, and the last snapshots received. */
  private netDebug() {
    return {
      renderTick: this.buf.renderTick,
      newestTick: this.buf.newest?.tick ?? 0,
      delayMs: Math.round(this.buf.delayMs),
      youSlot: this.youSlot,
      predError: this.pred.lastError,
      unacked: this.pred.unacked,
      seq: this.pred.seq,
      pos: this.players.map((p) => [p.x, p.z]),
      dead: this.players.map((p) => p.dead),
      snaps: this.buf.snaps.map((s) => ({ tick: s.tick, pos: s.msg.players.map((q) => [q[0], q[1], q[2]]) })),
    };
  }

  private onState(m: StateMsg) {
    this.buf.push(m.tick, m);
    this.ring = m.ring;
    HUD.setClock(m.timeLeft);

    for (const ps of m.players) {
      const [slot, x, z, , , , lives, dead, freezeT, shieldT, cd] = ps;
      const p = this.players[slot];
      if (!p) continue;
      if (p.lives !== lives) {
        p.lives = lives;
        HUD.setScore(p, Math.max(lives, 0));
      }
      if (!p.dead && dead === 1) {
        p.dead = true;
        HUD.markDead(p);
        SFX.out();
        HUD.banner(p.you ? 'YOU ARE OUT!' : this.names[slot] + ' IS OUT!', '#FF4D4D');
      }
      p.freezeT = freezeT;
      p.shieldT = shieldT;
      if (p.you) {
        p.cd = cd;
        // Reconcile with the server: its position + velocity after input `ack`,
        // plus a replay of the inputs it has not confirmed yet.
        this.pred.reconcile(m.tick, m.ack, x, z, ps[3], ps[4]);
      }
    }

    for (const ev of m.events) {
      const p = this.players[ev.slot];
      if (!p) continue;
      if (ev.t === 'ult') {
        SFX.power();
        this.burst(p.x, p.z, p.hero.col, 16);
        this.engine.camera.shake(1.5);
        // The TV is the room's speakers: it voices every human player's ability.
        if (p.you || (this.spectator && this.humans.has(ev.slot))) characterVoice.ability(p.hero.key).catch(() => {});
        if (p.you) HUD.banner(p.hero.ultName.toUpperCase() + '!', p.hero.col);
      } else if (ev.t === 'fall') {
        SFX.fall();
        this.burst(p.x, p.z, p.hero.col, 18);
        this.engine.camera.shake(2);
        HUD.banner(p.you ? 'YOU FELL!' : this.names[ev.slot] + ' FELL!', p.hero.col);
        if (this.spectator) tvTaunt(p, this.players, this.names, this.humans);
        else koTaunt(p, this.players);
        // Slow-motion is cosmetic online (particles, effects): the server keeps
        // real time, and so do your own hero and the input stream (see tick()).
        this.engine.slowmo(p.you ? 0.4 : 0.5, p.you ? 0.6 : 0.4);
      }
    }
  }

  private tick(dt: number, elapsed: number) {
    if (!this.running) return;
    this.input.pollGamepad();
    if (this.input.takeJump()) { this.jumpQueued = true; this.predictJump = true; }
    if (this.input.takeAbility()) this.ultQueued = true;
    [this.ax, this.ay] = unitAxes(this.input.ax, this.input.ay);

    // Your own hero runs on REAL time, locked to the server's tick clock — not
    // on `dt`, which the engine slows down for a KO slow-motion and caps at low
    // frame rates. One input packet per 30 Hz prediction step (a viewer sends nothing).
    const real = this.clock.tick();
    if (!this.spectator) {
      this.pred.advance(real, this.buf.tickNow(), this.ax, this.ay, (seq) => {
        net.sendInput({
          seq,
          ax: this.ax,
          ay: this.ay,
          jump: this.jumpQueued || undefined,
          ult: this.ultQueued || undefined,
        });
        this.jumpQueued = false;
        this.ultQueued = false;
      });
      this.predictLocal(real);
    }
    this.interpolateRemotes();

    // Ring shrink visual.
    const s = this.ring / this.half;
    this.world.floorMesh.scale.setScalar(s);
    if (this.world.ringMesh) this.world.ringMesh.scale.set(s, s, 1);

    for (const p of this.players) {
      p.tickEffects(dt);
      p.group.visible = !p.dead;
      if (!p.dead) {
        p.group.position.set(p.x, p.y, p.z);
        p.bob(elapsed, p.index + p.x * 0.1);
      }
    }
    const you = this.players[this.youSlot];
    HUD.setAbilityHint(!you || you.dead ? '' : you.cd <= 0 ? 'ready' : '', you?.cd ?? 0);
    HUD.tickOnline(dt, this.engine.camera.cam, you);

    this.world.tick(dt);
    this.tickParts(dt);
  }

  /** Place the local hero: predicted ground position + its (locally shown) jump arc. */
  private predictLocal(dt: number) {
    const p = this.players[this.youSlot];
    if (!p || p.dead) return;
    this.pred.view(this.view);
    p.x = this.view.x;
    p.z = this.view.z;
    p.vx = this.view.vx;
    p.vz = this.view.vz;
    if (p.y > 0 || p.vy !== 0) {
      p.y += p.vy * dt;
      p.vy -= GRAVITY * dt;
      if (p.y <= 0) { p.y = 0; p.vy = 0; }
    }
    // The press is consumed here, not by the network send (which used to
    // clear it first, so the local hero rarely showed its own jump).
    if (this.predictJump && p.y <= 0 && p.freezeT <= 0) p.vy = JUMP_V;
    this.predictJump = false;
  }

  /** Render remote heroes ~50-120ms in the past, between two snapshots (by server tick). */
  private interpolateRemotes() {
    const s = this.buf.sample();
    if (!s) return;
    const { a, b, t } = s;
    for (const psB of b.players) {
      const slot = psB[0];
      if (slot === this.youSlot) continue;
      const p = this.players[slot];
      if (!p || p.dead) continue;
      const psA = a.players.find((q) => q[0] === slot) ?? psB;
      p.x = psA[1] + (psB[1] - psA[1]) * t;
      p.z = psA[2] + (psB[2] - psA[2]) * t;
      p.y = psA[5] + (psB[5] - psA[5]) * t;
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
    victoryWalk(this.engine, ranked, labels, { z: 8, dancers: teamWinners(m, this.players) }, () => this.onFinish(m, this.youSlot));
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
