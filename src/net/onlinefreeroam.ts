import { softSpeedLimit } from '../game/physics';
import * as THREE from 'three';
import { artMesh, crusherGeo, iceMaterial, iceWallGeo, powerCrateGeo, bombGeo, boulderGeo, cannonballGeo, coinGeo, crateGeo, floorTileMaterial, gemGeo, logGeo, mashTargetGeo, robotGeo, snowballGeo, tileGeo } from '../game/art/objects';
import type { Engine } from '../core/engine';
import type { Input } from '../core/input';
import { SFX } from '../core/audio';
import { Player } from '../game/player';
import { buildWorld, type World } from '../game/world';
import { gameById, familyById, type GameDef } from '../data/maps';
import { heroByKey, speedMult, HEROES } from '../data/characters';
import * as HUD from '../ui/hud';
import { koTaunt } from '../game/taunt';
import { characterVoice } from '../core/voice-barks';
import { net } from './client';
import { SnapBuffer, unitAxes } from './interp';
import { Predictor, RealClock, type Body } from './predict';
import { bannerNames, tvTaunt } from './names';
import { ET, TICK_RATE, type MatchEndMsg, type MatchStartMsg, type StateMsg } from './protocol';
import { newWindState, windAt, windSchedule, type Gust } from '../game/windmodel';
import { WindFx } from '../game/fx/windfx';
import { spawnBolt, tickBolts, type Bolt } from '../game/boltfx';
import { victoryWalk } from '../game/victorywalk';
import { FAMILY_GRADE } from '../core/postfx';
import { tvZoom } from '../ui/tv';
import { fxBurst, fxTick } from '../game/burstfx';

// Universal online controller for the free-roam mechanics (collect, mash,
// paint, breaktiles, throwfight, race, dodge). The server owns all game
// state; this renders players (predicted/interpolated), synced entities,
// tile grids, laser beams and race gates.

const BASE_SPEED = 14;
const JUMP_V = 22;
const GRAVITY = 60;
const WPS = 8;
const PAINT_N = 9;
const BREAK_N = 11;
const CLIMB_W = 12;
const CLIMB_L = 62; // KEEP IN SYNC with climb.ts + server freesim.ts
const CLIMB_PACE = 0.3;    // KEEP IN SYNC with server freesim.ts + climb.ts
const VOLCANO_PACE = 0.56;
// Snowball Smash "SLIPPERY" sign cover. KEEP IN SYNC with throwfight + server.
const SIGN_HW = 4.6;
const SIGN_HD = 1.1;

const TEAM_COLS = [0x4dc3ff, 0xff4d4d];

export class OnlineFreeRoam {
  private engine: Engine;
  private input: Input;
  private world!: World;
  private game!: GameDef;
  private players: Player[] = [];
  private youSlot = 0;
  // TV mode: youSlot is -1 — a viewer with no hero, no input and no prediction.
  private spectator = false;
  private humans = new Set<number>();
  private half = 30;
  private buf = new SnapBuffer<StateMsg>();
  private names: string[] = []; // banner label per slot: the player's name, or the hero for a bot
  private clock = new RealClock();
  private view: Body = { x: 0, z: 0, vx: 0, vz: 0 };
  private pred = new Predictor((b, ax, ay, dt) => this.moveStep(b, ax, ay, dt));
  private entMeshes = new Map<number, THREE.Object3D>();
  private tileMeshes: THREE.Mesh[] = [];
  private beamMeshes: THREE.Group[] = [];
  private gateMeshes: THREE.Mesh[] = [];
  private heldMeshes: (THREE.Mesh | null)[] = [null, null, null, null];
  private jumpQueued = false;
  private ultQueued = false;
  private predictJump = false; // jump press not yet shown by local prediction
  private ax = 0; // this frame's movement axes, unit-clamped like the server does
  private ay = 0;
  private running = false;
  private youScoreShown = -1;
  private bolts: Bolt[] = [];
  // Volcano Rush dressing: crater guardian bot + embers.
  private guardian: Player | null = null;
  private guardianTX = 0;
  private embers: THREE.Sprite[] = [];
  // Wind Gauntlet: the server sends only a seed (StateMsg.aux); the gusts, the
  // arrow, the streaks and the lean all follow from it and the tick clock.
  private gusts: Gust[] = [];
  private wind = newWindState(); // the wind on screen this frame
  private windStep = newWindState(); // the wind of one prediction step
  private windTick = 0; // server tick of the last prediction step taken
  private windPhase = 0;
  private windFx: WindFx | null = null;
  private onFinish: (end: MatchEndMsg, youSlot: number) => void;

  constructor(engine: Engine, input: Input, onFinish: (end: MatchEndMsg, youSlot: number) => void) {
    this.engine = engine;
    this.input = input;
    this.onFinish = onFinish;
  }

