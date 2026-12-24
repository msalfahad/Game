import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Building blocks for the code-built art (arena body, props, game objects).
// The recipe is the same everywhere: shape a few low-poly primitives, give
// every vertex a colour, merge the lot into ONE geometry and draw it with ONE
// shared material. A prop made of 30 parts is then one draw call, and a whole
// ring of props is still one draw call.
//
// Vertex colour alpha doubles as a "self-lit" amount (0 = fully lit by the
// scene, 1 = glows in its own colour): lamps, lava cracks and neon tubes can
// live in the same mesh and material as the matte parts around them.

export type Geo = THREE.BufferGeometry;

const tmpColor = new THREE.Color();

interface PaintOpts {
  /** 0..1: how much the part glows in its own colour (feeds the bloom pass). */
  glow?: number;
  /** Second colour: the part fades from `bottom` at its lowest point to the main colour at the top. */
  bottom?: number;
  /** Faceted look (per-face normals). Default true; pass false for round, smooth parts. */
  flat?: boolean;
}

/**
 * Colour a geometry and make it merge-ready (non-indexed, position + normal +
 * colour only). Returns the same geometry object where possible.
 */
export function paint(geo: Geo, hex: number, o: PaintOpts = {}): Geo {
  let g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  if (o.flat !== false) g.computeVertexNormals(); // non-indexed => one normal per face
  for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  const pos = g.attributes.position;
  const n = pos.count;
  const col = new Float32Array(n * 4);
  tmpColor.setHex(hex);
  const r = tmpColor.r, gg = tmpColor.g, b = tmpColor.b;
  let r2 = r, g2 = gg, b2 = b, y0 = 0, span = 1;
  if (o.bottom !== undefined) {
    tmpColor.setHex(o.bottom);
    r2 = tmpColor.r; g2 = tmpColor.g; b2 = tmpColor.b;
    g.computeBoundingBox();
    y0 = g.boundingBox!.min.y;
    span = Math.max(1e-6, g.boundingBox!.max.y - y0);
  }
  const a = 1 - (o.glow ?? 0);
  for (let i = 0; i < n; i++) {
    const t = o.bottom !== undefined ? (pos.getY(i) - y0) / span : 1;
    col[i * 4] = r2 + (r - r2) * t;
    col[i * 4 + 1] = g2 + (gg - g2) * t;
    col[i * 4 + 2] = b2 + (b - b2) * t;
    col[i * 4 + 3] = a;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 4));
  return g;
}

/** Move / turn / scale a part in place. Rotation is XYZ euler in radians. */
export function place(geo: Geo, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx): Geo {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(sx, sy, sz),
  );
  geo.applyMatrix4(m);
  return geo;
}

/** Merge painted parts into one geometry and free the parts. */
export function merge(parts: Geo[]): Geo {
  const out = mergeGeometries(parts, false) ?? new THREE.BufferGeometry();
  for (const p of parts) p.dispose();
  return out;
}

// --- primitives (all already painted) -----------------------------------------
export function box(w: number, h: number, d: number, hex: number, o?: PaintOpts): Geo {
  return paint(new THREE.BoxGeometry(w, h, d), hex, o);
}
/** Cylinder / cone frustum standing on y = 0. */
export function cyl(rTop: number, rBot: number, h: number, seg: number, hex: number, o?: PaintOpts): Geo {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1);
  g.translate(0, h / 2, 0);
  return paint(g, hex, o);
}
/** Cone standing on y = 0. */
export function cone(r: number, h: number, seg: number, hex: number, o?: PaintOpts): Geo {
  const g = new THREE.ConeGeometry(r, h, seg, 1);
  g.translate(0, h / 2, 0);
  return paint(g, hex, o);
}
/** Faceted blob (rocks, foliage, clouds). detail 0 = 20 faces, 1 = 80. */
export function blob(r: number, detail: number, hex: number, o?: PaintOpts): Geo {
  return paint(new THREE.IcosahedronGeometry(r, detail), hex, o);
}
export function ball(r: number, seg: number, hex: number, o?: PaintOpts): Geo {
  return paint(new THREE.SphereGeometry(r, seg, Math.max(4, Math.round(seg * 0.7))), hex, { flat: false, ...o });
}
/** Dome (upper half sphere) sitting on y = 0. */
export function dome(r: number, seg: number, hex: number, o?: PaintOpts): Geo {
  return paint(new THREE.SphereGeometry(r, seg, Math.max(3, Math.round(seg * 0.4)), 0, Math.PI * 2, 0, Math.PI / 2), hex, o);
}
export function torus(r: number, tube: number, seg: number, hex: number, o?: PaintOpts): Geo {
  return paint(new THREE.TorusGeometry(r, tube, 5, seg), hex, { flat: false, ...o });
}

/**
 * Box with chamfered edges (44 triangles). The bevel catches the key light,
 * which is most of what makes a crate or a tile read as a made object.
 */
