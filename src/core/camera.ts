import * as THREE from 'three';

// Locked camera behaviour from the prototype (SPEC section 10):
// ~35deg isometric feel via a perspective cam pulled back and up, aspect-aware
// dynamic zoom so the whole arena + all players fit on any screen (portrait
// phones pull back further), and an accessibility camera-shake slider.

/**
 * Zoom for `frame()`: a fixed number, or a function of the screen orientation
 * (`portrait` = taller than wide). Pass a function when portrait and landscape
 * need different values — it is re-evaluated when the phone is rotated, so a
 * match started in one orientation is framed correctly in the other.
 */
export type FrameZoom = number | ((portrait: boolean) => number);

/**
 * The canvas the camera draws into, in CSS px, and the bands of it that are
 * NOT free for the arena: the score HUD on top, the thumbs / home indicator at
 * the bottom, the notch at the sides (see matchInsets() in viewport.ts).
 */
export interface CameraViewport {
  w: number;
  h: number;
  inset: { top: number; right: number; bottom: number; left: number };
}

const DEG = Math.PI / 180;
/** Camera pitch of the classic 3/4 view on a wide screen (atan(1.5 / 2.25)). */
const PITCH_WIDE = Math.atan2(1.5, 2.25);
/** On an upright phone the camera looks down more steeply, so the arena fills
 *  the tall screen instead of lying in a thin strip with empty floor below. */
const PITCH_TALL = 50 * DEG;

export class IsoCamera {
  readonly cam: THREE.PerspectiveCamera;
  private base = new THREE.Vector3();
  private look = new THREE.Vector3(0, -2, 0);
  private shakeT = 0;
  private shakeScale = 0; // default OFF (user request); slider re-enables it
  private halfSize = 30;
  private zoom: FrameZoom = 1;
  private followZ = 0;
  private topDown = false;
  private chasing = false;
  private arena = false;
  private angled = false;
  private arenaHalfW = 20;
  private arenaHalfL = 24;

  private vw = innerWidth;
  private vh = innerHeight;
  private inset = { top: 0, right: 0, bottom: 0, left: 0 };

  /**
   * `source` reports the real visible canvas and its busy bands; it is asked
   * again at every (re)frame, so a rotation, a toolbar sliding away or TV mode
   * switching on are picked up. Without one the window size is used.
   */
  constructor(private source?: () => CameraViewport) {
    this.cam = new THREE.PerspectiveCamera(52, innerWidth / innerHeight, 0.1, 600);
    this.readViewport();
  }

  private readViewport(): number {
    const v = this.source?.();
    this.vw = Math.max(1, v ? v.w : innerWidth);
    this.vh = Math.max(1, v ? v.h : innerHeight);
    this.inset = v ? v.inset : { top: 0, right: 0, bottom: 0, left: 0 };
    return this.vw / this.vh;
  }

  /** The free rectangle (inside the HUD / thumb / notch bands) as fractions of the canvas. */
  private freeFrac(): { w: number; h: number } {
    const i = this.inset;
    return {
      w: Math.max(0.5, (this.vw - i.left - i.right) / this.vw),
      h: Math.max(0.5, (this.vh - i.top - i.bottom) / this.vh),
    };
  }

  /**
   * Set the projection and slide the picture so that what the camera looks at
   * sits in the middle of the FREE part of the screen (between the HUD and the
   * buttons) instead of the middle of the glass. It is a lens shift: no
   * re-aiming, so straight lines stay straight and the arena keeps its shape.
   * `amount` scales the shift (chase cameras use less).
   */
  private project(fov: number, amount = 1) {
    const cam = this.cam, i = this.inset;
    cam.fov = fov;
    cam.aspect = this.vw / this.vh;
    const lim = (v: number, max: number) => Math.max(-max, Math.min(max, v));
    const sx = Math.round(lim(((i.left - i.right) / 2) * amount, this.vw * 0.1));
    const sy = Math.round(lim(((i.top - i.bottom) / 2) * amount, this.vh * 0.12));
    if (sx || sy) cam.setViewOffset(this.vw, this.vh, -sx, -sy, this.vw, this.vh); // also updates the projection
    else { if (cam.view) cam.clearViewOffset(); cam.updateProjectionMatrix(); }
  }

