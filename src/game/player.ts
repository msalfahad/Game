import * as THREE from 'three';
import type { Hero } from '../data/characters';
import { heroImg } from '../data/characters';
import { applyHeroLook, hasCharModel, heroLook, makeCharInstance, type HeroFx } from './char3d';
import { poseRigBlended, type Rig, type AnimState } from './charanim';
import { poseDanceBlended } from './dance';
import { keepAlive } from '../core/gpu';
import {
  fxAttach, fxRegister, fxActors, fxImpact, fxDust, fxLand, fxStreaks, fxTrail, fxKO, fxSparkle, fxPower, fxBeam,
  fxPulse, fxFrost, fxConfetti, fxPin, K_STAR, K_GLINT, PINS_PER_ACTOR, type FxActor,
} from './fx/kit';

// Identical hitboxes for every hero (SPEC section 3) — the disc radius does NOT
// scale with stats. Stats only change feel (speed/knockback), never reach.
export const HITBOX_RADIUS = 3.0;

const texCache: Record<string, THREE.Texture> = {};
const texLoaded: Record<string, boolean> = {};
const texWaiters: Record<string, (() => void)[]> = {};
function charTex(h: Hero): THREE.Texture {
  if (texCache[h.key]) return texCache[h.key];
  const t = new THREE.TextureLoader().load(heroImg(h), () => {
    texLoaded[h.key] = true;
    for (const cb of texWaiters[h.key] ?? []) cb();
    texWaiters[h.key] = [];
  });
  t.magFilter = THREE.LinearFilter;
  t.colorSpace = THREE.SRGBColorSpace;
  texCache[h.key] = t;
  return t;
}
/** Run cb once the hero's base texture has actually decoded (never before). */
function onCharTex(h: Hero, cb: () => void) {
  if (texLoaded[h.key]) cb();
  else (texWaiters[h.key] ??= []).push(cb);
}

// --- real animation frames ---------------------------------------------------
// Heroes with a sliced animation sheet (public/chars/anim/<key>.png) get REAL
// frame-by-frame walk/run animation from their own art. Strip layout:
// cell 0 = idle (front view), cells 1-8 = walk cycle, cells 9-16 = run cycle,
// all side view facing RIGHT. Square cells, feet on the cell floor.
export const ANIM_CELLS = 17;
const IDLE_F = 0, WALK_F = 1, RUN_F = 9, JUMP_F = 12; // run "UP" pose for air
const animCache: Record<string, THREE.Texture | null> = {};
const animWaiters: Record<string, ((t: THREE.Texture | null) => void)[]> = {};

function animBase(): string {
  // Respect Vite's base path (game is served from a sub-path on Pages).
  return (import.meta as any).env?.BASE_URL ?? './';
}

function loadAnim(hero: Hero, onReady: (t: THREE.Texture | null) => void) {
  if (hero.key in animCache) return onReady(animCache[hero.key]);
  if (animWaiters[hero.key]) return void animWaiters[hero.key].push(onReady);
  animWaiters[hero.key] = [onReady];
  const done = (t: THREE.Texture | null) => {
    animCache[hero.key] = t;
    for (const cb of animWaiters[hero.key] ?? []) cb(t);
    delete animWaiters[hero.key];
  };
  // Single-file build embeds the strips on window.__CHAR_ANIM. The ?v= busts
  // stale phone caches whenever the art generation changes.
  const inline = (globalThis as any).__CHAR_ANIM as Record<string, string> | undefined;
  const img = new Image();
  img.src = inline?.[hero.key] ?? animBase() + 'chars/anim/' + hero.key + '.webp?v=4';
  img.onload = () => {
    const t = new THREE.Texture(img);
    t.colorSpace = THREE.SRGBColorSpace;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    done(t);
  };
  img.onerror = () => done(null); // no sheet for this hero (yet) → puppet
}

// --- 2D puppet slices --------------------------------------------------------
// The character art is cut into body / legs / arms pieces so the ORIGINAL art
// walks: legs scissor, arms swing, torso leans — like a paper puppet. Slices
// are fractions of the source image and cached per hero.

interface PuppetTex {
  torso: THREE.CanvasTexture;
  legL: THREE.CanvasTexture;
  legR: THREE.CanvasTexture;
  armL: THREE.CanvasTexture;
  armR: THREE.CanvasTexture;
}
const puppetCache: Record<string, PuppetTex> = {};
const puppetWaiters: Record<string, ((p: PuppetTex) => void)[]> = {};

