import * as THREE from 'three';
import { setText, setCss, pct } from '../../ui/domcache';
import type { Player } from '../player';
import type { GameModule, MatchContext } from '../context';
import { setupRoster, tickRoster, rankBy } from '../freeroam';
import { SFX } from '../../core/audio';
import { setObjective } from '../../ui/hud';
import { tr } from '../../data/i18n';

// OLYMPIC SPRINT (Pirate Cove tier 4 slot — builds its own stadium). A 4-player
// FREE-FOR-ALL 200 m dash in a roaring modern Olympic stadium. Build speed by
// MASHING RUN with a good rhythm (steady taps beat frantic ones), and STEER
// left/right with the stick to run right up alongside a rival so you can PUNCH
// them flat. DASH is a short cooldown burst for the final straight. First across
// the line wins gold. Camera is a behind-and-above isometric chase that keeps
// all four runners framed and zooms in for the finish.

const LANE_X = [-8.25, -2.75, 2.75, 8.25];   // starting lane x per player
const START_Z = 100;
const FINISH_Z = -100;
const RACE_LEN = START_Z - FINISH_Z;         // 200 world units == 200 m
const TRACK_HALF = 12;                        // half track width (runners roam within)

// Run feel.
const MAX_SPEED = 12;      // top running speed (units/s). At 22 the 200 m took 13-16 s.
const OPT_RATE = 7;        // taps/sec that reaches top speed
const MAX_RATE = 11;
const MIN_TAP = 0.045;     // ignore taps closer than this (spam / corner+button dedupe)
const RATE_DECAY = 2.3;    // tap-rate falls when you stop tapping
const ACCEL = 5;           // how fast speed eases to the cadence target
const COMBO_MAX = 8;
const LATERAL_SPEED = 13;  // side-to-side steering speed

// Abilities.
const DASH_CD = 3.6;
const DASH_TIME = 0.55;
const DASH_ADD = 6;        // extra speed during a dash burst
const PUNCH_CD = 1.4;
const PUNCH_REACH = 5.5;   // z-distance to a rival you can punch
const PUNCH_X = 6.5;       // how far to the side a punch reaches
const KNOCK_TIME = 1.0;    // floored for 1 second
const RECOVER_INVULN = 0.6;

const COUNT_START = 3.2;
const TIME_CAP = 70;
const END_HOLD = 1.4;      // linger after you cross (fireworks) before results

interface FirePart { m: THREE.Mesh; vx: number; vy: number; vz: number; life: number; }

export class SprintGame implements GameModule {
  readonly stickMode = 'float' as const;   // stick = steer left/right between lanes
  title = 'Olympic Sprint';
  objective = '🏃 MASH RUN · STEER & PUNCH · DASH';

  private ctx!: MatchContext;
  private finished = false;

  // per-player race state (indexed by player.index 0..3)
  private speed = [0, 0, 0, 0];
  private tapRate = [0, 0, 0, 0];
  private combo = [0, 0, 0, 0];
  private lastTap = [-9, -9, -9, -9];
  private lastInt = [0.15, 0.15, 0.15, 0.15];
  private knockT = [0, 0, 0, 0];
  private dashT = [0, 0, 0, 0];
  private punchCd = [0, 0, 0, 0];
  private place = [0, 0, 0, 0];       // finishing position (1..4), 0 = still running
  private finishTime = [0, 0, 0, 0];
  private botAcc = [0, 0, 0, 0];
  private botInt = [0.15, 0.15, 0.15, 0.15];
  private botSkill = [0, 0, 0, 0];
  private xPos = [0, 0, 0, 0];        // free lateral position per runner
  private botTargetX = [0, 0, 0, 0];  // where each bot wants to be, side-to-side

  private raceT = 0;
  private countdown = COUNT_START;
  private countShown = 99;
  private finishCount = 0;
  private endT = 0;
  private finalCalled = false;

  // scenery hooks for per-frame life
  private leds: THREE.Mesh[] = [];
  private flame: THREE.Mesh | null = null;
  private flameLight: THREE.PointLight | null = null;
  private fire: FirePart[] = [];

  // UI
  private root!: HTMLElement;
  private timerEl!: HTMLElement;
  private rows: { fill: HTMLElement; rank: HTMLElement; row: HTMLElement }[] = [];
  private runBtn!: HTMLButtonElement;
  private punchBtn!: HTMLButtonElement;
  private dashBtn!: HTMLButtonElement;

  init(ctx: MatchContext) {
    this.ctx = ctx;
    this.title = ctx.game.name;
    this.finished = false;
    this.speed = [0, 0, 0, 0]; this.tapRate = [0, 0, 0, 0]; this.combo = [0, 0, 0, 0];
    this.lastTap = [-9, -9, -9, -9]; this.lastInt = [0.15, 0.15, 0.15, 0.15];
    this.knockT = [0, 0, 0, 0]; this.dashT = [0, 0, 0, 0]; this.punchCd = [0, 0, 0, 0];
    this.place = [0, 0, 0, 0]; this.finishTime = [0, 0, 0, 0];
    this.botAcc = [0, 0, 0, 0]; this.fire = []; this.leds = [];
    this.raceT = 0; this.countdown = COUNT_START; this.countShown = 99;
    this.finishCount = 0; this.endT = 0; this.finalCalled = false;

    // Warm stadium haze, far draw so the crowd fills the backdrop.
    ctx.scene.fog = new THREE.Fog(new THREE.Color(0x9fc4e8).getHex(), 150, 420);
    ctx.scene.add(new THREE.AmbientLight(0xfff2e0, 0.7));
    // Sky/ground fill so the packed stands stay bright and colourful all round.
    ctx.scene.add(new THREE.HemisphereLight(0xbfe0ff, 0x3a5a3a, 0.6));

    this.buildStadium();
    setupRoster(ctx, '', 0.5);

    ctx.players.forEach((p, i) => {
      p.x = LANE_X[i]; p.z = START_Z; p.y = 0; p.vx = 0; p.vz = 0;
      p.dead = false; p.fallen = false; p.sitting = false; p.riding = false;
      p.standFacing = Math.PI;           // face down the track (away from camera)
      p.dashCd = 0; p.invulnT = 0;
      this.xPos[i] = LANE_X[i]; this.botTargetX[i] = LANE_X[i];
      if (i > 0) {
        this.botSkill[i] = Math.min(1.06, 0.72 + ctx.diff.cap * 0.3 + (Math.random() * 0.14 - 0.05));
        this.botInt[i] = 1 / (OPT_RATE * this.botSkill[i]);
        this.botAcc[i] = Math.random() * this.botInt[i];
      }
    });

    this.buildUI();
    setObjective(this.objective);
    ctx.fx.banner('🏟️ ON YOUR MARKS…', '#FFD23F');
  }