  /**
   * Frame the arena. `halfSize` is the arena half-extent in world units;
   * `zoom` > 1 pulls in tighter (used for the small hockey rink).
   */
  frame(halfSize: number, zoomSpec: FrameZoom = 1) {
    this.halfSize = halfSize;
    this.zoom = zoomSpec;
    const aspect = this.readViewport();
    const zoom = typeof zoomSpec === 'function' ? zoomSpec(aspect < 1) : zoomSpec;
    this.project(56);

    // Portrait screens need extra pullback to keep all four corners visible;
    // very wide (landscape phone) screens come in closer so the arena fills
    // the view instead of floating in empty sky.
    const portrait = Math.max(1, 0.6 / aspect);
    const wide = aspect > 1.8 ? 1 / 1.14 : 1;
    // The taller the screen, the steeper the view: a 3/4 view is a wide, flat
    // picture, and on an upright phone it left the arena in a strip across the
    // middle with the bottom of the screen empty. Same distance, higher angle.
    const tall = Math.max(0, Math.min(1, (1 - aspect) / (1 - 0.62)));
    const pitch = PITCH_WIDE + (PITCH_TALL - PITCH_WIDE) * tall;
    const len = halfSize * Math.hypot(2.25, 1.5) * portrait * zoom * wide;
    this.base.set(0, len * Math.sin(pitch), len * Math.cos(pitch));
    this.look.set(0, -2, -halfSize * 0.06);
    this.topDown = false;
    this.chasing = false;
    this.arena = false;
    this.angled = false;
    this.followZ = 0;
    this.applyBase();
  }

  /**
   * Third-person chase view sitting BEHIND a moving target (the boat race),
   * looking a little ahead of it. `heading` is the target's facing (model faces
   * +z at 0, so forward = (sin h, cos h)). The rig eases toward the ideal spot
   * each frame so bends feel smooth, and it composes with `tickShake` because it
   * writes `base`/`look` just like the fixed framings do.
   */
  chaseBehind(tx: number, ty: number, tz: number, heading: number, dist = 13, height = 7.5) {
    // Called every frame: the viewport is read at start / resize, not here.
    if (!this.chasing) this.readViewport();
    if (this.cam.fov !== 62 || !this.chasing) this.project(62, 0.5);
    const fx = Math.sin(heading), fz = Math.cos(heading);
    const dx = tx - fx * dist, dy = ty + height, dz = tz - fz * dist;
    if (!this.chasing) {
      this.chasing = true;
      this.base.set(dx, dy, dz);
    } else {
      this.base.x += (dx - this.base.x) * 0.18;
      this.base.y += (dy - this.base.y) * 0.18;
      this.base.z += (dz - this.base.z) * 0.18;
    }
    this.look.set(tx + fx * 5, ty + 1.6, tz + fz * 5);
    this.topDown = false;
    this.arena = false;
    this.angled = false;
    this.followZ = 0;
    this.applyBase();
  }

  /**
   * Steep near-overhead view (chase games) so the whole map reads at a glance
   * while the 3D heroes stay recognisable — a high angle, not a flat top-down.
   */
  frameTopDown(halfSize: number) {
    this.halfSize = halfSize;
    this.zoom = 1;
    const aspect = this.readViewport();
    this.project(52);
    const portrait = Math.max(1, 0.66 / aspect);
    this.base.set(0, halfSize * 3.0 * portrait, halfSize * 1.02 * portrait);
    this.look.set(0, 0, 0);
    this.topDown = true;
    this.chasing = false;
    this.arena = false;
    this.angled = false;
    this.followZ = 0;
    this.applyBase();
  }