  start(msg: MatchStartMsg) {
    this.game = gameById(msg.gameId);
    const family = familyById(this.game.familyId);
    this.youSlot = msg.youSlot;
    this.spectator = msg.youSlot < 0;
    this.humans = new Set(msg.players.filter((pi) => !pi.bot).map((pi) => pi.slot));
    this.half = this.game.mechanic === 'icepush' ? 21 : 30; // ice push = small round rink
    const isClimb = this.game.mechanic === 'climb';
    this.names = bannerNames(msg.players);
    this.buf.reset();
    this.clock = new RealClock();
    this.entMeshes.clear();
    this.tileMeshes = [];
    this.beamMeshes = [];
    this.gateMeshes = [];
    this.bolts = [];
    this.guardian = null;
    this.embers = [];
    this.youScoreShown = -1;
    this.gusts = [];
    this.windTick = 0;
    this.windPhase = 0;
    this.windFx?.rest();
    this.windFx = null;

    this.engine.clearScene();
    this.world = buildWorld(
      this.engine.scene, family, this.game,
      isClimb ? CLIMB_L : this.half,
      isClimb ? { w: CLIMB_W, l: CLIMB_L } : undefined,
    );
    // Ice push pulls back a touch so the FULL circular rink fits on phones.
    const zoom = this.game.mechanic === 'icepush' ? 1.12 : 1.0;
    if (isClimb) this.engine.camera.frame(17, 1, { halfW: CLIMB_W * 1.06, anchor: 0.6, track: true });
    else this.engine.camera.frame(this.half, this.spectator ? tvZoom(zoom) : zoom, { shape: this.game.shape });
    this.engine.post.setGrade(FAMILY_GRADE[family.id] ?? {});

    const is2v2 = msg.mode === '2v2';
    this.players = msg.players.map((pi) => {
      const p = new Player(heroByKey(pi.heroKey), pi.slot === msg.youSlot, pi.slot, (pi.team % 2) as 0 | 1);
      if (this.game.mechanic === 'climb') {
        p.x = (pi.slot - 1.5) * 5.5;
        p.z = CLIMB_L - 4;
      } else {
        const spots = [[-0.5, 0.5], [0.5, -0.5], [-0.5, -0.5], [0.5, 0.5]];
        p.x = spots[pi.slot][0] * this.half;
        p.z = spots[pi.slot][1] * this.half;
      }
      p.buildRider(this.engine.scene);
      if (is2v2) {
        (p.ring.material as THREE.MeshBasicMaterial).color.setHex(TEAM_COLS[pi.team]);
        (p.glow.material as THREE.MeshBasicMaterial).color.setHex(TEAM_COLS[pi.team]);
      }
      return p;
    });

    this.buildMechanicScenery();
    if (this.game.mechanic === 'dodge' && this.game.mods?.hz === 'wind') this.windFx = new WindFx(this.engine.scene, this.half);

    const mech = this.game.mechanic;
    const snow = this.game.mods?.proj === 'snowball';
    const init = mech === 'throwfight' ? (snow ? 0 : 100)
      : mech === 'breaktiles' || mech === 'dodge' || mech === 'icepush' ? 3
      : mech === 'race' ? `0/${WPS * Number(this.game.mods?.laps ?? 2)}`
      : mech === 'climb' ? '0m' : 0;
    HUD.makeHeads(this.players, init);
    if (is2v2) {
      for (const p of this.players) {
        if (p.headEl) p.headEl.style.borderColor = '#' + TEAM_COLS[p.team].toString(16).padStart(6, '0');
      }
    }
    HUD.showHud(true);
    HUD.setObjective(`${this.game.name} · ONLINE${is2v2 ? ' · 2 VS 2' : ''} — ${this.game.blurb}`);
    HUD.beginOnline(this.game.id, this.players, { spectator: this.spectator, teams: is2v2 });
    if (isClimb) HUD.showClimbMap(this.players.map((p) => p.hero.col), this.players.findIndex((p) => p.you));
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
    // Test / debug hook; `.net` says which server tick is on screen and what was received.
    (window as any).__ONLINE_DEBUG = () => Object.assign(
      this.players.map((p) => ({ slot: p.index, team: p.team, x: Math.round(p.x * 10) / 10, z: Math.round(p.z * 10) / 10, score: p.score, lives: p.lives, dead: p.dead })),
      {
        net: {
          renderTick: this.buf.renderTick, newestTick: this.buf.newest?.tick ?? 0, delayMs: Math.round(this.buf.delayMs),
          youSlot: this.youSlot, predError: this.pred.lastError, unacked: this.pred.unacked, seq: this.pred.seq,
          pos: this.players.map((p) => [p.x, p.z]),
          dead: this.players.map((p) => p.dead),
          snaps: this.buf.snaps.map((sn) => ({ tick: sn.tick, pos: sn.msg.players.map((q) => [q[0], q[1], q[2]]) })),
        },
        // Wind Gauntlet: the wind this phone is drawing (null in every other game).
        wind: this.windFx && this.gusts.length
          ? { angle: this.wind.angle, next: this.wind.next, carry: this.wind.carry, phase: this.wind.phase, idx: this.wind.idx, gusts: this.gusts.length, tilt: this.windFx.tiltDeg }
          : null,
      },
    );
    SFX.unlock();
    SFX.start();
    if (!msg.resume) HUD.banner(this.game.name + '!', '#' + new THREE.Color(family.theme.trim).getHexString());
    this.engine.start((dt, elapsed) => this.tick(dt, elapsed));
  }