  // --- input ------------------------------------------------------------------
  // The whole bottom-right corner (RUN button) taps run; PUNCH / DASH are their
  // own buttons placed outside that corner.
  ability() { this.runTap(0); }
  jump() { this.runTap(0); }

  private runTap(i: number) {
    if (this.finished || this.countdown > 0 || this.place[i] > 0 || this.knockT[i] > 0) return;
    const now = this.raceT;
    const interval = now - this.lastTap[i];
    if (interval < MIN_TAP) return;   // throttle: caps spam + dedupes corner+button
    this.lastTap[i] = now;
    const inst = Math.min(MAX_RATE, 1 / Math.max(interval, 0.05));
    this.tapRate[i] = this.tapRate[i] * 0.55 + inst * 0.45;
    // Steady rhythm builds a combo; erratic tapping erodes it.
    if (Math.abs(interval - this.lastInt[i]) < 0.05) this.combo[i] = Math.min(COMBO_MAX, this.combo[i] + 1);
    else this.combo[i] = Math.max(0, this.combo[i] - 2);
    this.lastInt[i] = interval;
    this.speed[i] = Math.min(this.speedCap(i), this.speed[i] + 0.5); // snappy nudge
    if (i === 0) {
      SFX.tick();
      if (this.runBtn) { this.runBtn.style.transform = 'scale(0.93)'; setTimeout(() => this.runBtn && (this.runBtn.style.transform = ''), 70); }
    }
  }

  private speedCap(i: number) { return this.dashT[i] > 0 ? MAX_SPEED + DASH_ADD : MAX_SPEED; }

  private dash(i = 0) {
    if (this.finished || this.countdown > 0 || this.place[i] > 0 || this.knockT[i] > 0) return;
    const p = this.ctx.players[i];
    if (p.dashCd > 0) return;
    p.dashCd = DASH_CD;
    this.dashT[i] = DASH_TIME;
    this.speed[i] = Math.min(MAX_SPEED + DASH_ADD, this.speed[i] + DASH_ADD);
    SFX.power();
    this.ctx.fx.burst(p.x, p.z, p.hero.col, 10);
    if (i === 0) { this.ctx.fx.banner('💨 DASH!', '#7CF07C'); this.ctx.fx.shake(0.6); }
  }

  private punch(i = 0) {
    if (this.finished || this.countdown > 0 || this.place[i] > 0 || this.knockT[i] > 0 || this.punchCd[i] > 0) return;
    this.punchCd[i] = PUNCH_CD;
    const me = this.ctx.players[i];
    // Punch whoever is physically ALONGSIDE you (within arm's reach to the side
    // and roughly level), closest first — no lane restriction, since runners now
    // roam freely across the track.
    let target: Player | null = null; let best = Infinity;
    for (const o of this.ctx.players) {
      if (o.index === i) continue;
      if (this.place[o.index] > 0 || this.knockT[o.index] > 0 || o.invulnT > 0) continue;
      const dz = Math.abs(me.z - o.z), dx = Math.abs(me.x - o.x);
      if (dz > PUNCH_REACH || dx > PUNCH_X) continue;
      const d = dz + dx;
      if (d < best) { best = d; target = o; }
    }
    if (target) {
      this.knockDown(target, i);
    } else if (i === 0) {
      SFX.bump();
      if (this.punchBtn) { this.punchBtn.style.transform = 'scale(0.9)'; setTimeout(() => this.punchBtn && (this.punchBtn.style.transform = ''), 90); }
    }
  }

  private knockDown(o: Player, by: number) {
    const j = o.index;
    this.knockT[j] = KNOCK_TIME;
    this.speed[j] *= 0.15;
    this.tapRate[j] *= 0.3;
    this.combo[j] = 0;
    o.fallen = true;
    SFX.hit();
    this.ctx.fx.burst(o.x, o.z + 1, '#FFD23F', 16);
    this.ctx.fx.shake(1.3);
    if (by === 0) this.ctx.fx.banner('👊 KNOCKED DOWN!', '#FF5A5A');
    else if (j === 0) this.ctx.fx.banner('😵 You got floored!', '#FF5A5A');
  }