  /**
   * Fit a rectangle (half-width in x, half-length in z) tightly to the screen
   * from a steep top-down-ish angle — used by Foot Brawl so the whole PITCH
   * fills the view (both goals on-screen in portrait) with no wasted margin.
   * Recomputes the height so both dimensions fit whatever the aspect ratio is.
   */
  frameArena(halfW: number, halfL: number) {
    this.arenaHalfW = halfW;
    this.arenaHalfL = halfL;
    const aspect = this.readViewport();
    this.project(46);
    const free = this.freeFrac();
    const tan = Math.tan((46 * Math.PI) / 180 / 2);
    const margin = 1.05;
    // Height needed for the width to fit (÷aspect for the horizontal FOV) and
    // for the length to fit; take the larger so nothing is cropped. The slight
    // z-tilt eats a little length headroom, so pad the length term. Both are
    // fitted to the FREE part of the screen, so no goal hides under the HUD.
    const hForWidth = (halfW * margin) / (tan * aspect * free.w);
    const hForLen = (halfL * margin * 1.08) / (tan * free.h);
    const H = Math.max(hForWidth, hForLen);
    this.base.set(0, H, H * 0.24);
    this.look.set(0, 0, 0);
    this.topDown = false;
    this.chasing = false;
    this.arena = true;
    this.angled = false;
    this.followZ = 0;
    this.applyBase();
  }

  /**
   * A tilted 3/4 "stadium" view (Foot Brawl): looks at the pitch from above AND
   * in front so the heroes read as standing figures, not tops of heads. Fits a
   * rectangle (half-width x, half-length z) to the screen. Resize-safe.
   */
  frameAngled(halfW: number, halfL: number) {
    this.arenaHalfW = halfW;
    this.arenaHalfL = halfL;
    const aspect = this.readViewport();
    this.project(40);
    const free = this.freeFrac();
    const tan = Math.tan((40 * Math.PI) / 180 / 2);
    const tilt = (44 * Math.PI) / 180; // from straight-down (0 = top-down, 90 = side-on)
    const margin = 1.05;
    const dW = (halfW * margin) / (tan * aspect * free.w);
    const dL = (halfL * margin) / (tan * free.h);
    const D = Math.max(dW, dL);
    this.base.set(0, D * Math.cos(tilt), D * Math.sin(tilt));
    this.look.set(0, 2.2, -halfL * 0.08);
    this.topDown = false;
    this.chasing = false;
    this.arena = false;
    this.angled = true;
    this.followZ = 0;
    this.applyBase();
  }

  private applyBase() {
    this.cam.position.set(this.base.x, this.base.y, this.base.z + this.followZ);
    this.cam.lookAt(this.look.x, this.look.y, this.look.z + this.followZ);
  }

  /** Track a world-z (the climb camera follows the local hero up the slope). */
  follow(z: number, minZ: number, maxZ: number) {
    const target = Math.max(minZ, Math.min(maxZ, z));
    this.followZ += (target - this.followZ) * 0.12;
    this.applyBase();
  }

  onResize() {
    this.readViewport();
    // Chase rig re-derives its transform every tick, so a resize only needs the
    // projection refreshed.
    if (this.chasing) { this.project(62, 0.5); return; }
    this.project(this.cam.fov);
    // Re-framing resets the follow offset; keep it so the climb camera does not
    // jump back to the start line when the phone is rotated.
    const followZ = this.followZ;
    if (this.angled) this.frameAngled(this.arenaHalfW, this.arenaHalfL);
    else if (this.arena) this.frameArena(this.arenaHalfW, this.arenaHalfL);
    else if (this.base.lengthSq() > 0) {
      if (this.topDown) this.frameTopDown(this.halfSize);
      else this.frame(this.halfSize, this.zoom);
    } else return;
    this.followZ = followZ;
    this.applyBase();
  }

  /** 0 (off) .. 1 (full) accessibility scaling for screen shake. */
  setShakeScale(s: number) {
    this.shakeScale = Math.max(0, Math.min(1, s));
  }

  /** Trigger a shake impulse; larger `amount` = stronger. */
  shake(amount: number) {
    this.shakeT = Math.max(this.shakeT, amount * this.shakeScale);
  }

  tickShake(_dt: number) {
    if (this.shakeT > 0) {
      const s = this.shakeT;
      this.cam.position.set(
        this.base.x + (Math.random() - 0.5) * s,
        this.base.y + (Math.random() - 0.5) * s,
        this.base.z + this.followZ + (Math.random() - 0.5) * s,
      );
      this.shakeT *= 0.9;
      if (this.shakeT < 0.05) {
        this.shakeT = 0;
        this.applyBase();
      }
    }
  }
}
