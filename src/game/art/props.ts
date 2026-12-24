import * as THREE from 'three';
import type { FloorStyle } from '../../data/maps';
import { paletteFor, tone, type Palette } from './palette';
import { artMaterial, ball, blob, box, cone, cyl, dome, merge, place, seeded, torus, bevelBox, type Geo } from './geo';

// Perimeter scenery, one set per world, modelled in code from a handful of
// low-poly parts. Every prop of a match is merged into a single geometry and
// drawn with one material: the whole ring of scenery costs ONE draw call (the
// old cones and cylinders were 18 to 27 separate meshes, each with its own
// material).
//
// Each builder returns parts standing on y = 0 at the origin, roughly `h` tall.

type Rand = () => number;
type Builder = (pal: Palette, h: number, r: Rand) => Geo[];

const WOOD = 0x7a5232, WOOD_DARK = 0x4e3320, IRON = 0x3a3f4a;

// --- Frostbite -------------------------------------------------------------------
const iceCrystals: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const shard = (x: number, z: number, hh: number, rad: number, tilt: number, dir: number) => {
    const body = cyl(rad * 0.85, rad, hh * 0.72, 6, pal.prop, { bottom: pal.propDark });
    const tip = place(cone(rad * 0.85, hh * 0.28, 6, tone(pal.prop, 0.45), { glow: 0.25 }), 0, hh * 0.72, 0);
    const g = merge([body, tip]);
    parts.push(place(g, x, -0.3, z, Math.cos(dir) * tilt, r() * 6, Math.sin(dir) * tilt));
  };
  shard(0, 0, h, h * 0.13, 0.06, r() * 6);
  const n = 3 + Math.floor(r() * 2);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + r();
    shard(Math.cos(a) * h * 0.16, Math.sin(a) * h * 0.16, h * (0.35 + r() * 0.3), h * (0.07 + r() * 0.03), 0.3 + r() * 0.25, a + Math.PI / 2);
  }
  parts.push(place(blob(h * 0.28, 1, pal.prop2, { bottom: pal.prop2Dark }), 0, 0, 0, 0, r() * 6, 0, 1, 0.3, 1));
  return parts;
};
const snowPine: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const green = 0x2f7a6a, greenDark = 0x1c4f52;
  parts.push(cyl(h * 0.045, h * 0.065, h * 0.3, 6, WOOD, { bottom: WOOD_DARK }));
  const tiers = 3;
  for (let i = 0; i < tiers; i++) {
    const t = i / tiers;
    const rad = h * (0.26 - t * 0.14), y = h * (0.2 + t * 0.24), hh = h * 0.36;
    parts.push(place(cone(rad, hh, 7, green, { bottom: greenDark }), 0, y, 0, 0, r() * 6, 0));
    // Snow sitting on each tier.
    parts.push(place(cone(rad * 0.66, hh * 0.62, 7, pal.prop2, { bottom: pal.prop2Dark }), 0, y + hh * 0.42, 0, 0, r() * 6, 0));
  }
  parts.push(place(blob(h * 0.2, 1, pal.prop2, { bottom: pal.prop2Dark }), 0, 0, 0, 0, 0, 0, 1, 0.3, 1));
  return parts;
};
const igloo: Builder = (pal, h) => {
  const R = h * 0.42;
  const parts: Geo[] = [];
  // Dome of snow blocks: each ring of faces alternates tone.
  parts.push(dome(R, 10, pal.prop2, { bottom: pal.prop2Dark }));
  parts.push(place(dome(R * 0.5, 8, tone(pal.prop2, -0.08), { bottom: pal.prop2Dark }), 0, 0, R * 0.78, 0, 0, 0, 1, 1, 1.1));
  parts.push(place(dome(R * 0.33, 8, 0x1c2a4a), 0, 0, R * 1.02, 0, 0, 0, 1, 1, 0.7));
  parts.push(place(box(R * 0.16, R * 0.16, R * 0.16, pal.glow, { glow: 0.8 }), 0, R * 0.9, 0, 0.6, 0.6, 0));
  return parts;
};