function slice(img: HTMLImageElement, x0: number, y0: number, x1: number, y1: number): THREE.CanvasTexture {
  const w = Math.max(2, Math.round(img.width * (x1 - x0)));
  const h = Math.max(2, Math.round(img.height * (y1 - y0)));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.drawImage(img, img.width * x0, img.height * y0, w, h, 0, 0, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  return t;
}

function loadPuppet(hero: Hero, onReady: (p: PuppetTex) => void) {
  const cached = puppetCache[hero.key];
  if (cached) return onReady(cached);
  if (puppetWaiters[hero.key]) return void puppetWaiters[hero.key].push(onReady);
  puppetWaiters[hero.key] = [onReady];
  const img = new Image();
  img.src = heroImg(hero);
  img.onload = () => {
    const p: PuppetTex = {
      torso: slice(img, 0, 0, 1, 0.74), // head + body
      legL: slice(img, 0.14, 0.66, 0.52, 1), // lower left
      legR: slice(img, 0.48, 0.66, 0.86, 1), // lower right
      armL: slice(img, 0, 0.3, 0.24, 0.74), // left side
      armR: slice(img, 0.76, 0.3, 1, 0.74), // right side
    };
    puppetCache[hero.key] = p;
    for (const cb of puppetWaiters[hero.key] ?? []) cb(p);
    delete puppetWaiters[hero.key];
  };
}

// --- hero "juice" assets (shared by every rider, built once) -----------------
// Blob contact shadow: one 64 px radial gradient on a flat quad. It stays on
// the floor while the hero jumps (and shrinks with height), so jump height and
// the landing spot read even on the Low tier's small shadow map.
let blobGeo: THREE.PlaneGeometry | null = null;
let blobMat: THREE.MeshBasicMaterial | null = null;
function blobAssets() {
  if (!blobGeo) {
    blobGeo = keepAlive(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d')!;
    const g = x.createRadialGradient(32, 32, 2, 32, 32, 31);
    g.addColorStop(0, 'rgba(0,0,0,0.85)');
    g.addColorStop(0.55, 'rgba(0,0,0,0.5)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
    blobMat = keepAlive(new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(c), transparent: true, opacity: 0.55, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
  }
  return { geo: blobGeo, mat: blobMat! };
}

// Status shells: a faceted ice block (frozen) and a soft bubble (shield). One
// tiny fresnel shader, two shared materials, created the first time a hero
// needs one.
let iceGeo: THREE.BufferGeometry | null = null;
let bubbleGeo: THREE.BufferGeometry | null = null;
let iceMat: THREE.ShaderMaterial | null = null;
let bubbleMat: THREE.ShaderMaterial | null = null;
function shellMaterial(col: number, pow: number, facet: number, base: number, rim: number) {
  return keepAlive(new THREE.ShaderMaterial({
    uniforms: { uCol: { value: new THREE.Color(col) }, uPow: { value: pow }, uFacet: { value: facet }, uBase: { value: base }, uRim: { value: rim } },
    transparent: true, depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uCol; uniform float uPow, uFacet, uBase, uRim;
      varying vec3 vN; varying vec3 vV;
      void main() {
        vec3 n = normalize(vN);
        float f = pow(1.0 - abs(dot(n, normalize(vV))), uPow);
        float facet = 0.5 + 0.5 * dot(n, normalize(vec3(0.3, 0.8, 0.5)));
        gl_FragColor = vec4(mix(uCol, vec3(1.0), clamp(f * 0.7 + facet * uFacet, 0.0, 1.0)), uBase + f * uRim);
      }`,
  }));
}
function shellAssets(kind: 1 | 2) {
  if (kind === 1) {
    iceGeo ??= keepAlive(new THREE.IcosahedronGeometry(1, 0));
    iceMat ??= shellMaterial(0x8fdcff, 1.4, 0.4, 0.34, 0.55);
    return { geo: iceGeo, mat: iceMat };
  }
  bubbleGeo ??= keepAlive(new THREE.SphereGeometry(1, 18, 12));
  bubbleMat ??= shellMaterial(0x9fe6ff, 2.2, 0, 0.06, 0.8);
  return { geo: bubbleGeo, mat: bubbleMat };
}

const GOLD_R = 1, GOLD_G = 0.64, GOLD_B = 0.05; // #FFD23F in linear RGB
const SQ_K = 380, SQ_D = 13; // squash spring: ~3.1 Hz, two visible bounces
const LEAN_K = 150, LEAN_D = 15;
const CAST_LEN = 0.42;

export type Team = 0 | 1;

// A hero riding a hover disc. The character is the player's OWN ART, animated
// as a 2D puppet: the image is split into torso, legs and arms; legs scissor
// and arms swing while running, the torso leans into turns, everything tucks
// on jumps. Feet stay anchored to the disc so nothing jitters at the bottom.
export class Player implements FxActor {
  hero: Hero;
  you: boolean;
  team: Team;
  index: number;

  x = 0;
  z = 0;
  vx = 0;
  vz = 0;
  y = 0;
  vy = 0;
  face = { x: 0, z: -1 };

  dead = false;

  pts = 0;
  hp = 100;
  lives = 3;
  score = 0;

  cd = 0;
  armed = false;

  grounded = true;
  airJumps = 0;
  dashCd = 0;
  diveT = 0;

  freezeT = 0;
  speedT = 0;
  shoesT = 0; // ⚡ speed-shoes perk: x2 speed while active
  giantT = 0;
  shieldT = 0;
  invulnT = 0;
  flinchT = 0; // snowball-hit reaction: brief stagger lean + red flash
  held = false;
  zapped = false;

  wp = 0;
  lap = 0;

  retarget = 0;
  want = 0.5;
  tx = 0;
  tz = 0;
  tw: { x: number; z: number } | null = null;

  pos = 0.5;
  side: 'bottom' | 'top' | 'left' | 'right' = 'bottom';
  /** Hockey: mounted on a sliding ride — lock facing, no sideways run cycle. */
  riding = false;
  /** Musical Chairs: seated on a chair — play the sit pose, don't walk. */
  sitting = false;
  /** Musical Chairs: knocked flat by a HIT — lie on the floor, can't act. */
  fallen = false;
  /** Hot Potato: stand in place facing this heading (radians) instead of moving. */
  standFacing: number | null = null;

  // Three.js
  group = new THREE.Group();
  sprite!: THREE.Object3D; // torso piece (kept as `sprite` for compatibility)
  ring!: THREE.Mesh;
  glow!: THREE.Mesh;
  private charGroup = new THREE.Group();
  private pieceMats: THREE.MeshBasicMaterial[] = [];
  private torsoM: THREE.Mesh | null = null;
  private legLM: THREE.Mesh | null = null;
  private legRM: THREE.Mesh | null = null;
  private armLM: THREE.Mesh | null = null;
  private armRM: THREE.Mesh | null = null;
  private legY = 0;
  private armY = 0;
  private torsoY = 0;
  private baseH = 0;
  private px = 0;
  private pz = 0;
  private wasAirborne = false;
  private landSquash = 0;
  // Frame-animation mode (real sliced walk/run frames from the hero's sheet).
  private frameM: THREE.Mesh | null = null;
  private frameTex: THREE.Texture | null = null;
  private frameIdx = -1;
  private strideT = 0;
  private facing = 1; // 1 = right (sheet frames face right)
  // Real 3D model mode (public/models/<key>.glb). When active the 2D sprite /
  // frame / puppet path is bypassed entirely and the mesh is rotated to face
  // the way the hero moves (or, in hockey, across the rink at the opponent).
  private model3d: THREE.Group | null = null;
  private rig3d: Rig | null = null;
  private use3d = false;
  private heroFx: HeroFx | null = null; // tint/flash uniforms of the 3D hero material
  private faceAngle = 0; // smoothed Y rotation of the 3D model
  private bobPhase = 0;
  private stridePhase = 0; // locomotion phase for the skeletal walk/run cycle
  private animAmt = 0; // eased 0..1 blend so motion starts/stops smoothly
  /** Force a one-shot animation (celebration dance / wave) regardless of movement. */
  celebrate = false;
  /** The winner dance to perform while `celebrate` is on (an id from src/data/dances.ts); '' = the plain cheer pose. */
  dance = '';
  private danceT = 0;
  /** Parade pose for everyone who did not win: polite clap, or the last-place slump. */
  podium: '' | 'clap' | 'lose' = '';

  // --- juice: squash & stretch, lean, hit reaction, status reads ---------------
  // Purely visual and on REAL time (driven once per rendered frame by the fx
  // kit), so none of it can change where a hero is or when anything happens.
  private col3 = new THREE.Color();
  private blob: THREE.Mesh | null = null;
  private shell: THREE.Mesh | null = null;
  private shellKind = 0;
  private sqY = 1; // squash spring: charGroup scale.y (x/z keep the volume)
  private sqV = 0;
  private sqRest = 1; // where the spring settles (stretched while rising/falling)
  private poseSq = 1; // extra bounce written by the pose (idle hop, stride)
  private popS = 0; // uniform "pop" on a hit
  private leanX = 0; // world-space tilt of the body (radians), a damped spring
  private leanZ = 0;
  private leanVX = 0;
  private leanVZ = 0;
  private hitHold = 0; // visual hit-stop: the pose is held this long
  private hitPoseT = 0;
  private hitClock = 0;
  private flashT = 0;
  private castT = -1; // ability pose progress in seconds (-1 = off)
  private iceOn = false;
  private dashT = 0;
  private armedGlow = false;
  private readyPulse = 0;
  private hitCd = 0;
  private sparkleCd = 0;
  private trailAcc = 0;
  private confettiAcc = 0;
  private skidCd = 0;
  private runArmed = true;
  private fallV = 0;
  private evx = 0; // smoothed velocity estimate
  private evz = 0;
  private lastBob = 0;
  private jInit = false;
  // Last frame's state, for edge detection.
  private qx = 0; private qz = 0; private qy = 0;
  private qvx = 0; private qvz = 0;
  private qAir = false;
  private qDead = false; private qLives = 0; private qScore = 0; private qPts = 0; private qHp = 0;
  private qFlinch = 0; private qFreeze = 0; private qInvuln = 0; private qShield = 0;
  private qSpeedT = 0; private qShoes = 0; private qGiant = 0; private qCd = 0; private qDash = 0; private qDive = 0;
  private qCelebrate = false; private qScoreAt = 0;

  scoreEl: HTMLElement | null = null;
  headEl: HTMLElement | null = null;

  constructor(hero: Hero, you: boolean, index: number, team: Team) {
    this.hero = hero;
    this.you = you;
    this.index = index;
    this.team = team;
  }

  buildRider(scene: THREE.Scene) {
    const r = HITBOX_RADIUS;
    const grp = new THREE.Group();

    // Player marker: a plain colored RING on the ground — the map shows
    // through the middle (no dark disc), per design feedback.
    this.ring = new THREE.Mesh(
      new THREE.TorusGeometry(r * 0.95, 0.3, 8, 28),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(this.hero.col).getHex() }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.22;
    grp.add(this.ring);

    // Soft halo just outside the ring; brightens while an ability is armed.
    this.glow = new THREE.Mesh(
      new THREE.RingGeometry(r * 1.05, r * 1.42, 28),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(this.hero.col).getHex(), transparent: true, opacity: 0.28, side: THREE.DoubleSide, forceSinglePass: true }),
    );
    this.glow.rotation.x = -Math.PI / 2;
    this.glow.position.y = 0.08;
    grp.add(this.glow);

    // Blob contact shadow (see blobAssets): cheap grounding on every tier.
    const ba = blobAssets();
    this.blob = new THREE.Mesh(ba.geo, ba.mat);
    this.blob.scale.setScalar(r * 2.5);
    this.blob.position.y = 0.13;
    this.blob.renderOrder = 1;
    grp.add(this.blob);
    this.col3.set(this.hero.col);
    this.shell = null;
    this.shellKind = 0;
    this.jInit = false;

    // Start as the plain full-art sprite; swap to the puppet when slices load.
    // Visual height only (the hitbox stays HITBOX_RADIUS): the world picks the
    // scale, bigger in the arena games, classic 2.15 where heroes sit in a vehicle.
    this.baseH = r * heroLook.scale;
    const W = this.baseH * 0.82;
    const startSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: charTex(this.hero), transparent: true, depthWrite: false }));
    startSprite.scale.set(W, this.baseH, 1);
    startSprite.position.y = this.baseH * 0.5 + 0.15;
    // Hide until the texture has decoded — an unloaded texture renders as an
    // opaque BLACK box, which is the "black square" characters at match start.
    // For heroes with a 3D model we keep it hidden entirely (the base webp has
    // a dark backdrop that reads as a black box); the ring marks the player
    // until the GLB loads a moment later.
    startSprite.visible = false;
    if (!hasCharModel(this.hero.key)) onCharTex(this.hero, () => { startSprite.visible = true; });
    grp.add(startSprite);
    this.sprite = startSprite;
    this.charGroup = new THREE.Group();
    grp.add(this.charGroup);

    // Prefer a REAL 3D model when the hero has one (public/models/<key>.glb):
    // it shows the back, has depth, and can turn to face the opponent. The
    // plain sprite stands in until it loads; on a miss we fall back to the 2D
    // animation frames / puppet.
    this.frameM = null;
    this.frameTex = null;
    this.frameIdx = -1;
    if (hasCharModel(this.hero.key)) {
      makeCharInstance(this.hero.key, this.baseH, (inst) => {
        if (!grp.parent) return;
        if (!inst) { this.load2D(grp, startSprite, W); return; } // model failed → 2D
        grp.remove(startSprite);
        this.model3d = inst.model;
        this.heroFx = applyHeroLook(inst.model, this.hero.col);
        this.rig3d = inst.rig;
        this.use3d = true;
        this.charGroup.add(this.model3d);
        this.sprite = this.model3d as unknown as THREE.Object3D;
      });
    } else {
      this.load2D(grp, startSprite, W);
    }

    this.group = grp;
    scene.add(grp);
    // Effects kit: make sure its pools are in this scene and tick this rider's
    // juice once per rendered frame.
    fxAttach(scene);
    fxRegister(this);
    (globalThis as any).__gfx?.players.push(this); // capture hook (see world.ts)
  }

  /** Load the 2D animation frames (or puppet fallback) onto the rider group. */
  private load2D(grp: THREE.Group, startSprite: THREE.Object3D, W: number) {
    loadAnim(this.hero, (sheet) => {
      if (!grp.parent) return;
      if (sheet) {
        grp.remove(startSprite);
        const H = this.baseH * 1.06;
        const geo = new THREE.PlaneGeometry(H, H); // square cells
        geo.translate(0, H / 2, 0);
        this.frameTex = sheet.clone();
        this.frameTex.needsUpdate = true;
        this.frameTex.repeat.set(1 / ANIM_CELLS, 1);
        const mat = new THREE.MeshBasicMaterial({ map: this.frameTex, transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
        this.pieceMats = [mat];
        this.frameM = new THREE.Mesh(geo, mat);
        this.frameM.position.y = 0.15;
        this.frameM.renderOrder = 2;
        this.charGroup.add(this.frameM);
        this.sprite = this.frameM;
        this.setFrame(IDLE_F);
        return;
      }
      loadPuppetOnto();
    });

    const loadPuppetOnto = () => loadPuppet(this.hero, (tex) => {
      if (!grp.parent || this.frameM) return; // rider torn down / frames won
      grp.remove(startSprite);
      const H = this.baseH;
      const bottom = 0.15;
      const legH = H * 0.34;
      const hipY = bottom + legH;
      this.pieceMats = [];
      // Plane pieces, pivoted at their joints (geometry shifted so rotation
      // swings around hip/shoulder). The iso camera is fixed, so planes
      // facing +z read exactly like the old billboard — but they can STEP.
      const mk = (map: THREE.CanvasTexture, w: number, h: number, pivot: 'top' | 'bottom', x: number, y: number, order: number) => {
        const geo = new THREE.PlaneGeometry(w, h);
        geo.translate(0, pivot === 'top' ? -h / 2 : h / 2, 0);
        const mat = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
        this.pieceMats.push(mat);
        const m = new THREE.Mesh(geo, mat);
        m.position.set(x, y, 0);
        m.renderOrder = order;
        this.charGroup.add(m);
        return m;
      };
      this.legLM = mk(tex.legL, W * 0.38, legH, 'top', -W * 0.09, hipY, 1);
      this.legRM = mk(tex.legR, W * 0.38, legH, 'top', W * 0.09, hipY, 1);
      this.torsoM = mk(tex.torso, W, H * 0.74, 'bottom', 0, hipY - H * 0.08, 2);
      const shoulderY = hipY - H * 0.08 + H * 0.74 * 0.72;
      this.armLM = mk(tex.armL, W * 0.24, H * 0.44, 'top', -W * 0.33, shoulderY, 3);
      this.armRM = mk(tex.armR, W * 0.24, H * 0.44, 'top', W * 0.33, shoulderY, 3);
      this.armLM.position.z = 0.05;
      this.armRM.position.z = 0.05;
      this.legY = hipY;
      this.armY = shoulderY;
      this.torsoY = hipY - H * 0.08;
      this.sprite = this.torsoM;
    });
  }

  /**
   * TRUE step cycle on the original art: legs alternately LIFT like real
   * steps (with a small knee-bend shortening), arms counter-pump up and
   * down, the body bounces on each footfall, pitches slightly forward and
   * sways — pieces tuck mid-air, soft squash on landing. Planted foot never
   * leaves the ground, so the base stays rock steady.
   */
  bob(elapsed: number, seed: number) {
    const dx = this.x - this.px;
    const dz = this.z - this.pz;
    this.px = this.x;
    this.pz = this.z;
    const dist = Math.hypot(dx, dz);
    const speed = Math.min(1, (dist * 60) / 16);
    const airborne = this.y > 0.4;
    // Real seconds since the last pose (callers pass a running clock).
    const bdt = Math.max(0, Math.min(0.05, elapsed - this.lastBob));
    this.lastBob = elapsed;
    this.poseSq = 1;

    // --- REAL 3D model (GLB): rotate to face heading / opponent + procedural
    // liveliness (breathe, run-lean, jump). The mesh already stands feet-on-
    // ground, centred, at hero height. ---
    if (this.use3d && this.model3d) {
      // Which way should the hero look? Meshy builds the mesh facing +Z (out of
      // the screen, toward the iso camera) — that's our idle "face the player".
      let target = this.faceAngle;
      if (this.riding) {
        // Hockey: every rider looks straight ACROSS the rink at the opponent on
        // the opposite wall. You (bottom) face -z, so you see your hero's back;
        // the rider in front of you (top) faces you; the left and right riders
        // face each other. Lateral input then reads as sideways strafing.
        // (Meshy models face +z at rotation 0, so angle = atan2(dirX, dirZ).)
        target =
          this.side === 'top' ? 0 // faces +z (toward the bottom player / camera)
          : this.side === 'left' ? Math.PI / 2 // faces +x (toward the right wall)
          : this.side === 'right' ? -Math.PI / 2 // faces -x (toward the left wall)
          : Math.PI; // bottom: faces -z (back to the camera)
      } else if (this.standFacing != null) {
        target = this.standFacing; // fixed stand (hot potato): face the circle
      } else {
        // Face the way we move (velocity is the true heading; fall back to the
        // position delta). +Z is forward, so angle = atan2(x, z).
        const hx = Math.abs(this.vx) > 0.6 ? this.vx : dx * 60;
        const hz = Math.abs(this.vz) > 0.6 ? this.vz : dz * 60;
        if (Math.hypot(hx, hz) > 1.2) target = Math.atan2(hx, hz);
      }
      // Shortest-arc smoothing toward the target angle.
      let d = target - this.faceAngle;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.faceAngle += d * 0.25;
      this.model3d.rotation.y = this.faceAngle;

      if (this.wasAirborne && !airborne) this.landSquash = 1;
      this.wasAirborne = airborne;
      this.landSquash = Math.max(0, this.landSquash - 0.08);

      // --- skeletal animation --------------------------------------------------
      const rig = this.rig3d;
      const pt = elapsed + seed;
      if (rig && this.fallen) {
        // Knocked flat: sprawl pose + tip the whole model onto its back, lowered
        // to the ground so it clearly reads as "fell down".
        poseRigBlended(rig, 'fall', 0, pt, 1, bdt);
        this.charGroup.position.y += (0 - this.charGroup.position.y) * 0.2;
        this.model3d.rotation.x += (-Math.PI / 2 - this.model3d.rotation.x) * 0.25;
        this.model3d.rotation.z += (0 - this.model3d.rotation.z) * 0.2;
        return;
      }
      // Winner dance: the dance poses the whole skeleton and moves the hero (hops, spins, side-steps).
      const dance = rig && this.celebrate && !this.sitting && this.dance;
      if (!dance && this.danceT > 0) { this.danceT = 0; this.charGroup.position.x = this.charGroup.position.z = 0; }
      const root = dance ? poseDanceBlended(rig, dance, this.danceT, bdt) : null;
      if (root) {
        this.danceT += bdt || 1e-4;
        this.charGroup.position.set(root.x, root.y, root.z);
        this.model3d.rotation.set(0, this.faceAngle + root.yaw, 0);
        return;
      }
      if (rig && this.sitting) {
        // Seated: hold the sit pose (or a hands-only cheer when celebrating in a
        // kart), no bounce/lean.
        poseRigBlended(rig, this.celebrate ? 'sitcheer' : 'sit', 0, pt, 1, bdt);
        this.charGroup.position.y += (0 - this.charGroup.position.y) * 0.2;
        this.model3d.rotation.x += (0 - this.model3d.rotation.x) * 0.2;
        this.model3d.rotation.z += (0 - this.model3d.rotation.z) * 0.2;
        return;
      }
      if (rig) {
        const stunned = this.zapped && this.freezeT > 0;
        const frozen = this.freezeT > 0 && !stunned && this.iceOn;
        const moving = !airborne && speed > 0.06 && !this.celebrate;
        this.animAmt += ((moving ? 1 : 0) - this.animAmt) * 0.2;
        let state: AnimState;
        let hop = 0;
        let amt = 1;
        let ph = this.stridePhase;
        let tt = pt;
        if (frozen) state = 'frozen';
        else if (this.hitHold > 0 || this.hitPoseT > 0) {
          // Impact frame: snap into the recoil and HOLD it (visual hit-stop),
          // then let it shudder for a moment before blending back.
          state = 'hit';
          tt = this.hitClock;
        }
        else if (stunned) state = 'dizzy';
        else if (this.celebrate) state = 'cheer';
        else if (this.podium === 'lose') state = 'defeat';
        else if (this.podium === 'clap') state = 'clap';
        else if (this.castT >= 0) { state = 'cast'; amt = Math.min(1, this.castT / CAST_LEN); }
        else if (airborne) state = 'jump';
        else if (this.riding) state = moving ? 'sidewalk' : 'idle';
        else state = speed > 0.45 ? 'run' : moving ? 'walk' : 'idle';
        const loco = state === 'walk' || state === 'run' || state === 'sidewalk';
        if (loco) {
          this.stridePhase += dist * (state === 'run' ? 0.55 : 0.95) + 0.015;
          ph = this.stridePhase;
          amt = this.animAmt;
          // Footfall bounce: the body compresses as each foot lands.
          this.poseSq = 1 - 0.045 * this.animAmt * Math.abs(Math.cos(ph));
        } else if (state === 'idle') {
          // Bouncy idle: a light boxer's hop on the spot, squashing on each
          // touchdown — heroes never stand dead still.
          const b = Math.abs(Math.sin(pt * 4.4));
          hop = b * 0.3;
          this.poseSq = 0.95 + 0.085 * b;
        } else if (state === 'defeat') {
          this.poseSq = 0.95;
        }
        poseRigBlended(rig, state, ph, tt, amt, bdt, state === 'hit' ? 0.04 : 0.14);
        this.charGroup.position.y += (hop - this.charGroup.position.y) * 0.35;
        this.model3d.rotation.x += (0 - this.model3d.rotation.x) * 0.2;
      } else {
        // No rig (unexpected): fall back to a whole-body bob + lean.
        this.bobPhase += 0.13 + speed * 0.32;
        if (airborne) {
          this.charGroup.position.y += (0.6 - this.charGroup.position.y) * 0.2;
          this.model3d.rotation.x += (-0.12 - this.model3d.rotation.x) * 0.2;
        } else if (speed > 0.05) {
          const bounce = Math.abs(Math.sin(this.bobPhase)) * (0.25 + speed * 0.45);
          this.charGroup.position.y += (bounce - this.charGroup.position.y) * 0.4;
          this.model3d.rotation.x += (-0.08 * speed - this.model3d.rotation.x) * 0.2;
        } else {
          const breathe = Math.sin(elapsed * 2.2 + seed) * 0.06;
          this.charGroup.position.y += (breathe - this.charGroup.position.y) * 0.15;
          this.model3d.rotation.x += (0 - this.model3d.rotation.x) * 0.1;
        }
      }
      // Flinch: quick recoil twist away from the hit (on the whole model).
      if (this.flinchT > 0) this.model3d.rotation.z = -this.facing * this.flinchT * 0.4 * Math.sin(this.flinchT * 18);
      else this.model3d.rotation.z += (0 - this.model3d.rotation.z) * 0.3;
      return;
    }

    // --- REAL frame animation (sliced from the hero's own sheet) ---
    if (this.frameM) {
      if (this.wasAirborne && !airborne) this.landSquash = 1;
      this.wasAirborne = airborne;
      this.landSquash = Math.max(0, this.landSquash - 0.08);
      if (this.riding) {
        // On the hockey ride: face the way you slide and WALK (never the fast
        // run cycle) — idle when still. (A true "face your opponent" back view
        // needs the 3D character art.)
        const headX = Math.abs(this.vx) > 0.6 ? this.vx : dx * 60;
        if (Math.abs(headX) > 1.0) this.facing = headX > 0 ? 1 : -1;
        this.frameM.scale.x += (this.facing - this.frameM.scale.x) * 0.4;
        this.frameM.rotation.z += (0 - this.frameM.rotation.z) * 0.2;
        if (speed > 0.05) {
          this.strideT += dist * 0.14;
          this.setFrame(WALK_F + (Math.floor(this.strideT * 8) % 8));
        } else {
          this.setFrame(IDLE_F);
        }
        this.frameM.scale.y += (1 - this.frameM.scale.y) * 0.2;
        return;
      }
      // Face the way we move (sheet faces right); keep facing when idle.
      // Use VELOCITY, not position deltas: online reconciliation nudges the
      // local player's rendered position backwards while running, which made
      // position-based facing point the wrong way. Velocity comes straight
      // from input prediction (local) / server state (remote), so its sign is
      // always the true heading. Fall back to deltas when velocity is unused
      // (hockey paddles move via pos).
      const headX = Math.abs(this.vx) > 0.6 ? this.vx : dx * 60;
      if (Math.abs(headX) > 1.2) this.facing = headX > 0 ? 1 : -1;
      this.frameM.scale.x += (this.facing - this.frameM.scale.x) * 0.5;
      // Hit reaction: stagger lean away + a quick head-back wobble.
      const flinchLean = this.flinchT > 0 ? -this.facing * this.flinchT * 1.1 * Math.abs(Math.sin(this.flinchT * 18)) * 0.55 - this.facing * this.flinchT * 0.35 : 0;
      this.frameM.rotation.z += (flinchLean - this.frameM.rotation.z) * 0.45;

      if (airborne) {
        this.setFrame(JUMP_F); // run "UP" pose reads as a jump
        this.frameM.scale.y += (1.04 - this.frameM.scale.y) * 0.2;
      } else if (speed > 0.05) {
        // Distance-driven stride so feet match the ground: ~1 full cycle
        // every ~6 world units, 8 frames per cycle. Anything beyond a stroll
        // uses the RUN cycle so slower heroes and easy bots still visibly run.
        this.strideT += dist * 0.17;
        const f = Math.floor(this.strideT * 8) % 8;
        this.setFrame((speed > 0.4 ? RUN_F : WALK_F) + f);
        this.frameM.scale.y += (1 - this.landSquash * 0.12 - this.frameM.scale.y) * 0.35;
      } else {
        this.setFrame(IDLE_F);
        // Idle breathing on the real front pose.
        const breathe = Math.sin(elapsed * 2.2 + seed);
        this.frameM.scale.y += (1 + breathe * 0.015 - this.landSquash * 0.12 - this.frameM.scale.y) * 0.15;
      }
      return;
    }

    if (!this.torsoM || !this.legLM || !this.legRM || !this.armLM || !this.armRM) return;

    if (this.wasAirborne && !airborne) this.landSquash = 1;
    this.wasAirborne = airborne;
    this.landSquash = Math.max(0, this.landSquash - 0.1);

    const t = elapsed * (5 + speed * 6) + seed;
    const phase = Math.sin(t); // +1 left step apex, -1 right step apex
    const ease = (o: THREE.Object3D, px2: number, py: number, rz: number, k = 0.35) => {
      o.position.y += (py - o.position.y) * k;
      o.position.x += (px2 - o.position.x) * k;
      o.rotation.z += (rz - o.rotation.z) * k;
    };
    const W = this.baseH * 0.82;
    const lean = Math.max(-0.12, Math.min(0.12, -dx * 60 * 0.008 * speed));

    if (airborne) {
      // Tuck: both legs pulled up, arms thrown up.
      ease(this.legLM, -W * 0.09, this.legY + 0.7, 0.25);
      ease(this.legRM, W * 0.09, this.legY + 0.7, -0.25);
      ease(this.armLM, -W * 0.33, this.armY + 0.35, 0.9);
      ease(this.armRM, W * 0.33, this.armY + 0.35, -0.9);
      ease(this.torsoM, 0, this.torsoY + 0.4, lean);
      this.charGroup.rotation.y += (Math.sin(elapsed * 7 + seed) * 0.08 - this.charGroup.rotation.y) * 0.2;
    } else if (speed > 0.05) {
      const lift = 0.55 + speed * 0.5;
      const stepL = Math.max(0, phase); // left foot in the air
      const stepR = Math.max(0, -phase);
      // Legs: lift + slight knee swing; the grounded leg stays planted.
      ease(this.legLM, -W * 0.09, this.legY + stepL * lift, phase * 0.1, 0.5);
      ease(this.legRM, W * 0.09, this.legY + stepR * lift, -phase * 0.1, 0.5);
      // Knee-bend illusion: the lifted leg shortens a touch.
      this.legLM.scale.y = 1 - stepL * 0.22;
      this.legRM.scale.y = 1 - stepR * 0.22;
      // Arms: pump opposite to legs (right arm forward with left foot).
      ease(this.armLM, -W * 0.33, this.armY + stepR * 0.3, -phase * 0.5, 0.5);
      ease(this.armRM, W * 0.33, this.armY + stepL * 0.3, phase * 0.5, 0.5);
      // Body: footfall bounce (two beats per cycle), forward pitch + sway.
      const bounce = Math.abs(Math.cos(t)) * (0.35 + speed * 0.3);
      ease(this.torsoM, phase * W * 0.02, this.torsoY + bounce, lean + phase * 0.05, 0.5);
      this.charGroup.rotation.x += (-0.06 * speed - this.charGroup.rotation.x) * 0.2;
      this.charGroup.rotation.y += (phase * 0.09 * speed - this.charGroup.rotation.y) * 0.3;
    } else {
      // Idle: settle; gentle breathing (torso rises/falls), arms relax.
      const breathe = Math.sin(elapsed * 2.2 + seed);
      ease(this.legLM, -W * 0.09, this.legY, 0, 0.15);
      ease(this.legRM, W * 0.09, this.legY, 0, 0.15);
      this.legLM.scale.y += (1 - this.legLM.scale.y) * 0.15;
      this.legRM.scale.y += (1 - this.legRM.scale.y) * 0.15;
      ease(this.armLM, -W * 0.33, this.armY + breathe * 0.06, breathe * 0.05, 0.15);
      ease(this.armRM, W * 0.33, this.armY + breathe * 0.06, -breathe * 0.05, 0.15);
      ease(this.torsoM, 0, this.torsoY + breathe * 0.08, 0, 0.15);
      this.charGroup.rotation.x += (0 - this.charGroup.rotation.x) * 0.1;
      this.charGroup.rotation.y += (0 - this.charGroup.rotation.y) * 0.1;
    }

    // Landing squash on the torso only (bottom-anchored, feet untouched).
    this.torsoM.scale.y = (1 - this.landSquash * 0.12) * this.torsoM.scale.y + this.landSquash * 0; // keep simple
    if (this.landSquash <= 0) this.torsoM.scale.y += (1 - this.torsoM.scale.y) * 0.2;
  }

  private setFrame(i: number) {
    if (i === this.frameIdx || !this.frameTex) return;
    this.frameIdx = i;
    this.frameTex.offset.x = i / ANIM_CELLS;
  }

  // --- status icon (👟 ⚡ 🛡️ …) floating above the head while a perk is on ---
  private iconSprite: THREE.Sprite | null = null;
  private iconT = 0;

  setStatusIcon(label: string | null, seconds = 0) {
    if (this.iconSprite) {
      this.group.remove(this.iconSprite);
      (this.iconSprite.material as THREE.SpriteMaterial).map?.dispose();
      this.iconSprite = null;
    }
    this.iconT = 0;
    if (!label) return;
    // Emoji or short text ("🥇 5 hits"); font shrinks to fit.
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 80;
    const x = c.getContext('2d')!;
    let size = 56;
    x.font = `bold ${size}px Nunito, serif`;
    while (size > 22 && x.measureText(label).width > 240) {
      size -= 4;
      x.font = `bold ${size}px Nunito, serif`;
    }
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.lineWidth = 6;
    x.strokeStyle = 'rgba(10,18,48,0.9)';
    x.strokeText(label, 128, 44);
    x.fillStyle = '#ffffff';
    x.fillText(label, 128, 44);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false }));
    sp.scale.set(8, 2.5, 1);
    sp.position.y = this.baseH + 2.2;
    this.group.add(sp);
    this.iconSprite = sp;
    this.iconT = seconds;
  }

  setArmedGlow(on: boolean) {
    this.armedGlow = on; // the halo itself is animated in fxFrame()
  }

  /** Tick down status-effect timers and reflect them on the art. */
  tickEffects(dt: number) {
    if (this.iconSprite && this.iconT > 0) {
      this.iconT -= dt;
      this.iconSprite.position.y = this.baseH + 2.2 + Math.sin(performance.now() / 250) * 0.25;
      if (this.iconT <= 0) this.setStatusIcon(null);
    }
    this.freezeT = Math.max(0, this.freezeT - dt);
    if (this.freezeT <= 0) this.zapped = false;
    this.speedT = Math.max(0, this.speedT - dt);
    this.shoesT = Math.max(0, this.shoesT - dt);
    this.flinchT = Math.max(0, this.flinchT - dt);
    this.shieldT = Math.max(0, this.shieldT - dt);
    this.invulnT = Math.max(0, this.invulnT - dt);
    this.cd = Math.max(0, this.cd - dt);
    const wasGiant = this.giantT > 0;
    this.giantT = Math.max(0, this.giantT - dt);
    const isGiant = this.giantT > 0;
    if (wasGiant !== isGiant) this.group.scale.setScalar(isGiant ? 1.35 : 1);
    let tint = 0xffffff;
    if (this.zapped && this.freezeT > 0) tint = 0x141414; // blacked out by the zap
    else if (this.flinchT > 0) tint = 0xffb0a6; // hit! brief red flash
    else if (this.freezeT > 0) tint = 0x88ccff;
    else if (this.shieldT > 0) tint = 0xbfe8ff;
    const opacity = this.invulnT > 0 ? 0.55 : 1;
    for (const m of this.pieceMats) {
      m.color.setHex(tint);
      m.opacity = opacity;
    }
    if (this.sprite instanceof THREE.Sprite) {
      const m = this.sprite.material as THREE.SpriteMaterial;
      m.color.setHex(tint);
      m.opacity = opacity;
    }
    // 3D heroes are tinted in fxFrame() (real time, every game loop).
  }

  // ---------------------------------------------------------------------------
  // Juice. Called by the fx kit once per rendered frame with REAL dt, for every
  // rider in the scene (alive or not), from every game loop. It only READS the
  // gameplay state (position, velocity, timers, lives ...) and turns changes in
  // it into squash, lean, flashes and pooled effects.
  // ---------------------------------------------------------------------------

  /** Big readable hit reaction. `s` 0..1 = how hard; (dx, dz) = knock direction (may be 0). */
  private hitReact(s: number, dx: number, dz: number) {
    if (this.hitCd > 0) return;
    s = Math.max(0.2, Math.min(1, s));
    this.hitCd = 0.22;
    this.flashT = 0.08 + 0.06 * s; // white pop
    this.hitHold = 0.05 + 0.07 * s; // pose held: a hit-stop you can see, gameplay keeps running
    this.hitPoseT = 0.2 + 0.22 * s;
    this.hitClock = 0;
    this.popS = 0.14 + 0.2 * s;
    this.sqV -= 2.5 + 4.5 * s;
    if (dx === 0 && dz === 0) { dx = -Math.sin(this.faceAngle); dz = -Math.cos(this.faceAngle); }
    this.leanVX += dx * (3 + 5 * s);
    this.leanVZ += dz * (3 + 5 * s);
    const g = this.group.position;
    fxImpact(g.x, g.y + this.baseH * 0.6, g.z, this.col3, s, dx, dz);
  }

  private setShell(kind: 0 | 1 | 2) {
    if (kind === this.shellKind) return;
    this.shellKind = kind;
    if (!kind) { if (this.shell) this.shell.visible = false; return; }
    const a = shellAssets(kind);
    if (!this.shell) {
      this.shell = new THREE.Mesh(a.geo, a.mat);
      this.shell.renderOrder = 3;
      this.group.add(this.shell);
    }
    this.shell.geometry = a.geo;
    this.shell.material = a.mat;
    const h = this.baseH;
    if (kind === 1) { this.shell.scale.set(h * 0.4, h * 0.62, h * 0.4); this.shell.rotation.set(0.12, this.index * 1.3, 0.1); }
    else { this.shell.scale.setScalar(h * 0.62); this.shell.rotation.set(0, 0, 0); }
    this.shell.position.y = h * 0.52;
    this.shell.visible = true;
  }

  private snapshot(air: boolean) {
    const g = this.group.position;
    this.qx = this.x; this.qz = this.z; this.qy = g.y;
    this.qvx = this.vx; this.qvz = this.vz;
    this.qAir = air;
    this.qDead = this.dead; this.qLives = this.lives; this.qScore = this.score; this.qPts = this.pts; this.qHp = this.hp;
    this.qFlinch = this.flinchT; this.qFreeze = this.freezeT; this.qInvuln = this.invulnT; this.qShield = this.shieldT;
    this.qSpeedT = this.speedT; this.qShoes = this.shoesT; this.qGiant = this.giantT; this.qCd = this.cd;
    this.qDash = this.dashCd; this.qDive = this.diveT; this.qCelebrate = this.celebrate;
  }

  fxFrame(dt: number, now: number) {
    const g = this.group.position;
    const c = this.col3;
    const H = this.baseH;
    const shown = this.group.visible && !this.dead;
    const seated = this.sitting;
    const air = !seated && g.y > 0.4;
    if (!this.jInit) { this.jInit = true; this.snapshot(air); return; }

    // --- velocity estimate ---------------------------------------------------
    const mx = this.x - this.qx, mz = this.z - this.qz;
    const teleport = mx * mx + mz * mz > 49; // respawn, blink, line-up
    const usesVel = Math.abs(this.vx) + Math.abs(this.vz) > 0.01;
    const rvx = teleport ? 0 : usesVel ? this.vx : mx / dt;
    const rvz = teleport ? 0 : usesVel ? this.vz : mz / dt;
    const kf = Math.min(1, dt * 14);
    const pvx = this.evx, pvz = this.evz;
    this.evx += (rvx - this.evx) * kf;
    this.evz += (rvz - this.evz) * kf;
    const sp = Math.hypot(this.evx, this.evz);
    const ax = (this.evx - pvx) / dt, az = (this.evz - pvz) / dt;

    this.hitCd = Math.max(0, this.hitCd - dt);
    this.sparkleCd = Math.max(0, this.sparkleCd - dt);
    this.skidCd = Math.max(0, this.skidCd - dt);

    // --- edges: knock-out / respawn -----------------------------------------
    const lostLife = this.lives < this.qLives;
    // Back in play: revived, or put back on the arena after losing a life.
    const respawned = (this.qDead && !this.dead) || ((lostLife || this.invulnT > this.qInvuln + 0.3) && mx * mx + mz * mz > 6);
    if ((this.dead && !this.qDead) || lostLife) fxKO(this.qx, this.qz, c);
    if (respawned && this.group.visible) {
      fxBeam(this.x, this.z, c);
      this.sqY = 1.35; this.sqV = 0; // drops in stretched, lands with a bounce
    }

    if (shown) {
      // --- edges: hits ---------------------------------------------------------
      const dvx = this.vx - this.qvx, dvz = this.vz - this.qvz;
      const dv = Math.hypot(dvx, dvz);
      const dashed = this.dashCd > this.qDash + 0.2 || this.diveT > this.qDive + 0.2;
      const fired = this.qCd <= 0 && this.cd > 0.5;
      if (this.flinchT > this.qFlinch + 0.1) this.hitReact(0.7, 0, 0);
      else if (this.freezeT > this.qFreeze + 0.2 && this.zapped) this.hitReact(1, 0, 0);
      else if (this.hp < this.qHp - 0.5) this.hitReact((this.qHp - this.hp) / 30, 0, 0);
      else if (this.pts < this.qPts) this.hitReact(0.6, 0, 0); // hockey: let one in
      else if (dv > 9 && !dashed && !fired && !teleport && !respawned && !seated && !this.riding && this.standFacing == null && this.invulnT <= 0) {
        const before = Math.hypot(this.qvx, this.qvz), after = Math.hypot(this.vx, this.vz);
        if (after >= before * 0.6) {
          // A real shove needs someone to have done it: a rival in contact, or
          // (shockwave ultimates) a hard launch with a rival nearby.
          const reach = dv > 22 ? 14 : HITBOX_RADIUS * 3.2;
          const all = fxActors();
          for (let i = 0; i < all.length; i++) {
            const o = all[i] as unknown as Player;
            if (o === this || !(o instanceof Player) || o.dead) continue;
            const ox = o.x - this.x, oz = o.z - this.z;
            if (ox * ox + oz * oz < reach * reach) { this.hitReact(dv / 40, dvx / dv, dvz / dv); break; }
          }
        } else if (dv > 13 && before > 12) {
          // Ran into a wall: a puff and a small squash, no stars.
          fxDust(this.x, this.z, 3, 4, dvx / dv * 0.4, dvz / dv * 0.4);
          this.sqV -= 2.5;
        }
      }
      // Frozen solid (long freezes that are not a stun) gets the ice block.
      if (this.freezeT > this.qFreeze + 0.2) {
        this.iceOn = this.freezeT >= 0.6 && !this.zapped && this.flinchT <= 0;
        if (this.iceOn) fxFrost(g.x, g.y + H * 0.6, g.z);
      }

      // --- edges: jump / land ---------------------------------------------------
      if (!seated) {
        const vy = (g.y - this.qy) / dt;
        if (air) {
          if (!this.qAir) { this.sqV += 5.5; this.fallV = 0; if (!this.celebrate) fxDust(this.x, this.z, 2, 3, 0, 0, 1.8); }
          if (-vy > this.fallV) this.fallV = -vy;
          this.sqRest = 1 + Math.min(0.14, Math.abs(vy) * 0.006); // stretched along the motion
        } else {
          this.sqRest = 1;
          if (this.qAir && g.y > -0.5) {
            const impact = Math.max(0.35, Math.min(1.3, this.fallV / 22));
            this.sqY = Math.min(this.sqY, 1 - 0.24 * impact);
            this.sqV -= 3.5 * impact;
            if (!this.celebrate) fxLand(this.x, this.z, impact);
          }
        }
      }

      // --- edges: run-start dust, skids ----------------------------------------
      if (!seated && !air && !this.riding) {
        if (sp < 3.5) this.runArmed = true;
        else if (sp > 9 && this.runArmed) {
          this.runArmed = false;
          fxDust(this.x, this.z, 3, 4, -this.evx / sp * 0.7, -this.evz / sp * 0.7, 2.2);
        }
        if (sp > 9 && this.skidCd <= 0 && (ax * this.evx + az * this.evz) / sp < -55) {
          this.skidCd = 0.16;
          fxDust(this.x, this.z, 1, 2, this.evx / sp * 0.5, this.evz / sp * 0.5, 2);
        }
      }

      // --- edges: dash / boost ---------------------------------------------------
      if (dashed) {
        this.dashT = 0.32;
        const dl = Math.hypot(this.vx, this.vz) || 1;
        fxStreaks(g.x, g.y + H * 0.5, g.z, this.vx / dl, this.vz / dl, c, 7);
        if (!seated) fxDust(this.x, this.z, 3, 5, -this.vx / dl, -this.vz / dl);
        this.sqV += 4; // stretch into the dash
      }
      this.dashT = Math.max(0, this.dashT - dt);
      const boosted = this.speedT > 0 || this.shoesT > 0 || this.dashT > 0 || this.diveT > 0;
      if (boosted && sp > 8) {
        this.trailAcc += dt;
        if (this.trailAcc > 0.05) {
          this.trailAcc = 0;
          fxTrail(g.x, g.y + H * 0.45, g.z, c);
          if (Math.random() < 0.4) fxStreaks(g.x, g.y + H * 0.5, g.z, this.evx / sp, this.evz / sp, c, 1);
        }
      }

      // --- edges: power-ups, pickups, ability -------------------------------------
      if (this.shieldT > this.qShield + 0.5 || this.speedT > this.qSpeedT + 0.5 || this.shoesT > this.qShoes + 1 || this.giantT > this.qGiant + 0.5 || this.hp > this.qHp + 5) {
        fxPower(g.x, g.y + H * 0.5, g.z, c);
        this.sqV += 3.5;
      }
      if (this.score > this.qScore) {
        // Discrete pickups only: a score that ticks up every frame is a meter.
        if (now - this.qScoreAt > 0.12 && this.sparkleCd <= 0) {
          this.sparkleCd = 0.3;
          fxSparkle(g.x, g.y + H * 0.7, g.z, c, 5);
          this.sqV += 2.2;
        }
        this.qScoreAt = now;
      }
      if (fired) {
        // Ability: anticipation crouch, then the release (the spring overshoots into a stretch).
        this.castT = 0;
        this.sqV -= 6;
        fxPulse(this.x, this.z, c, true);
      } else if (this.qCd > 0 && this.cd <= 0) {
        this.readyPulse = 1;
        fxPulse(this.x, this.z, c, false);
        fxSparkle(g.x, g.y + H * 0.9, g.z, c, 3, 2);
      }
      if (this.celebrate) {
        this.confettiAcc -= dt;
        if (!this.qCelebrate || this.confettiAcc <= 0) {
          this.confettiAcc = 0.55;
          fxConfetti(g.x, g.y + H * 0.9, g.z, c, this.qCelebrate ? 9 : 22);
        }
      }
    }

    // --- timers -------------------------------------------------------------------
    if (this.hitHold > 0) this.hitHold = Math.max(0, this.hitHold - dt);
    else if (this.hitPoseT > 0) { this.hitPoseT = Math.max(0, this.hitPoseT - dt); this.hitClock += dt; }
    this.flashT = Math.max(0, this.flashT - dt);
    if (this.castT >= 0) { this.castT += dt; if (this.castT > CAST_LEN) this.castT = -1; }
    this.readyPulse = Math.max(0, this.readyPulse - dt * 2.2);
    this.popS = Math.max(0, this.popS - dt * (this.hitHold > 0 ? 0 : 2.4));
    if (this.freezeT <= 0) this.iceOn = false;

    // --- squash & stretch spring -----------------------------------------------------
    if (this.hitHold <= 0) {
      this.sqV += (-(this.sqY - this.sqRest) * SQ_K - this.sqV * SQ_D) * dt;
      this.sqY = Math.max(0.6, Math.min(1.45, this.sqY + this.sqV * dt));
    }
    const sy = this.sqY * this.poseSq;
    const sxz = 1 / Math.sqrt(Math.max(0.4, sy));
    const pop = 1 + this.popS;
    this.charGroup.scale.set(sxz * pop, sy * pop, sxz * pop);

    // --- lean into movement and turns (3D heroes) ---------------------------------------
    if (this.use3d) {
      // Tilt toward the acceleration: forward when setting off, back when
      // braking, into the turn when cornering. Feet stay planted (pivot = floor).
      let tx = 0, tz = 0;
      if (shown && !seated && !this.fallen && !this.riding && !teleport && this.freezeT <= 0) {
        tx = Math.max(-0.22, Math.min(0.22, ax * 0.0065));
        tz = Math.max(-0.22, Math.min(0.22, az * 0.0065));
      }
      this.leanVX += ((tx - this.leanX) * LEAN_K - this.leanVX * LEAN_D) * dt;
      this.leanVZ += ((tz - this.leanZ) * LEAN_K - this.leanVZ * LEAN_D) * dt;
      this.leanX = Math.max(-0.4, Math.min(0.4, this.leanX + this.leanVX * dt));
      this.leanZ = Math.max(-0.4, Math.min(0.4, this.leanZ + this.leanVZ * dt));
      this.charGroup.rotation.x = this.leanZ;
      this.charGroup.rotation.z = -this.leanX;
    }

    // --- floor markers: ring, halo and blob shadow stay on the ground in a jump -----------
    const sc = this.group.scale.y || 1;
    const lift = air ? g.y / sc : 0;
    this.ring.position.y = 0.22 - lift;
    this.glow.position.y = 0.08 - lift;
    if (this.blob) {
      this.blob.visible = !seated;
      this.blob.position.y = 0.13 - lift;
      this.blob.scale.setScalar(HITBOX_RADIUS * 2.5 * (1 - Math.min(0.45, lift * 0.05)));
    }
    // Ability halo: breathes while the power is ready, flares when it comes back.
    const gm = this.glow.material as THREE.MeshBasicMaterial;
    gm.opacity = this.armedGlow ? 0.7 + 0.15 * Math.sin(now * 12)
      : (this.cd <= 0 ? 0.3 + 0.1 * Math.sin(now * 4 + this.index) : 0.14) + this.readyPulse * 0.5;
    this.glow.scale.setScalar(1 + this.readyPulse * 0.35);

    // --- status reads: dizzy stars, ice block, bubble, tint -------------------------------
    const stunned = shown && ((this.zapped && this.freezeT > 0) || this.fallen);
    const frozen = shown && this.freezeT > 0 && !stunned && this.iceOn;
    this.setShell(frozen ? 1 : shown && this.shieldT > 0 ? 2 : 0);
    const slot = (this.index & 7) * PINS_PER_ACTOR;
    const top = g.y + (this.fallen ? 2.6 : H * 1.04);
    for (let i = 0; i < 3; i++) {
      if (stunned) {
        // Three stars circling the head: the universal "seeing stars".
        const a = now * 5.5 + i * 2.094;
        fxPin(slot + i, g.x + Math.cos(a) * 2.5, top + Math.sin(now * 9 + i) * 0.25, g.z + Math.sin(a) * 2.5, 2.5, K_STAR, GOLD_R, GOLD_G, GOLD_B, a);
      } else if (frozen) {
        const tw = 0.5 + 0.5 * Math.sin(now * 7 + i * 2.1 + this.index);
        fxPin(slot + i, g.x + Math.cos(i * 2.3 + this.index) * H * 0.34, g.y + H * (0.3 + i * 0.3), g.z + Math.sin(i * 2.3 + this.index) * H * 0.34 + 0.6, 1 + 2.4 * tw, K_GLINT, 0.75, 0.93, 1);
      } else fxPin(slot + i, 0, 0, 0, 0, K_STAR, 0, 0, 0);
    }
    const fx = this.heroFx;
    if (fx) {
      // Multiply tint + additive flash (linear RGB) through the hero material.
      // Invulnerable heroes shimmer instead of going transparent (alpha on a
      // skinned double-sided mesh sorts badly).
      if (this.flashT > 0) { fx.tint.setRGB(1, 1, 1); fx.flash.setRGB(0.42, 0.42, 0.4); }
      else if (this.zapped && this.freezeT > 0) {
        // Stunned: washed out with an electric flicker (it used to go near-black,
        // which just made the hero disappear on dark floors).
        const z = Math.sin(now * 31) > 0.55 ? 0.14 : 0;
        fx.tint.setRGB(0.5, 0.5, 0.58); fx.flash.setRGB(0.05 + z, 0.05 + z, 0.02);
      }
      else if (this.flinchT > 0 || this.hitPoseT > 0) { fx.tint.setRGB(1, 0.5, 0.45); fx.flash.setRGB(0.28, 0.02, 0.01); }
      else if (this.freezeT > 0) { fx.tint.setRGB(0.5, 0.8, 1); fx.flash.setRGB(0.03, 0.12, 0.26); }
      else if (this.shieldT > 0) { fx.tint.setRGB(0.8, 0.93, 1); fx.flash.setRGB(0.03, 0.09, 0.14); }
      else { fx.tint.setRGB(1, 1, 1); fx.flash.setRGB(0, 0, 0); }
      if (this.invulnT > 0) {
        const k = 0.22 * (0.5 + 0.5 * Math.sin(now * 38));
        fx.flash.r += k; fx.flash.g += k; fx.flash.b += k;
      }
      if (this.readyPulse > 0) {
        const k = this.readyPulse * 0.25;
        fx.flash.r += c.r * k; fx.flash.g += c.g * k; fx.flash.b += c.b * k;
      }
    }

    this.snapshot(air);
  }
}

/** Standalone decoy sprite (Phantom Clone). */
export function makeDecoySprite(hero: Hero): THREE.Sprite {
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: charTex(hero), transparent: true, opacity: 0.7 }));
  const h = HITBOX_RADIUS * heroLook.scale;
  sp.scale.set(h * 0.82, h, 1);
  return sp;
}
