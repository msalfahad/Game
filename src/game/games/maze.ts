import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { setText, setCss, pct } from '../../ui/domcache';
import type { GameModule, MatchContext } from '../context';
import type { Player } from '../player';
import { HITBOX_RADIUS } from '../player';
import { setupRoster, localMove, botMove, tickRoster, rankBy } from '../freeroam';
import { matchTime } from '../../core/tuning';
import { SFX } from '../../core/audio';
import { setObjective, setAbility } from '../../ui/hud';
import { tr } from '../../data/i18n';

// NIGHT HEIST (Dune Clash). A dark square yard with scattered walls, viewed
// top-down. One of the four is the COP; the other three are ROBBERS.
//
// Robbers carry a torch (3-bar battery). Every beam that rests on the cop fills
// the COP BLINDED bar; beams together fill it faster. Full bar = the robbers
// win. The cop is 1.5x faster and wins by lasting until the clock runs out.
// Touching a robber FROM BEHIND stuns that robber for 2 s (nobody is ever out).
//
// What keeps it a team game and not a stun-lock:
//  - a robber who gets up is SHIELDED for a few seconds (ring + bubble, a short
//    speed burst) and cannot be stunned again in that time; the bot cop goes
//    for somebody else after every stun,
//  - robber bots look for the cop, surround him at torch distance, back off
//    when he turns on them and all light him when a mate goes down,
//  - a torch that has found the cop stays on him while its robber moves (the
//    bots always could; now your own beam does too, turning at a limited
//    rate, so backing away from the cop no longer means turning your back),
//  - the ranking: the robber who kept the torch on the cop the LONGEST places
//    first among the robbers, then the next; hiding earns nothing.
//
// In the dark you only see another hero when a light is on them (your lantern,
// any torch beam, a lightning flash) or while they are stunned / shielded. The
// yard itself (floor joints, wall tops) glows faintly so you can find your way.

interface Wall { x: number; z: number; hw: number; hd: number; }

const CATCH_R = HITBOX_RADIUS * 2 + 1.5;
const COP_VISION = 13;           // the cop hunts by a small night-vision radius
const ROBBER_VISION = 7;         // a robber's own lantern
const BATTERY_MAX = 9;           // 3 bars x 3s
const BAR_SEC = 3;
const RANGE_BY_BARS = [0, 11, 16, 22];
const CONE_BY_BARS = [0, 0.42, 0.5, 0.6]; // half-angle (rad)

// Numbers. A debug build (?debug=1) may override them for one match through
// globalThis.__mazeTune, so the balance test can try values without a rebuild.
const K = {
  copSpeed: 1.5,      // the cop runs this much faster than a robber
  stun: 2,            // seconds a tagged robber is down
  immune: 4.5,        // seconds after getting up in which a robber cannot be stunned again
  escape: 1.6,        // ...of which this long with a speed burst, to get away
  escapeSpeed: 1.3,
  limit: 6,           // the bar is full at this much exposure
  gain: 0.19,         // exposure per second from ONE beam (alone: about 32 s of light to fill the bar)
  stack2: 1.7,        // two beams together: this many times one beam
  stack3: 1.9,        // three beams together
  decay: 0.1,         // the bar bleeds off this fast while no beam is on the cop
  recharge: 1,        // battery seconds won back per second with the torch off (3 s per bar)
  turn: 4,            // rad/s: how fast a robber's torch follows the cop once it is on him
  rallyNeed: 1.5,     // bot robber: battery seconds that are enough to switch on when a mate has just been stunned (else a full bar)
  copReact: 0,        // bot cop: seconds of light on him before he reacts, x the difficulty's reaction lapse
  copRest: 1.2,       // bot cop: seconds out of the hunt after a stun...
  copRestLapse: 3.6,  // ...plus this much x the difficulty's reaction lapse
  copBias: 1.07,      // bot cop: hunts while (bar left) > (clock left) x (this - 0.3 x lapse); else he keeps out of the light
};
const K0 = { ...K };

const angDiff = (a: number, b: number) => {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
};

export class MazeGame implements GameModule {
  readonly stickMode = 'float' as const;
  title = 'Night Heist';
  objective = '';

  private ctx!: MatchContext;
  private policeIdx = 0;
  private youPolice = false;
  private walls: Wall[] = [];
  private wallMeshes: THREE.Mesh[] = [];
  private timeLeft = 80;
  private nightLen = 56;
  private finished = false;
  private exposure = 0;
  private startGrace = 2;
  private tagCd = 0;                  // a beat after a stun before the next tag
  private litSec: number[] = [];      // seconds each robber has held a beam on the cop (the ranking)
  private share: number[] = [];       // each robber's part of the bar as it stands
  private aimErr: number[] = [];      // bot robbers' current aiming error (rad)
  private copFleeT = 0;               // bot cop: time left ducking out of the light

  // Stun / shield bookkeeping.
  private wasStun: boolean[] = [];
  private immuneT: number[] = [];     // shield after a stun: cannot be stunned again
  private escapeT: number[] = [];     // speed burst after a stun
  private stunCount: number[] = [];
  private copAvoid = -1;              // bot cop: the robber he stunned last...
  private copAvoidT = 0;              // ...and how long he leaves that one alone
  private copMark = -1;               // bot cop: the robber he is dashing at...
  private copCommitT = 0;             // ...and for how long he will not be put off
  private copHiding = false;          // bot cop: on his way to a hiding place
  private copRestT = 0;               // bot cop: back into the dark for a moment after a stun
  private copLitT = 0;                // bot cop: how long the light has been on him
  private shieldRing: (THREE.Mesh | null)[] = [];

  // What the robber TEAM knows about the cop (bots act on this, not on his true position).
  private seenT = 99;                 // seconds since any robber last saw him
  private lastX = 0;
  private lastZ = 0;
  private rallyT = 0;                 // a mate was just stunned: everybody lights the cop
  private beams = 0;                  // beams on the cop this frame
  private wantFace: boolean[] = [];   // bot robber keeps its eyes (and torch) on the cop
  private lostT: number[] = [];       // bot robber: how long its beam has been off him
  private reactT: number[] = [];      // bot robber: reaction time before switching on
  private searchStep: number[] = [];
  private scanT: number[] = [];
  private lock0 = false;              // local robber: torch locked on the cop

  private battery: number[] = [];
  private lightOn: boolean[] = [];
  private faceAng: number[] = [];
  private spot: (THREE.SpotLight | null)[] = [];
  private spotTarget: (THREE.Object3D | null)[] = [];
  private selfLantern: THREE.PointLight | null = null;
  private torchGlow: (THREE.PointLight | null)[] = [];
  private glowStun: boolean[] = [];
  private labels: (THREE.Sprite | null)[] = [];
  private labelZ: number[] = [];
  private labelWant: number[] = [];
  private shownList: Player[] = [];

  // Lights-on reveal: a 4s look at the whole map before night falls, plus two
  // random 2s "lightning" flashes during the match.
  private revealT = 4;
  private flashTimes: number[] = [];
  private flashed: boolean[] = [];
  private nightFell = false;
  private revealLight: THREE.AmbientLight | null = null;

  private ui!: HTMLElement;
  private segEl: HTMLElement[] = [];
  private barsEl: HTMLElement[] = [];
  private lightBtn!: HTMLButtonElement;
  private infoEl!: HTMLElement;
  private bandEl!: HTMLElement;
  private bandKey = '';
  private uiFrame = 0;