// --- Inferno -----------------------------------------------------------------------
const rockSpire: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const spike = (x: number, z: number, hh: number, rad: number, tx: number, tz: number) => {
    const g = cone(rad, hh, 5, pal.prop, { bottom: pal.propDark });
    parts.push(place(g, x, -0.4, z, tx, r() * 6, tz));
    // Molten crack: a glowing sliver running up one face.
    const crack = place(box(rad * 0.16, hh * 0.5, rad * 0.16, pal.glow, { glow: 0.9 }), 0, hh * 0.3, rad * 0.5, -Math.atan2(rad, hh), 0, 0);
    parts.push(place(crack, x, -0.4, z, tx, r() * 6, tz));
  };
  spike(0, 0, h, h * 0.2, (r() - 0.5) * 0.2, (r() - 0.5) * 0.2);
  spike(h * 0.18, h * 0.04, h * 0.55, h * 0.13, 0.1, -0.35);
  spike(-h * 0.15, -h * 0.06, h * 0.42, h * 0.12, -0.15, 0.4);
  // Lava pooling at the foot.
  parts.push(place(cyl(h * 0.3, h * 0.36, 0.5, 9, pal.glow, { glow: 0.85 }), 0, -0.2, 0));
  parts.push(place(blob(h * 0.12, 0, pal.propDark), h * 0.28, 0.2, -h * 0.12, r(), r(), r()));
  return parts;
};
const lavaVent: Builder = (pal, h, r) => {
  const R = h * 0.3;
  const parts: Geo[] = [];
  parts.push(cyl(R * 0.55, R, h * 0.32, 8, pal.prop2, { bottom: pal.propDark }));
  parts.push(place(cyl(R * 0.44, R * 0.44, 0.3, 8, pal.glow2, { glow: 1 }), 0, h * 0.3, 0));
  // Glowing drips down the cone and a column of rising embers.
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + r();
    parts.push(place(box(R * 0.14, h * 0.26, R * 0.1, pal.glow, { glow: 0.9 }), Math.cos(a) * R * 0.72, h * 0.14, Math.sin(a) * R * 0.72, 0, -a, 0));
  }
  for (let i = 0; i < 4; i++) parts.push(place(blob(R * (0.16 - i * 0.03), 0, pal.glow2, { glow: 0.9 }), (r() - 0.5) * R * 0.5, h * (0.42 + i * 0.16), (r() - 0.5) * R * 0.5, r() * 3, r() * 3, 0));
  parts.push(place(blob(R * 0.36, 0, pal.prop, { bottom: pal.propDark }), R * 1.05, R * 0.1, R * 0.2, r(), r(), r()));
  parts.push(place(blob(R * 0.26, 0, pal.prop, { bottom: pal.propDark }), -R * 0.9, R * 0.08, -R * 0.5, r(), r(), r()));
  return parts;
};

// --- Dune --------------------------------------------------------------------------
const palm: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const trunk = 0xa87a48, trunkDark = 0x6e4a28;
  // Curved trunk: stacked segments, each leaning a little more.
  let x = 0, y = -0.4, lean = 0;
  const bend = 0.07 + r() * 0.06, segs = 6, sh = (h * 0.8) / segs;
  for (let i = 0; i < segs; i++) {
    const rad = h * (0.06 - i * 0.004);
    parts.push(place(cyl(rad * 0.88, rad * 1.08, sh * 1.08, 6, i % 2 ? trunk : tone(trunk, -0.12), { bottom: trunkDark }), x, y, 0, 0, 0, -lean));
    x += Math.sin(lean) * sh; y += Math.cos(lean) * sh; lean += bend;
  }
  // Crown of drooping fronds + coconuts.
  const fronds = 9;
  for (let i = 0; i < fronds; i++) {
    const a = (i / fronds) * Math.PI * 2 + r() * 0.4;
    const len = h * (0.42 + r() * 0.1);
    const leaf = cone(h * 0.1, len, 4, tone(pal.prop2, 0.12), { bottom: pal.prop2Dark });
    place(leaf, 0, 0, 0, 0, Math.PI / 4, 0, 1, 1, 0.3); // flatten into a blade
    place(leaf, 0, 0, 0, 0, 0, -(1.25 + r() * 0.45)); // droop outward
    parts.push(place(leaf, x, y, 0, 0, a, 0));
  }
  for (let i = 0; i < 3; i++) parts.push(place(blob(h * 0.035, 0, 0x5a3a1e), x + Math.cos(i * 2.1) * h * 0.04, y - h * 0.03, Math.sin(i * 2.1) * h * 0.04));
  return parts;
};
const ruin: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const R = h * 0.11, tall = h * (0.5 + r() * 0.3);
  parts.push(place(bevelBox(R * 3, R * 0.8, R * 3, R * 0.15, pal.prop, { bottom: pal.propDark }), 0, R * 0.2, 0));
  // Fluted drums stacked with a slight offset each.
  const drums = 4;
  for (let i = 0; i < drums; i++) {
    parts.push(place(cyl(R * 0.96, R, tall / drums - 0.15, 9, i % 2 ? pal.prop : tone(pal.prop, -0.08), { bottom: pal.propDark }), (r() - 0.5) * R * 0.12, R * 0.6 + (tall / drums) * i, (r() - 0.5) * R * 0.12, 0, r(), 0));
  }
  if (r() < 0.55) {
    // Intact: capital + golden orb.
    parts.push(place(bevelBox(R * 2.7, R * 0.7, R * 2.7, R * 0.15, tone(pal.prop, 0.1)), 0, R * 0.6 + tall + R * 0.3, 0));
    parts.push(place(ball(R * 0.6, 8, pal.glow, { glow: 0.7 }), 0, R * 1.5 + tall + R * 0.3, 0));
  } else {
    // Broken: a fallen drum beside it.
    parts.push(place(cyl(R * 0.96, R, R * 2, 9, pal.prop, { bottom: pal.propDark }), R * 2.6, R * 0.9, R * 0.6, Math.PI / 2, 0, 0.4));
  }
  // A clay pot with a turquoise band.
  const pot = merge([
    cyl(R * 0.75, R * 0.45, R * 0.9, 8, 0xc06a3a, { bottom: 0x8a4424 }),
    place(cyl(R * 0.5, R * 0.75, R * 0.7, 8, 0xc06a3a), 0, R * 0.9, 0),
    place(cyl(R * 0.77, R * 0.77, R * 0.2, 8, pal.glow2), 0, R * 0.8, 0),
    place(cyl(R * 0.6, R * 0.5, R * 0.2, 8, 0x8a4424), 0, R * 1.6, 0),
  ]);
  parts.push(place(pot, -R * 2.4, 0, R * 1.4));
  return parts;
};

