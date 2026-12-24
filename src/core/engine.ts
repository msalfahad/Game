import * as THREE from 'three';
import { IsoCamera } from './camera';
import { PostFX } from './postfx';
import { disposeTree, type DisposeStats } from './gpu';
import {
  QualityGovernor, defaultTier, loadAutoTier, loadSavedTier, lowerOf, saveAutoTier, saveTier, stepDown, syncQualityUI, type Tier,
} from './quality';

// Owns the renderer, scene, isometric camera and the animation loop.
// Games register a per-frame update callback; the engine handles fixed camera
// framing, resize, a clamped delta time, the quality tiers (resolution, post
// cost, shadow size, automatic downgrade) and freeing GPU memory between
// matches.

const isMobile = () => matchMedia('(pointer: coarse)').matches || innerWidth < 820;

/** What a tier costs. Low is genuinely cheap: 1x resolution, no bloom, small shadow map. */
function tierSpec(tier: Tier): { pixelRatio: number; shadowMap: number } {
  const mobile = isMobile();
  const cap = mobile
    ? { low: 1, medium: 1.25, high: 1.4, ultra: 1.75 }[tier]
    : { low: 1, medium: 1.5, high: 2, ultra: Math.min(devicePixelRatio, 3) }[tier];
  const shadowMap = { low: 1024, medium: mobile ? 1024 : 2048, high: 2048, ultra: 2048 }[tier];
  return { pixelRatio: Math.min(devicePixelRatio, cap), shadowMap };
}

/** Seconds the engine may sit stopped (menus) before the last arena's GPU memory is released. */
const IDLE_RELEASE_SEC = 6;