  init(ctx: MatchContext) {
    this.ctx = ctx;
    this.title = ctx.game.name;
    this.finished = false;
    // Test handle (only present with ?debug=1): fixed role and number overrides.
    const dbg = (globalThis as any).__ba ? (globalThis as any) : null;
    Object.assign(K, K0, dbg?.__mazeTune);
    this.timeLeft = matchTime(60);
    this.walls = [];
    this.wallMeshes = [];
    this.exposure = 0;
    this.revealT = 4;          // 4s bright reveal before night
    this.startGrace = 4;       // no catching / exposure during the reveal
    this.nightLen = Math.max(1, this.timeLeft - 4);
    this.tagCd = 0;
    this.nightFell = false;
    // Two random 2s bright flashes somewhere in the middle of the match.
    const T = this.timeLeft;
    const a = 12 + Math.random() * (T - 26);
    let bt = 12 + Math.random() * (T - 26);
    while (Math.abs(bt - a) < 9) bt = 12 + Math.random() * (T - 26);
    this.flashTimes = [Math.max(a, bt), Math.min(a, bt)]; // as timeLeft thresholds
    this.flashed = [false, false];

    setupRoster(ctx, '', 0.72);
    this.policeIdx = Math.floor(Math.random() * ctx.players.length);
    if (dbg?.__mazeRole === 'cop') this.policeIdx = 0;
    else if (dbg?.__mazeRole === 'robber' && this.policeIdx === 0) this.policeIdx = 1 + Math.floor(Math.random() * (ctx.players.length - 1));
    this.youPolice = this.policeIdx === 0;
    this.robberList = ctx.players.filter((p) => p.index !== this.policeIdx);
    this.buildMaze();
    this.buildNav();

    const each = <T,>(v: T): T[] => ctx.players.map(() => v);
    this.battery = each(BATTERY_MAX);
    this.litSec = each(0);
    this.share = each(0);
    this.aimErr = each(0);
    this.copFleeT = 0;
    this.lightOn = each(false);
    this.faceAng = each(0);
    this.spot = each(null);
    this.spotTarget = each(null);
    this.torchGlow = each(null);
    this.glowStun = each(false);
    this.wasStun = each(false);
    this.immuneT = each(0);
    this.escapeT = each(0);
    this.stunCount = each(0);
    this.copAvoid = -1; this.copAvoidT = 0; this.copRestT = 0; this.copLitT = 0; this.copMark = -1; this.copCommitT = 0; this.copHiding = false;
    this.shieldRing = each(null);
    this.wantFace = each(false);
    this.lostT = each(0);
    this.reactT = each(0);
    this.searchStep = each(0);
    this.scanT = ctx.players.map((_, i) => 1 + i);
    this.labelZ = each(0);
    this.labelWant = each(0);
    this.rallyT = 0; this.beams = 0; this.lock0 = false;

    // Spawn spread to the corners; the cop starts in a corner too.
    const H = ctx.halfSize;
    const spots = [[H * 0.7, H * 0.7], [-H * 0.7, H * 0.7], [-H * 0.7, -H * 0.7], [H * 0.7, -H * 0.7]];
    ctx.players.forEach((p, i) => {
      p.x = spots[i][0]; p.z = spots[i][1]; p.vx = 0; p.vz = 0;
      p.invulnT = 0; p.standFacing = null;
      this.faceAng[p.index] = Math.atan2(-p.x, -p.z); // face roughly inward
    });
    this.seenT = 0; this.lastX = this.police().x; this.lastZ = this.police().z;

    this.setupLighting();
    this.buildLabels();
    this.buildUI();

    this.objective = this.youPolice
      ? '🚔 COP: stay out of the torch light!'
      : '🔦 ROBBER: shine on the cop to fill the bar';
    setObjective(this.objective);
    ctx.fx.banner(this.youPolice ? 'COP 🚔 — memorise the map!' : 'ROBBER 🔦 — memorise the map!', this.youPolice ? '#4DA6FF' : '#FFD23F');
  }

  private police(): Player { return this.ctx.players[this.policeIdx]; }
  private robberList: Player[] = [];
  private robbers(): Player[] { return this.robberList; }
  private aliveRobbers(): Player[] { return this.robbers().filter((p) => !p.dead); }

  // --- maze -------------------------------------------------------------------
  private buildMaze() {
    // An OPEN yard with scattered cover — thin, isolated blocks with wide gaps
    // everywhere, an open middle and no enclosed rooms or dead-ends, so you can
    // walk anywhere between them.
    const T = 1.0; // thin walls
    const layout: [number, number, number, number][] = [
      // 4 short mid walls (light cover around the centre)
      [0, -13, 3.5, T], [0, 13, 3.5, T], [-13, 0, T, 3.5], [13, 0, T, 3.5],
      // 4 inner pillars on the diagonals (open cross through the middle)
      [-9, -9, 1.4, 1.4], [9, -9, 1.4, 1.4], [-9, 9, 1.4, 1.4], [9, 9, 1.4, 1.4],
      // 4 outer short walls near the edges
      [0, -21, 3.5, T], [0, 21, 3.5, T], [-21, 0, T, 3.5], [21, 0, T, 3.5],
    ];
    // Three meshes for the whole maze (it used to be two per wall): the bodies,
    // the tops and a pale rim around every top. Tops and rims glow a little by
    // themselves — a lantern hangs BELOW a wall top and never lit it, so walls
    // were pure-black rectangles in the dark.
    const height = 5;
    const body: THREE.BufferGeometry[] = [], cap: THREE.BufferGeometry[] = [], rim: THREE.BufferGeometry[] = [];
    for (const [cx, cz, hw, hd] of layout) {
      body.push(new THREE.BoxGeometry(hw * 2, height, hd * 2).translate(cx, height / 2, cz));
      cap.push(new THREE.BoxGeometry(hw * 2 + 0.1, 0.5, hd * 2 + 0.1).translate(cx, height + 0.2, cz));
      rim.push(new THREE.BoxGeometry(hw * 2 + 0.9, 0.3, hd * 2 + 0.9).translate(cx, height, cz));
      this.walls.push({ x: cx, z: cz, hw, hd });
    }
    const add = (parts: THREE.BufferGeometry[], mat: THREE.Material, shadow: boolean) => {
      const m = new THREE.Mesh(mergeGeometries(parts, false) ?? new THREE.BufferGeometry(), mat);
      for (const g of parts) g.dispose();
      m.castShadow = shadow; m.receiveShadow = shadow;
      this.ctx.scene.add(m);
      this.wallMeshes.push(m);
    };
    add(body, new THREE.MeshStandardMaterial({ color: 0x39415a, roughness: 1, flatShading: true, emissive: 0x10162a }), true);
    add(cap, new THREE.MeshStandardMaterial({ color: 0x4a5474, roughness: 1, emissive: 0x25305a }), false);
    add(rim, new THREE.MeshStandardMaterial({ color: 0x6a78a4, roughness: 1, emissive: 0x4d5e96 }), false);
  }