// --- Wildwood --------------------------------------------------------------------
const roundTree: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  parts.push(place(cyl(h * 0.055, h * 0.1, h * 0.5, 6, pal.prop, { bottom: pal.propDark }), 0, -0.4, 0, 0, 0, (r() - 0.5) * 0.12));
  const top = tone(pal.prop2, 0.12);
  const blobs: [number, number, number, number][] = [[0, 0.62, 0, 0.3], [0.17, 0.52, 0.06, 0.2], [-0.16, 0.54, -0.08, 0.21], [0.02, 0.8, -0.03, 0.2], [-0.05, 0.5, 0.17, 0.18]];
  for (const [bx, by, bz, br] of blobs) {
    parts.push(place(blob(h * br, 1, by > 0.6 ? top : pal.prop2, { bottom: pal.prop2Dark }), h * bx, h * by, h * bz, r() * 3, r() * 3, r() * 3, 1, 0.86, 1));
  }
  return parts;
};
const mushroom: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const H = h * 0.62, cream = 0xf2e6c8;
  parts.push(place(cyl(H * 0.12, H * 0.2, H * 0.66, 8, cream, { bottom: 0xb8a684 }), 0, -0.3, 0, 0, 0, (r() - 0.5) * 0.14));
  const cap = dome(H * 0.5, 10, pal.glow2, { bottom: tone(pal.glow2, -0.3) });
  parts.push(place(cap, 0, H * 0.58, 0, 0, 0, 0, 1, 0.72, 1));
  parts.push(place(cyl(H * 0.48, H * 0.3, H * 0.08, 10, cream), 0, H * 0.5, 0));
  // White spots sitting on the cap.
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + r(), e = 0.3 + r() * 0.8;
    const sx = Math.sin(e) * Math.cos(a), sy = Math.cos(e), sz = Math.sin(e) * Math.sin(a);
    parts.push(place(blob(H * (0.05 + r() * 0.03), 1, 0xffffff, { glow: 0.2 }), sx * H * 0.47, H * 0.58 + sy * H * 0.335, sz * H * 0.47));
  }
  // A smaller one beside it.
  parts.push(place(cyl(H * 0.06, H * 0.09, H * 0.3, 6, cream), H * 0.5, -0.2, H * 0.2));
  parts.push(place(dome(H * 0.2, 8, pal.glow2, { bottom: tone(pal.glow2, -0.3) }), H * 0.5, H * 0.26, H * 0.2, 0, 0, 0, 1, 0.75, 1));
  return parts;
};
const runeStone: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const H = h * 0.8, stone = 0x9aa48c, stoneDark = 0x5e6a56;
  const slab = bevelBox(H * 0.36, H, H * 0.2, H * 0.07, stone, { bottom: stoneDark });
  parts.push(place(slab, 0, H * 0.46, 0, 0, r() * 0.6 - 0.3, (r() - 0.5) * 0.14));
  // Glowing rune strokes on the front.
  for (const [y, w] of [[0.72, 0.16], [0.55, 0.1], [0.38, 0.16]]) parts.push(place(box(H * w, H * 0.045, H * 0.03, pal.glow, { glow: 0.95 }), 0, H * y, H * 0.105));
  parts.push(place(box(H * 0.045, H * 0.42, H * 0.03, pal.glow, { glow: 0.95 }), 0, H * 0.55, H * 0.105));
  parts.push(place(blob(H * 0.2, 1, pal.prop2, { bottom: pal.prop2Dark }), H * 0.3, H * 0.06, H * 0.1, 0, r() * 3, 0, 1, 0.6, 1));
  parts.push(place(blob(H * 0.14, 0, stone, { bottom: stoneDark }), -H * 0.34, H * 0.05, H * 0.16, r(), r(), r()));
  return parts;
};