  // --- tick -------------------------------------------------------------------
  tick(dt: number, elapsed: number) {
    if (this.finished) return;
    const ctx = this.ctx;

    // Countdown 3·2·1·GO before the gun.
    if (this.countdown > 0) {
      this.countdown -= dt;
      const n = Math.ceil(this.countdown);
      if (n !== this.countShown) {
        this.countShown = n;
        if (n > 0) { ctx.fx.banner(String(n), '#FFD23F'); SFX.tick(); }
      }
      if (this.countdown <= 0) { ctx.fx.banner('GO! 🔫', '#7CF07C'); SFX.gem(); }
      this.syncRunners(dt, elapsed);
      this.aimCamera(elapsed);
      this.animScenery(dt);
      tickRoster(ctx, dt, elapsed);
      return;
    }

    this.raceT += dt;

    // Cooldowns / timers.
    for (let i = 0; i < 4; i++) {
      this.punchCd[i] = Math.max(0, this.punchCd[i] - dt);
      this.dashT[i] = Math.max(0, this.dashT[i] - dt);
      const p = ctx.players[i];
      p.dashCd = Math.max(0, p.dashCd - dt);
      if (this.knockT[i] > 0) {
        this.knockT[i] -= dt;
        if (this.knockT[i] <= 0) { p.fallen = false; p.invulnT = RECOVER_INVULN; }
      }
    }

    // Bots auto-tap + fight.
    for (let i = 1; i < 4; i++) this.tickBot(i, dt);

    // Advance every runner from its current speed.
    for (let i = 0; i < 4; i++) this.advance(i, dt);

    this.syncRunners(dt, elapsed);
    this.aimCamera(elapsed);
    this.animScenery(dt);
    this.updateUI();
    tickRoster(ctx, dt, elapsed);

    // Final-straight drama: leader inside the last 18 m.
    if (!this.finalCalled && this.leaderDist() >= RACE_LEN - 18) {
      this.finalCalled = true;
      ctx.fx.banner('🔥 FINAL SPRINT!', '#FFD23F');
      SFX.win();
    }

    // End: you crossed, everyone crossed, or the clock ran out.
    if (this.endT > 0) {
      this.endT -= dt;
      if (this.endT <= 0) return this.doFinish();
    } else if (this.place[0] > 0 || this.finishCount >= 4 || this.raceT >= TIME_CAP) {
      this.endT = END_HOLD;
      this.spawnFireworks();
    }
  }

  private advance(i: number, dt: number) {
    const p = this.ctx.players[i];
    if (this.place[i] > 0) { p.vz = 0; p.x = this.xPos[i]; return; }
    // Lateral steering: you drive it with the stick, bots ease toward a target.
    if (i === 0) this.xPos[0] += this.ctx.input.ax * LATERAL_SPEED * dt;
    else this.xPos[i] += (this.botTargetX[i] - this.xPos[i]) * Math.min(1, 4 * dt);
    this.xPos[i] = Math.max(-TRACK_HALF + 1, Math.min(TRACK_HALF - 1, this.xPos[i]));

    if (this.knockT[i] > 0) {
      this.speed[i] += (0 - this.speed[i]) * 5 * dt;   // slump to a stop while down
      p.vz = -this.speed[i]; p.x = this.xPos[i];
      p.z -= this.speed[i] * dt;
      return;
    }
    // Cadence → target speed. Tap-rate decays, so you must keep tapping.
    this.tapRate[i] = Math.max(0, this.tapRate[i] - this.tapRate[i] * RATE_DECAY * dt);
    const cap = this.speedCap(i);
    const rhythmMul = 1 + (this.combo[i] / COMBO_MAX) * 0.22;
    let target = MAX_SPEED * Math.min(1, this.tapRate[i] / OPT_RATE) * rhythmMul;
    if (this.dashT[i] > 0) target += DASH_ADD;
    target = Math.min(target, cap);
    this.speed[i] += (target - this.speed[i]) * ACCEL * dt;
    this.speed[i] = Math.min(this.speed[i], cap);
    // Run forward (toward −z).
    p.z -= this.speed[i] * dt;
    p.vz = -this.speed[i]; p.vx = 0; p.x = this.xPos[i];
    if (p.z <= FINISH_Z) this.crossLine(i);
  }

  private crossLine(i: number) {
    const p = this.ctx.players[i];
    p.z = FINISH_Z;
    this.place[i] = ++this.finishCount;
    this.finishTime[i] = this.raceT;
    const label = ['🥇 1st!', '🥈 2nd', '🥉 3rd', '4th'][this.place[i] - 1];
    if (i === 0) {
      SFX.win();
      this.ctx.fx.banner(this.place[i] === 1 ? '🥇 GOLD! You win!' : `You finish ${label}`, this.place[i] === 1 ? '#FFD23F' : '#4DC3FF');
    } else if (this.place[i] === 1) {
      this.ctx.fx.banner('🏁 ' + p.hero.name + ' takes the lead line!', '#ff7a3a');
    }
    this.ctx.fx.burst(p.x, 1, p.hero.col, 20);
  }