  // --- lighting ---------------------------------------------------------------
  private setupLighting() {
    const scene = this.ctx.scene;
    // EVERYONE hunts in the dark — the cop included. A faint base keeps the
    // yard from being pure black, then a self-lantern gives each side just a
    // small radius of sight around themselves (the cop's is a cooler, slightly
    // wider "night-vision" glow so he can still track robbers he gets near).
    scene.add(new THREE.AmbientLight(0x28324c, this.youPolice ? 0.42 : 0.34));
    this.selfLantern = this.youPolice
      ? new THREE.PointLight(0xdfeaff, 26, COP_VISION + 2, 0)
      : new THREE.PointLight(0xffe8b0, 16, 14, 0);
    scene.add(this.selfLantern);
    // The floor shows its paving joints by itself (no light needed), so a
    // player can see where the yard ends and that they are moving.
    const fm = this.ctx.world.floorMesh.material as THREE.MeshStandardMaterial;
    if (fm && 'emissive' in fm) {
      const c = document.createElement('canvas'); c.width = c.height = 128;
      const g = c.getContext('2d')!;
      g.fillStyle = '#0d1426'; g.fillRect(0, 0, 128, 128);
      g.strokeStyle = '#27365e'; g.lineWidth = 4; g.strokeRect(0, 0, 128, 128);
      const tex = new THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(10, 10);
      tex.colorSpace = THREE.SRGBColorSpace;
      fm.emissiveMap = tex; fm.emissive.setHex(0xffffff); fm.emissiveIntensity = 1; fm.needsUpdate = true;
    }
    // Reveal fill — flips the whole scene bright during the 4s opening look and
    // the two lightning flashes (drives the robber's view like the cop's).
    this.revealLight = new THREE.AmbientLight(0xdce6ff, 0);
    scene.add(this.revealLight);
    // Every robber carries a torch (spotlight) plus a small glow so a lit-up
    // robber is a visible beacon to the others (they can regroup). The local
    // robber's torch casts shadows so walls hide the cop; a 512 map keeps it
    // cheap. decay 0 keeps beams bright across the top-down distance.
    for (const p of this.robbers()) {
      const isLocal = p.index === 0;
      const s = new THREE.SpotLight(0xfff3d0, 0, RANGE_BY_BARS[3], CONE_BY_BARS[3], 0.35, 0);
      s.castShadow = isLocal;
      if (isLocal) { s.shadow.mapSize.set(512, 512); s.shadow.camera.near = 1; s.shadow.camera.far = 30; }
      const tgt = new THREE.Object3D();
      scene.add(tgt); s.target = tgt;
      scene.add(s);
      this.spot[p.index] = s;
      this.spotTarget[p.index] = tgt;
      const glow = new THREE.PointLight(0xffdf9a, 0, 9, 0);
      scene.add(glow);
      this.torchGlow[p.index] = glow;
      // Shield ring: shown while the robber cannot be stunned (after a stun).
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(HITBOX_RADIUS * 1.45, HITBOX_RADIUS * 1.85, 32),
        new THREE.MeshBasicMaterial({ color: 0x8ff0ff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.3; ring.visible = false;
      p.group.add(ring);
      this.shieldRing[p.index] = ring;
    }
  }

  // Floating role tags above each head: the cop is "COP" (red), the three
  // robbers are "ROBBER" (green) — the role, not an order that contradicts the rule. A robber only sees another player's tag when
  // a light is on them — so the cop still has to be found in the dark.
  private buildLabels() {
    for (const p of this.ctx.players) {
      const cop = p.index === this.policeIdx;
      const sp = this.makeLabel(tr(cop ? 'COP' : 'ROBBER'), cop ? '#ff3b3b' : '#5cf07a');
      sp.position.y = 7.2;
      p.group.add(sp);
      this.labels[p.index] = sp;
    }
  }

  private makeLabel(text: string, color: string): THREE.Sprite {
    const c = document.createElement('canvas'); c.width = 320; c.height = 72;
    const x = c.getContext('2d')!;
    x.font = '900 46px Bungee, Nunito, sans-serif';
    x.textAlign = 'center'; x.textBaseline = 'middle';
    x.lineWidth = 9; x.strokeStyle = 'rgba(0,0,0,0.9)'; x.strokeText(text, 160, 40);
    x.fillStyle = color; x.fillText(text, 160, 40);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false }));
    sp.scale.set(11, 2.5, 1);
    sp.renderOrder = 8; // over the dizzy stars and the shield bubble
    return sp;
  }

  private updateLabels(dt: number) {
    const you = this.ctx.players[0];
    const shown = this.shownList;
    shown.length = 0;
    for (const p of this.ctx.players) {
      // Stealth: you only see another hero — body, coloured marker ring AND
      // role tag — when a light is on them (your lantern, any torch beam, a
      // lightning flash), they have lit their own torch, or they are stunned /
      // shielded. Your own hero always shows. The cop gets NO free reveal
      // either (it must hunt by sight, not by everyone's coloured circle).
      const show = !p.dead && (p.index === 0 || this.litForLocal(p, you));
      p.group.visible = show;
      const lbl = this.labels[p.index];
      if (lbl) lbl.visible = show;
      if (show) shown.push(p);
      const ring = this.shieldRing[p.index];
      if (ring) {
        const t = this.immuneT[p.index];
        ring.visible = t > 0;
        if (t > 0) {
          const now = performance.now() / 1000;
          // Steady glow, then a quick blink in the last second: "the shield is going".
          const blink = t < 1 ? 0.5 + 0.5 * Math.sin(now * 22) : 1;
          (ring.material as THREE.MeshBasicMaterial).opacity = (0.55 + 0.3 * Math.sin(now * 7)) * blink;
          ring.scale.setScalar(1 + 0.06 * Math.sin(now * 7));
        }
      }
    }
    // Role tags of heroes standing together used to print on top of each other
    // ("ROBBERCOP"). Tags that would touch are spread apart up / down the screen.
    const want = this.labelWant;
    want.fill(0);
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < shown.length; i++) {
        for (let j = i + 1; j < shown.length; j++) {
          const a = shown[i], b = shown[j];
          if (Math.abs(a.x - b.x) > 9.6) continue;
          const za = a.z + want[a.index], zb = b.z + want[b.index];
          const gap = 3.3 - Math.abs(zb - za);
          if (gap <= 0) continue;
          const up = za < zb || (za === zb && a.index < b.index) ? a : b, down = up === a ? b : a;
          want[up.index] -= gap / 2;
          want[down.index] += gap / 2;
        }
      }
    }
    const k = Math.min(1, dt * 14);
    for (const p of this.ctx.players) {
      const lbl = this.labels[p.index];
      if (!lbl) continue;
      this.labelZ[p.index] += (want[p.index] - this.labelZ[p.index]) * k;
      lbl.position.z = this.labelZ[p.index];
    }
  }

  /** Is the cop inside robber q's beam right now (range, cone, clear line)? */
  private beamOn(q: Player, t: Player): boolean {
    if (q.freezeT > 0 || !this.emitting(q.index)) return false;
    const b = this.bars(q.index);
    const dx = t.x - q.x, dz = t.z - q.z, d = Math.hypot(dx, dz) || 1;
    if (d > RANGE_BY_BARS[b]) return false;
    const fx = Math.sin(this.faceAng[q.index]), fz = Math.cos(this.faceAng[q.index]);
    if ((dx / d) * fx + (dz / d) * fz < Math.cos(CONE_BY_BARS[b])) return false;
    return this.segClear(q.x, q.z, t.x, t.z);
  }

  // Can the LOCAL player currently see player p?
  private litForLocal(p: Player, you: Player): boolean {
    if (this.revealT > 0) return true; // everything visible during a reveal/flash
    const robber = p.index !== this.policeIdx;
    if (robber && (p.freezeT > 0 || this.immuneT[p.index] > 0)) return true; // stunned / shielded: everyone sees it
    if (robber && this.emitting(p.index)) return true; // a lit torch gives its robber away
    const d = Math.hypot(p.x - you.x, p.z - you.z);
    // The cop sees within his night-vision radius; a robber only right up close.
    if (d < (this.youPolice ? COP_VISION : ROBBER_VISION)) return true;
    // Any robber's beam on a hero shows that hero to everybody.
    for (const q of this.robbers()) if (q !== p && this.beamOn(q, p)) return true;
    return false;
  }

  // --- helpers ----------------------------------------------------------------
  private bars(i: number): number { return Math.min(3, Math.ceil(this.battery[i] / BAR_SEC - 1e-6)); }
  private emitting(i: number): boolean { return this.lightOn[i] && this.battery[i] > 0.001; }

  private segClear(x0: number, z0: number, x1: number, z1: number): boolean {
    const dx = x1 - x0, dz = z1 - z0, dist = Math.hypot(dx, dz);
    const steps = Math.max(2, Math.ceil(dist / 1.4));
    for (let s = 1; s < steps; s++) {
      const t = s / steps, x = x0 + dx * t, z = z0 + dz * t;
      for (const c of this.walls) if (Math.abs(x - c.x) < c.hw && Math.abs(z - c.z) < c.hd) return false;
    }
    return true;
  }
  /** A spot a hero can stand on: inside the yard and not in a wall. */
  private freeSpot(x: number, z: number): boolean {
    const H = this.ctx.halfSize - HITBOX_RADIUS;
    if (Math.abs(x) > H || Math.abs(z) > H) return false;
    const pad = HITBOX_RADIUS - 0.1;
    for (const c of this.walls) if (Math.abs(x - c.x) < c.hw + pad && Math.abs(z - c.z) < c.hd + pad) return false;
    return true;
  }

  /** Would a hero walking straight from (x0,z0) to (x1,z1) run into a wall? The last `slack` units are not checked. */
  private blocked(x0: number, z0: number, x1: number, z1: number, slack = 0): boolean {
    const pad = HITBOX_RADIUS - 0.3; // a hero already leaning on a wall is not "inside" it
    const dx = x1 - x0, dz = z1 - z0, dist = Math.hypot(dx, dz);
    const steps = Math.ceil(dist / 1.2);
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      if ((1 - t) * dist < slack) break;
      const x = x0 + dx * t, z = z0 + dz * t;
      for (const c of this.walls) if (Math.abs(x - c.x) < c.hw + pad && Math.abs(z - c.z) < c.hd + pad) return true;
    }
    return false;
  }
  // Way-finding for the bots: the corners of every wall (a step outside it) are
  // the nodes, joined wherever a hero can walk straight from one to the other.
  private navPts: [number, number][] = [];
  private navAdj: [number, number][][] = [];
  private buildNav() {
    const H = this.ctx.halfSize - HITBOX_RADIUS, off = HITBOX_RADIUS + 0.8, pad = HITBOX_RADIUS - 0.3;
    this.navPts = [];
    for (const w of this.walls) for (const sx of [1, -1]) for (const sz of [1, -1]) {
      const x = w.x + sx * (w.hw + off), z = w.z + sz * (w.hd + off);
      if (Math.abs(x) > H || Math.abs(z) > H) continue;
      if (this.walls.some((c) => Math.abs(x - c.x) < c.hw + pad && Math.abs(z - c.z) < c.hd + pad)) continue;
      this.navPts.push([x, z]);
    }
    this.navAdj = this.navPts.map(() => []);
    for (let i = 0; i < this.navPts.length; i++) for (let j = i + 1; j < this.navPts.length; j++) {
      const [ax, az] = this.navPts[i], [bx, bz] = this.navPts[j];
      if (this.blocked(ax, az, bx, bz)) continue;
      const d = Math.hypot(bx - ax, bz - az);
      this.navAdj[i].push([j, d]); this.navAdj[j].push([i, d]);
    }
  }
  /**
   * Where a bot should head to reach (tx, tz): the spot itself when the way is
   * clear, else the first corner of the shortest way round the walls (bots
   * used to push against a wall for the whole match).
   */
  private steer(p: Player, tx: number, tz: number): [number, number] {
    if (!this.blocked(p.x, p.z, tx, tz, 2.5)) return [tx, tz];
    const n = this.navPts.length;
    const dist = new Array<number>(n).fill(Infinity), first = new Array<number>(n).fill(-1), done = new Array<boolean>(n).fill(false);
    for (let i = 0; i < n; i++) {
      const [x, z] = this.navPts[i];
      if (!this.blocked(p.x, p.z, x, z)) { dist[i] = Math.hypot(x - p.x, z - p.z); first[i] = i; }
    }
    let best = Infinity, hop = -1;
    for (;;) {
      let u = -1;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
      if (u < 0 || dist[u] >= best) break;
      done[u] = true;
      const [ux, uz] = this.navPts[u];
      if (!this.blocked(ux, uz, tx, tz, 2.5)) {
        const total = dist[u] + Math.hypot(tx - ux, tz - uz);
        if (total < best) { best = total; hop = first[u]; }
      }
      for (const [v, d] of this.navAdj[u]) if (dist[u] + d < dist[v]) { dist[v] = dist[u] + d; first[v] = first[u]; }
    }
    return hop < 0 ? [tx, tz] : this.navPts[hop];
  }

  // --- tick -------------------------------------------------------------------
  ability() { if (!this.youPolice) this.toggleLight(); }

  tick(dt: number, elapsed: number) {
    if (this.finished) return;
    const ctx = this.ctx;
    this.timeLeft -= dt;
    ctx.setClock(this.timeLeft);
    this.startGrace = Math.max(0, this.startGrace - dt);
    this.tagCd = Math.max(0, this.tagCd - dt);
    this.rallyT = Math.max(0, this.rallyT - dt);
    const police = this.police();

    // Reveal / flashes: 4s bright opening, then two random 2s flashes.
    if (this.revealT > 0) {
      this.revealT -= dt;
      if (this.revealT <= 0 && !this.nightFell) {
        this.nightFell = true; ctx.fx.banner('🌙 LIGHTS OUT!', '#4DA6FF');
        this.tagCd = 1.5; // nobody is stunned in the first moment of the night
      }
    }
    for (let k = 0; k < this.flashTimes.length; k++) {
      if (!this.flashed[k] && this.nightFell && this.timeLeft <= this.flashTimes[k]) {
        this.flashed[k] = true;
        this.revealT = Math.max(this.revealT, 2);
        ctx.fx.banner('⚡ LIGHTS!', '#ffe66d');
      }
    }
    if (this.revealLight) this.revealLight.intensity = this.revealT > 0 ? 4.0 : 0;

    // Getting up from a stun: shielded for a few seconds, with a short burst of
    // speed to get away. The cop cannot stun the same robber over and over.
    for (const p of this.robbers()) {
      const i = p.index;
      if (this.wasStun[i] && p.freezeT <= 0) {
        this.wasStun[i] = false;
        this.immuneT[i] = K.immune;
        this.escapeT[i] = K.escape;
        p.shieldT = K.immune; // the bubble every game uses for "cannot be hit"
        ctx.fx.burst(p.x, p.z, '#8ff0ff', 12);
        if (p.you) { ctx.fx.banner('🛡️ RUN!', '#8ff0ff'); SFX.tick(); }
      }
      this.immuneT[i] = Math.max(0, this.immuneT[i] - dt);
      this.escapeT[i] = Math.max(0, this.escapeT[i] - dt);
    }
    this.updateSight(dt);

    // Movement.
    if (this.policeIdx === 0) this.moveLocal(police, dt);
    else this.moveBotPolice(police, dt);
    for (const p of this.aliveRobbers()) {
      if (p.freezeT > 0) { this.lightOn[p.index] = false; continue; } // stunned — can't move or torch
      if (p.index === 0) this.moveLocal(p, dt);
      else this.moveBotRobber(p, dt);
    }

    // Walls.
    for (const p of ctx.players) if (!p.dead) { this.resolveWalls(p); this.clampWalls(p); }

    // Facing: follows motion, except that a torch that has found the cop stays
    // on him — a bot robber watching the cop, or your own beam once it is on
    // him — turning at a limited rate (a cop who dashes past still gets behind).
    for (const p of ctx.players) {
      if (p.dead) continue;
      const i = p.index;
      if (i !== this.policeIdx && p.freezeT > 0) { p.standFacing = null; continue; }
      const aim = i !== this.policeIdx && (i === 0 ? this.localLock(p, police) : this.wantFace[i]);
      if (aim) {
        const target = Math.atan2(police.x - p.x, police.z - p.z) + (i === 0 ? 0 : this.aimErr[i]);
        const rate = (i === 0 ? K.turn : this.botTurn()) * dt;
        const d = angDiff(target, this.faceAng[i]);
        this.faceAng[i] += Math.max(-rate, Math.min(rate, d));
        p.standFacing = this.faceAng[i];
      } else {
        p.standFacing = null;
        if (Math.hypot(p.vx, p.vz) > 1.5) this.faceAng[i] = Math.atan2(p.vx, p.vz);
      }
    }

    // Torch battery + beams.
    this.tickTorches(dt);

    // Exposure: COUNT how many robbers are lighting the cop (in cone + line of
    // sight). One beam fills the bar slowly; beams together fill it faster. The
    // cop is never frozen: torchlight only fills the bar, he keeps running.
    // Every second of light is credited to its robber (the ranking), and the
    // bar remembers whose light filled it (the coloured parts).
    const lit: Player[] = [];
    for (const p of this.robbers()) if (this.beamOn(p, police)) lit.push(p);
    this.beams = lit.length;
    if (this.startGrace <= 0) {
      if (lit.length > 0) {
        const mult = lit.length >= 3 ? K.stack3 : lit.length === 2 ? K.stack2 : 1;
        const add = Math.min(K.limit - this.exposure, dt * K.gain * mult);
        this.exposure += add;
        for (const p of lit) { this.litSec[p.index] += dt; this.share[p.index] += add / lit.length; }
        if (Math.random() < dt * 4) this.ctx.fx.burst(police.x, police.z, '#fff6c0', 4);
      } else if (this.exposure > 0) {
        const left = Math.max(0, this.exposure - dt * K.decay), f = left / this.exposure;
        this.exposure = left;
        for (const p of this.robbers()) this.share[p.index] *= f;
      }
    }

    // The cop's tag STUNS a robber (from behind) for 2s instead of catching them
    // — then he runs on. A stunned robber can't move or torch, and everyone can
    // see they're down. A shielded robber (just got up) cannot be stunned.
    if (this.startGrace <= 0 && this.tagCd <= 0 && this.exposure < K.limit) {
      for (const p of this.robbers()) {
        if (p.freezeT > 0 || this.immuneT[p.index] > 0) continue;
        const dx = police.x - p.x, dz = police.z - p.z, d = Math.hypot(dx, dz);
        if (d > CATCH_R || d < 0.001) continue;
        const fx = Math.sin(this.faceAng[p.index]), fz = Math.cos(this.faceAng[p.index]);
        if ((dx / d) * fx + (dz / d) * fz < -0.1) { this.stunRobber(p); break; } // cop is behind
      }
    }

    tickRoster(ctx, dt, elapsed);
    this.syncTorchMeshes();
    this.updateLabels(dt);
    this.updateUI();

    // Win / lose. Robbers win by blinding the cop; the cop wins by surviving the
    // night (outlasting the clock without being blinded).
    if (this.exposure >= K.limit - 1e-6) this.doFinish(false, 'The cop was blinded — robbers win!');
    else if (this.timeLeft <= 0) this.doFinish(true, 'Dawn breaks — the cop survived the night!');
  }

  private moveLocal(p: Player, dt: number) {
    const mul = p.index === this.policeIdx ? K.copSpeed : this.escapeT[p.index] > 0 ? K.escapeSpeed : 1;
    localMove(this.ctx, dt, { noClamp: true, speedMul: mul });
  }

  /** Your torch, once the cop is in it, stays on him while you move (until he gets out of reach or behind a wall). */
  private localLock(you: Player, police: Player): boolean {
    if (!this.emitting(0)) return (this.lock0 = false);
    const b = this.bars(0);
    const dx = police.x - you.x, dz = police.z - you.z, d = Math.hypot(dx, dz) || 1;
    if (d > RANGE_BY_BARS[b] + (this.lock0 ? 2 : 0) || !this.segClear(you.x, you.z, police.x, police.z)) return (this.lock0 = false);
    if (!this.lock0) {
      const fx = Math.sin(this.faceAng[0]), fz = Math.cos(this.faceAng[0]);
      this.lock0 = (dx / d) * fx + (dz / d) * fz >= Math.cos(CONE_BY_BARS[b]);
    }
    return this.lock0;
  }

  private toggleLight() {
    const i = 0;
    if (this.ctx.players[0].freezeT > 0) return; // stunned — can't torch
    if (this.battery[i] <= 0.1) return; // dead battery
    this.lightOn[i] = !this.lightOn[i];
    SFX.tick();
  }

  private tickTorches(dt: number) {
    for (const p of this.robbers()) {
      const i = p.index;
      if (this.emitting(i)) {
        this.battery[i] = Math.max(0, this.battery[i] - dt);
        if (this.battery[i] <= 0) this.lightOn[i] = false;
      } else if (p.freezeT <= 0) {
        this.battery[i] = Math.min(BATTERY_MAX, this.battery[i] + dt * K.recharge);
      }
    }
  }

  private syncTorchMeshes() {
    const now = performance.now() / 1000;
    for (const p of this.robbers()) {
      const s = this.spot[p.index], tgt = this.spotTarget[p.index];
      if (!s || !tgt) continue;
      const on = this.emitting(p.index) && !p.dead;
      const b = this.bars(p.index);
      s.intensity = on ? (p.index === 0 ? 36 : 24) : 0;
      s.distance = RANGE_BY_BARS[b] || 1;
      s.angle = CONE_BY_BARS[b] || 0.3;
      const fx = Math.sin(this.faceAng[p.index]), fz = Math.cos(this.faceAng[p.index]);
      s.position.set(p.x, 3.2, p.z);
      tgt.position.set(p.x + fx * 10, 1.2, p.z + fz * 10);
      const glow = this.torchGlow[p.index];
      if (glow) {
        // The same small light shows a robber who is down (a dizzy yellow
        // flicker) or shielded (cool blue): a stunned hero was a black shape.
        const stun = p.freezeT > 0, shield = !stun && this.immuneT[p.index] > 0;
        if (stun !== this.glowStun[p.index]) { this.glowStun[p.index] = stun; glow.color.setHex(stun ? 0xffe066 : 0xffdf9a); }
        glow.intensity = stun ? 9 + 3 * Math.sin(now * 14) : on ? 7 : shield ? 5 : 0;
        glow.position.set(p.x, stun ? 6 : 3, p.z);
      }
    }
    if (this.selfLantern) {
      const you = this.ctx.players[0];
      this.selfLantern.position.set(you.x, 4, you.z);
      this.selfLantern.visible = !you.dead;
    }
  }

  // --- bot AI -----------------------------------------------------------------
  /** Bot robbers turn their torch this fast (rad/s): easy 3.3 · normal 3.8 · hard 4.2 · expert 4.4. */
  private botTurn(): number { return 2.4 + (1 - this.ctx.diff.lapse) * 2.2; }
  /** The robber team still knows where the cop is (somebody sees him, or saw him a moment ago). */
  private copKnown(): boolean { return this.seenT < 0.6 + (1 - this.ctx.diff.lapse) * 2; } // easy 1.4 s · normal 1.8 · hard 2.2 · expert 2.4

  /**
   * What the robber team can see. A robber spots the cop inside any beam, in a
   * lightning flash, close by (bots "hear" a little further on harder levels)
   * or when he stuns somebody. Otherwise they only remember where he was.
   */
  private updateSight(dt: number) {
    const cop = this.police();
    let seen = this.revealT > 0 || this.beams > 0;
    if (!seen) {
      const r = 8 + (1 - this.ctx.diff.lapse) * 6; // easy 10.4 · normal 11.7 · hard 12.9 · expert 13.5
      for (const q of this.robbers()) {
        if (q.freezeT > 0) continue;
        const d = Math.hypot(q.x - cop.x, q.z - cop.z);
        if (d < (q.index === 0 ? ROBBER_VISION : r) && this.segClear(q.x, q.z, cop.x, cop.z)) { seen = true; break; }
      }
    }
    if (seen) {
      if (this.seenT > 0.5) for (const q of this.robbers()) this.searchStep[q.index] = 0;
      this.seenT = 0; this.lastX = cop.x; this.lastZ = cop.z;
    } else this.seenT += dt;
  }

  /** Robbers that could put a beam on (px, pz) right now: torch on, in reach, clear line. */
  private torchersOn(px: number, pz: number): Player[] {
    return this.robbers().filter((q) => q.freezeT <= 0 && this.emitting(q.index)
      && Math.hypot(q.x - px, q.z - pz) < RANGE_BY_BARS[this.bars(q.index)] + 2
      && this.segClear(q.x, q.z, px, pz));
  }

  private moveBotPolice(p: Player, dt: number) {
    p.retarget -= dt;
    this.copFleeT = Math.max(0, this.copFleeT - dt);
    this.copAvoidT = Math.max(0, this.copAvoidT - dt);
    this.copRestT = Math.max(0, this.copRestT - dt);
    this.copCommitT = Math.max(0, this.copCommitT - dt);
    this.copLitT = this.beams > 0 ? this.copLitT + dt : Math.max(0, this.copLitT - dt * 2);
    if (p.retarget <= 0) {
      const D = this.ctx.diff;
      p.retarget = 0.18 + D.lapse * 0.4;
      // He only reacts to the torches once their light has been on him for a
      // moment (his reaction time: short on the hard levels, long on easy).
      const lit = this.copLitT >= K.copReact * D.lapse ? this.torchersOn(p.x, p.z) : [];
      // Robbers he can stun now: not down, not shielded, and not the one he
      // stunned last (he moves on to somebody else — no camping on one victim).
      let prey = this.robbers().filter((q) => q.freezeT <= 0 && this.immuneT[q.index] <= 0.4);
      const others = prey.filter((q) => q.index !== this.copAvoid || this.copAvoidT <= 0);
      if (others.length) prey = others;
      // How brave is he? He hunts while the bar is behind the clock and gets
      // careful once it is ahead of it. Two beams at once always make him duck;
      // one beam only when he is being careful (worse bots hold on for longer).
      const barLeft = 1 - this.exposure / K.limit, clockLeft = Math.max(0, this.timeLeft) / this.nightLen;
      const bold = barLeft > clockLeft * (K.copBias - D.lapse * 0.3) && barLeft > 0.12;
      if (this.revealT <= 0 && (lit.length >= 2 || (lit.length && !bold))) this.copFleeT = 1.2 + D.lapse;
      let target: Player | null = null;
      // Close to a robber he has picked, he finishes the dash even with two torches on him.
      const mark = this.copCommitT > 0 ? prey.find((q) => q.index === this.copMark) ?? null : null;
      if (mark) target = mark;
      // (No hunting during the bright look at the map: he finds himself a dark corner first.)
      else if (prey.length && this.nightFell && this.copRestT <= 0 && (bold || !lit.length) && !(this.copFleeT > 0 && lit.length >= 2)) {
        let best = Infinity;
        const fewest = Math.min(...this.robbers().map((q) => this.stunCount[q.index]));
        for (const q of prey) {
          let s = Math.hypot(q.x - p.x, q.z - p.z);
          const fx = Math.sin(this.faceAng[q.index]), fz = Math.cos(this.faceAng[q.index]);
          const facing = ((p.x - q.x) * fx + (p.z - q.z) * fz) / (s || 1); // +1: looking straight at the cop
          s += facing * 5;                                 // a turned back is an easy stun
          if (this.emitting(q.index)) s -= bold ? 8 : -12;  // brave: shut the torch down; careful: keep out of it
          s += (this.stunCount[q.index] - fewest) * 9;      // spread the stuns around: nobody is picked on
          // Careful: only a safe stun — a robber close by with a flat torch or a turned back.
          if (!bold && (s > 22 || (facing > -0.3 && (this.emitting(q.index) || this.battery[q.index] >= BAR_SEC)))) continue;
          if (s < best) { best = s; target = q; }
        }
        if (bold && target && Math.hypot(target.x - p.x, target.z - p.z) < 12) { this.copMark = target.index; this.copCommitT = 1.6 - D.lapse; }
      }
      this.copHiding = !target;
      if (target) {
        // Run THROUGH the robber: once past him the cop is behind and the tag lands.
        const dx = target.x - p.x, dz = target.z - p.z, d = Math.hypot(dx, dz) || 1;
        p.tx = target.x + (dx / d) * 4; p.tz = target.z + (dz / d) * 4;
      } else {
        // Keep out of the light: pick the nearby spot that breaks the most
        // lines of sight and is far from every robber who still has battery.
        const threats = this.robbers().filter((q) => q.freezeT <= 0 && this.battery[q.index] > 0.6);
        let bx = p.x, bz = p.z, bs = -Infinity;
        const H = this.ctx.halfSize - 3;
        for (let k = 0; k < 15; k++) {
          // The spot he is already running to is judged too (and liked a little
          // more), so he does not dither between two hiding places.
          const keep = k === 0 && this.copHiding && Math.hypot(p.vx, p.vz) > 4; // (not a spot he is stuck on the way to)
          const a = Math.random() * Math.PI * 2, r = 8 + Math.random() * 14;
          const x = keep ? p.tx : Math.max(-H, Math.min(H, p.x + Math.cos(a) * r)), z = keep ? p.tz : Math.max(-H, Math.min(H, p.z + Math.sin(a) * r));
          if (keep ? Math.hypot(x - p.x, z - p.z) < 3 : !this.freeSpot(x, z) || !this.segClear(p.x, p.z, x, z)) continue; // a place he can stand on and run straight to
          let sc = keep ? 0.8 : 0;
          for (const q of threats) {
            const dq = Math.hypot(q.x - x, q.z - z);
            if (!this.segClear(q.x, q.z, x, z)) sc += 2.5;
            else if (dq > RANGE_BY_BARS[this.bars(q.index)] + 2) sc += 2;
            sc += Math.min(1.5, dq / 20);
          }
          if (sc > bs) { bs = sc; bx = x; bz = z; }
        }
        if (Math.hypot(bx - p.x, bz - p.z) > 2 || !threats.length) { p.tx = bx; p.tz = bz; }
      }
    }
    const [sx, sz] = this.steer(p, p.tx, p.tz);
    botMove(this.ctx, p, sx, sz, dt, { noClamp: true, speedMul: K.copSpeed });
  }

  private moveBotRobber(p: Player, dt: number) {
    const i = p.index, cop = this.police(), D = this.ctx.diff;
    const known = this.copKnown();
    const kx = known ? cop.x : this.lastX, kz = known ? cop.z : this.lastZ;
    const dx = kx - p.x, dz = kz - p.z, d = Math.hypot(dx, dz) || 1;
    const los = known && this.segClear(p.x, p.z, cop.x, cop.z);
    const b = this.bars(i), range = RANGE_BY_BARS[b];
    const reach = los && d < range - 0.5;

    // Torch: switch ON when the cop is in reach and the torch points at him —
    // with at least one full bar, or with whatever is left when a mate has just
    // been stunned (everybody helps). Hold it until the battery is nearly flat
    // or he has been out of the beam for a moment. While SEARCHING, a short
    // sweep of light now and then (it is how they find a cop who hides).
    if (this.lightOn[i]) {
      this.lostT[i] = !known ? this.lostT[i] + dt * 0.5 : los && d < range + 1.5 ? 0 : this.lostT[i] + dt;
      if (this.battery[i] < 0.15 || this.lostT[i] > 0.45 || !this.nightFell) this.lightOn[i] = false;
    } else if (reach && this.nightFell && Math.abs(angDiff(Math.atan2(dx, dz), this.faceAng[i])) < CONE_BY_BARS[b]) {
      this.reactT[i] -= dt;
      const need = this.rallyT > 0 && D.lapse < 0.5 ? K.rallyNeed : BAR_SEC - 0.01;
      if (this.reactT[i] <= 0 && this.battery[i] >= need) { this.lightOn[i] = true; this.lostT[i] = 0; }
    } else {
      this.reactT[i] = D.lapse * 0.7;
      if (!known && this.nightFell && D.lapse < 0.5) {
        this.scanT[i] -= dt;
        if (this.scanT[i] <= 0 && this.battery[i] >= BAR_SEC * 2) { this.scanT[i] = 3.5 + Math.random() * 2; this.lightOn[i] = true; this.lostT[i] = 0.05; }
      }
    }
    // Eyes on the cop while he is anywhere near: facing him is what stops a tag.
    this.wantFace[i] = known && (this.lightOn[i] || (los && d < range + 4) || d < 13);

    p.retarget -= dt;
    if (p.retarget <= 0) {
      p.retarget = 0.16 + D.lapse * 0.45 + Math.random() * 0.15;
      this.aimErr[i] = (Math.random() - 0.5) * 2 * D.err * 1.4; // ±0.42 easy · ±0.25 normal · ±0.11 hard
      if (known) this.planAttack(p, cop, d, b);
      else this.planSearch(p);
    }
    const [sx, sz] = this.steer(p, p.tx, p.tz);
    botMove(this.ctx, p, sx, sz, dt, { noClamp: true, speedMul: this.escapeT[i] > 0 ? K.escapeSpeed : 1 });
  }

  /** The cop is out of sight: go to where he was last seen, then sweep the yard, each bot its own way round. */
  private planSearch(p: Player) {
    const i = p.index, R = this.ctx.halfSize * 0.58;
    const pts: [number, number][] = [[R, R], [-R, R], [-R, -R], [R, -R], [0, 0]];
    for (let guard = 0; guard < 6; guard++) {
      const step = this.searchStep[i];
      let tx = this.lastX + Math.sin(i * 2.1) * 4, tz = this.lastZ + Math.cos(i * 2.1) * 4;
      if (step > 0) [tx, tz] = pts[(i * 2 + step * (i % 2 ? 1 : 3)) % pts.length];
      if (Math.hypot(tx - p.x, tz - p.z) < 6) { this.searchStep[i]++; continue; }
      p.tx = tx; p.tz = tz;
      return;
    }
  }

  /**
   * The team knows where the cop is. Each robber takes a place on a ring at
   * torch distance around him — spread out, with a clear line to him — backs
   * off when he comes for them, runs when just back on their feet, and keeps
   * further away while the battery is flat.
   */
  private planAttack(p: Player, cop: Player, d: number, b: number) {
    const i = p.index, D = this.ctx.diff;
    const ux = (p.x - cop.x) / d, uz = (p.z - cop.z) / d; // from the cop to me
    const cv = Math.hypot(cop.vx, cop.vz);
    const charging = cv > 5 && (cop.vx * ux + cop.vz * uz) / cv > 0.75 && d < 17;
    const flat = !this.lightOn[i] && this.battery[i] < (this.rallyT > 0 ? K.rallyNeed : BAR_SEC);
    const opening = !this.nightFell; // the bright look at the map: take a place, keep a distance
    const want = this.escapeT[i] > 0 ? 22 : flat ? 19 : opening ? 17 : Math.max(9.5, Math.min(15, RANGE_BY_BARS[b] - 5));
    const mates = this.robbers().filter((q) => q !== p && q.freezeT <= 0);
    const here = Math.atan2(ux, uz);
    const hurry = charging || d < want - 3; // too close: getting away matters more than a good place
    let bx = p.x, bz = p.z, bs = -Infinity;
    for (const off of [0, 0.5, -0.5, 1.0, -1.0, 1.6, -1.6]) {
      const a = here + off, x = cop.x + Math.sin(a) * want, z = cop.z + Math.cos(a) * want;
      if (!this.freeSpot(x, z)) continue;
      let s = -Math.hypot(x - p.x, z - p.z) * (hurry ? 0.2 : 0.5);
      if (!this.segClear(p.x, p.z, x, z)) s -= 4;                       // a wall in the way: a longer walk
      if (!flat && this.segClear(x, z, cop.x, cop.z)) s += 6;           // a clear line to shine along
      if (flat && !this.segClear(x, z, cop.x, cop.z)) s += 3;           // recharging: behind cover is better
      if (D.lapse < 0.5) {                                              // easy bots do not think about their mates
        let sep = 1.4;
        for (const q of mates) sep = Math.min(sep, Math.abs(angDiff(Math.atan2(q.x - cop.x, q.z - cop.z), a)));
        s += sep * 4;                                                   // spread out around him
      }
      if (hurry) s += Math.abs(off) < 0.6 ? 2 : -2;                     // straight back, not across his path
      if (s > bs) { bs = s; bx = x; bz = z; }
    }
    if (bs === -Infinity) { bx = p.x + ux * 10; bz = p.z + uz * 10; }
    p.tx = bx; p.tz = bz;
  }

  private stunRobber(p: Player) {
    const i = p.index, cop = this.police();
    p.freezeT = Math.max(p.freezeT, K.stun);
    p.zapped = true; // dizzy stars + the stunned pose
    p.vx = 0; p.vz = 0; p.standFacing = null;
    this.wasStun[i] = true;
    this.stunCount[i]++;
    this.lightOn[i] = false;
    if (i === 0) this.lock0 = false;
    const s = this.spot[i]; if (s) s.intensity = 0;
    // Everybody sees where it happened: the others come and light the cop.
    this.seenT = 0; this.lastX = cop.x; this.lastZ = cop.z;
    this.rallyT = 3.5;
    this.copAvoid = i; this.copAvoidT = K.stun + K.immune + 2;
    this.tagCd = 0.5; // brief beat before the next tag
    // Hit and run: a bot cop slips back into the dark before he hunts again
    // (easy 3.4 s · normal 2.6 · hard 1.9 · expert 1.5), so the robbers get a breather.
    this.copRestT = K.copRest + this.ctx.diff.lapse * K.copRestLapse;
    this.copCommitT = 0;
    cop.retarget = 0;
    SFX.hit();
    this.ctx.fx.burst(p.x, p.z, '#ffe66d', 16);
    this.ctx.fx.shake(1.2);
    this.ctx.fx.banner(p.you ? '💫 STUNNED!' : `${p.hero.name} STUNNED!`, '#ffe66d');
  }

  // --- walls ------------------------------------------------------------------
  private resolveWalls(p: Player) {
    for (const c of this.walls) {
      const dx = p.x - c.x, dz = p.z - c.z;
      const clampX = Math.max(-c.hw, Math.min(c.hw, dx));
      const clampZ = Math.max(-c.hd, Math.min(c.hd, dz));
      const nx = c.x + clampX, nz = c.z + clampZ;
      let ox = p.x - nx, oz = p.z - nz;
      let d = Math.hypot(ox, oz);
      if (d >= HITBOX_RADIUS) continue;
      if (d < 0.0001) {
        const px = c.hw - Math.abs(dx), pz = c.hd - Math.abs(dz);
        if (px < pz) { ox = Math.sign(dx) || 1; oz = 0; d = 1; } else { ox = 0; oz = Math.sign(dz) || 1; d = 1; }
      }
      const push = HITBOX_RADIUS - d, ux = ox / d, uz = oz / d;
      p.x += ux * push; p.z += uz * push;
      const into = p.vx * ux + p.vz * uz;
      if (into < 0) { p.vx -= into * ux; p.vz -= into * uz; }
    }
  }

  private clampWalls(p: Player) {
    const H = this.ctx.halfSize - HITBOX_RADIUS;
    if (p.x < -H) { p.x = -H; if (p.vx < 0) p.vx = 0; }
    if (p.x > H) { p.x = H; if (p.vx > 0) p.vx = 0; }
    if (p.z < -H) { p.z = -H; if (p.vz < 0) p.vz = 0; }
    if (p.z > H) { p.z = H; if (p.vz > 0) p.vz = 0; }
  }

  // --- DOM overlay ------------------------------------------------------------
  private buildUI() {
    document.getElementById('mzUI')?.remove();
    const ui = document.createElement('div');
    ui.id = 'mzUI';
    ui.style.cssText = 'position:fixed;inset:0;z-index:8;pointer-events:none;font-family:Nunito,system-ui,sans-serif;color:#fff;';
    // The bar is built from one part per robber, in that robber's colour: at a
    // glance everybody sees whose torch has done the most.
    const segs = this.robbers().map((p) => `<div class="mzSeg" style="height:100%;width:0%;background:${p.hero.col};box-shadow:inset -1px 0 0 rgba(0,0,0,.45);transition:width .1s;"></div>`).join('');
    ui.innerHTML = `
      <div id="mzBand" class="hudBand" style="display:flex;flex-direction:column;align-items:center;gap:3px;">
        <div style="font-family:Bungee,system-ui,sans-serif;font-size:13px;letter-spacing:1px;text-shadow:0 2px 0 rgba(0,0,0,.6);white-space:nowrap;">🔦 ${tr('COP BLINDED')}</div>
        <div style="display:flex;direction:ltr;width:220px;height:16px;background:rgba(0,0,0,.55);border-radius:9px;overflow:hidden;border:2px solid rgba(255,255,255,.3);">${segs}</div>
        <div id="mzInfo" style="display:none;font-family:Bungee,system-ui,sans-serif;font-size:15px;text-shadow:0 2px 0 rgba(0,0,0,.6);white-space:nowrap;"></div>
      </div>
      <div id="mzRobber" style="position:fixed;left:0;right:0;bottom:24px;display:none;flex-direction:column;align-items:center;gap:10px;">
        <div style="display:flex;gap:6px;">
          <span class="mzBar"></span><span class="mzBar"></span><span class="mzBar"></span>
        </div>
        <button id="mzLight" class="ctl" style="pointer-events:auto;">🔦 ${tr('TORCH')}</button>
      </div>`;
    document.body.appendChild(ui);
    setAbility(this.youPolice ? 'none' : 'own');
    this.ui = ui;
    this.segEl = Array.from(ui.querySelectorAll('.mzSeg')) as HTMLElement[];
    this.infoEl = ui.querySelector('#mzInfo')!;
    this.bandEl = ui.querySelector('#mzBand')!;
    this.bandKey = '';
    this.barsEl = Array.from(ui.querySelectorAll('.mzBar')) as HTMLElement[];
    for (const bar of this.barsEl) bar.style.cssText = 'width:34px;height:12px;border-radius:4px;background:#2fe04a;box-shadow:0 0 8px rgba(47,224,74,.6);';
    this.lightBtn = ui.querySelector('#mzLight')!;
    this.lightBtn.style.cssText += 'font-family:Bungee,system-ui,sans-serif;font-size:18px;border:none;border-radius:14px;padding:14px 26px;min-height:62px;color:#12142e;background:#FFD23F;cursor:pointer;box-shadow:0 5px 0 rgba(0,0,0,.35);';
    this.lightBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.toggleLight(); });
    if (this.youPolice) {
      (ui.querySelector('#mzInfo') as HTMLElement).style.display = 'block';
    } else {
      (ui.querySelector('#mzRobber') as HTMLElement).style.display = 'flex';
    }
    this.ctx.setScore(this.police(), '🚔');
    for (const p of this.robbers()) this.ctx.setScore(p, '🔦0');
  }

  /**
   * The bar sits right under the rule line. That line is two lines tall in
   * Arabic and on narrow phones, and the bar used to be printed over it.
   */
  private placeBand() {
    const o = document.getElementById('objective');
    if (!o || !this.bandEl) return;
    const r = o.getBoundingClientRect();
    const key = `${innerWidth}x${innerHeight}:${Math.round(r.left)},${Math.round(r.bottom)},${Math.round(r.width)}`;
    if (key === this.bandKey) return;
    this.bandKey = key;
    this.bandEl.style.top = '';
    const b = this.bandEl.getBoundingClientRect();
    const under = r.height > 0 && r.left < b.right && r.right > b.left; // the rule line is above the bar (portrait), not beside it
    if (under && r.bottom + 4 > b.top) this.bandEl.style.top = `${Math.round(r.bottom + 4)}px`;
  }

  private updateUI() {
    if (!this.ui) return;
    if (this.uiFrame++ % 20 === 0) this.placeBand();
    // Runs every frame: the setters only touch the DOM when the value changes.
    this.robbers().forEach((p, k) => {
      setCss(this.segEl[k], 'width', pct(this.share[p.index] / K.limit));
      // Score card: whole seconds of torchlight this robber has put on the cop.
      this.ctx.setScore(p, `🔦${Math.floor(this.litSec[p.index])}`);
    });
    if (this.youPolice) {
      const word = tr('Survive');
      setText(this.infoEl, `🚔 ${word}: ${Math.max(0, Math.ceil(this.timeLeft))}${word === 'Survive' ? 's' : ' ث'}`);
    } else {
      const b = this.bars(0);
      const on = this.emitting(0);
      this.barsEl.forEach((bar, k) => {
        const lit = k < b;
        setCss(bar, 'background', lit ? (on ? '#ffd23f' : '#2fe04a') : 'rgba(255,255,255,.15)');
        setCss(bar, 'boxShadow', lit ? `0 0 8px ${on ? 'rgba(255,210,63,.7)' : 'rgba(47,224,74,.6)'}` : 'none');
      });
      setCss(this.lightBtn, 'opacity', this.battery[0] > 0.1 ? '1' : '0.4');
      setText(this.lightBtn, on ? `🔦 ${tr('ON')}` : `🔦 ${tr('TORCH')}`);
    }
  }

  private doFinish(policeWon: boolean, subtitle: string) {
    if (this.finished) return;
    this.finished = true;
    document.getElementById('mzUI')?.remove();
    // Everybody back on show for the results parade (they were hidden in the dark).
    for (const p of this.ctx.players) {
      const l = this.labels[p.index]; if (l) p.group.remove(l);
      const r = this.shieldRing[p.index]; if (r) r.visible = false;
      p.group.visible = !p.dead;
      p.standFacing = null; p.shieldT = 0;
      if (p.ring) p.ring.visible = true;
      if (p.glow) p.glow.visible = true;
    }
    // Lights on and the walls out of the way: the line-up used to stand in
    // the dark, half hidden behind the maze.
    if (this.revealLight) this.revealLight.intensity = 4;
    for (const m of this.wallMeshes) m.visible = false;
    for (const p of this.robbers()) { const s = this.spot[p.index]; if (s) s.intensity = 0; const g = this.torchGlow[p.index]; if (g) g.intensity = 0; }
    const ctx = this.ctx;
    ctx.players.forEach((p) => {
      if (p.index === this.policeIdx) (p as any)._res = tr(policeWon ? '🚔 SURVIVED' : '😵 BLINDED');
      else (p as any)._res = tr(`🔦 LIGHT ${this.litSec[p.index].toFixed(1)}s`);
    });
    // The winning side is on top (the cop alone, or the three robbers). Among
    // the robbers the one who kept the torch on the cop the longest is first,
    // then the next: a robber who hid all night is last of the three.
    ctx.finish(rankBy(ctx, (p) =>
      p.index === this.policeIdx ? (policeWon ? 1e6 : -1) : this.litSec[p.index],
    ), subtitle);
  }
}