// --- Sky Island ------------------------------------------------------------------
const cloudPuff = (pal: Palette, R: number, r: Rand): Geo[] => {
  const parts: Geo[] = [];
  const puffs: [number, number, number, number][] = [[0, 0, 0, 1], [0.85, -0.12, 0.1, 0.7], [-0.8, -0.1, -0.1, 0.74], [0.3, 0.38, -0.15, 0.66], [-0.35, 0.3, 0.2, 0.6]];
  for (const [x, y, z, s] of puffs) parts.push(place(blob(R * s, 1, 0xffffff, { bottom: tone(pal.wall, 0.1) }), R * x, R * y, R * z, r() * 3, r() * 3, 0, 1, 0.74, 1));
  return parts;
};
const skyColumn: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const R = h * 0.075, tall = h * (0.5 + r() * 0.25), y0 = h * 0.2;
  // Standing on its own little cloud.
  for (const g of cloudPuff(pal, h * 0.2, r)) parts.push(place(g, 0, y0 - h * 0.05, 0));
  parts.push(place(bevelBox(R * 2.8, R * 0.7, R * 2.8, R * 0.14, pal.prop, { bottom: pal.propDark }), 0, y0 + R * 0.35, 0));
  parts.push(place(cyl(R * 0.9, R, tall, 10, pal.prop, { bottom: pal.propDark }), 0, y0 + R * 0.7, 0));
  parts.push(place(cyl(R * 1.06, R * 1.06, R * 0.3, 10, pal.prop2), 0, y0 + R * 0.9, 0));
  parts.push(place(cyl(R * 0.98, R * 0.98, R * 0.3, 10, pal.prop2), 0, y0 + tall + R * 0.3, 0));
  parts.push(place(bevelBox(R * 2.6, R * 0.7, R * 2.6, R * 0.14, pal.prop), 0, y0 + tall + R * 1.05, 0));
  if (r() < 0.6) parts.push(place(ball(R * 0.75, 8, pal.glow2, { glow: 0.6 }), 0, y0 + tall + R * 2.1, 0));
  return parts;
};
const floatIsland: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const R = h * 0.3, y0 = h * 0.42;
  // Rock hanging below, grass on top, a small tree.
  parts.push(place(cone(R, h * 0.5, 7, 0x8a7a6a, { bottom: 0xb8a890 }), 0, y0, 0, Math.PI, r() * 3, 0));
  parts.push(place(cyl(R * 1.04, R * 0.98, h * 0.06, 7, 0x6cc24a, { bottom: 0x3e8a3a }), 0, y0, 0, 0, 0, 0));
  parts.push(place(cyl(R * 0.1, R * 0.14, R * 0.7, 5, WOOD), R * 0.2, y0, 0));
  parts.push(place(blob(R * 0.42, 1, 0x58b84a, { bottom: 0x2e7a38 }), R * 0.2, y0 + R * 0.95, 0, r(), r(), r()));
  parts.push(place(blob(R * 0.2, 0, 0xa89a88), -R * 0.5, y0 + R * 0.16, R * 0.3, r(), r(), r()));
  for (const g of cloudPuff(pal, R * 0.5, r)) parts.push(place(g, -R * 0.9, y0 - h * 0.3, R * 0.3));
  return parts;
};
const bigCloud: Builder = (pal, h, r) => cloudPuff(pal, h * 0.3, r).map((g) => place(g, 0, h * 0.35, 0));

