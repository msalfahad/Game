import * as THREE from 'three';

// Locked camera behaviour from the prototype (SPEC section 10):
// ~35deg isometric feel via a perspective cam pulled back and up, aspect-aware
// dynamic zoom so the whole arena + all players fit on any screen (portrait
// phones pull back further), and an accessibility camera-shake slider.

/**
 * Padding for `frame()`: how much room to keep AROUND the board, as a multiple
 * of its half-size (1 = the board itself edge to edge, 1.2 = a fifth more for
 * walls, posts or paddles that stand outside it). A fixed number, or a function
 * of the screen orientation (`portrait` = taller than wide) — re-evaluated when
 * the phone is rotated.
 */
export type FrameZoom = number | ((portrait: boolean) => number);

/** Extra facts about the board for `frame()`. */
export interface FrameOpts {
  /** A round board has no corners to keep on screen, so it can come closer. */
  shape?: 'square' | 'circle';
  /** Half-width when the board is not square (`halfSize` is then its half-length: tracks). */
  halfW?: number;
  /** Where the middle of the board sits in the free band: 0.5 = centre, more = lower. */
  anchor?: number;
  /**
   * A course the camera travels along (the climb): its width is fitted where
   * the camera looks, not at the near end of the box, and the view stays
   * flatter so the way ahead is visible and the climber is not seen from above.
   */
  track?: boolean;
}

/**
 * The canvas the camera draws into, in CSS px, and the bands of it that are
 * NOT free for the arena: the score HUD on top, the thumbs / home indicator at
 * the bottom, the notch at the sides (see matchInsets() in viewport.ts).
 */
export interface CameraViewport {
  w: number;
  h: number;
  inset: { top: number; right: number; bottom: number; left: number };
  /** The buttons on screen right now: the board must not go under them. */
  blocks?: ScreenRect[];
}

export interface ScreenRect { x0: number; y0: number; x1: number; y1: number }

/** Does a convex polygon (points in order) touch an upright rectangle? Separating-axis test. */
function polyHitsRect(poly: number[][], r: ScreenRect): boolean {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of poly) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  if (maxX <= r.x0 || minX >= r.x1 || maxY <= r.y0 || minY >= r.y1) return false;
  const corners = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
  for (let n = 0; n < poly.length; n++) {
    const a = poly[n], b = poly[(n + 1) % poly.length];
    const nx = b[1] - a[1], ny = a[0] - b[0]; // edge normal
    let pMin = Infinity, pMax = -Infinity, rMin = Infinity, rMax = -Infinity;
    for (const p of poly) { const d = p[0] * nx + p[1] * ny; if (d < pMin) pMin = d; if (d > pMax) pMax = d; }
    for (const c of corners) { const d = c[0] * nx + c[1] * ny; if (d < rMin) rMin = d; if (d > rMax) rMax = d; }
    if (pMax <= rMin || rMax <= pMin) return false;
  }
  return true;
}

const DEG = Math.PI / 180;
/** Camera pitch of the classic 3/4 view on a wide screen (atan(1.5 / 2.25)). */
const PITCH_WIDE = Math.atan2(1.5, 2.25);
/** On an upright phone the camera looks down steeply: seen from a shallow angle
 *  a square board is a thin strip across a tall screen, with empty sky above
 *  and empty ground below. */
const PITCH_TALL = 58 * DEG;
/** ...through a longer lens from further away: the far edge of the board then
 *  stays nearly as wide as the near one, so the board is a full rectangle from
 *  edge to edge of the screen and the far players are not tiny. */
const FOV_WIDE = 56;
const FOV_TALL = 34;
/** Steepest view of a course the camera follows (the climb). */
const PITCH_TRACK = 46 * DEG;
/** The near-overhead view of the hide-and-seek games. */
const PITCH_TOP = Math.atan2(3, 1.02);
/** Free space kept at each side of the board, as a fraction of the free width / height. */
const MARGIN_X = 0.025;
const MARGIN_Y = 0.02;
/** Height of a hero with its name tag: the far players must fit under the HUD. */
const HERO_TALL = 9.5;
/** How much further away the camera may go to keep the board out from under the buttons. */
const MAX_BACK_OFF = 1.12;