  private tickBot(i: number, dt: number) {
    if (this.place[i] > 0 || this.knockT[i] > 0) return;
    const p = this.ctx.players[i];
    // Tap the run on the bot's cadence, with jitter so its rhythm isn't perfect.
    this.botAcc[i] += dt;
    if (this.botAcc[i] >= this.botInt[i]) {
      this.botAcc[i] = 0;
      this.botInt[i] = (1 / (OPT_RATE * this.botSkill[i])) * (0.82 + Math.random() * 0.36);
      this.runTap(i);
    }
    // Steer: hunt the nearest rival that's roughly level (to line up a punch),
    // otherwise drift back toward this runner's own lane.
    let prey: Player | null = null; let bestDz = 14;
    for (const o of this.ctx.players) {
      if (o.index === i || this.place[o.index] > 0) continue;
      const dz = Math.abs(o.z - p.z);
      if (dz < bestDz) { bestDz = dz; prey = o; }
    }
    this.botTargetX[i] = prey ? prey.x : LANE_X[i];

    // Punch a rival who's alongside.
    if (this.punchCd[i] <= 0) {
      for (const o of this.ctx.players) {
        if (o.index === i || this.place[o.index] > 0 || this.knockT[o.index] > 0 || o.invulnT > 0) continue;
        if (Math.abs(o.z - p.z) < PUNCH_REACH && Math.abs(o.x - p.x) < PUNCH_X && Math.random() < (0.7 + this.ctx.diff.cap) * dt) {
          this.punch(i); break;
        }
      }
    }
    // Dash whenever it is ready, after a short human-like delay (about 1.4 /
    // 1.0 / 0.8 / 0.7 s by difficulty). Bots used to dash only when 12 m behind
    // the leader, and then rarely, so a player who simply pressed DASH on
    // cooldown won 9 races in 10.
    if (p.dashCd <= 0 && Math.random() < (0.2 + this.ctx.diff.cap * 1.3) * dt) this.dash(i);
  }

  private leaderZ() { return Math.min(...this.ctx.players.map((p) => p.z)); }
  private leaderDist() { return START_Z - this.leaderZ(); }

  // --- runners / camera / scenery --------------------------------------------
  private syncRunners(_dt: number, _elapsed: number) {
    for (let i = 0; i < 4; i++) {
      const p = this.ctx.players[i];
      p.x = this.xPos[i];
      if (this.place[i] === 0 && this.knockT[i] <= 0) p.standFacing = Math.PI;
    }
  }

  private aimCamera(_elapsed: number) {
    // Follow the pack: sit behind the last runner, look toward the finish. Zoom
    // in a touch as the leader nears the tape.
    const zs = this.ctx.players.map((p) => p.z);
    const avg = zs.reduce((a, b) => a + b, 0) / 4;
    const packZ = avg * 0.6 + Math.min(...zs) * 0.4;   // bias slightly toward the leader
    const closing = Math.max(0, Math.min(1, (this.leaderDist() - (RACE_LEN - 24)) / 24));
    const dist = 37 - closing * 7;
    const height = 29 - closing * 4;
    this.ctx.camera.chaseBehind(0, 1.4, packZ, Math.PI, dist, height);
  }

  private animScenery(dt: number) {
    const t = performance.now() / 1000;
    for (const led of this.leds) {
      const m = led.material as THREE.MeshStandardMaterial;
      m.emissiveIntensity = 0.7 + Math.sin(t * 2 + led.position.x) * 0.25;
    }
    if (this.flame) { const s = 1 + Math.sin(t * 9) * 0.12; this.flame.scale.set(s, 1 + Math.sin(t * 7) * 0.18, s); }
    if (this.flameLight) this.flameLight.intensity = 1.4 + Math.sin(t * 11) * 0.4;
    // Firework particles.
    if (this.fire.length) {
      this.fire = this.fire.filter((f) => {
        f.life -= dt * 0.8;
        if (f.life <= 0) { this.ctx.scene.remove(f.m); return false; }
        f.m.position.x += f.vx * dt; f.m.position.y += f.vy * dt; f.m.position.z += f.vz * dt;
        f.vy -= 22 * dt;
        (f.m.material as THREE.MeshBasicMaterial).opacity = Math.max(0, f.life);
        return true;
      });
    }
  }