// --- Mech Factory --------------------------------------------------------------
const pylon: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const W = h * 0.16;
  parts.push(place(bevelBox(W * 1.9, W * 0.7, W * 1.9, W * 0.12, pal.propDark), 0, W * 0.2, 0));
  // Tapered lattice tower: four legs + cross braces.
  const tall = h * 0.82;
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const leg = box(W * 0.2, tall, W * 0.2, pal.prop, { bottom: pal.propDark });
    parts.push(place(leg, sx * W * 0.42, tall / 2, sz * W * 0.42, -sz * 0.05, 0, sx * 0.05));
  }
  for (let i = 0; i < 4; i++) {
    const y = tall * (0.14 + i * 0.22), w = W * (1.2 - i * 0.14);
    parts.push(place(box(w, W * 0.14, w, i % 2 ? pal.prop2 : pal.prop, {}), 0, y, 0));
  }
  parts.push(place(bevelBox(W * 0.9, W * 0.5, W * 0.9, W * 0.1, pal.propDark), 0, tall, 0));
  parts.push(place(ball(W * 0.4, 8, pal.glow, { glow: 1 }), 0, tall + W * 0.55, 0));
  parts.push(place(cyl(W * 0.04, W * 0.04, h * 0.14, 4, pal.prop), W * 0.3, tall + W * 0.2, 0));
  parts.push(place(ball(W * 0.1, 6, pal.glow2, { glow: 1 }), W * 0.3, tall + W * 0.2 + h * 0.14, 0));
  void r;
  return parts;
};
const cargo: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const U = h * 0.2;
  const container = (x: number, y: number, z: number, ry: number, hex: number) => {
    const g = merge([
      bevelBox(U * 2.3, U, U, U * 0.06, hex, { bottom: tone(hex, -0.35) }),
      // Door frame and ribs.
      place(box(U * 0.08, U * 1.02, U * 1.04, pal.propDark), U * 1.1, 0, 0),
      place(box(U * 0.08, U * 1.02, U * 1.04, pal.propDark), -U * 1.1, 0, 0),
      place(box(U * 0.06, U * 0.9, U * 1.03, tone(hex, -0.2)), U * 0.37, 0, 0),
      place(box(U * 0.06, U * 0.9, U * 1.03, tone(hex, -0.2)), -U * 0.37, 0, 0),
    ]);
    parts.push(place(g, x, y + U * 0.5, z, 0, ry, 0));
  };
  container(0, 0, 0, r() * 0.3, pal.prop2);
  container(U * 0.2, U, 0, 0.35 + r() * 0.3, 0x2e9ab8);
  if (r() < 0.6) container(-U * 0.1, U * 2, 0, r() * 0.5 - 0.2, pal.glow2);
  // Drums beside the stack.
  for (let i = 0; i < 2; i++) {
    const d = merge([cyl(U * 0.3, U * 0.3, U * 0.8, 8, i ? 0xc8442e : pal.prop, { bottom: pal.propDark }), place(cyl(U * 0.32, U * 0.32, U * 0.08, 8, pal.propDark), 0, U * 0.36, 0)]);
    parts.push(place(d, U * (1.5 + i * 0.7), 0, U * (0.7 - i * 0.5)));
  }
  parts.push(place(box(U * 0.3, U * 0.12, U * 0.05, pal.glow, { glow: 1 }), 0, U * 0.8, U * 0.52));
  return parts;
};
const antenna: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const W = h * 0.12;
  parts.push(bevelBox(W * 2, W * 1.4, W * 2, W * 0.14, pal.prop, { bottom: pal.propDark }));
  place(parts[0], 0, W * 0.7, 0);
  parts.push(place(cyl(W * 0.14, W * 0.2, h * 0.7, 6, pal.prop, { bottom: pal.propDark }), 0, W * 1.4, 0));
  // Dish aimed at the sky.
  const dish = merge([cone(W * 1.5, W * 0.6, 10, tone(pal.rim, 0.15), { bottom: pal.prop }), place(cyl(W * 0.05, W * 0.05, W * 1.1, 4, pal.propDark), 0, -W * 1.0, 0), place(ball(W * 0.16, 6, pal.glow2, { glow: 1 }), 0, -W * 1.05, 0)]);
  parts.push(place(dish, 0, h * 0.62, W * 0.5, Math.PI + 0.9, r() * 1.2 - 0.6, 0));
  for (let i = 0; i < 3; i++) parts.push(place(box(W * 1.2 - i * W * 0.3, W * 0.08, W * 0.08, pal.prop2), 0, h * (0.74 + i * 0.05), 0));
  parts.push(place(ball(W * 0.2, 6, pal.glow, { glow: 1 }), 0, W * 1.4 + h * 0.7, 0));
  return parts;
};