export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: IsoCamera;
  readonly post: PostFX;
  private clock = new THREE.Clock();
  private raf = 0;
  private update: ((dt: number, elapsed: number) => void) | null = null;
  private hitstopT = 0;
  /** The tier the player asked for (or the device default); the governor may run below it. */
  private chosenTier: Tier;
  /** The tier actually in effect. */
  private tier: Tier;
  private governor = new QualityGovernor();
  private lastFrameAt = 0;
  /** Objects taken out of the scene during a match; their GPU memory is freed with the arena. */
  private removed = new Set<THREE.Object3D>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** True once the arena's GPU memory was released and nothing has rendered since. */
  private gpuReleased = false;
  /** Running totals of what clearScene() has freed (diagnostics / leak tests). */
  readonly freed: DisposeStats = { geometries: 0, materials: 0, textures: 0, shadowMaps: 0, skeletons: 0 };

  constructor() {
    // No MSAA on the canvas: the final image is always a full-screen post
    // pass, so canvas antialiasing only cost memory and fill-rate.
    this.renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false });
    this.chosenTier = loadSavedTier() ?? defaultTier(isMobile());
    this.tier = lowerOf(this.chosenTier, loadAutoTier());
    // Phones have very high device-pixel-ratios; rendering at full 2x is the
    // biggest cause of mobile frame drops, so every tier caps it.
    this.renderer.setPixelRatio(tierSpec(this.tier).pixelRatio);
    this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    document.body.appendChild(this.renderer.domElement);
    // The browser can take the GPU away (driver reset, memory pressure, a long
    // time in the background). three.js rebuilds everything when it comes back;
    // until then say so instead of showing a blank arena under a live HUD.
    const cover = document.createElement('div');
    cover.textContent = 'GRAPHICS PAUSED — RESTORING… (TAP TO RELOAD)';
    cover.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;padding:0 24px;text-align:center;background:#0D1026;color:#fff;font:900 18px Nunito,sans-serif;cursor:pointer';
    cover.onclick = () => location.reload();
    this.renderer.domElement.addEventListener('webglcontextlost', () => document.body.appendChild(cover));
    this.renderer.domElement.addEventListener('webglcontextrestored', () => cover.remove());

    this.scene = new THREE.Scene();
    // Remember everything removed from the scene mid-match (spent particles,
    // projectiles, pickups, broken tiles): three.js keeps their buffers on the
    // GPU until they are disposed, which clearScene() does for the whole match.
    const sceneRemove = this.scene.remove.bind(this.scene);
    this.scene.remove = (...objects: THREE.Object3D[]) => {
      for (const o of objects) if (o && o.parent === this.scene) this.removed.add(o);
      return sceneRemove(...objects);
    };
    this.camera = new IsoCamera();
    this.post = new PostFX(this.renderer, this.scene, this.camera.cam);
    this.post.setTier(this.tier);

    // Test hook: free the arena's GPU memory right now, mid-match. Everything
    // still in use is re-uploaded by three.js on the next frame.
    (window as any).__ENGINE_RELEASE = () => { this.releaseGpu(); this.gpuReleased = false; };
    addEventListener('resize', this.onResize);
    // The quality <select> is built after the engine; show the real tier in it.
    setTimeout(() => syncQualityUI(this.tier), 0);
    // Diagnostics for tests and bug reports (read-only).
    (window as any).__ENGINE_DEBUG = () => ({
      tier: this.tier,
      chosenTier: this.chosenTier,
      pixelRatio: this.renderer.getPixelRatio(),
      canvas: [this.renderer.domElement.width, this.renderer.domElement.height],
      sceneTarget: this.post.targetSize,
      shadowMaps: this.shadowMapSizes(),
      memory: { ...this.renderer.info.memory },
      freed: { ...this.freed },
      governor: this.governor.debug(),
    });
  }

  private onResize = () => {
    this.renderer.setPixelRatio(tierSpec(this.tier).pixelRatio);
    this.renderer.setSize(innerWidth, innerHeight);
    this.post.setSize();
    this.camera.onResize();
  };

  /** The quality tier currently in effect (may be below the chosen one after an automatic downgrade). */
  get quality(): Tier {
    return this.tier;
  }

  /**
   * Graphics quality picked by the player: resolution cap, post-fx cost and
   * shadow-map size. Saved for next time; re-arms the automatic downgrade.
   */
  setQuality(tier: Tier) {
    this.chosenTier = tier;
    saveTier(tier);
    saveAutoTier(null);
    this.governor.reset();
    this.applyTier(tier);
  }

  private applyTier(tier: Tier) {
    this.tier = tier;
    const spec = tierSpec(tier);
    this.renderer.setPixelRatio(spec.pixelRatio);
    this.renderer.setSize(innerWidth, innerHeight);
    this.post.setTier(tier); // also resizes the post targets to the new pixel ratio
    this.applyShadowBudget();
    syncQualityUI(tier);
  }

  /** Cap every shadow map in the scene at the tier's size (arenas ask for 2048²). */
  private applyShadowBudget() {
    const max = tierSpec(this.tier).shadowMap;
    this.scene.traverse((o) => {
      const shadow = (o as THREE.DirectionalLight).shadow;
      if (!(o as THREE.Light).isLight || !shadow || !o.castShadow) return;
      const s = shadow as unknown as { __askedSize?: number };
      s.__askedSize ??= shadow.mapSize.x; // what the arena asked for
      const target = Math.min(max, s.__askedSize);
      if (shadow.mapSize.x === target) return;
      shadow.mapSize.set(target, target);
      if (shadow.map) { shadow.map.dispose(); (shadow as any).map = null; }
      if (shadow.mapPass) { shadow.mapPass.dispose(); (shadow as any).mapPass = null; }
    });
  }

  private shadowMapSizes(): number[] {
    const out: number[] = [];
    this.scene.traverse((o) => {
      const shadow = (o as THREE.DirectionalLight).shadow;
      if ((o as THREE.Light).isLight && shadow && o.castShadow) out.push(shadow.map ? shadow.map.width : -shadow.mapSize.x);
    });
    return out;
  }

  start(update: (dt: number, elapsed: number) => void) {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (this.raf) cancelAnimationFrame(this.raf);
    this.update = update;
    this.clock.getDelta(); // discard the first (large) delta
    this.lastFrameAt = 0;
    this.gpuReleased = false;
    this.governor.resume();
    this.applyShadowBudget(); // the arena was (re)built since the last start
    this.loop();
  }

  stop() {
    this.update = null;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.hitstopT = 0;
    this.slowT = 0;
    // Back in the menus: if nothing starts again soon, give the arena's GPU
    // memory back (a phone should not hold a finished match while idle).
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.update) this.releaseGpu();
    }, IDLE_RELEASE_SEC * 1000);
  }

  /**
   * Freeze game-logic time for `sec` seconds to sell an impact (KO, big hit).
   * Rendering and camera shake keep running in real time, so the pause reads
   * as a punch rather than a stall. Calls stack by taking the longest freeze.
   */
  hitstop(sec: number) {
    this.hitstopT = Math.max(this.hitstopT, sec);
  }

  private slowScale = 1;
  private slowT = 0;
  /**
   * Run game logic at `scale` x speed for `sec` real seconds (dramatic KO /
   * chaos moments). Rendering stays at full frame rate, so it looks smooth.
   */
  slowmo(scale: number, sec: number) {
    this.slowScale = scale;
    this.slowT = Math.max(this.slowT, sec);
  }

  private loop = () => {
    if (!this.update) return;
    const raw = Math.min(this.clock.getDelta(), 0.05);
    // During hitstop, hand the game a dt of 0 (no movement/integration) while
    // shake + render advance on real time.
    let dt = raw;
    if (this.hitstopT > 0) {
      this.hitstopT = Math.max(0, this.hitstopT - raw);
      dt = 0;
    }
    if (this.slowT > 0) {
      this.slowT = Math.max(0, this.slowT - raw);
      dt *= this.slowScale;
    }
    this.update(dt, this.clock.elapsedTime);
    this.camera.tickShake(raw);
    this.post.render(raw);
    this.watchFrameRate();
    this.raf = requestAnimationFrame(this.loop);
  };

  /**
   * Automatic quality: when the real frame rate stays low for a few seconds,
   * step one tier down. It never steps back up by itself (no flip-flopping
   * mid-match); picking a tier in the menu re-arms it.
   */
  private watchFrameRate() {
    const now = performance.now();
    const frameMs = this.lastFrameAt ? now - this.lastFrameAt : 0;
    this.lastFrameAt = now;
    const lower = stepDown(this.tier);
    if (!lower || !frameMs || !this.governor.frame(frameMs)) return;
    console.info(`[quality] frame rate stayed low (${this.governor.lastFps.toFixed(0)} FPS) — ${this.tier} → ${lower}`);
    this.applyTier(lower);
    saveAutoTier(lower);
  }

  /**
   * Free the GPU memory of the current arena (and of everything removed from
   * it during the match) without touching the scene graph. Shared cached
   * assets tagged with keepAlive() — the hero models — are skipped.
   */
  private releaseGpu() {
    const roots: THREE.Object3D[] = [...this.scene.children];
    // Removed objects that were re-attached somewhere in the scene are reached from the scene anyway.
    for (const o of this.removed) roots.push(o);
    this.removed.clear();
    disposeTree(roots, this.freed);
    for (const key of ['background', 'environment'] as const) {
      const tex = this.scene[key] as THREE.Texture | THREE.Color | null;
      if (tex && (tex as THREE.Texture).isTexture && !(tex as THREE.Texture).userData?.keepAlive) {
        (tex as THREE.Texture).dispose();
        this.freed.textures++;
      }
    }
    this.renderer.renderLists.dispose();
    this.gpuReleased = true;
  }

  /**
   * Remove every child from the scene (between matches) and free its GPU
   * memory: geometries, materials, textures, skeletons and shadow maps.
   */
  clearScene() {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (!this.gpuReleased) this.releaseGpu();
    const bg = this.scene.background as THREE.Texture | null;
    if (bg && bg.isTexture) this.scene.background = null;
    this.scene.environment = null;
    while (this.scene.children.length) this.scene.children[0].removeFromParent();
    this.removed.clear();
    this.gpuReleased = false;
  }
}
