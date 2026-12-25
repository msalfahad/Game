import * as THREE from 'three';
import { setText, setHTML, setCss } from '../../ui/domcache';
import type { Player } from '../player';
import type { GameModule, MatchContext } from '../context';
import { setupRoster, tickRoster, rankBy } from '../freeroam';
import { matchTime } from '../../core/tuning';
import { SFX } from '../../core/audio';
import { setScore, setObjective } from '../../ui/hud';
import { tr } from '../../data/i18n';
import { FootCore, T, BALL_R, WIN_GOALS, MATCH_SECS } from './footcore';

// FOOT BRAWL (Wildwood tier 4). A simple, chunky, zoomed-in 2v2 table-football
// (arcade ice-hockey feel). BLUE (left) vs RED (right); an ATTACKER + a
// DEFENDER per team slide up/down their rails and whack a fast ball into the
// rival goal. Two team abilities that reward playing together:
//   • SMASH — a cannon shot (needs the ball, 3s), stuns the first blocker.
//   • WIDEN — opens the ENEMY goal wide for a few seconds (no ball, 6s) so a
//     team-mate can slam one in. First team to 3 goals in a 1-minute match.

/** The heroes are drawn at this fraction of their usual size so the ball and the lanes stay visible. */
const HERO_SCALE = 0.6;

export class FoosballGame implements GameModule {
  readonly stickMode = 'float' as const;
  title = 'Foot Brawl';
  objective = '⚽ Slide up/down · SMASH on the ball · WIDEN the enemy goal — first to 3!';

  private ctx!: MatchContext;
  private finished = false;
  private timeLeft = MATCH_SECS;
  private X = 20; private Z = 12; private goalHalf = 5;

  /** The rules (ball, rails, bots, SMASH / WIDEN): see footcore.ts. */
  private core!: FootCore;
  private coin = 0;                  // who takes a level match (tossed at the start)
  private railX: number[] = [];
  private ball!: THREE.Mesh;
  private goalGroups: THREE.Group[] = [];
  private dots: THREE.Mesh[] = [];   // tiny team marker under each hero
  private hitFx = 0;

  private smashBtn!: HTMLButtonElement;
  private widenBtn!: HTMLButtonElement;
  private blueEl!: HTMLElement; private redEl!: HTMLElement;