// --- Pirate Cove ---------------------------------------------------------------
const barrel = (R: number, H: number, hex: number): Geo => merge([
  cyl(R, R * 0.84, H * 0.5, 9, hex, { bottom: tone(hex, -0.3) }),
  place(cyl(R * 0.84, R, H * 0.5, 9, hex), 0, H * 0.5, 0),
  place(cyl(R * 0.94, R * 0.9, H * 0.08, 9, IRON), 0, H * 0.14, 0),
  place(cyl(R * 0.9, R * 0.94, H * 0.08, 9, IRON), 0, H * 0.78, 0),
  place(cyl(R * 0.72, R * 0.72, H * 0.03, 9, tone(hex, 0.18)), 0, H * 0.99, 0),
]);
const mast: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const R = h * 0.035;
  parts.push(place(cyl(R * 0.7, R * 1.2, h, 7, pal.prop, { bottom: pal.propDark }), 0, -0.4, 0));
  parts.push(place(cyl(R * 2.6, R * 2.0, R * 2.2, 8, pal.propDark), 0, h * 0.7, 0)); // crow's nest
  parts.push(place(place(cyl(R * 0.5, R * 0.5, h * 0.62, 5, pal.prop), 0, -h * 0.31, 0), 0, h * 0.63, 0, 0, 0, Math.PI / 2));
  // Billowing sail in red and cream stripes.
  const sw = h * 0.56, sh = h * 0.4, cols = 6;
  for (let i = 0; i < cols; i++) {
    const t0 = i / cols - 0.5, t1 = (i + 1) / cols - 0.5;
    const bow = (t: number) => (0.25 - t * t) * h * 0.22;
    const strip = box(sw / cols + 0.02, sh, 0.12, i % 2 ? pal.glow2 : pal.prop2, { bottom: i % 2 ? tone(pal.glow2, -0.25) : pal.prop2Dark });
    parts.push(place(strip, ((t0 + t1) / 2) * sw, h * 0.42, bow((t0 + t1) / 2), 0, Math.atan2(bow(t0) - bow(t1), sw / cols), 0));
  }
  // Flag and lantern.
  const flag = cone(h * 0.05, h * 0.12, 3, pal.glow2);
  parts.push(place(place(flag, 0, 0, 0, 0, 0, -Math.PI / 2, 1, 1, 0.15), 0, h * 0.95, 0));
  parts.push(place(box(R * 1.4, R * 1.8, R * 1.4, pal.glow, { glow: 0.9 }), R * 2.6, h * 0.3, 0));
  parts.push(place(box(R * 0.3, R * 2.2, R * 0.3, IRON), R * 2.6, h * 0.36, 0));
  void r;
  return parts;
};
const barrels: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const R = h * 0.13, H = h * 0.34;
  parts.push(place(barrel(R, H, pal.prop), -R * 1.05, 0, 0, 0, r() * 3, 0));
  parts.push(place(barrel(R, H, tone(pal.prop, 0.1)), R * 1.05, 0, 0, 0, r() * 3, 0));
  parts.push(place(barrel(R, H, pal.prop), 0, H, 0, 0, r() * 3, 0));
  parts.push(place(barrel(R * 0.9, H * 0.9, tone(pal.prop, -0.12)), R * 2.3, R * 0.9, R * 1.1, Math.PI / 2, 0, 0.5));
  return parts;
};
const crateChest: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const U = h * 0.24;
  const crate = (x: number, y: number, z: number, s: number, ry: number) => {
    const g = merge([
      bevelBox(U, U, U, U * 0.05, tone(pal.prop, 0.12), { bottom: pal.propDark }),
      // Frame boards round the faces.
      place(box(U * 1.04, U * 0.14, U * 1.04, pal.propDark), 0, U * 0.43, 0),
      place(box(U * 1.04, U * 0.14, U * 1.04, pal.propDark), 0, -U * 0.43, 0),
      place(box(U * 0.14, U * 0.9, U * 1.04, pal.propDark), U * 0.45, 0, 0),
      place(box(U * 0.14, U * 0.9, U * 1.04, pal.propDark), -U * 0.45, 0, 0),
    ]);
    parts.push(place(g, x, y + (U * s) / 2, z, 0, ry, 0, s));
  };
  crate(0, 0, 0, 1.2, r() * 0.4);
  crate(U * 0.15, U * 1.2, 0, 0.9, 0.5 + r() * 0.4);
  crate(-U * 1.3, 0, U * 0.3, 0.8, r());
  // Open treasure chest spilling gold.
  const chest = merge([
    bevelBox(U * 1.3, U * 0.7, U * 0.8, U * 0.05, 0x8a3a2a, { bottom: 0x55201a }),
    place(box(U * 1.34, U * 0.1, U * 0.84, pal.glow, { glow: 0.3 }), 0, U * 0.3, 0),
    place(cyl(U * 0.5, U * 0.5, U * 0.1, 8, pal.glow, { glow: 0.75 }), 0, U * 0.32, 0, 0, 0, 0, 1.2, 1, 0.7),
    place(place(cyl(U * 0.4, U * 0.4, U * 1.3, 8, 0x8a3a2a), 0, -U * 0.65, 0, 0, 0, Math.PI / 2), 0, U * 0.6, -U * 0.5, -0.9, 0, 0),
  ]);
  parts.push(place(chest, U * 1.5, U * 0.35, U * 0.6, 0, -0.5, 0));
  return parts;
};