  private buildMechanicScenery() {
    const mech = this.game.mechanic;
    const trim = familyById(this.game.familyId).theme.trim;
    if (mech === 'climb' && this.game.mods?.volcano) {
      // Crater cone + glowing rim beyond the summit.
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(30, 22, 24, 1, true),
        new THREE.MeshStandardMaterial({ color: 0x241008, roughness: 0.95, side: THREE.DoubleSide }),
      );
      cone.position.set(0, 4, -(CLIMB_L + 22));
      this.engine.scene.add(cone);
      const glow = new THREE.Mesh(new THREE.CircleGeometry(11, 24), new THREE.MeshBasicMaterial({ color: 0xff7a2e }));
      glow.rotation.x = -Math.PI / 2;
      glow.position.set(0, 15.2, -(CLIMB_L + 22));
      this.engine.scene.add(glow);
      const rim = new THREE.Mesh(
        new THREE.TorusGeometry(11.5, 1.2, 10, 30),
        new THREE.MeshStandardMaterial({ color: 0x3a1408, emissive: 0xff5e2e, emissiveIntensity: 0.9 }),
      );
      rim.rotation.x = Math.PI / 2;
      rim.position.set(0, 15.4, -(CLIMB_L + 22));
      this.engine.scene.add(rim);
      for (let i = 0; i < 8; i++) {
        const crack = new THREE.Mesh(
          new THREE.PlaneGeometry(0.9 + Math.random() * 1.4, 7 + Math.random() * 12),
          new THREE.MeshBasicMaterial({ color: 0xff6a2e, transparent: true, opacity: 0.55 }),
        );
        crack.rotation.x = -Math.PI / 2;
        crack.rotation.z = (Math.random() - 0.5) * 0.9;
        crack.position.set((Math.random() - 0.5) * (CLIMB_W * 2 - 5), 0.12, (Math.random() - 0.5) * 2 * (CLIMB_L - 8));
        this.engine.scene.add(crack);
      }
      for (let i = 0; i < 16; i++) {
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xffa64d, transparent: true, opacity: 0.85, depthWrite: false }));
        sp.scale.setScalar(0.5 + Math.random() * 0.6);
        sp.position.set((Math.random() - 0.5) * CLIMB_W * 2, Math.random() * 14, (Math.random() - 0.5) * 2 * CLIMB_L);
        this.engine.scene.add(sp);
        this.embers.push(sp);
      }
      // The crater GUARDIAN: a hero who is NOT one of the four in the match.
      const used = new Set(this.players.map((p) => p.hero.key));
      const hero = HEROES.find((h) => !used.has(h.key)) ?? HEROES[0];
      const bot = new Player(hero, false, 5, 0);
      bot.buildRider(this.engine.scene);
      bot.x = 0;
      bot.z = -(CLIMB_L + 5.5);
      bot.group.position.set(bot.x, 0, bot.z);
      this.guardian = bot;
    }
    if (mech === 'throwfight' && this.game.mods?.proj === 'snowball') {
      // "SLIPPERY" A-frame sign — solid cover in the bottom middle.
      const grp = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({ color: 0xffd23f, roughness: 0.55 });
      for (const [tilt, zo] of [[-0.16, 0.55], [0.16, -0.55]] as const) {
        const panel = new THREE.Mesh(new THREE.BoxGeometry(9, 5.4, 0.35), mat);
        panel.rotation.x = tilt;
        panel.position.set(0, 2.7, zo);
        panel.castShadow = true;
        grp.add(panel);
      }
      const c = document.createElement('canvas');
      c.width = 256; c.height = 128;
      const x2 = c.getContext('2d')!;
      x2.fillStyle = '#1a2033';
      x2.font = 'bold 46px Nunito, sans-serif';
      x2.textAlign = 'center';
      x2.fillText('\u26A0 SLIPPERY', 128, 58);
      x2.font = '44px serif';
      x2.fillText('\u2744', 128, 108);
      const t2 = new THREE.CanvasTexture(c);
      t2.colorSpace = THREE.SRGBColorSpace;
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(8.4, 4.4),
        new THREE.MeshBasicMaterial({ map: t2, transparent: true, depthWrite: false }),
      );
      face.rotation.x = -0.16;
      face.position.set(0, 2.9, 0.78);
      grp.add(face);
      grp.position.set(0, 0, this.half * 0.55);
      this.engine.scene.add(grp);
    }
    if (mech === 'paint' || mech === 'breaktiles') {
      const n = mech === 'paint' ? PAINT_N : BREAK_N;
      const step = (this.half * 2) / n;
      this.world.floorMesh.visible = false;
      // Same bevelled tiles as the offline games (art/objects.ts): paint tiles
      // are plain glass, break tiles carry the family's floor picture.
      const tile = tileGeo(step * 0.94, mech === 'paint' ? 0.6 : 1.2, step * 0.94);
      const floorMap = mech === 'paint' ? null : (this.world.floorMesh.material as THREE.MeshStandardMaterial).map ?? null;
      for (let gy = 0; gy < n; gy++) {
        for (let gx = 0; gx < n; gx++) {
          const m = new THREE.Mesh(
            tile,
            mech === 'paint'
              ? new THREE.MeshStandardMaterial({ color: 0x333a5c, roughness: 0.7, vertexColors: true })
              : floorTileMaterial(floorMap, { color: floorMap ? ((gx + gy) % 2 ? 0xd8d2cc : 0xbcb6b0) : 0x556080 + ((gx + gy) % 2) * 0x0a0a14, roughness: 0.8, emissiveIntensity: 1 }),
          );
          m.position.set(-this.half + step * (gx + 0.5), mech === 'paint' ? 0.3 : -0.6, -this.half + step * (gy + 0.5));
          m.receiveShadow = true;
          this.engine.scene.add(m);
          this.tileMeshes.push(m);
        }
      }
    } else if (mech === 'race') {
      for (let i = 0; i < WPS; i++) {
        const a = (i / WPS) * Math.PI * 2 + Math.PI / 2;
        const r = this.half * 0.72;
        const gate = new THREE.Mesh(
          new THREE.TorusGeometry(4.2, 0.5, 8, 32),
          new THREE.MeshBasicMaterial({ color: trim, transparent: true, opacity: 0.5 }),
        );
        gate.position.set(Math.cos(a) * r, 4.4, Math.sin(a) * r);
        gate.lookAt(0, 4.4, 0);
        this.engine.scene.add(gate);
        this.gateMeshes.push(gate);
      }
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2 + Math.PI / 4;
        const pad = new THREE.Mesh(
          new THREE.CircleGeometry(2.6, 20),
          new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.65 }),
        );
        pad.rotation.x = -Math.PI / 2;
        pad.position.set(Math.cos(a) * this.half * 0.4, 0.15, Math.sin(a) * this.half * 0.4);
        this.engine.scene.add(pad);
      }
    } else if (mech === 'dodge' && this.game.mods?.hz === 'lasers') {
      for (let i = 0; i < 2; i++) {
        const beam = new THREE.Mesh(
          new THREE.BoxGeometry(this.half * 0.95, 0.45, 0.45),
          new THREE.MeshBasicMaterial({ color: 0xff3040 }),
        );
        beam.position.x = this.half * 0.5;
        const pivot = new THREE.Group();
        pivot.position.y = 1.3;
        pivot.add(beam);
        this.engine.scene.add(pivot);
        this.beamMeshes.push(pivot);
      }
    } else if (mech === 'icepush') {
      // 16 breakable arc segments around the round rink; indexes match the server.
      const R = this.half;
      const segArc = (2 * Math.PI) / 16;
      const segLen = 2 * R * Math.sin(segArc / 2) * 1.04;
      for (let i = 0; i < 16; i++) {
        const a = (i + 0.5) * segArc;
        const m = new THREE.Mesh(iceWallGeo(segLen, 3.4, 1.6), iceMaterial());
        m.position.set(Math.cos(a) * R, 1.7, Math.sin(a) * R);
        m.rotation.y = -a + Math.PI / 2;
        this.engine.scene.add(m);
        this.tileMeshes.push(m);
      }
    } else if (mech === 'climb') {
      const line = new THREE.Mesh(
        new THREE.BoxGeometry(CLIMB_W * 2, 0.5, 2),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
      );
      line.position.set(0, 0.3, -(CLIMB_L - 2.5));
      this.engine.scene.add(line);
    } else if (mech === 'dodge' && this.game.mods?.hz === 'conveyor') {
      for (const sx of [-1, 1]) {
        const wall = artMesh(crusherGeo(2.5, 6, this.half * 2));
        wall.position.set(sx * (this.half - 1.2), 3, 0);
        this.engine.scene.add(wall);
      }
    }
  }

  // --- entity rendering --------------------------------------------------------
  private makeEntMesh(type: number, extra: number): THREE.Object3D {
    if (type === ET.LOOT && extra >= 4 && this.game.mechanic === 'throwfight') {
      // Snowball Smash perks: 4 = shoes, 5 = zap, 6 = shield.
      const emoji = extra === 4 ? '\u{1F45F}' : extra === 5 ? '\u26A1' : '\u{1F6E1}\uFE0F';
      const grp = new THREE.Group();
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(1.5, 1.7, 0.5, 16),
        new THREE.MeshStandardMaterial({ color: 0x9adfff, emissive: 0x2a6a9a, emissiveIntensity: 0.5 }),
      );
      grp.add(base);
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const x2 = c.getContext('2d')!;
      x2.font = '50px serif';
      x2.textAlign = 'center';
      x2.textBaseline = 'middle';
      x2.fillText(emoji, 32, 36);
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false }));
      sp.scale.set(3.2, 3.2, 1);
      sp.position.y = 2.6;
      grp.add(sp);
      return grp;
    }
    if (type === ET.LOOT && extra >= 2) {
      // Power boxes: 2 = freeze (climb), 3 = thunder (icepush).
      const freeze = extra === 2;
      const grp = new THREE.Group();
      const crate = artMesh(powerCrateGeo(2.5, freeze ? 0x9adfff : 0xffd23f));
      grp.add(crate);
      if (!freeze) {
        const bolt = new THREE.Mesh(new THREE.ConeGeometry(0.8, 2.2, 4), new THREE.MeshBasicMaterial({ color: 0xfff7aa }));
        bolt.position.y = 2.5;
        grp.add(bolt);
      }
      return grp;
    }
    if (type === ET.LOG && this.game.mechanic === 'climb') {
      return this.game.mods?.volcano
        ? artMesh(boulderGeo(2.3, 0x5a3a34, 0x24161a, 2, 0.9))
        : artMesh(boulderGeo(2.3, 0xa8c4d8, 0x5a7a9a, 2));
    }
    if (type === ET.MISSILE && this.game.mechanic === 'climb') {
      // Guardian fireball; extra&4 = the BIG one (1.5x).
      const big = (extra & 4) !== 0;
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(big ? 4.5 : 3, 14, 14),
        new THREE.MeshStandardMaterial({ color: 0x2a1008, emissive: big ? 0xff3a10 : 0xff5e2e, emissiveIntensity: 1, roughness: 0.7 }),
      );
      // Guardian visibly tracks its throws.
      this.guardianTX = 0; // recomputed below from the entity x on spawn
      return m;
    }
    if (type === ET.LOOT) {
      if (extra === 1) {
        const m = artMesh(coinGeo(1.3, 0.4), true);
        m.rotation.x = Math.PI / 2;
        return m;
      }
      const cols = [0x2ef2ff, 0xffd23f, 0xff3d9e, 0xb6ff2e];
      const col = cols[extra % 4] ?? cols[0];
      return artMesh(gemGeo(1.4, col), true);
    }
    if (type === ET.TARGET) {
      const gold = extra === 1;
      if (this.game.mods?.robots) {
        return artMesh(robotGeo(gold ? 3 : 2.4, gold));
      }
      return artMesh(mashTargetGeo(gold ? 2.2 : 1.8, gold));
    }
    if (type === ET.ITEM || type === ET.MISSILE) {
      const m = this.makeProjMesh(extra & 3);
      if (extra & 4) m.scale.setScalar(1.5); // big snowball
      return m;
    }
    if (type === ET.LOG) {
      const m = artMesh(logGeo(1.6, this.half * 1.1));
      m.rotation.z = extra === 0 ? 0 : Math.PI / 2;
      m.rotation.x = extra === 0 ? Math.PI / 2 : 0;
      return m;
    }
    return new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  }

  private makeProjMesh(kind: number): THREE.Mesh {
    // Same art objects as the offline Throw Fight (art/objects.ts).
    if (kind === 3) return artMesh(crateGeo(2.6));
    if (kind === 1) return artMesh(bombGeo(1.5, true));
    if (kind === 2) return artMesh(cannonballGeo(1.4), true);
    return artMesh(snowballGeo(1.4));
  }

  // --- state ---------------------------------------------------------------------
  private onState(m: StateMsg) {
    this.buf.push(m.tick, m);
    HUD.setClock(m.timeLeft);
    if (this.windFx) {
      // First state: build the match's gusts from the seed (the length of the match is clock + time played).
      if (!this.gusts.length && m.aux) this.gusts = windSchedule(m.aux, Math.round(m.timeLeft + m.tick / TICK_RATE));
      this.windTick = m.tick; // the replay below starts from the server's tick
    }

    const mech = this.game.mechanic;
    for (const ps of m.players) {
      const [slot, x, z, , , , lives, dead, freezeT, shieldT, cd, score, flags] = ps;
      const p = this.players[slot];
      if (!p) continue;
      // HUD value per mechanic.
      const shown = mech === 'throwfight' ? (this.game.mods?.proj === 'snowball' ? score : Math.max(lives, 0))
        : mech === 'breaktiles' || mech === 'dodge' || mech === 'icepush' ? Math.max(lives, 0)
        : mech === 'race' ? `${score}/${WPS * Number(this.game.mods?.laps ?? 2)}`
        : mech === 'climb' ? `${score}m`
        : score;
      if (p.lives !== lives || p.score !== score) {
        p.lives = lives;
        p.score = score;
        HUD.setScore(p, shown);
      }
      if (!p.dead && dead === 1) {
        p.dead = true;
        HUD.markDead(p);
        SFX.out();
        HUD.banner(p.you ? 'YOU ARE OUT!' : this.names[slot] + ' IS OUT!', '#FF4D4D');
      }
      p.freezeT = freezeT;
      if (mech === 'icepush' && freezeT > 0) p.zapped = true;
      p.shieldT = shieldT;
      if (((flags as number) & 2) !== 0) p.shoesT = Math.max(p.shoesT, 0.4); // refreshed by every state while active
      // Held item display.
      const held = (flags & 1) === 1;
      if (held && !this.heldMeshes[slot]) {
        const hm = this.makeProjMesh(Number(this.game.mods?.proj === 'snowball' ? 0 : this.game.mods?.proj === 'bomb' ? 1 : this.game.mods?.proj === 'cannon' ? 2 : 3));
        hm.scale.setScalar(0.75);
        hm.position.set(1.6, 3.6, 1.0); // carried in hand, not overhead
        p.group.add(hm);
        this.heldMeshes[slot] = hm;
      } else if (!held && this.heldMeshes[slot]) {
        p.group.remove(this.heldMeshes[slot]!);
        this.heldMeshes[slot] = null;
      }
      if (p.you) {
        p.cd = cd;
        // Reconcile with the server: its position + velocity after input `ack`,
        // plus a replay of the inputs it has not confirmed yet (src/net/predict.ts).
        this.pred.reconcile(m.tick, m.ack, x, z, ps[3], ps[4]);
      }
    }

    // Tiles.
    if (m.tiles && this.tileMeshes.length === m.tiles.length) {
      for (let i = 0; i < m.tiles.length; i++) {
        const mesh = this.tileMeshes[i];
        const v = m.tiles[i];
        if (mech === 'icepush') {
          if (mesh.visible && v === 0) {
            mesh.visible = false;
            SFX.crack();
            this.burst(mesh.position.x, mesh.position.z, '#9ADFFF', 12);
          }
        } else if (mech === 'paint') {
          const mat = mesh.material as THREE.MeshStandardMaterial;
          if (v === 0) mat.color.setHex(0x333a5c);
          else {
            const owner = this.players[v - 1];
            if (owner) {
              mat.color.setStyle(owner.hero.col);
              mat.emissive.setStyle(owner.hero.col);
              mat.emissiveIntensity = 0.25;
            }
          }
        } else {
          // breaktiles: 1 alive, 2 cracking (shake), 0 gone (sink)
          if (v === 1) {
            mesh.visible = true;
            mesh.position.y = -0.6;
            (mesh.material as THREE.MeshStandardMaterial).emissive.setHex(0x000000);
          } else if (v === 2) {
            mesh.position.y = -0.6 + Math.sin(performance.now() / 25) * 0.12;
            (mesh.material as THREE.MeshStandardMaterial).emissive.setHex(0x552200);
          } else if (mesh.visible) {
            mesh.position.y -= 0.9;
            if (mesh.position.y < -26) mesh.visible = false;
          }
        }
      }
    }

    // Events.
    for (const ev of m.events) {
      const p = this.players[ev.slot];
      if (!p) continue;
      if (ev.t === 'ult') {
        SFX.power();
        this.burst(p.x, p.z, p.hero.col, 16);
        this.engine.camera.shake(1.5);
        // The TV is the room's speakers: it voices every human player's ability.
        if (p.you || (this.spectator && this.humans.has(ev.slot))) characterVoice.ability(p.hero.key).catch(() => {});
        if (p.you) HUD.banner(mech === 'paint' ? 'PAINT BOMB!' : p.hero.ultName.toUpperCase() + '!', p.hero.col);
      } else if (ev.t === 'fall') {
        SFX.fall();
        this.burst(p.x, p.z, p.hero.col, 18);
        this.engine.camera.shake(2);
        HUD.banner(p.you ? 'YOU FELL!' : this.names[ev.slot] + ' FELL!', p.hero.col);
        if (this.spectator) tvTaunt(p, this.players, this.names, this.humans);
        else koTaunt(p, this.players);
        // Cosmetic online (effects only): your own hero and the inputs stay on real time.
        this.engine.slowmo(p.you ? 0.4 : 0.5, p.you ? 0.6 : 0.4);
      } else if (ev.t === 'pick') {
        if (p.you || (this.spectator && this.humans.has(ev.slot))) SFX.gem();
      } else if (ev.t === 'hit') {
        SFX.hit();
        p.flinchT = 0.5; // visible stagger on the one who got smacked
        this.burst(p.x, p.z, '#FF4D4D', 12);
        this.engine.camera.shake(1.2);
      } else if (ev.t === 'power') {
        const isZap = this.game.mechanic === 'icepush';
        if (ev.k === 4) {
          // Snowball perk: speed shoes.
          SFX.power();
          p.setStatusIcon('👟', 5);
          HUD.banner(p.you ? '👟 SPEED x2!' : `👟 ${this.names[ev.slot]} IS FAST!`, '#7ED321');
        } else if (ev.k === 6) {
          // Snowball perk: shield.
          SFX.power();
          p.setStatusIcon('🛡️', 5);
          HUD.banner(p.you ? '🛡️ SHIELD! Hits on you do not count' : `🛡️ ${this.names[ev.slot]} IS SHIELDED!`, '#9ADFFF');
        } else if (ev.k === 5 || isZap) {
          // Zap: everyone else goes black + stunned.
          SFX.zap();
          if (ev.k === 5) p.setStatusIcon('⚡', 3);
          for (const q of this.players) {
            if (q === p || q.dead) continue;
            q.zapped = true;
            this.bolts.push(spawnBolt(this.engine.scene, q.x, q.z));
          }
          this.engine.camera.shake(2);
          HUD.banner(p.you ? '⚡ ZAP THEM ALL!' : this.spectator ? `⚡ ${this.names[ev.slot]} ZAPPED EVERYONE!` : `⚡ ${this.names[ev.slot]} ZAPPED YOU!`, '#FFD23F');
        } else {
          SFX.power();
          this.engine.camera.shake(2);
          const freeze = this.game.mechanic === 'climb';
          HUD.banner(
            p.you ? (freeze ? '❄ FREEZE! GO GO GO!' : '⚡ ZAP THEM ALL!') : `${freeze ? '❄' : '⚡'} ${this.names[ev.slot]} GOT THE BOX!`,
            freeze ? '#9ADFFF' : '#FFD23F',
          );
        }
      } else if (ev.t === 'goal') {
        // reused as bomb-explosion cue
        SFX.goal();
        this.engine.camera.shake(2.2);
      }
    }
  }

  // --- frame ---------------------------------------------------------------------
  private tick(dt: number, elapsed: number) {
    if (!this.running) return;
    this.input.pollGamepad();
    if (this.input.takeJump()) { this.jumpQueued = true; this.predictJump = true; }
    if (this.input.takeAbility()) this.ultQueued = true;
    [this.ax, this.ay] = unitAxes(this.input.ax, this.input.ay);

    // Your own hero runs on REAL time, locked to the server's tick clock — not
    // on `dt`, which the engine slows down for a KO slow-motion and caps at low
    // frame rates. One input packet per 30 Hz prediction step.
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
    this.interpolate();

    for (const p of this.players) {
      p.tickEffects(dt);
      p.group.visible = !p.dead;
      if (!p.dead) {
        p.group.position.set(p.x, p.y, p.z);
        p.bob(elapsed, p.index + p.x * 0.1);
      }
    }

    // Race gate highlight for your own next gate.
    if (this.game.mechanic === 'race' && this.players[this.youSlot]) {
      const you = this.players[this.youSlot];
      const next = Math.max(0, Math.round(you.score)) % WPS;
      const trim = familyById(this.game.familyId).theme.trim;
      this.gateMeshes.forEach((g, i) => {
        const mat = g.material as THREE.MeshBasicMaterial;
        const isNext = i === next;
        mat.color.setHex(isNext ? 0xffd23f : trim);
        mat.opacity = isNext ? 0.9 : 0.35;
        g.scale.setScalar(isNext ? 1 + Math.sin(elapsed * 6) * 0.08 : 1);
      });
      void this.youScoreShown;
    }

    const you: Player | undefined = this.players[this.youSlot];
    if (this.guardian) {
      const g = this.guardian;
      g.x += (this.guardianTX - g.x) * 0.03;
      if (Math.abs(this.guardianTX - g.x) < 1) this.guardianTX = Math.sin(elapsed * 0.5) * (CLIMB_W - 5);
      g.group.position.set(g.x, 0, g.z);
      g.bob(elapsed, 7);
      g.tickEffects(dt);
      for (const e of this.embers) {
        e.position.y += dt * (1.5 + (e.scale.x - 0.5) * 2);
        if (e.position.y > 16) e.position.y = 0.5;
      }
    }
    if (this.game.mechanic === 'climb') {
      this.engine.camera.follow(you ? you.z : this.viewerClimbZ(), -(CLIMB_L - 13), CLIMB_L - 13);
      const total = CLIMB_L - 4 + (CLIMB_L - 3.5);
      HUD.updateClimbMap(
        this.players.map((p) => (CLIMB_L - 4 - p.z) / total),
        this.players.map((p) => p.dead),
      );
    }
    HUD.setAbilityHint(!you || you.dead ? '' : you.cd <= 0 ? 'ready' : '', you?.cd ?? 0);
    if (this.windFx && this.gusts.length) {
      const tick = this.buf.tickNow();
      if (!Number.isNaN(tick)) {
        const w = windAt(this.gusts, Math.max(0, tick / TICK_RATE), this.wind);
        if (w.phase !== this.windPhase) {
          if (w.phase === 1) { HUD.banner('💨 GUST!', '#FFB020'); SFX.gustWarn(); }
          else if (w.phase === 2) { SFX.gust(); this.engine.camera.shake(0.4 + w.power * 0.9); }
          this.windPhase = w.phase;
        }
        this.windFx.update(dt, w);
      }
    }
    HUD.tickOnline(dt, this.engine.camera.cam, you);
    this.world.tick(dt);
    this.tickParts(dt);
    this.bolts = tickBolts(this.engine.scene, this.bolts, dt);
  }

  /**
   * TV camera for the climbs: nobody is "you", so follow the pack — the middle
   * of the climbers still in it (real players first), never further than 10
   * units behind the leader so the front of the race is always on screen.
   */
  private viewerClimbZ(): number {
    let pack = this.players.filter((p) => !p.dead && this.humans.has(p.index));
    if (!pack.length) pack = this.players.filter((p) => !p.dead);
    if (!pack.length) return 0;
    const lead = Math.min(...pack.map((p) => p.z)); // they climb toward -z
    const last = Math.max(...pack.map((p) => p.z));
    return Math.min((lead + last) / 2, lead + 10);
  }

  /** Mirror of the server's ground movement step (server/src/freesim.ts) for the local hero. */
  private moveStep(b: Body, ax: number, ay: number, dt: number) {
    const p = this.players[this.youSlot];
    if (!p) return;
    const mech = this.game.mechanic;
    const volcano = mech === 'climb' && !!this.game.mods?.volcano;
    const top = BASE_SPEED * speedMult(p.hero) * (p.shoesT > 0 ? 2 : 1) * (mech === 'climb' ? (volcano ? VOLCANO_PACE : CLIMB_PACE) : 1);
    const accel = top * 2.6;
    const sp0 = Math.hypot(b.vx, b.vz);
    if (p.freezeT <= 0) {
      b.vx += ax * accel * dt;
      b.vz += ay * accel * dt;
    }
    const retain = Math.pow(mech === 'icepush' ? 0.55 : 0.02, dt);
    b.vx *= retain;
    b.vz *= retain;
    // Soft speed limit — KEEP IN SYNC with physics.ts softSpeedLimit + server freesim.ts.
    const lim = softSpeedLimit(top, sp0, dt);
    const sp = Math.hypot(b.vx, b.vz);
    if (sp > lim) { b.vx *= lim / sp; b.vz *= lim / sp; }
    b.x += b.vx * dt;
    b.z += b.vz * dt;
    if (this.gusts.length) {
      // Wind Gauntlet: the same carry the server adds on this tick. A whole
      // step is the next server tick; a part step (drawing between two ticks)
      // looks ahead without moving the counter.
      const whole = dt > 0.999 / TICK_RATE;
      if (whole) this.windTick++;
      const w = windAt(this.gusts, whole ? this.windTick / TICK_RATE : this.windTick / TICK_RATE + dt, this.windStep);
      b.x += w.cx * dt;
      b.z += w.cz * dt;
    }
    if (mech === 'climb') b.x += b.vx * dt * (volcano ? 0.45 : 0.9); // sideways ~normal
    if (mech === 'climb') {
      const w = CLIMB_W - 1;
      b.x = Math.max(-w, Math.min(w, b.x));
      b.z = Math.max(-(CLIMB_L - 1), Math.min(CLIMB_L - 1, b.z));
    } else {
      const open = mech === 'icepush' ||
        (mech === 'dodge' && (this.game.mods?.hz === 'logs' || this.game.mods?.hz === 'wind'));
      if (!open) {
        const m = this.half - 1;
        b.x = Math.max(-m, Math.min(m, b.x));
        b.z = Math.max(-m, Math.min(m, b.z));
      }
    }
    if (mech === 'throwfight' && this.game.mods?.proj === 'snowball') {
      // Solid SLIPPERY-sign cover, mirrored from the server.
      const HW = SIGN_HW + 2.4;
      const HD = SIGN_HD + 2.4;
      const signZ = this.half * 0.55;
      const dz = b.z - signZ;
      if (Math.abs(b.x) < HW && Math.abs(dz) < HD) {
        const penX = HW - Math.abs(b.x);
        const penZ = HD - Math.abs(dz);
        if (penX < penZ) b.x = Math.sign(b.x || 1) * HW;
        else b.z = signZ + Math.sign(dz || 1) * HD;
      }
    }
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

  private interpolate() {
    const smp = this.buf.sample();
    if (!smp) return;
    const a = { msg: smp.a }, b = { msg: smp.b }, t = smp.t;

    for (const psB of b.msg.players) {
      const slot = psB[0];
      if (slot === this.youSlot) continue;
      const p = this.players[slot];
      if (!p || p.dead) continue;
      const psA = a.msg.players.find((q) => q[0] === slot) ?? psB;
      p.x = psA[1] + (psB[1] - psA[1]) * t;
      p.z = psA[2] + (psB[2] - psA[2]) * t;
      p.y = psA[5] + (psB[5] - psA[5]) * t;
    }

    // Entities: sync mesh set to snapshot b, lerp positions from a.
    const bEnts = b.msg.entities ?? [];
    const aById = new Map((a.msg.entities ?? []).map((e) => [e[0], e]));
    const seen = new Set<number>();
    for (const e of bEnts) {
      const [id, type, x, z, y, extra] = e;
      seen.add(id);
      let mesh = this.entMeshes.get(id);
      if (!mesh) {
        mesh = this.makeEntMesh(type, extra);
        mesh.traverse((o) => ((o as THREE.Mesh).castShadow = true));
        this.engine.scene.add(mesh);
        this.entMeshes.set(id, mesh);
      }
      const ea = aById.get(id) ?? e;
      mesh.position.set(ea[2] + (x - ea[2]) * t, Math.max(ea[4] + (y - ea[4]) * t, type === ET.LOG ? 1.6 : 0.2), ea[3] + (z - ea[3]) * t);
      if (type === ET.LOOT || type === ET.MISSILE) mesh.rotation.y += 0.08;
    }
    for (const [id, mesh] of this.entMeshes) {
      if (!seen.has(id)) {
        this.engine.scene.remove(mesh);
        this.entMeshes.delete(id);
      }
    }

    // Beams.
    const beams = b.msg.beams;
    if (beams && this.beamMeshes.length) {
      this.beamMeshes.forEach((pivot, i) => {
        if (typeof beams[i] !== 'number') return;
        pivot.rotation.y = beams[i];
        // Draw the beam as long as the server now hits: hub to wall (square floor).
        const reach = (this.half - 0.5) / Math.max(Math.abs(Math.cos(beams[i])), Math.abs(Math.sin(beams[i])));
        pivot.children[0].scale.x = reach / (this.half * 0.95);
        pivot.children[0].position.x = reach / 2;
      });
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
    this.windFx?.rest(); // level the island for the parade
    const won = this.spectator || (m.mode === '2v2'
      ? m.ranking.find((r) => r.slot === this.youSlot)?.team === m.winnerTeam
      : m.ranking[0]?.slot === this.youSlot); // a TV always cheers the winner
    if (won) SFX.win();
    else SFX.lose();
    // Finishing-order parade before the results screen.
    const ranked = m.ranking.map((r) => this.players[r.slot]).filter(Boolean);
    const labels = m.ranking.map((r) => `${r.lives} ${m.scoreLabel}`);
    victoryWalk(
      this.engine, ranked, labels,
      { z: this.half * 0.24, follow: this.game.mechanic === 'climb' },
      () => this.onFinish(m, this.youSlot),
    );
  }

  stop() {
    this.running = false;
    this.engine.stop();
    this.input.setEnabled(false);
    HUD.showHud(false);
    this.windFx?.rest(); // the lean is a rotation of the shared scene: never leave it behind
    net.cb.onState = undefined;
    net.cb.onMatchEnd = undefined;
    net.cb.onResync = undefined;
  }
}