  init(ctx: MatchContext) {
    this.ctx = ctx;
    this.title = ctx.game.name;
    this.finished = false;
    this.timeLeft = matchTime(MATCH_SECS);
    ctx.scene.fog = null;
    ctx.scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    ctx.scene.add(new THREE.HemisphereLight(0xffe8c8, 0x3a5a3a, 0.5));
    // Designed sunset-stadium sky instead of a black backdrop.
    ctx.scene.background = this.skyTexture();
    // A small pitch (in world units) with BIG goals — the heroes look chunky
    // and scoring is easy. Goals sit on the left/right ends.
    this.core = new FootCore(ctx.halfSize, ctx.diff);
    this.coin = Math.random() < 0.5 ? 0 : 1;
    this.X = this.core.X; this.Z = this.core.Z; this.goalHalf = this.core.goalHalf;
    this.railX = this.core.railX;

    this.buildPitch();
    this.buildStadiumFrame();
    setupRoster(ctx, '', 0.5);
    this.buildDots();

    ctx.players.forEach((p) => {
      const blue = p.index < 2;
      p.x = this.railX[p.index]; p.z = this.core.pz[p.index];
      p.vx = 0; p.vz = 0; p.dead = false;
      p.group.scale.setScalar(HERO_SCALE);
      // Angle toward the camera so we see the heroes' fronts (turned a touch
      // toward the goal they attack).
      p.standFacing = blue ? 0.5 : -0.5;
      // The character body IS the hitbox — hide the big marker rings.
      if (p.ring) p.ring.visible = false;
      if (p.glow) p.glow.visible = false;
      setScore(p, blue ? '🔵' : '🔴');
    });

    this.ball = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 18, 14),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 }));
    const spot = new THREE.Mesh(new THREE.SphereGeometry(BALL_R * 0.42, 8, 8), new THREE.MeshStandardMaterial({ color: 0x111111 }));
    spot.position.set(0.4, 0.4, 0.3); this.ball.add(spot);
    this.ball.castShadow = true; ctx.scene.add(this.ball);

    // Angled 3/4 "stadium" view so the heroes read as standing figures.
    ctx.camera.frameAngled(this.X + 4, this.Z + 5);

    this.buildUI();
    setObjective(this.objective);
    ctx.fx.banner('⚽ FOOT BRAWL — FIRST TO 3!', '#7CF07C');
  }

  private teamOf(p: Player): number { return p.index < 2 ? 0 : 1; }

  // --- pitch ------------------------------------------------------------------
  private buildPitch() {
    const scene = this.ctx.scene, X = this.X, Z = this.Z;
    const stripes = 10;
    for (let i = 0; i < stripes; i++) {
      const w = (X * 2) / stripes;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, Z * 2),
        new THREE.MeshStandardMaterial({ color: i % 2 ? 0x3f8a3a : 0x357a32, roughness: 1 }));
      m.rotation.x = -Math.PI / 2; m.position.set(-X + w * (i + 0.5), 0.02, 0); m.receiveShadow = true; scene.add(m);
    }
    const line = (x: number, z: number, w: number, d: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.08, d), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 }));
      m.position.set(x, 0.1, z); scene.add(m);
    };
    line(0, 0, 0.5, Z * 2);                       // halfway line
    line(-X + 0.4, 0, 0.5, Z * 2); line(X - 0.4, 0, 0.5, Z * 2);
    line(0, Z - 0.4, X * 2, 0.5); line(0, -Z + 0.4, X * 2, 0.5);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(Z * 0.34, 0.22, 6, 40), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.1; scene.add(ring);
    for (const sx of [-1, 1]) {
      line(sx * (X - 6), Z * 0.5, 0.5, Z); line(sx * (X - 6), -Z * 0.5, 0.5, Z);
      line(sx * (X - 3), Z * 0.55, 6, 0.5); line(sx * (X - 3), -Z * 0.55, 6, 0.5);
    }

    // Boards around the pitch (ball bounces off), goal-coloured on the ends.
    const board = (x: number, z: number, w: number, d: number, col: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 2.2, d), new THREE.MeshStandardMaterial({ color: col, roughness: 0.7, emissive: (col & 0xfefefe) >> 1, emissiveIntensity: 0.15 }));
      m.position.set(x, 1.1, z); m.castShadow = true; scene.add(m);
    };
    board(0, Z + 0.6, X * 2 + 2, 1.2, 0xece8d8); board(0, -Z - 0.6, X * 2 + 2, 1.2, 0xece8d8);
    const seg = (Z - this.goalHalf) / 2;
    for (const [sx, col] of [[-1, 0x2f6bd8], [1, 0xd8452f]] as const) {
      board(sx * (X + 0.6), (this.goalHalf + seg), 1.2, seg * 2, col);
      board(sx * (X + 0.6), -(this.goalHalf + seg), 1.2, seg * 2, col);
      this.buildGoal(sx, col);
    }

    // Coloured rails + up/down arrowheads (like the reference art).
    [-1, -1, 1, 1].forEach((s, i) => {
      const col = s < 0 ? 0x2f6bd8 : 0xd8452f;
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.06, Z * 2 - 2),
        new THREE.MeshStandardMaterial({ color: col, emissive: s < 0 ? 0x123a7a : 0x7a1a12, emissiveIntensity: 0.5, roughness: 0.5 }));
      rail.position.set(this.railX[i], 0.12, 0); scene.add(rail);
      const arrowMat = new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.5, roughness: 0.5 });
      for (const sz of [-1, 1]) {
        const arrow = new THREE.Mesh(new THREE.ConeGeometry(1.0, 1.6, 4), arrowMat);
        arrow.rotation.x = sz < 0 ? Math.PI / 2 : -Math.PI / 2;
        arrow.position.set(this.railX[i], 0.2, sz * (Z - 2.2)); scene.add(arrow);
      }
    });
  }

  private buildGoal(sx: number, col: number) {
    const X = this.X, gh = this.goalHalf;
    const g = new THREE.Group();               // scaled in z when the goal is "widened"
    const mat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.4, metalness: 0.2, emissive: (col & 0xfefefe) >> 2, emissiveIntensity: 0.5 });
    const depth = 4.5, postR = 0.45, H = 3.6;
    for (const sz of [-gh, gh]) { const post = new THREE.Mesh(new THREE.CylinderGeometry(postR, postR, H, 10), mat); post.position.set(sx * (X + 0.2), H / 2, sz); g.add(post); }
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(postR, postR, gh * 2, 10), mat); bar.rotation.x = Math.PI / 2; bar.position.set(sx * (X + 0.2), H, 0); g.add(bar);
    for (const sz of [-gh, gh]) { const bp = new THREE.Mesh(new THREE.CylinderGeometry(postR, postR, H, 10), mat); bp.position.set(sx * (X + depth), H / 2, sz); g.add(bp); }
    const netMat = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.5 });
    const back = new THREE.Mesh(new THREE.PlaneGeometry(gh * 2, H, 6, 4), netMat); back.rotation.y = Math.PI / 2; back.position.set(sx * (X + depth), H / 2, 0); g.add(back);
    const top = new THREE.Mesh(new THREE.PlaneGeometry(depth, gh * 2, 4, 6), netMat); top.rotation.x = -Math.PI / 2; top.position.set(sx * (X + depth / 2 + 0.1), H, 0); g.add(top);
    for (const sz of [-gh, gh]) { const side = new THREE.Mesh(new THREE.PlaneGeometry(depth, H, 4, 4), netMat); side.position.set(sx * (X + depth / 2 + 0.1), H / 2, sz); g.add(side); }
    // Glowing goal-mouth on the floor (grows when the goal is widened).
    const mouth = new THREE.Mesh(new THREE.PlaneGeometry(3.0, gh * 2),
      new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.5, side: THREE.DoubleSide, forceSinglePass: true }));
    mouth.rotation.x = -Math.PI / 2; mouth.position.set(sx * (X - 1.5), 0.13, 0); g.add(mouth);
    this.ctx.scene.add(g);
    this.goalGroups[sx < 0 ? 0 : 1] = g;
  }

  // OPEN stadium: no enclosing walls — just two rows of cheering fans on a low
  // riser above and below the pitch (goal ends stay clear), plus corner flags.
  private buildStadiumFrame() {
    const scene = this.ctx.scene, X = this.X, Z = this.Z;
    const spanX = X * 2 + 8, oz = Z + 1.4;
    for (const sz of [-1, 1]) {
      // Low riser the fans stand on.
      const riser = new THREE.Mesh(new THREE.BoxGeometry(spanX, 1.4, 4.5),
        new THREE.MeshStandardMaterial({ color: 0x394055, roughness: 1 }));
      riser.position.set(0, 0.7, sz * (oz + 2.6)); scene.add(riser);
      this.buildFans(sz, spanX, oz);
    }
    // Painted backdrop behind the far side: sunset sky + distant stands +
    // floodlights, so the background is a designed theme (not a flat void).
    const back = new THREE.Mesh(new THREE.PlaneGeometry(340, 130),
      new THREE.MeshBasicMaterial({ map: this.backdropTexture(), depthWrite: false }));
    back.position.set(0, 30, -(Z + 30)); scene.add(back);
    // Corner flags (blue left, red right) — a touch of stadium flavour.
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const px = sx * (X + 2.5), pz = sz * (oz + 1);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 5, 6), new THREE.MeshStandardMaterial({ color: 0xdddddd, roughness: 0.5 }));
      pole.position.set(px, 2.5, pz); scene.add(pole);
      const teamCol = sx < 0 ? 0x2f6bd8 : 0xd8452f;
      const flag = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.5),
        new THREE.MeshStandardMaterial({ color: teamCol, emissive: teamCol, emissiveIntensity: 0.4, roughness: 0.7, side: THREE.DoubleSide }));
      flag.position.set(px + 1.3, 4.2, pz); scene.add(flag);
    }
  }

  // Two rows of instanced spectators on one long side (coloured body + head),
  // facing the pitch to cheer.
  private buildFans(sz: number, spanX: number, innerZ: number) {
    const scene = this.ctx.scene;
    const rows = 2, cols = Math.max(12, Math.round(spanX / 2.2));
    const n = rows * cols;
    const bodyGeo = new THREE.CapsuleGeometry(0.55, 1.1, 3, 6);
    const headGeo = new THREE.SphereGeometry(0.46, 6, 6);
    const bodies = new THREE.InstancedMesh(bodyGeo, new THREE.MeshStandardMaterial({ roughness: 0.9 }), n);
    const heads = new THREE.InstancedMesh(headGeo, new THREE.MeshStandardMaterial({ roughness: 0.9 }), n);
    bodies.castShadow = false; heads.castShadow = false;
    const cloth = ['#ff5a5a', '#4dc3ff', '#ffd23f', '#7cf07c', '#b06bff', '#ff7a3a', '#ffffff', '#2f6bd8', '#e8e8e8', '#d84550'];
    const skin = ['#f2cda2', '#d9a06a', '#a06a40', '#ffe0b8', '#8a5a34'];
    const m = new THREE.Matrix4(); const col = new THREE.Color();
    let k = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = -spanX / 2 + (c + 0.5) * (spanX / cols) + (Math.random() - 0.5) * 0.6;
        const z = sz * (innerZ + 1.6 + r * 2.4);
        const y = 1.4 + r * 1.2;
        const s = 0.9 + Math.random() * 0.35;
        m.makeScale(s, s, s); m.setPosition(x, y, z);
        bodies.setMatrixAt(k, m); bodies.setColorAt(k, col.set(cloth[(Math.random() * cloth.length) | 0]));
        m.setPosition(x, y + 1.15 * s, z);
        heads.setMatrixAt(k, m); heads.setColorAt(k, col.set(skin[(Math.random() * skin.length) | 0]));
        k++;
      }
    }
    bodies.instanceMatrix.needsUpdate = true; heads.instanceMatrix.needsUpdate = true;
    scene.add(bodies); scene.add(heads);
  }

  // Designed sunset-stadium sky (vertical gradient) — no more black backdrop.
  private skyTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas'); c.width = 16; c.height = 256;
    const x = c.getContext('2d')!;
    const g = x.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0.0, '#243a7a');   // deep sky
    g.addColorStop(0.45, '#5a6bb0');
    g.addColorStop(0.72, '#d98a6a');  // warm haze
    g.addColorStop(1.0, '#f0b070');   // horizon glow
    x.fillStyle = g; x.fillRect(0, 0, 16, 256);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // A painted stadium backdrop: sunset sky, a distant crowd stand, and a few
  // floodlight pylons.
  private backdropTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 384;
    const x = c.getContext('2d')!;
    const g = x.createLinearGradient(0, 0, 0, 384);
    g.addColorStop(0.0, '#213a80'); g.addColorStop(0.4, '#5a6bb4'); g.addColorStop(0.68, '#e0906a'); g.addColorStop(0.82, '#ffb56a');
    x.fillStyle = g; x.fillRect(0, 0, 1024, 384);
    // Distant tiered stand across the bottom (kept low so the sky shows above).
    const standTop = 286;
    x.fillStyle = '#2a3350'; x.fillRect(0, standTop, 1024, 384 - standTop);
    for (let row = 0; row < 3; row++) {
      const y = standTop + 14 + row * 24;
      x.fillStyle = row % 2 ? '#333c5c' : '#2c3452'; x.fillRect(0, y - 8, 1024, 18);
      for (let i = 0; i < 150; i++) {
        x.fillStyle = ['#ff5a5a', '#4dc3ff', '#ffd23f', '#7cf07c', '#ffffff', '#ff7a3a', '#b06bff'][(Math.random() * 7) | 0];
        x.beginPath(); x.arc(Math.random() * 1024, y + (Math.random() - 0.5) * 8, 2.4, 0, Math.PI * 2); x.fill();
      }
    }
    // Floodlight pylons with glowing banks.
    for (const px of [120, 380, 640, 900]) {
      x.strokeStyle = '#20263a'; x.lineWidth = 6; x.beginPath(); x.moveTo(px, standTop); x.lineTo(px, 70); x.stroke();
      x.fillStyle = '#fff6d8'; x.fillRect(px - 34, 48, 68, 26);
      x.fillStyle = 'rgba(255,246,200,0.35)'; x.beginPath(); x.arc(px, 61, 40, 0, Math.PI * 2); x.fill();
    }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private buildDots() {
    this.dots = this.ctx.players.map((p) => {
      const col = this.teamOf(p) === 0 ? 0x2f6bd8 : 0xd8452f;
      const dot = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 0.3, 20),
        new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.7, roughness: 0.5 }));
      dot.position.set(this.railX[p.index], 0.14, p.z);
      this.ctx.scene.add(dot);
      return dot;
    });
  }

  // --- input ------------------------------------------------------------------
  ability() { this.core.doSmash(0); }
  jump() { this.core.doSmash(0); }

  // --- tick -------------------------------------------------------------------
  tick(dt: number, elapsed: number) {
    if (this.finished) return;
    const ctx = this.ctx, core = this.core;
    this.timeLeft -= dt; ctx.setClock(this.timeLeft);
    this.hitFx = Math.max(0, this.hitFx - dt);
    core.step(dt, ctx.input.ay);
    this.playEvents();

    for (const side of [0, 1]) {
      const g = this.goalGroups[side];
      if (g) { const target = core.widenT[side] > 0 ? T.widenMul : 1; g.scale.z += (target - g.scale.z) * Math.min(1, 8 * dt); }
    }
    for (const p of ctx.players) {
      const i = p.index;
      p.x = this.railX[i]; p.z = core.pz[i]; p.vz = core.pvz[i]; p.vx = 0;
      if (core.stunT[i] > 0) p.group.rotation.y = (1 - core.stunT[i] / T.stun) * Math.PI * 4;
      else { p.group.rotation.y = 0; p.standFacing = this.teamOf(p) === 0 ? 0.5 : -0.5; }
      const dot = this.dots[i]; if (dot) dot.position.set(p.x, 0.14, p.z);
    }
    this.ball.position.set(core.bx, BALL_R + 0.1, core.bz);
    this.ball.rotation.z -= core.bvx * dt * 0.4; this.ball.rotation.x += core.bvz * dt * 0.4;
    this.ball.scale.setScalar(1 + this.hitFx * 0.6);

    this.updateUI();
    tickRoster(ctx, dt, elapsed);

    const s = core.score;
    if (s[0] >= WIN_GOALS) return this.doFinish(0, 'BLUE team wins the brawl!');
    if (s[1] >= WIN_GOALS) return this.doFinish(1, 'RED team wins the brawl!');
    if (this.timeLeft <= 0) {
      // Level at the whistle: a coin tossed at kick-off decides (it used to be BLUE, the player's team, every time).
      const w = s[0] !== s[1] ? (s[0] > s[1] ? 0 : 1) : this.coin;
      return this.doFinish(w, `Time! ${w === 0 ? 'BLUE' : 'RED'} wins.`);
    }
  }

  /** Sound, bursts and banners for what the rules just did. */
  private playEvents() {
    const ctx = this.ctx, core = this.core;
    for (const e of core.events) {
      switch (e.k) {
        case 'smash':
          this.hitFx = 0.3; SFX.hit(); ctx.fx.burst(e.x, e.z, '#FFD23F', 18); ctx.fx.shake(1.6);
          if (e.i === 0) ctx.fx.banner('⚡ SMASH!', '#FFD23F');
          break;
        case 'miss': if (e.i === 0) SFX.tick(); break;
        case 'stun': {
          const o = ctx.players[e.i];
          o.setStatusIcon('🐦💫🐦', T.stun);
          ctx.fx.burst(o.x, o.z, '#FFE23A', 12);
          if (e.i === 0) ctx.fx.banner('😵 DIZZY!', '#FFD23F');
          break;
        }
        case 'touch': this.hitFx = 0.16; SFX.bump(); ctx.fx.burst(e.x, e.z, ctx.players[e.i].hero.col, 6); break;
        case 'wall': if (e.end) SFX.bump(); else SFX.tick(); break;
        case 'widen': {
          ctx.fx.burst(e.side === 0 ? -this.X : this.X, 0, e.side === 1 ? '#ff4da6' : '#4DC3FF', 18);
          SFX.power();
          if (e.i === 0) ctx.fx.banner('🥅 GOAL WIDE OPEN — shoot!', '#7CF07C');
          break;
        }
        case 'goal':
          SFX.win(); ctx.fx.shake(2.4); ctx.fx.burst(e.x, e.z, e.team === 0 ? '#4DC3FF' : '#ff4da6', 26);
          ctx.fx.banner(e.team === 0 ? '🔵 BLUE GOAL!' : '🔴 RED GOAL!', e.team === 0 ? '#4DC3FF' : '#ff4da6');
          ctx.players.forEach((p) => { p.group.rotation.y = 0; p.setStatusIcon(null); });
          break;
        case 'kickoff': ctx.fx.banner('GO! ⚽', '#FFD23F'); SFX.gem(); break;
      }
    }
    core.events.length = 0;
  }

  // --- HUD --------------------------------------------------------------------
  private buildUI() {
    document.getElementById('fbUI')?.remove();
    const ui = document.createElement('div');
    ui.id = 'fbUI';
    ui.style.cssText = 'position:fixed;inset:0;z-index:8;pointer-events:none;font-family:Bungee,system-ui,sans-serif;';
    const bar = (side: string, col: string, label: string) =>
      `<div id="fb${side}" class="hudBand ${side === 'Blue' ? 'dockL' : 'dockR'}" style="background:${col};color:#fff;
        padding:6px 12px;border-radius:12px;font-size:14px;box-shadow:0 3px 0 rgba(0,0,0,.4);display:flex;gap:6px;align-items:center;">
        ${side === 'Blue' ? label + ' ' : ''}<span class="balls"></span>${side === 'Red' ? ' ' + label : ''}</div>`;
    ui.innerHTML = `
      ${bar('Blue', '#2f6bd8', tr('BLUE'))}
      ${bar('Red', '#d8452f', tr('RED'))}
      <button id="fbWiden" data-nostick class="ctl ctlR" data-key="alt1" style="pointer-events:auto;--r:158px;--b:30px;">🥅<br>${tr('WIDEN')}</button>
      <button id="fbSmash" data-nostick class="ctl ctlR" style="pointer-events:auto;--r:18px;--b:22px;">⚡<br>${tr('SMASH')}</button>`;
    document.body.appendChild(ui);
    const round = 'font-family:Bungee,system-ui,sans-serif;border:none;cursor:pointer;box-shadow:0 6px 0 rgba(0,0,0,.35);touch-action:none;user-select:none;text-align:center;line-height:1.05;border-radius:50%;';
    this.smashBtn = ui.querySelector('#fbSmash')!;
    this.widenBtn = ui.querySelector('#fbWiden')!;
    this.smashBtn.style.cssText += round + 'width:118px;height:118px;font-size:19px;color:#12142e;background:#FFD23F;';
    this.widenBtn.style.cssText += round + 'width:100px;height:100px;font-size:15px;color:#08320f;background:#3bd45a;';
    this.smashBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.core.doSmash(0); });
    this.widenBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.core.doWiden(0); });
    this.blueEl = ui.querySelector('#fbBlue .balls')!; this.redEl = ui.querySelector('#fbRed .balls')!;
  }

  private updateUI() {
    const balls = (n: number) => '⚽'.repeat(n) + '·'.repeat(Math.max(0, WIN_GOALS - n));
    // Runs every frame: the setters only touch the DOM when the value changes.
    setText(this.blueEl, balls(this.core.score[0]));
    setText(this.redEl, balls(this.core.score[1]));
    if (this.smashBtn) {
      const cd = this.core.smashCd[0];
      this.smashBtn.classList.toggle('go', this.core.canSmash(0));
      setCss(this.smashBtn, 'opacity', cd > 0 ? '0.5' : '1');
      setHTML(this.smashBtn, cd > 0 ? `⚡<br>${Math.ceil(cd)}s` : `⚡<br>${tr('SMASH')}`);
    }
    if (this.widenBtn) {
      const cd = this.core.widenCd[0];
      setCss(this.widenBtn, 'opacity', cd > 0 ? '0.5' : '1');
      setHTML(this.widenBtn, cd > 0 ? `🥅<br>${Math.ceil(cd)}s` : `🥅<br>${tr('WIDEN')}`);
    }
  }

  private doFinish(winTeam: number, sub: string) {
    if (this.finished) return;
    this.finished = true; this.core.finished = true;
    document.getElementById('fbUI')?.remove();
    this.ctx.scene.remove(this.ball);
    const ctx = this.ctx;
    ctx.players.forEach((p) => { (p as any)._res = this.teamOf(p) === winTeam ? `🏆 ${this.core.score[winTeam]}–${this.core.score[1 - winTeam]}` : `${this.core.score[this.teamOf(p)]} goals`; });
    if (winTeam === 0) { this.ctx.fx.banner('🔵 BLUE WINS!', '#4DC3FF'); } else { this.ctx.fx.banner('🔴 RED WINS!', '#ff4da6'); }
    ctx.finish(rankBy(ctx, (p) => this.teamOf(p) === winTeam ? 1e6 : 0), sub);
  }
}