// --- Classic (neon) ----------------------------------------------------------------
const neonTower: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const W = h * 0.09;
  parts.push(place(bevelBox(W * 2.4, W * 0.8, W * 2.4, W * 0.14, pal.prop, { bottom: pal.propDark }), 0, W * 0.2, 0));
  parts.push(place(box(W * 0.7, h * 0.92, W * 0.7, pal.prop, { bottom: pal.propDark }), 0, h * 0.46, 0));
  // Neon tubes: stacked rings and a star / bolt sign on top.
  const cols = [pal.glow, pal.glow2, 0xffd23f];
  const k = Math.floor(r() * 3);
  for (let i = 0; i < 4; i++) {
    parts.push(place(torus(W * (1.5 - i * 0.16), W * 0.12, 14, cols[(i + k) % 3], { glow: 1 }), 0, h * (0.2 + i * 0.16), 0, Math.PI / 2, 0, 0));
  }
  if (k % 2) {
    // Star.
    for (let i = 0; i < 5; i++) parts.push(place(box(W * 0.3, W * 2.4, W * 0.3, cols[k], { glow: 1 }), 0, h * 0.95 + W, 0, 0, 0, (i / 5) * Math.PI));
  } else {
    // Lightning bolt.
    parts.push(place(box(W * 0.4, W * 1.5, W * 0.3, cols[(k + 2) % 3], { glow: 1 }), W * 0.25, h * 0.95 + W * 1.9, 0, 0, 0, -0.5));
    parts.push(place(box(W * 1.1, W * 0.35, W * 0.3, cols[(k + 2) % 3], { glow: 1 }), 0, h * 0.95 + W * 1.2, 0));
    parts.push(place(box(W * 0.4, W * 1.5, W * 0.3, cols[(k + 2) % 3], { glow: 1 }), -W * 0.25, h * 0.95 + W * 0.5, 0, 0, 0, -0.5));
  }
  return parts;
};
const speakers: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const U = h * 0.26;
  const cab = (y: number, s: number, hex: number) => {
    const g = merge([
      bevelBox(U * 1.5, U * 1.3, U, U * 0.07, pal.prop, { bottom: pal.propDark }),
      // Woofer: dark cone inside a glowing ring, tweeter above.
      place(cyl(U * 0.42, U * 0.42, U * 0.06, 12, 0x0c0e22), 0, -U * 0.12, U * 0.5, Math.PI / 2, 0, 0),
      place(torus(U * 0.44, U * 0.05, 16, hex, { glow: 1 }), 0, -U * 0.12, U * 0.53),
      place(cyl(U * 0.14, U * 0.14, U * 0.06, 8, 0x0c0e22), 0, U * 0.42, U * 0.5, Math.PI / 2, 0, 0),
      place(torus(U * 0.16, U * 0.03, 10, hex, { glow: 1 }), 0, U * 0.42, U * 0.53),
    ]);
    parts.push(place(g, 0, y + U * 0.65 * s, 0, 0, (r() - 0.5) * 0.25, 0, s));
  };
  cab(0, 1.15, pal.glow);
  cab(U * 1.5, 1, pal.glow2);
  if (r() < 0.6) cab(U * 2.8, 0.8, 0xffd23f);
  parts.push(place(box(U * 1.9, U * 0.1, U * 1.3, pal.glow2, { glow: 0.8 }), 0, 0.05, 0));
  return parts;
};
const discoLight: Builder = (pal, h, r) => {
  const parts: Geo[] = [];
  const W = h * 0.08;
  // Truss post with a mirror ball and two spot lamps.
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) parts.push(place(box(W * 0.2, h * 0.8, W * 0.2, pal.prop2, { bottom: pal.propDark }), sx * W * 0.5, h * 0.4, sz * W * 0.5));
  for (let i = 0; i < 5; i++) parts.push(place(box(W * 1.2, W * 0.14, W * 1.2, pal.prop2), 0, h * (0.1 + i * 0.17), 0));
  parts.push(place(box(W * 5, W * 0.4, W * 0.4, pal.prop2), 0, h * 0.8, 0));
  const ballCols = [0xffffff, pal.glow, pal.glow2];
  parts.push(place(blob(W * 1.1, 1, ballCols[Math.floor(r() * 3)], { glow: 0.55 }), 0, h * 0.8 + W * 1.5, 0));
  for (const s of [-1, 1]) {
    parts.push(place(cyl(W * 0.5, W * 0.3, W * 0.8, 8, pal.propDark), s * W * 2.2, h * 0.8 - W * 0.9, 0, 0.5, 0, s * 0.3));
    parts.push(place(cyl(W * 0.46, W * 0.46, W * 0.1, 8, s < 0 ? pal.glow : pal.glow2, { glow: 1 }), s * W * 2.2, h * 0.8 - W * 1.0, W * 0.3, 0.5 + Math.PI / 2, 0, 0));
  }
  return parts;
};