  private spawnFireworks() {
    for (let b = 0; b < 4; b++) {
      const cx = (Math.random() - 0.5) * 40;
      const cz = FINISH_Z - 6 - Math.random() * 20;
      const cy = 26 + Math.random() * 12;
      const col = new THREE.Color().setHSL(Math.random(), 0.9, 0.6).getHex();
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2, sp = 6 + Math.random() * 6;
        const m = new THREE.Mesh(new THREE.SphereGeometry(0.5, 6, 6),
          new THREE.MeshBasicMaterial({ color: col, transparent: true }));
        m.position.set(cx, cy, cz);
        this.ctx.scene.add(m);
        this.fire.push({ m, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.6 + 3, vz: Math.sin(a) * sp * 0.5, life: 1 });
      }
    }
    SFX.win();
  }

  // --- stadium ----------------------------------------------------------------
  private buildStadium() {
    const scene = this.ctx.scene;
    const midZ = (START_Z + FINISH_Z) / 2;
    const trackLen = RACE_LEN + 40;

    // Running track (red) + darker run-off aprons.
    const track = new THREE.Mesh(new THREE.PlaneGeometry(TRACK_HALF * 2, trackLen),
      new THREE.MeshStandardMaterial({ color: 0xb8402a, roughness: 0.95 }));
    track.rotation.x = -Math.PI / 2; track.position.set(0, 0.02, midZ); track.receiveShadow = true; scene.add(track);

    // Lane lines (5 white stripes) running the length of the track.
    for (let l = 0; l <= 4; l++) {
      const x = -TRACK_HALF + (l / 4) * TRACK_HALF * 2;
      const line = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.05, trackLen - 4),
        new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7 }));
      line.position.set(x, 0.08, midZ); scene.add(line);
    }

    // Start line + starting blocks + lane numbers.
    const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7 });
    const startLine = new THREE.Mesh(new THREE.BoxGeometry(TRACK_HALF * 2, 0.06, 0.7), white);
    startLine.position.set(0, 0.09, START_Z + 2); scene.add(startLine);
    for (let i = 0; i < 4; i++) {
      const block = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.6, 1.4),
        new THREE.MeshStandardMaterial({ color: 0x2a2f3a, roughness: 0.6 }));
      block.position.set(LANE_X[i], 0.3, START_Z + 3.2); block.rotation.x = -0.5; scene.add(block);
      const num = this.textSprite(String(i + 1), '#ffffff', 74);
      num.scale.set(2.6, 2.6, 1); num.position.set(LANE_X[i], 2.2, START_Z + 5.5); scene.add(num);
    }
    // "200 M" painted flat on the track (a decal, not a billboard).
    const bigM = new THREE.Mesh(new THREE.PlaneGeometry(16, 5), this.decalMat('200 M'));
    bigM.rotation.x = -Math.PI / 2; bigM.rotation.z = Math.PI; bigM.position.set(0, 0.11, START_Z - 12); scene.add(bigM);

    // Finish line (checkered) + finish gate.
    this.buildFinishGate();

    // Green infield / outfield base beyond the aprons.
    for (const s of [-1, 1]) {
      const grass = new THREE.Mesh(new THREE.PlaneGeometry(60, trackLen + 30),
        new THREE.MeshStandardMaterial({ color: 0x2f6a34, roughness: 1 }));
      grass.rotation.x = -Math.PI / 2; grass.position.set(s * (TRACK_HALF + 32), -0.02, midZ); scene.add(grass);
    }

    // Trackside ad boards (blue "BASH ARENA") along both sides.
    const adTex = this.adTexture();
    for (const s of [-1, 1]) {
      const board = new THREE.Mesh(new THREE.BoxGeometry(0.6, 2.4, trackLen),
        new THREE.MeshStandardMaterial({ map: this.adMap(adTex, trackLen), color: 0xffffff, roughness: 0.6 }));
      board.position.set(s * (TRACK_HALF + 0.8), 1.3, midZ); board.castShadow = true; scene.add(board);
    }

    // Raked side stands packed with crowd, plus a big end stand behind the finish.
    this.buildStand(TRACK_HALF + 2, 46, START_Z + 14, FINISH_Z - 14, 'x+');
    this.buildStand(-(TRACK_HALF + 2), -46, START_Z + 14, FINISH_Z - 14, 'x-');
    this.buildEndStand();

    // Flags along the top of the side stands.
    this.buildFlags();

    // Corner floodlight towers.
    for (const sx of [-1, 1]) for (const sz of [START_Z + 12, FINISH_Z - 12]) this.buildFloodlight(sx * 40, sz);

    // Olympic cauldron by the finish.
    this.buildCauldron(-18, FINISH_Z - 2);
  }

  private buildFinishGate() {
    const scene = this.ctx.scene;
    // Checkered finish line painted across the track.
    const cols = 12;
    for (let r = 0; r < 3; r++) for (let c = 0; c < cols; c++) {
      const tile = new THREE.Mesh(new THREE.PlaneGeometry(TRACK_HALF * 2 / cols, 1.1),
        new THREE.MeshStandardMaterial({ color: (r + c) % 2 ? 0x111111 : 0xffffff, roughness: 0.7 }));
      tile.rotation.x = -Math.PI / 2;
      tile.position.set(-TRACK_HALF + (c + 0.5) * (TRACK_HALF * 2 / cols), 0.09, FINISH_Z + r * 1.1 - 1.1);
      scene.add(tile);
    }
    // Gate posts + top beam.
    const postMat = new THREE.MeshStandardMaterial({ color: 0x2f6bd8, roughness: 0.5, metalness: 0.3, emissive: 0x102a55, emissiveIntensity: 0.4 });
    for (const s of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.9, 12, 10), postMat);
      post.position.set(s * (TRACK_HALF + 1.5), 6, FINISH_Z); post.castShadow = true; scene.add(post);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(TRACK_HALF * 2 + 5, 2.4, 1.6), postMat);
    beam.position.set(0, 11.4, FINISH_Z); scene.add(beam);
    // Checkered banner strip under the beam.
    const bcols = 20;
    for (let r = 0; r < 2; r++) for (let c = 0; c < bcols; c++) {
      const tile = new THREE.Mesh(new THREE.PlaneGeometry((TRACK_HALF * 2 + 4) / bcols, 0.9),
        new THREE.MeshStandardMaterial({ color: (r + c) % 2 ? 0xffffff : 0x111111, side: THREE.DoubleSide }));
      tile.position.set(-(TRACK_HALF + 2) + (c + 0.5) * ((TRACK_HALF * 2 + 4) / bcols), 10.4 - r * 0.9, FINISH_Z - 0.9);
      scene.add(tile);
    }
    const label = this.textSprite('FINISH', '#ffffff', 84);
    label.scale.set(12, 3, 1); label.position.set(0, 11.4, FINISH_Z - 1); scene.add(label);
    // Two LED screens flanking the gate.
    for (const s of [-1, 1]) {
      const led = new THREE.Mesh(new THREE.PlaneGeometry(9, 5),
        new THREE.MeshStandardMaterial({ map: this.ledTexture(), emissive: 0xffffff, emissiveIntensity: 0.8, emissiveMap: this.ledTexture(), color: 0x111111 }));
      led.position.set(s * (TRACK_HALF + 8), 9, FINISH_Z - 0.5); led.rotation.y = -s * 0.5; scene.add(led);
      this.leds.push(led);
    }
  }

  private buildStand(xInner: number, xOuter: number, z0: number, z1: number, tag: string) {
    const scene = this.ctx.scene;
    const yb = 2.6, yt = 34;
    // Raked seating (inner-bottom → outer-top): a dark tiered base with REAL
    // instanced spectators standing on it.
    const a = new THREE.Vector3(xInner, yb, z0), b = new THREE.Vector3(xInner, yb, z1);
    const c = new THREE.Vector3(xOuter, yt, z0), d = new THREE.Vector3(xOuter, yt, z1);
    const zlen = Math.abs(z1 - z0);
    scene.add(this.quad(a, b, d, c, this.seatMat()));
    this.crowdOnRect(a, b, c, d, 8, Math.max(8, Math.round(zlen / 3.2)));
    // Front wall below the seating.
    const wall = new THREE.Mesh(new THREE.BoxGeometry(0.8, yb, zlen),
      new THREE.MeshStandardMaterial({ color: 0x223a6a, roughness: 0.7, emissive: 0x0a1830, emissiveIntensity: 0.3 }));
    wall.position.set(xInner, yb / 2, (z0 + z1) / 2); scene.add(wall);
    // Simple roof lip along the top.
    const roof = new THREE.Mesh(new THREE.BoxGeometry(6, 0.8, zlen),
      new THREE.MeshStandardMaterial({ color: 0x39435a, roughness: 0.6, metalness: 0.3 }));
    roof.position.set(xOuter - 1, yt + 1.5, (z0 + z1) / 2); roof.rotation.z = tag === 'x+' ? 0.15 : -0.15; scene.add(roof);
  }

  private buildEndStand() {
    const scene = this.ctx.scene;
    const z0 = FINISH_Z - 10, z1 = FINISH_Z - 42;
    const yb = 3, yt = 38, xhalf = 52;
    const a = new THREE.Vector3(-xhalf, yb, z0), b = new THREE.Vector3(xhalf, yb, z0);
    const c = new THREE.Vector3(-xhalf, yt, z1), d = new THREE.Vector3(xhalf, yt, z1);
    scene.add(this.quad(a, b, d, c, this.seatMat()));
    this.crowdOnRect(a, b, c, d, 8, 34);
    // A giant LED screen high on the end stand.
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(30, 12),
      new THREE.MeshStandardMaterial({ map: this.ledTexture(), emissive: 0xffffff, emissiveIntensity: 0.8, emissiveMap: this.ledTexture(), color: 0x111111 }));
    screen.position.set(0, 24, z1 + 6); screen.rotation.x = 0.2; scene.add(screen);
    this.leds.push(screen);
  }

  private buildFlags() {
    const scene = this.ctx.scene;
    const cols = [0x4dc3ff, 0xff4da6, 0xffd23f, 0x7cf07c, 0xb06bff, 0xff7a3a];
    for (const s of [-1, 1]) {
      for (let z = START_Z + 6; z > FINISH_Z - 6; z -= 16) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 6, 6),
          new THREE.MeshStandardMaterial({ color: 0xdddddd, roughness: 0.5 }));
        pole.position.set(s * 47, 36, z); scene.add(pole);
        const flag = new THREE.Mesh(new THREE.PlaneGeometry(3, 1.8),
          new THREE.MeshStandardMaterial({ color: cols[Math.floor(Math.random() * cols.length)], roughness: 0.7, side: THREE.DoubleSide }));
        flag.position.set(s * (47 + 1.6), 38, z); scene.add(flag);
      }
    }
  }

  private buildFloodlight(x: number, z: number) {
    const scene = this.ctx.scene;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.9, 46, 8),
      new THREE.MeshStandardMaterial({ color: 0x4a5464, roughness: 0.7, metalness: 0.4 }));
    pole.position.set(x, 23, z); scene.add(pole);
    const bank = new THREE.Mesh(new THREE.BoxGeometry(7, 4, 1),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2d0, emissiveIntensity: 0.9 }));
    bank.position.set(x, 46, z); bank.lookAt(0, 0, (START_Z + FINISH_Z) / 2); scene.add(bank);
  }

  private buildCauldron(x: number, z: number) {
    const scene = this.ctx.scene;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 1.2, 10, 8),
      new THREE.MeshStandardMaterial({ color: 0xbfc6d0, roughness: 0.4, metalness: 0.6 }));
    stem.position.set(x, 5, z); scene.add(stem);
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 1.2, 2.2, 12),
      new THREE.MeshStandardMaterial({ color: 0x8a6a3a, roughness: 0.5, metalness: 0.5 }));
    bowl.position.set(x, 11, z); scene.add(bowl);
    this.flame = new THREE.Mesh(new THREE.ConeGeometry(1.8, 4.5, 10),
      new THREE.MeshBasicMaterial({ color: 0xff8a1e }));
    this.flame.position.set(x, 14, z); scene.add(this.flame);
    this.flameLight = new THREE.PointLight(0xff9030, 1.6, 60);
    this.flameLight.position.set(x, 15, z); scene.add(this.flameLight);
  }

  // --- geometry / texture helpers --------------------------------------------
  private quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, mat: THREE.Material): THREE.Mesh {
    // Two triangles a-b-c, a-c-d with a full 0..1 UV so the material's repeat tiles.
    const pos = new Float32Array([a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, d.x, d.y, d.z]);
    const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; return m;
  }

  private seatMat(): THREE.MeshStandardMaterial {
    // Dark tiered seating base the spectators stand on.
    return new THREE.MeshStandardMaterial({ color: 0x232b44, roughness: 1, side: THREE.DoubleSide });
  }

  // Fill a raked rectangle (corners a=inner/bottom-left, b=inner/bottom-right,
  // c=outer/top-left, d=outer/top-right) with rows×cols instanced spectators:
  // a coloured capsule body + a skin-tone head each, in one draw call per part.
  // Cheap enough for thousands of fans; no shadows (perf).
  private crowdOnRect(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, rows: number, cols: number) {
    const scene = this.ctx.scene;
    const n = rows * cols;
    const bodyGeo = new THREE.CapsuleGeometry(0.5, 1.0, 3, 6);
    const headGeo = new THREE.SphereGeometry(0.42, 6, 6);
    const bodies = new THREE.InstancedMesh(bodyGeo, new THREE.MeshStandardMaterial({ roughness: 0.9 }), n);
    const heads = new THREE.InstancedMesh(headGeo, new THREE.MeshStandardMaterial({ roughness: 0.9 }), n);
    bodies.castShadow = false; heads.castShadow = false;
    const cloth = ['#ff5a5a', '#4dc3ff', '#ffd23f', '#7cf07c', '#b06bff', '#ff7a3a', '#ffffff', '#2f6bd8', '#e8e8e8', '#d84550', '#38c9a0'];
    const skin = ['#f2cda2', '#d9a06a', '#a06a40', '#ffe0b8', '#8a5a34'];
    const m = new THREE.Matrix4(); const col = new THREE.Color();
    const bottom = new THREE.Vector3(), top = new THREE.Vector3(), pos = new THREE.Vector3();
    let k = 0;
    for (let r = 0; r < rows; r++) {
      const u = (r + 0.5) / rows;
      for (let cix = 0; cix < cols; cix++) {
        const v = (cix + 0.5) / cols;
        bottom.copy(a).lerp(b, v);
        top.copy(c).lerp(d, v);
        pos.copy(bottom).lerp(top, u);
        pos.x += (Math.random() - 0.5) * 1.1;
        pos.z += (Math.random() - 0.5) * 1.4;
        const s = 0.85 + Math.random() * 0.4;
        m.makeScale(s, s, s); m.setPosition(pos.x, pos.y + 1.0 * s, pos.z);
        bodies.setMatrixAt(k, m); bodies.setColorAt(k, col.set(cloth[(Math.random() * cloth.length) | 0]));
        m.setPosition(pos.x, pos.y + 2.05 * s, pos.z);
        heads.setMatrixAt(k, m); heads.setColorAt(k, col.set(skin[(Math.random() * skin.length) | 0]));
        k++;
      }
    }
    bodies.instanceMatrix.needsUpdate = true; heads.instanceMatrix.needsUpdate = true;
    scene.add(bodies); scene.add(heads);
  }

  private decalMat(txt: string): THREE.MeshBasicMaterial {
    const c = document.createElement('canvas'); c.width = 512; c.height = 160;
    const x = c.getContext('2d')!;
    x.font = '900 120px Bungee, system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillStyle = 'rgba(255,255,255,0.8)'; x.fillText(txt, 256, 88);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
  }

  private adTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas'); c.width = 512; c.height = 128;
    const x = c.getContext('2d')!;
    x.fillStyle = '#1f3f8a'; x.fillRect(0, 0, 512, 128);
    x.fillStyle = '#ffd23f'; x.font = '900 66px Bungee, system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText('BASH ARENA', 256, 68);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }
  private adMap(tex: THREE.CanvasTexture, len: number): THREE.CanvasTexture {
    const t = tex.clone(); t.needsUpdate = true; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(Math.max(1, Math.round(len / 18)), 1); return t;
  }

  private ledTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas'); c.width = 256; c.height = 128;
    const x = c.getContext('2d')!;
    const grd = x.createLinearGradient(0, 0, 256, 128);
    grd.addColorStop(0, '#1636a0'); grd.addColorStop(1, '#3a1a7a');
    x.fillStyle = grd; x.fillRect(0, 0, 256, 128);
    x.fillStyle = '#ffd23f'; x.font = '900 40px Bungee, system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText('BASH', 128, 48); x.fillText('ARENA', 128, 92);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; return tex;
  }

  private textSprite(txt: string, fill: string, px: number): THREE.Sprite {
    const c = document.createElement('canvas'); c.width = 512; c.height = 160;
    const x = c.getContext('2d')!;
    x.font = `900 ${px}px Bungee, system-ui, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.lineWidth = 10; x.strokeStyle = '#12142e'; x.strokeText(txt, 256, 84);
    x.fillStyle = fill; x.fillText(txt, 256, 84);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    sp.scale.set(8, 2.5, 1); return sp;
  }

  // --- HUD --------------------------------------------------------------------
  private buildUI() {
    document.getElementById('spUI')?.remove();
    const ui = document.createElement('div');
    ui.id = 'spUI';
    ui.style.cssText = 'position:fixed;inset:0;z-index:8;pointer-events:none;font-family:Bungee,system-ui,sans-serif;';
    // Progress panel (top-left) + timer (top-centre).
    let rowsHtml = '';
    const cols = ['#4DC3FF', '#ff7a3a', '#b06bff', '#ff4da6'];
    for (let i = 0; i < 4; i++) {
      rowsHtml += `<div class="sprow" data-i="${i}" style="display:flex;align-items:center;gap:6px;margin:3px 0;opacity:.96;">
        <span style="width:16px;text-align:center;color:#fff;font-size:12px;">${i + 1}</span>
        <div style="position:relative;width:120px;height:13px;background:rgba(10,18,40,.6);border-radius:7px;overflow:hidden;border:1px solid rgba(255,255,255,.25);">
          <div class="fill" style="position:absolute;left:0;top:0;bottom:0;width:0%;background:${cols[i]};"></div>
        </div>
        <span class="rk" style="width:34px;color:#fff;font-size:12px;">–</span></div>`;
    }
    ui.innerHTML = `
      <div class="hudBand dockL" style="background:rgba(10,18,40,.42);padding:8px 10px;border-radius:12px;">
        <div style="color:#FFD23F;font-size:12px;margin-bottom:3px;">🏁 ${tr('200 M SPRINT')}</div>${rowsHtml}</div>
      <div id="spTimer" style="position:fixed;top:64px;left:50%;transform:translateX(-50%);color:#2EF2FF;font-size:22px;
        background:rgba(13,16,38,.8);border-radius:12px;padding:3px 14px;letter-spacing:1px;white-space:nowrap;">00:00.00</div>
      <button id="spDash" data-nostick class="ctl ctlL" data-key="alt2" style="pointer-events:auto;--l:22px;--b:30px;">💨<br>${tr('DASH')}</button>
      <button id="spPunch" data-nostick class="ctl ctlR" data-key="alt1" style="pointer-events:auto;--r:36px;--b:166px;">👊<br>${tr('PUNCH')}</button>
      <button id="spRun" data-nostick class="ctl ctlR" style="pointer-events:auto;--r:22px;--b:22px;">🏃<br>${tr('RUN')}</button>`;
    document.body.appendChild(ui);
    // The race timer above IS this game's clock: hide the unused global one it
    // used to sit on top of (the next match's showHud() brings it back).
    document.getElementById('clock')?.classList.add('hidden');
    this.root = ui;
    this.timerEl = ui.querySelector('#spTimer')!;
    this.rows = Array.from(ui.querySelectorAll('.sprow')).map((row) => ({
      row: row as HTMLElement,
      fill: row.querySelector('.fill') as HTMLElement,
      rank: row.querySelector('.rk') as HTMLElement,
    }));
    // Mark the local player's row.
    this.rows[0].row.style.outline = '2px solid #FFD23F'; this.rows[0].row.style.borderRadius = '8px';
    this.rows[0].rank.textContent = tr('YOU');

    const round = 'font-family:Bungee,system-ui,sans-serif;border:none;color:#12142e;cursor:pointer;box-shadow:0 6px 0 rgba(0,0,0,.35);touch-action:none;user-select:none;text-align:center;line-height:1.05;border-radius:50%;';
    this.runBtn = ui.querySelector('#spRun')!;
    this.punchBtn = ui.querySelector('#spPunch')!;
    this.dashBtn = ui.querySelector('#spDash')!;
    this.runBtn.style.cssText += round + 'width:132px;height:132px;font-size:22px;background:#3bd45a;color:#08320f;';
    this.punchBtn.style.cssText += round + 'width:104px;height:104px;font-size:17px;background:#ff4d4d;color:#3a0808;';
    this.dashBtn.style.cssText += round + 'width:98px;height:98px;font-size:16px;background:#FFD23F;';
    this.runBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.runTap(0); });
    this.punchBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.punch(0); });
    this.dashBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.dash(0); });
  }

  private updateUI() {
    // Timer mm:ss.cc counting up.
    const t = this.raceT;
    const m = Math.floor(t / 60), s = Math.floor(t % 60), cs = Math.floor((t * 100) % 100);
    if (this.timerEl) this.timerEl.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
    // Live ranking by distance covered (finished players keep their place).
    const order = [...this.ctx.players].sort((a, b) => {
      const sa = this.place[a.index] ? 1000 - this.place[a.index] : (START_Z - a.z) / RACE_LEN;
      const sb = this.place[b.index] ? 1000 - this.place[b.index] : (START_Z - b.z) / RACE_LEN;
      return sb - sa;
    });
    const rankOf: number[] = [];
    order.forEach((p, r) => { rankOf[p.index] = r + 1; });
    const medal = ['🥇', '🥈', '🥉', '4th'];
    for (let i = 0; i < 4; i++) {
      const r = this.rows[i]; if (!r) continue;
      const frac = Math.max(0, Math.min(1, (START_Z - this.ctx.players[i].z) / RACE_LEN));
      setCss(r.fill, 'width', pct(frac)); // per frame: only written when it changes
      const label = this.place[i] ? medal[this.place[i] - 1] : medal[rankOf[i] - 1];
      setText(r.rank, i === 0 ? `${label} ${tr('YOU')}` : label);
    }
    // Cooldown dimming.
    setCss(this.dashBtn, 'opacity', this.ctx.players[0].dashCd > 0 ? '0.45' : '1');
    setCss(this.punchBtn, 'opacity', this.punchCd[0] > 0 ? '0.45' : '1');
  }

  // --- results ----------------------------------------------------------------
  private doFinish() {
    if (this.finished) return;
    this.finished = true;
    this.root?.remove();
    const ctx = this.ctx;
    // Anyone who never crossed is ranked behind finishers by distance.
    const running = ctx.players.filter((p) => this.place[p.index] === 0)
      .sort((a, b) => a.z - b.z);
    running.forEach((p) => { this.place[p.index] = ++this.finishCount; });
    const medal = ['🥇 1st', '🥈 2nd', '🥉 3rd', '4th'];
    ctx.players.forEach((p) => {
      const pl = this.place[p.index];
      const time = this.finishTime[p.index];
      (p as any)._res = time > 0 ? `${medal[pl - 1]} · ${time.toFixed(2)}s` : `${medal[pl - 1]} · ${Math.round(START_Z - p.z)}m`;
    });
    const winner = ctx.players.find((p) => this.place[p.index] === 1)!;
    if (winner.you) { SFX.win(); ctx.fx.banner('🥇 GOLD MEDAL!', '#FFD23F'); }
    else { SFX.lose(); ctx.fx.banner(`🏅 ${winner.hero.name} takes gold`, '#4DC3FF'); }
    ctx.finish(rankBy(ctx, (p) => 1000 - this.place[p.index]), winner.you ? 'You win the 200 m sprint!' : `${winner.hero.name} wins the 200 m sprint.`);
  }
}
