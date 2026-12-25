import * as THREE from 'three';
import { DEBUG } from '../../core/storage';
import { merge, paint, type Geo } from './geo';
import { matte } from './objects';
import { tone } from './palette';

// Pick-ups that say what they are. Every kind has ONE drawing (a few outlines,
// below) that is used three ways, so the thing on the floor, the badge floating
// over it and the badge over the hero who took it are always the same picture:
//
//   - a chunky 3D model (the outline extruded),
//   - a round icon badge that always faces the camera (white picture, dark
//     outline, disc in the kind's colour: readable on ice, lava, sand, grass,
//     sky, metal, wood and the classic floor, and without telling colours apart),
//   - a soft ground ring in the kind's colour.
//
// Everything is built once per kind and shared: one geometry, one 128 px canvas
// texture and two materials per kind however many items are out. Nothing is
// created per item except the three scene nodes, so a spent pick-up leaves
// nothing behind on the GPU. No emoji fonts: the icons are drawn as paths and
// look the same on every phone.

export type PickupKind = 'speed' | 'shield' | 'giant' | 'magnet' | 'heal' | 'zap' | 'freeze' | 'stop';

export const PICKUP_COLOR: Record<PickupKind, number> = {
  speed: 0x3fe05a, // green running shoe (the same green as every other speed item in the game)
  shield: 0x4da6ff,
  giant: 0xff9c3f,
  magnet: 0xb06bff,
  heal: 0xff5c8a,
  zap: 0xffd23f,
  freeze: 0x7fe3ff,
  stop: 0xff3d9e,
};

/** main = the kind's colour on the model, white on the badge. alt = a detail: white on the model, dark on the badge. hi = white on both. */
type Tone = 'main' | 'alt' | 'hi';
interface Part { shape: THREE.Shape; tone: Tone }
type Put = (s: THREE.Shape) => void;
type Draw = (main: Put, alt: Put, hi: Put) => void;