// Which props a world uses, in the order they are dealt round the ring.
const SETS: Partial<Record<FloorStyle, Builder[]>> = {
  ice: [iceCrystals, snowPine, iceCrystals, igloo, snowPine],
  lava: [rockSpire, lavaVent, rockSpire],
  desert: [palm, ruin, palm, ruin],
  forest: [roundTree, mushroom, roundTree, runeStone],
  sky: [skyColumn, floatIsland, bigCloud, skyColumn, bigCloud],
  mech: [pylon, cargo, antenna, pylon, cargo],
  pirate: [mast, barrels, mast, crateChest],
  neon: [neonTower, speakers, discoLight, neonTower, speakers],
};

export interface PropRing {
  mesh: THREE.Mesh;
}

/**
 * The ring of scenery behind and beside the board. `half` is the arena
 * half-size, `groundY` the height the props stand on. Nothing is placed on the
 * camera side (z > 0.9 half): it would sit over the thumb zone on a phone.
 */
export function buildPropRing(style: FloorStyle, half: number, groundY: number): PropRing | null {
  const set = SETS[style];
  if (!set) return null;
  const pal = paletteFor(style);
  const r = seeded(0x51ed270b ^ (style.charCodeAt(0) * 2654435761));
  const parts: Geo[] = [];
  const slots = 12;
  let dealt = 0;
  for (let i = 0; i < slots; i++) {
    const a = (i / slots) * Math.PI * 2;
    const rad = half * (1.5 + (r() - 0.5) * 0.12);
    const px = Math.cos(a) * rad, pz = Math.sin(a) * rad;
    if (pz > half * 0.9) continue;
    const build = set[dealt++ % set.length];
    const h = (14 + Math.sin(i * 3) * 5) * (half / 30) ** 0.5;
    const g = merge(build(pal, h, r));
    // Turned toward the board, with a little variety.
    parts.push(place(g, px, groundY, pz, 0, -a + Math.PI / 2 + Math.PI + (r() - 0.5) * 0.8, 0));
  }
  if (!parts.length) return null;
  const mesh = new THREE.Mesh(merge(parts), artMaterial());
  mesh.castShadow = true;
  return { mesh };
}

/** One prop on its own (used by game modules that dress their own stage). */
export function buildProp(style: FloorStyle, index: number, h: number, seed = 1): Geo | null {
  const set = SETS[style];
  if (!set) return null;
  return merge(set[index % set.length](paletteFor(style), h, seeded(seed)));
}