interface Fit {
  halfW: number;
  halfL: number;
  round: boolean;
  /** Height that must stay visible above the far edge of the box. */
  tall: number;
  pitch: number;
  fov: number;
  /** Height the camera looks at. */
  lookY: number;
  /** Centre of the box on the ground (z). */
  z: number;
  anchor: number;
  /** Fit the width on the line across the middle of the box only. */
  midWidth?: boolean;
}

export class IsoCamera {
  readonly cam: THREE.PerspectiveCamera;
  private base = new THREE.Vector3();
  private look = new THREE.Vector3(0, -2, 0);
  private shakeT = 0;
  private shakeScale = 0; // default OFF (user request); slider re-enables it
  private followZ = 0;
  private chasing = false;
  /** Runs the last framing again (rotation, browser bars, TV mode). */
  private reframe: (() => void) | null = null;
  /** The framed box on screen, in CSS px — for the QA fit check. */
  private fitted: { x0: number; y0: number; x1: number; y1: number } | null = null;

  private vw = innerWidth;
  private vh = innerHeight;
  private inset = { top: 0, right: 0, bottom: 0, left: 0 };
  private blocks: ScreenRect[] = [];
  /** Frames since the last framing: the buttons of a game appear just after it. */
  private sinceFrame = 0;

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
    this.blocks = v?.blocks ?? [];
    this.sinceFrame = 0;
    return this.vw / this.vh;
  }

  /** The free rectangle (inside the HUD / thumb / notch bands) in CSS px. */
  private free(): { w: number; h: number } {
    const i = this.inset;
    return {
      w: Math.max(this.vw * 0.5, this.vw - i.left - i.right),
      h: Math.max(this.vh * 0.5, this.vh - i.top - i.bottom),
    };
  }

  /**
   * Set the projection and slide the picture by (sx, sy) CSS px. It is a lens
   * shift: no re-aiming, so straight lines stay straight and the arena keeps
   * its shape.
   */
  private project(fov: number, sx: number, sy: number) {
    const cam = this.cam;
    cam.fov = fov;
    cam.aspect = this.vw / this.vh;
    sx = Math.round(sx); sy = Math.round(sy);
    if (sx || sy) cam.setViewOffset(this.vw, this.vh, -sx, -sy, this.vw, this.vh); // also updates the projection
    else { if (cam.view) cam.clearViewOffset(); cam.updateProjectionMatrix(); }
  }

  /** 0 on a wide screen .. 1 on an upright phone, for a box of this shape. */
  private tallness(halfW: number, halfL: number): number {
    return (this.pitchFor(halfW, halfL, PITCH_WIDE, PITCH_TALL) - PITCH_WIDE) / (PITCH_TALL - PITCH_WIDE);
  }

  /** The steeper view an upright screen needs so a box of this shape fills the free band. */
  private pitchFor(halfW: number, halfL: number, min: number, max: number): number {
    const f = this.free();
    // Seen from pitch p, a flat box is about (halfL / halfW) * sin(p) as tall as it is wide.
    const want = Math.asin(Math.min(1, (f.h / f.w) * (halfW / halfL) * 0.9));
    return Math.max(min, Math.min(max, want));
  }

  /**
   * Put the camera as CLOSE as it can be with the whole box inside the free
   * part of the screen — its real outline is projected, and both the width and
   * the height must fit, whichever is tighter — and centre it there.
   */
  private fit(o: Fit) {
    const { vw, vh } = this, i = this.inset, f = this.free();
    const availW = f.w * (1 - 2 * MARGIN_X), availH = f.h * (1 - 2 * MARGIN_Y);
    const sp = Math.sin(o.pitch), cp = Math.cos(o.pitch);
    const k = vh / (2 * Math.tan((o.fov * DEG) / 2)); // px per unit of tan(angle)

    // Outline of the box, relative to its centre on the ground: the floor (in
    // order, so it is also the board's shape on screen), and the heads of
    // whoever stands along the far edge.
    const floor: number[][] = [], heads: number[][] = [];
    if (o.round) {
      for (let n = 0; n < 32; n++) {
        const a = (n / 32) * Math.PI * 2, x = Math.cos(a) * o.halfW, z = Math.sin(a) * o.halfL;
        floor.push([x, 0, z]);
        if (z < 0) heads.push([x, o.tall, z]);
      }
    } else {
      floor.push([-o.halfW, 0, o.halfL], [o.halfW, 0, o.halfL], [o.halfW, 0, -o.halfL], [-o.halfW, 0, -o.halfL]);
      heads.push([-o.halfW, o.tall, -o.halfL], [o.halfW, o.tall, -o.halfL]);
    }

    // The box on screen (px from the optical centre, y down) with the camera
    // `d` away from the point (0, lookY, z + lz) it looks at.
    let lz = 0;
    const shape = (d: number) => {
      let x = 0, y0 = Infinity, y1 = -Infinity, ok = true;
      const poly: number[][] = [];
      const add = (p: number[], outline: boolean) => {
        const py = p[1] - o.lookY, pz = p[2] - lz;
        const depth = d - py * sp - pz * cp;
        if (depth < 1) { ok = false; return; }
        const X = (p[0] / depth) * k, Y = (-(py * cp - pz * sp) / depth) * k;
        if (!o.midWidth && Math.abs(X) > x) x = Math.abs(X);
        if (Y < y0) y0 = Y;
        if (Y > y1) y1 = Y;
        if (outline) poly.push([X, Y]);
      };
      for (const p of floor) add(p, true);
      for (const p of heads) add(p, false);
      if (o.midWidth) x = (o.halfW / (d + o.lookY * sp + lz * cp)) * k; // the point (halfW, 0, 0)
      return { x, y0, y1, ok, poly };
    };
    // Where things are on the glass, relative to the optical centre.
    const cx = i.left + f.w / 2 - vw / 2;
    const top = i.top + f.h * MARGIN_Y - vh / 2;
    const blocks = this.blocks.map((r) => ({ x0: r.x0 - vw / 2 - cx - 4, x1: r.x1 - vw / 2 - cx + 4, y0: r.y0 - vh / 2 - 4, y1: r.y1 - vh / 2 + 4 }));
    /** Is the board clear of every button when the picture is slid down by `sy`? */
    const clear = (b: ReturnType<typeof shape>, sy: number) => {
      if (!blocks.length) return true;
      const poly = b.poly.map((p) => [p[0], p[1] + sy]);
      return !blocks.some((r) => polyHitsRect(poly, r));
    };

    const reach = Math.hypot(o.halfW, o.halfL, o.tall);
    /** The nearest distance at which the box fits the free band (and, if asked, clears the buttons). */
    const nearest = (buttons: boolean) => {
      let lo = 1, hi = reach * 40;
      for (let n = 0; n < 30; n++) {
        const m = (lo + hi) / 2, t = shape(m);
        // "Clear" is tested with the box pushed right up under the HUD.
        if (t.ok && t.x * 2 <= availW && t.y1 - t.y0 <= availH && (!buttons || clear(t, top - t.y0))) hi = m; else lo = m;
      }
      return hi;
    };
    // Back off for the buttons, but only so far: a board that shrinks a lot
    // to get out from under a wide button row is worse than a covered corner
    // (it then also moves up as far as it can, see below).
    const distance = () => {
      const open = nearest(false);
      if (!blocks.length) return open;
      return Math.min(nearest(true), open * MAX_BACK_OFF);
    };
    let d = reach, b = shape(d);
    for (let pass = 0; pass < 3; pass++) {
      d = distance();
      b = shape(d);
      // Aim at the middle of the box as it is SEEN (the near half looks bigger).
      lz += (((b.y0 + b.y1) / 2) * d) / (sp * k);
    }
    d = distance();
    b = shape(d);

    // A far camera needs its depth range moved out with it, or thin floor
    // markings start to flicker.
    this.cam.near = Math.max(0.1, Math.min(2, d * 0.01));
    this.cam.far = Math.max(600, d * 2.5);
    this.look.set(0, o.lookY, o.z + lz);
    this.base.set(0, o.lookY + d * sp, o.z + lz + d * cp);
    // Lens shift: the middle of the box goes to the middle of the free band —
    // or as near to it as the buttons allow, moving up.
    let sy = i.top + f.h * o.anchor - vh / 2 - (b.y0 + b.y1) / 2;
    const up = top - b.y0;
    if (up < sy && !clear(b, sy)) {
      let free = up, hit = sy;
      // (if even the top position is not clear, that is where the buttons cover least)
      if (clear(b, up)) for (let n = 0; n < 16; n++) { const m = (free + hit) / 2; if (clear(b, m)) free = m; else hit = m; }
      sy = free;
    }
    this.project(o.fov, cx, sy);
    this.fitted = { x0: vw / 2 + cx - b.x, x1: vw / 2 + cx + b.x, y0: vh / 2 + sy + b.y0, y1: vh / 2 + sy + b.y1 };
    this.chasing = false;
    this.followZ = 0;
    this.applyBase();
  }

  /** QA: the framed box and the free rectangle on screen (CSS px). */
  debugFit() {
    const i = this.inset;
    return {
      box: this.fitted,
      free: { x0: i.left, y0: i.top, x1: this.vw - i.right, y1: this.vh - i.bottom },
      fov: this.cam.fov,
      chasing: this.chasing,
    };
  }

  /**
   * Frame a board. `halfSize` is its half-extent in world units; `zoomSpec`
   * keeps room around it (see FrameZoom). The camera comes as close as the
   * free part of the screen allows, and looks down more steeply the taller
   * that free part is, so the board fills an upright phone as well as a TV.
   */
  frame(halfSize: number, zoomSpec: FrameZoom = 1, opts: FrameOpts = {}) {
    this.reframe = () => {
      const aspect = this.readViewport();
      const pad = typeof zoomSpec === 'function' ? zoomSpec(aspect < 1) : zoomSpec;
      const halfL = halfSize * pad, halfW = (opts.halfW ?? halfSize) * pad;
      const pitch = this.pitchFor(halfW, halfL, PITCH_WIDE, opts.track ? PITCH_TRACK : PITCH_TALL);
      const tall = this.tallness(halfW, halfL);
      this.fit({
        halfW, halfL, round: opts.shape === 'circle', tall: HERO_TALL, pitch,
        fov: FOV_WIDE + (FOV_TALL - FOV_WIDE) * tall, lookY: -2, z: 0, anchor: opts.anchor ?? 0.5, midWidth: opts.track,
      });
    };
    this.reframe();
  }

  /**
   * A line of standing figures seen from the front (the winners' parade):
   * `halfW` is half the line's width, `z` where it stands.
   */
  frameStage(halfW: number, z = 0) {
    this.reframe = () => {
      this.readViewport();
      this.fit({ halfW, halfL: 3, round: false, tall: 17, pitch: 24 * DEG, fov: 46, lookY: 4, z, anchor: 0.5 });
    };
    this.reframe();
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
    if (!this.chasing) { this.readViewport(); this.projectChase(); }
    const fx = Math.sin(heading), fz = Math.cos(heading);
    const dx = tx - fx * dist, dy = ty + height, dz = tz - fz * dist;
    if (!this.chasing) {
      this.chasing = true;
      this.reframe = null;
      this.fitted = null;
      this.base.set(dx, dy, dz);
    } else {
      this.base.x += (dx - this.base.x) * 0.18;
      this.base.y += (dy - this.base.y) * 0.18;
      this.base.z += (dz - this.base.z) * 0.18;
    }
    this.look.set(tx + fx * 5, ty + 1.6, tz + fz * 5);
    this.followZ = 0;
    this.applyBase();
  }

  /** The chase lens: the rider sits in the middle of the free band's width, a little below its centre. */
  private projectChase() {
    const i = this.inset, f = this.free();
    const lim = (v: number, max: number) => Math.max(-max, Math.min(max, v));
    this.cam.near = 0.1;
    this.cam.far = 600;
    this.project(62, i.left + f.w / 2 - this.vw / 2, lim((i.top - i.bottom) / 2, this.vh * 0.12));
  }

  /**
   * Steep near-overhead view (chase games) so the whole map reads at a glance
   * while the 3D heroes stay recognisable — a high angle, not a flat top-down.
   */
  frameTopDown(halfSize: number) {
    this.reframe = () => {
      this.readViewport();
      this.fit({ halfW: halfSize, halfL: halfSize, round: false, tall: HERO_TALL, pitch: PITCH_TOP, fov: 52 + (FOV_TALL - 52) * this.tallness(halfSize, halfSize), lookY: 0, z: 0, anchor: 0.5 });
    };
    this.reframe();
  }

  /**
   * Fit a rectangle (half-width in x, half-length in z) tightly to the screen
   * from a steep top-down-ish angle, whatever the aspect ratio is.
   */
  frameArena(halfW: number, halfL: number) {
    this.reframe = () => {
      this.readViewport();
      this.fit({ halfW, halfL, round: false, tall: HERO_TALL, pitch: Math.atan2(1, 0.24), fov: 46, lookY: 0, z: 0, anchor: 0.5 });
    };
    this.reframe();
  }

  /**
   * A tilted 3/4 "stadium" view (Foot Brawl): looks at the pitch from above AND
   * in front so the heroes read as standing figures, not tops of heads. Fits a
   * rectangle (half-width x, half-length z) to the screen. Resize-safe.
   */
  frameAngled(halfW: number, halfL: number) {
    this.reframe = () => {
      this.readViewport();
      const pitch = this.pitchFor(halfW, halfL, 46 * DEG, PITCH_TALL);
      // (the far edge of this box is the crowd behind the pitch, not players: little headroom needed)
      this.fit({ halfW, halfL, round: false, tall: 3, pitch, fov: 40, lookY: 2.2, z: 0, anchor: 0.5 });
    };
    this.reframe();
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
    // The chase rig re-derives its transform every tick, so a resize only needs
    // the projection refreshed.
    if (this.chasing) { this.readViewport(); this.projectChase(); return; }
    if (!this.reframe) return;
    // Re-framing resets the follow offset; keep it so the climb camera does not
    // jump back to the start line when the phone is rotated.
    const followZ = this.followZ;
    this.reframe();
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

  /** The buttons a game adds right after framing may sit where the board is: frame again if they changed. */
  private checkBlocks() {
    const now = this.source?.().blocks ?? [];
    const same = now.length === this.blocks.length && now.every((r, n) => {
      const q = this.blocks[n];
      return Math.abs(r.x0 - q.x0) + Math.abs(r.y0 - q.y0) + Math.abs(r.x1 - q.x1) + Math.abs(r.y1 - q.y1) < 6;
    });
    const top = this.source?.().inset.top ?? 0;
    if (!same || Math.abs(top - this.inset.top) > 3) { const n = this.sinceFrame; this.onResize(); this.sinceFrame = n; }
  }

  tickShake(_dt: number) {
    if (this.sinceFrame < 200 && !this.chasing && this.reframe) {
      const n = ++this.sinceFrame;
      if (n === 2 || n === 12 || n === 45 || n === 120) this.checkBlocks();
    }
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