const poly = (pts: [number, number][]): THREE.Shape => {
  const s = new THREE.Shape();
  pts.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
  s.closePath();
  return s;
};
const rect = (x0: number, y0: number, x1: number, y1: number) => poly([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const disc = (x: number, y: number, r: number) => new THREE.Shape().absarc(x, y, r, 0, Math.PI * 2, false);
/** A bar from the origin outwards at `ang`, for the snowflake. */
const spoke = (ang: number, r0: number, r1: number, w: number, ox = 0, oy = 0): THREE.Shape => {
  const c = Math.cos(ang), s = Math.sin(ang), h = w / 2;
  return poly([
    [ox + c * r0 + s * h, oy + s * r0 - c * h], [ox + c * r1 + s * h, oy + s * r1 - c * h],
    [ox + c * r1 - s * h, oy + s * r1 + c * h], [ox + c * r0 - s * h, oy + s * r0 + c * h],
  ]);
};

// Outlines, y up, roughly inside [-1, 1]; fitted to that box afterwards.
const DRAW: Record<PickupKind, Draw> = {
  // Running shoe with speed dashes behind the heel.
  speed: (main, alt) => {
    const upper = new THREE.Shape();
    upper.moveTo(-0.78, -0.36);
    upper.lineTo(-0.78, 0.5);
    upper.quadraticCurveTo(-0.78, 0.72, -0.56, 0.72);
    upper.lineTo(-0.2, 0.72);
    upper.quadraticCurveTo(-0.1, 0.24, 0.36, 0.12);
    upper.quadraticCurveTo(1.0, 0.02, 1.02, -0.36);
    upper.closePath();
    main(upper);
    alt(rect(-0.84, -0.72, 1.06, -0.4)); // sole
    main(rect(-1.5, 0.34, -1.02, 0.52));
    main(rect(-1.62, -0.06, -1.02, 0.12));
    main(rect(-1.5, -0.46, -1.02, -0.28));
  },
  // Heater shield with a raised inner panel.
  shield: (main, alt) => {
    const outline = (k: number, oy: number) => {
      const s = new THREE.Shape();
      s.moveTo(-0.8 * k, 0.7 * k + oy);
      s.lineTo(0, 0.95 * k + oy);
      s.lineTo(0.8 * k, 0.7 * k + oy);
      s.lineTo(0.8 * k, -0.05 * k + oy);
      s.quadraticCurveTo(0.76 * k, -0.66 * k + oy, 0, -1.0 * k + oy);
      s.quadraticCurveTo(-0.76 * k, -0.66 * k + oy, -0.8 * k, -0.05 * k + oy);
      s.closePath();
      return s;
    };
    main(outline(1, 0));
    alt(outline(0.52, 0.02));
  },
  // A big figure with an up arrow: you grow.
  giant: (main, _alt, hi) => {
    main(disc(-0.34, 0.62, 0.34));
    const body = new THREE.Shape();
    body.moveTo(-0.98, -1);
    body.lineTo(-0.9, -0.1);
    body.quadraticCurveTo(-0.88, 0.2, -0.58, 0.2);
    body.lineTo(-0.1, 0.2);
    body.quadraticCurveTo(0.2, 0.2, 0.22, -0.1);
    body.lineTo(0.3, -1);
    body.closePath();
    main(body);
    hi(rect(0.58, -1, 0.86, 0.28)); // arrow shaft
    hi(poly([[0.3, 0.2], [0.72, 0.98], [1.14, 0.2]])); // arrow head
  },
  // Horseshoe magnet, poles up.
  magnet: (main, alt) => {
    const R = 0.92, r = 0.4, cy = -0.08, top = 0.42;
    const u = new THREE.Shape();
    u.moveTo(-R, top);
    u.lineTo(-R, cy);
    u.absarc(0, cy, R, Math.PI, Math.PI * 2, false);
    u.lineTo(R, top);
    u.lineTo(r, top);
    u.lineTo(r, cy);
    u.absarc(0, cy, r, 0, -Math.PI, true);
    u.lineTo(-r, top);
    u.closePath();
    main(u);
    alt(rect(-R, top + 0.06, -r, 1));
    alt(rect(r, top + 0.06, R, 1));
  },
  // Heart with a plus: health.
  heal: (main, alt) => {
    const h = new THREE.Shape();
    h.moveTo(0, -0.95);
    h.bezierCurveTo(-1.3, -0.05, -0.9, 1.1, 0, 0.44);
    h.bezierCurveTo(0.9, 1.1, 1.3, -0.05, 0, -0.95);
    main(h);
    alt(rect(-0.13, -0.38, 0.13, 0.36));
    alt(rect(-0.37, -0.14, 0.37, 0.12));
  },
  // Lightning bolt.
  zap: (main) => {
    main(poly([[0.3, 1], [-0.62, -0.12], [-0.06, -0.12], [-0.34, -1], [0.62, 0.2], [0.06, 0.2]]));
  },
  // Snowflake.
  freeze: (main) => {
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3 + Math.PI / 2;
      main(spoke(a, 0, 1, 0.24));
      const bx = Math.cos(a) * 0.58, by = Math.sin(a) * 0.58;
      main(spoke(a + 0.9, 0, 0.36, 0.2, bx, by));
      main(spoke(a - 0.9, 0, 0.36, 0.2, bx, by));
    }
  },
  // A music note struck through: stops the song.
  stop: (main, alt) => {
    main(disc(-0.32, -0.62, 0.4));
    main(rect(-0.1, -0.62, 0.08, 0.95));
    main(poly([[0.08, 0.95], [0.72, 0.6], [0.72, 0.22], [0.08, 0.56]]));
    alt(spoke(Math.PI * 0.25, -1.25, 1.25, 0.24, 0.05, 0.1));
  },
};

interface Outline { pts: THREE.Vector2[]; tone: Tone }
const outlines = new Map<PickupKind, Outline[]>();
/** The kind's parts as closed counter-clockwise polygons fitted into the unit box [-1, 1]. */
function outlineOf(kind: PickupKind): Outline[] {
  let o = outlines.get(kind);
  if (o) return o;
  const parts: Part[] = [];
  const put = (tone: Tone): Put => (shape) => parts.push({ shape, tone });
  DRAW[kind](put('main'), put('alt'), put('hi'));
  o = parts.map((p) => {
    // Drop repeated points (a closed path repeats its first one) and wind every part the same way.
    const pts: THREE.Vector2[] = [];
    for (const v of p.shape.getPoints(7)) if (!pts.length || pts[pts.length - 1].distanceTo(v) > 1e-4) pts.push(v);
    if (pts.length > 1 && pts[0].distanceTo(pts[pts.length - 1]) < 1e-4) pts.pop();
    if (THREE.ShapeUtils.isClockWise(pts)) pts.reverse();
    return { pts, tone: p.tone };
  });
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const part of o) for (const v of part.pts) { x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
  const k = 2 / Math.max(x1 - x0, y1 - y0), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  for (const part of o) for (const v of part.pts) v.set((v.x - cx) * k, (v.y - cy) * k);
  outlines.set(kind, o);
  return o;
}

/** The polygon grown outwards by `d` (mitred corners): the dark rim behind the model. */
function grow(pts: THREE.Vector2[], d: number): THREE.Vector2[] {
  const n = pts.length;
  return pts.map((p, i) => {
    const a = pts[(i + n - 1) % n], b = pts[(i + 1) % n];
    let n1x = p.y - a.y, n1y = a.x - p.x, n2x = b.y - p.y, n2y = p.x - b.x;
    const l1 = Math.hypot(n1x, n1y) || 1, l2 = Math.hypot(n2x, n2y) || 1;
    n1x /= l1; n1y /= l1; n2x /= l2; n2y /= l2;
    let mx = n1x + n2x, my = n1y + n2y;
    const lm = Math.hypot(mx, my);
    if (lm < 1e-4) { mx = n1x; my = n1y; } else { mx /= lm; my /= lm; }
    const k = d / Math.max(0.5, mx * n1x + my * n1y);
    return new THREE.Vector2(p.x + mx * k, p.y + my * k);
  });
}

// --- 3D model --------------------------------------------------------------------
const DARK = 0x0d1026;
const geos = new Map<string, Geo>();
/**
 * The kind's picture as a chunky upright model about `size` across, centred,
 * facing +Z: body in the kind's colour, details (sole, poles, panel) in white.
 */
export function pickupGeo(kind: PickupKind, size: number): Geo {
  const key = kind + size;
  let g = geos.get(key);
  if (g) return g;
  const col = PICKUP_COLOR[kind], half = size / 2, depth = size * 0.17;
  const slab = (pts: THREE.Vector2[], z0: number, z1: number) => {
    const ex = new THREE.ExtrudeGeometry(new THREE.Shape(pts), { depth: z1 - z0, bevelEnabled: false, curveSegments: 1 });
    ex.scale(half, half, 1);
    ex.translate(0, 0, z0);
    return ex;
  };
  const parts: Geo[] = [];
  for (const part of outlineOf(kind)) {
    const d = part.tone === 'main' ? depth * 0.5 : depth * 0.65;
    parts.push(part.tone !== 'main' ? paint(slab(part.pts, -d, d), 0xffffff, { glow: 0.3 }) : paint(slab(part.pts, -d, d), tone(col, 0.14), { glow: 0.4 }));
    // A dark plate through the middle, a little larger: the outline that keeps a green shoe readable on grass.
    parts.push(paint(slab(grow(part.pts, 0.12), -depth * 0.16, depth * 0.16), DARK));
  }
  g = merge(parts);
  // Shade top to bottom over the WHOLE model (per part, overlapping parts would flicker where they meet).
  const pos = g.attributes.position, colA = g.attributes.color;
  for (let i = 0; i < pos.count; i++) {
    const k = 0.8 + 0.2 * Math.min(1, Math.max(0, pos.getY(i) / size + 0.5));
    colA.setXYZ(i, colA.getX(i) * k, colA.getY(i) * k, colA.getZ(i) * k);
  }
  geos.set(key, g);
  return g;
}

// --- icon badge ------------------------------------------------------------------
const NAVY = '#0D1026';
const css = (hex: number) => '#' + hex.toString(16).padStart(6, '0');
const textures = new Map<PickupKind, THREE.CanvasTexture>();
const badgeMats = new Map<PickupKind, THREE.SpriteMaterial>();

/** Draw the kind's badge (disc + icon) into a square 2D canvas of side `px`. */
export function drawPickupIcon(g: CanvasRenderingContext2D, kind: PickupKind, px: number) {
  const col = PICKUP_COLOR[kind], c = px / 2, R = px * 0.44;
  g.save();
  g.lineJoin = 'round';
  g.beginPath(); g.arc(c, c, R, 0, Math.PI * 2);
  const grad = g.createLinearGradient(0, c - R, 0, c + R);
  grad.addColorStop(0, css(tone(col, 0.22)));
  grad.addColorStop(1, css(tone(col, -0.2)));
  g.fillStyle = grad; g.fill();
  g.lineWidth = px * 0.075; g.strokeStyle = NAVY; g.stroke();
  g.beginPath(); g.arc(c, c, R - px * 0.055, 0, Math.PI * 2);
  g.lineWidth = px * 0.022; g.strokeStyle = 'rgba(255,255,255,0.55)'; g.stroke();
  const k = R * 0.6;
  const path = (pts: THREE.Vector2[]) => {
    g.beginPath();
    pts.forEach((v, i) => (i ? g.lineTo(c + v.x * k, c - v.y * k) : g.moveTo(c + v.x * k, c - v.y * k)));
    g.closePath();
  };
  const parts = outlineOf(kind);
  // Dark outline round the whole picture first, then the fills on top of it.
  g.lineWidth = px * 0.085; g.strokeStyle = NAVY;
  for (const p of parts) { path(p.pts); g.stroke(); }
  for (const p of parts) if (p.tone !== 'alt') { path(p.pts); g.fillStyle = '#ffffff'; g.fill(); }
  for (const p of parts) if (p.tone === 'alt') {
    path(p.pts);
    g.lineWidth = px * 0.03; g.strokeStyle = NAVY; g.stroke();
    g.fillStyle = css(tone(col, -0.35)); g.fill();
  }
  g.restore();
}

function badgeTexture(kind: PickupKind): THREE.CanvasTexture {
  let t = textures.get(kind);
  if (t) return t;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  drawPickupIcon(cv.getContext('2d')!, kind, 128);
  t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  textures.set(kind, t);
  return t;
}

/** Shared sprite material of the kind's badge. Do not change it per sprite (scale the sprite instead). */
export function pickupBadgeMaterial(kind: PickupKind): THREE.SpriteMaterial {
  let m = badgeMats.get(kind);
  if (!m) {
    // No depth test: the badge is the label, so a hero or a wall never hides it.
    m = new THREE.SpriteMaterial({ map: badgeTexture(kind), transparent: true, depthWrite: false, depthTest: false });
    m.toneMapped = false;
    badgeMats.set(kind, m);
  }
  return m;
}

/** A camera-facing badge of the kind, `size` world units across. */
export function pickupBadge(kind: PickupKind, size: number): THREE.Sprite {
  const s = new THREE.Sprite(pickupBadgeMaterial(kind));
  s.scale.setScalar(size);
  s.renderOrder = 19;
  return s;
}

// --- ground ring -----------------------------------------------------------------
let ringGeo: Geo | null = null;
let ringTex: THREE.CanvasTexture | null = null;
const ringMats = new Map<PickupKind, THREE.MeshBasicMaterial>();
function ringMaterial(kind: PickupKind): THREE.MeshBasicMaterial {
  let m = ringMats.get(kind);
  if (m) return m;
  if (!ringTex) {
    // White band with a soft glow inside and out and a thin dark edge, so the
    // tinted ring shows on a bright floor (ice, sky) as well as on a dark one.
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const g = cv.getContext('2d')!;
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,0.10)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0.22)');
    grad.addColorStop(0.7, 'rgba(255,255,255,0.5)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
    // Dashes (it turns slowly): a pick-up spot never looks like the solid ring under a hero.
    for (const [w, style, pad] of [[13, 'rgba(8,10,30,0.55)', 0.035], [8, '#ffffff', 0]] as [number, string, number][]) {
      g.lineWidth = w; g.strokeStyle = style;
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        g.beginPath(); g.arc(64, 64, 46, a - pad, a + 0.52 + pad); g.stroke();
      }
    }
    ringTex = new THREE.CanvasTexture(cv);
    ringTex.colorSpace = THREE.SRGBColorSpace;
  }
  m = new THREE.MeshBasicMaterial({ map: ringTex, color: tone(PICKUP_COLOR[kind], 0.15), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  m.toneMapped = false;
  ringMats.set(kind, m);
  return m;
}

const TILT = -0.72; // the model leans back to face the raised camera
const BADGE_UP = 0.62, BADGE_BACK = 0.62;

// --- the whole pick-up -----------------------------------------------------------
export interface PickupOpts {
  /** Model size in world units (default 4.4). */
  size?: number;
  /** Badge size in world units (default 3.2); 0 = no badge. */
  badge?: number;
  /** Ground ring radius (default 3.2); 0 = no ring. */
  ring?: number;
  /** Height of the model's centre above the group origin (default 2.8). */
  lift?: number;
}

/**
 * A complete pick-up: model + badge + ground ring, standing on the group's
 * origin (put the group ON the floor). Call animatePickup(group, dt) every frame.
 */
export function makePickup(kind: PickupKind, o: PickupOpts = {}): THREE.Group {
  const size = o.size ?? 4.4, badge = o.badge ?? 3.2, ring = o.ring ?? 3.2, lift = o.lift ?? 2.8;
  const grp = new THREE.Group();
  const model = new THREE.Mesh(pickupGeo(kind, size), matte());
  model.position.y = lift;
  model.rotation.x = TILT;
  grp.add(model);
  if (ring > 0) {
    ringGeo ??= new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    const r = new THREE.Mesh(ringGeo, ringMaterial(kind));
    r.scale.setScalar(ring * 1.39); // the band sits at 0.72 of the quad
    r.position.y = 0.3;
    r.renderOrder = 2;
    grp.add(r);
  }
  if (badge > 0) {
    const b = pickupBadge(kind, badge);
    // Up and back: clear of the model from the steep phone camera and from the flatter wide-screen one.
    b.position.set(0, lift + size * BADGE_UP, -size * BADGE_BACK);
    grp.add(b);
  }
  // Neighbours start out of step with each other.
  grp.userData.pickup = { lift, size, badge, ring, t: 0, phase: (made++ * 2.4) % 6.283 } satisfies Anim;
  animatePickup(grp, 0);
  return grp;
}

interface Anim { lift: number; size: number; badge: number; ring: number; t: number; phase: number }
let made = 0;

/**
 * Bob, sway and pop-in; call once per frame with the frame's dt. The model
 * rocks instead of spinning all the way round, so its outline never turns
 * edge-on to the camera.
 */
export function animatePickup(grp: THREE.Object3D, dt: number) {
  const u = grp.userData.pickup as Anim | undefined;
  if (!u) return;
  const t = (u.t += dt), phase = u.phase;
  // Pop in with a small overshoot, dropping the last bit onto the spot.
  const k = Math.min(1, t / 0.35);
  const pop = k < 1 ? Math.max(0.01, k * (1 + 0.7 * Math.sin(k * Math.PI))) : 1;
  const drop = (1 - k) * (1 - k) * 5;
  const bob = Math.sin(t * 2.6 + phase) * 0.32;
  const model = grp.children[0];
  model.position.y = u.lift + bob + drop;
  model.rotation.set(TILT, Math.sin(t * 1.7 + phase) * 0.42, 0);
  model.scale.setScalar(pop);
  let i = 1;
  if (u.ring > 0) {
    const r = grp.children[i++];
    r.scale.setScalar(u.ring * 1.39 * pop * (1 + 0.06 * Math.sin(t * 3.2 + phase)));
    r.rotation.y = t * 0.7 + phase;
  }
  if (u.badge > 0) {
    const b = grp.children[i];
    b.position.y = u.lift + u.size * BADGE_UP + bob * 0.6 + drop;
    b.scale.setScalar(u.badge * pop);
  }
}

if (DEBUG) (globalThis as Record<string, unknown>).__baPickups = { makePickup, animatePickup, PICKUP_COLOR };