export function bevelBox(w: number, h: number, d: number, c: number, hex: number, o?: PaintOpts): Geo {
  const hx = w / 2, hy = h / 2, hz = d / 2;
  c = Math.min(c, hx, hy, hz);
  const P: number[] = [];
  // Corner (sx, sy, sz) of the face that looks along axis `ax`: full size on
  // that axis, pulled in by the chamfer on the other two.
  const v = (ax: number, sx: number, sy: number, sz: number): number[] => [
    sx * (ax === 0 ? hx : hx - c), sy * (ax === 1 ? hy : hy - c), sz * (ax === 2 ? hz : hz - c),
  ];
  const quad = (a: number[], b: number[], cc: number[], dd: number[]) => P.push(...a, ...b, ...cc, ...a, ...cc, ...dd);
  for (const s of [1, -1]) {
    quad(v(0, s, -1, -1), v(0, s, 1, -1), v(0, s, 1, 1), v(0, s, -1, 1));
    quad(v(1, -1, s, -1), v(1, 1, s, -1), v(1, 1, s, 1), v(1, -1, s, 1));
    quad(v(2, -1, -1, s), v(2, 1, -1, s), v(2, 1, 1, s), v(2, -1, 1, s));
    for (const t of [1, -1]) {
      // The 12 edge chamfers ...
      quad(v(0, s, t, -1), v(0, s, t, 1), v(1, s, t, 1), v(1, s, t, -1));
      quad(v(1, -1, s, t), v(1, 1, s, t), v(2, 1, s, t), v(2, -1, s, t));
      quad(v(2, s, -1, t), v(2, s, 1, t), v(0, s, 1, t), v(0, s, -1, t));
      // ... and the 8 corner triangles.
      for (const u of [1, -1]) P.push(...v(0, s, t, u), ...v(1, s, t, u), ...v(2, s, t, u));
    }
  }
  outward(P);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  return paint(g, hex, o);
}

/** Flip any triangle of a convex, origin-centred shape that faces inward. */
function outward(P: number[]) {
  for (let i = 0; i < P.length; i += 9) {
    const ax = P[i], ay = P[i + 1], az = P[i + 2];
    const ux = P[i + 3] - ax, uy = P[i + 4] - ay, uz = P[i + 5] - az;
    const wx = P[i + 6] - ax, wy = P[i + 7] - ay, wz = P[i + 8] - az;
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const cx = ax + (ux + wx) / 3, cy = ay + (uy + wy) / 3, cz = az + (uz + wz) / 3;
    if (nx * cx + ny * cy + nz * cz < 0) {
      for (let k = 0; k < 3; k++) { const t = P[i + 3 + k]; P[i + 3 + k] = P[i + 6 + k]; P[i + 6 + k] = t; }
    }
  }
}

/**
 * Revolve a profile round the Y axis. `profile` = [radius, y, colour, glow?]
 * points from top to bottom; each band takes the colour of its upper point.
 */
export function lathe(profile: [number, number, number, number?][], seg: number): Geo {
  const P: number[] = [], C: number[] = [];
  const cols = profile.map((p) => { tmpColor.setHex(p[2]); return [tmpColor.r, tmpColor.g, tmpColor.b, 1 - (p[3] ?? 0)]; });
  for (let i = 0; i < profile.length - 1; i++) {
    const [r0, y0] = profile[i], [r1, y1] = profile[i + 1];
    const c = cols[i];
    for (let s = 0; s < seg; s++) {
      const a0 = (s / seg) * Math.PI * 2, a1 = ((s + 1) / seg) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      const A = [r0 * c0, y0, r0 * s0], B = [r0 * c1, y0, r0 * s1], D = [r1 * c0, y1, r1 * s0], E = [r1 * c1, y1, r1 * s1];
      if (r0 > 1e-6) { P.push(...A, ...B, ...E); C.push(...c, ...c, ...c); }
      if (r1 > 1e-6) { P.push(...A, ...E, ...D); C.push(...c, ...c, ...c); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 4));
  g.computeVertexNormals();
  return g;
}

// --- the shared material --------------------------------------------------------
const GLOW_PATCH = 'totalEmissiveRadiance += vColor.rgb * (1.0 - vColor.a) * 1.1;';

/**
 * Material for painted, merged art: matte, vertex-coloured, and self-lit where
 * the vertex alpha says so. Lambert by default (cheapest lit material); pass
 * `shiny` for metal / ice / glass parts that should catch a highlight.
 */
export function artMaterial(o: { shiny?: boolean; roughness?: number; metalness?: number; doubleSide?: boolean } = {}): THREE.Material {
  const mat = o.shiny
    ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: o.roughness ?? 0.4, metalness: o.metalness ?? 0.2 })
    : new THREE.MeshLambertMaterial({ vertexColors: true });
  if (o.doubleSide) mat.side = THREE.DoubleSide;
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>\n#ifdef USE_COLOR_ALPHA\n${GLOW_PATCH}\n#endif`,
    );
  };
  mat.customProgramCacheKey = () => 'art-glow';
  return mat;
}

/** Small seeded random source so scenery is identical on every client and every rematch. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
