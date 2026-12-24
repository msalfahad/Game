import type { FloorStyle } from '../../data/maps';

// One palette per world, shared by the floor painter, the arena body, the
// perimeter props and the game objects (tiles, crates, pickups, hazards), so a
// world reads as one designed set instead of a floor plus unrelated primitives.
// Colours are sRGB hex. "glow" colours are used for emissive accents and are
// picked up by the bloom pass; everything else is a lit, matte albedo.

export interface Palette {
  /** Floor slab / plank / plate base colour and its darker and lighter neighbours. */
  floor: number;
  floorAlt: number;
  /** Joints, grout, seams between slabs. */
  seam: number;
  /** Painted line / inlay colour used for floor markings and emblems. */
  inlay: number;
  /** Kerb around the board and the top band of the arena body. */
  rim: number;
  /** Arena body side wall and its shaded lower part. */
  wall: number;
  wallDark: number;
  /** Main prop material (rock / wood / steel) and its shaded variant. */
  prop: number;
  propDark: number;
  /** Second prop material (foliage, snow, cloth, brass ...). */
  prop2: number;
  prop2Dark: number;
  /** Emissive accent (matches the family trim light) and a contrasting second accent. */
  glow: number;
  glow2: number;
}

export const PALETTES: Record<FloorStyle, Palette> = {
  // Frostbite: glacier blues, snow white, aurora cyan + violet.
  ice: {
    floor: 0x6fb2e4, floorAlt: 0x8fcaf0, seam: 0xe6f6ff, inlay: 0xf2fbff,
    rim: 0xdff1ff, wall: 0x5f95d2, wallDark: 0x35609f,
    prop: 0x8fd0f6, propDark: 0x4a86c8, prop2: 0xf4fbff, prop2Dark: 0xb9d8ee,
    glow: 0x9ae8ff, glow2: 0xb48cff,
  },
  // Inferno: basalt charcoal, ember orange, molten yellow.
  lava: {
    floor: 0x3c3238, floorAlt: 0x4a3a40, seam: 0xff7a1e, inlay: 0xffc23a,
    rim: 0x6a4a44, wall: 0x3a2628, wallDark: 0x1e1214,
    prop: 0x6e4a48, propDark: 0x38242a, prop2: 0x8a5644, prop2Dark: 0x4a2a22,
    glow: 0xff5e2e, glow2: 0xffc23a,
  },
  // Dune: honey sandstone, terracotta, turquoise + gold.
  desert: {
    floor: 0xd2a45e, floorAlt: 0xc08a4a, seam: 0x8a5e30, inlay: 0x7a4a26,
    rim: 0xe8c684, wall: 0xb07a40, wallDark: 0x7a4e28,
    prop: 0xd8ae6a, propDark: 0x9a6c38, prop2: 0x4fa64e, prop2Dark: 0x2e7438,
    glow: 0xffd23f, glow2: 0x2ec8b8,
  },
  // Wildwood: mossy stone, fresh grass, bark, rune lime.
  forest: {
    floor: 0xa8ac8a, floorAlt: 0x8e987a, seam: 0x4aa63a, inlay: 0xd6ff8a,
    rim: 0x9a8a62, wall: 0x6a5236, wallDark: 0x3e2e1e,
    prop: 0x7a5232, propDark: 0x4a3020, prop2: 0x4aa646, prop2Dark: 0x2c7434,
    glow: 0xb6ff2e, glow2: 0xff5a4a,
  },
  // Sky Island: blue marble, white stone, gold inlay.
  sky: {
    floor: 0x7fa6dc, floorAlt: 0x9abcec, seam: 0xe8c45a, inlay: 0xf4dc8a,
    rim: 0xf2f6ff, wall: 0xc6d4ee, wallDark: 0x8a9cc4,
    prop: 0xf0f4ff, propDark: 0xaebbe0, prop2: 0xe8c45a, prop2Dark: 0xb08a2e,
    glow: 0xcff0ff, glow2: 0xffd86a,
  },
  // Mech Factory: gunmetal plates, hazard yellow, cyan light.
  mech: {
    floor: 0x2a313c, floorAlt: 0x414b5a, seam: 0x12161e, inlay: 0xf5c518,
    rim: 0x7a8796, wall: 0x3a4452, wallDark: 0x1e242e,
    prop: 0x7a8798, propDark: 0x3c4654, prop2: 0xf5c518, prop2Dark: 0xb0860e,
    glow: 0x2ef2ff, glow2: 0xff9a2e,
  },
  // Pirate Cove: deck oak, tar, brass, sail cloth, flag red.
  pirate: {
    floor: 0xa06a36, floorAlt: 0x8a5628, seam: 0x3a2010, inlay: 0xffd23f,
    rim: 0xc08a4a, wall: 0x7a4a24, wallDark: 0x4a2a14,
    prop: 0x8a5a2e, propDark: 0x56361a, prop2: 0xf0e6cc, prop2Dark: 0xb8ac8e,
    glow: 0xffd23f, glow2: 0xe2463c,
  },
  // Classic: indigo glass, neon cyan + magenta.
  neon: {
    floor: 0x222a5c, floorAlt: 0x192048, seam: 0x2ef2ff, inlay: 0x2ef2ff,
    rim: 0x3a4690, wall: 0x232a5a, wallDark: 0x12163a,
    prop: 0x2a3268, propDark: 0x161a40, prop2: 0x4a3a90, prop2Dark: 0x2a2060,
    glow: 0x2ef2ff, glow2: 0xff3d9e,
  },
  greybox: {
    floor: 0x556080, floorAlt: 0x4a5472, seam: 0x20263a, inlay: 0xffffff,
    rim: 0x7a86a6, wall: 0x3a4460, wallDark: 0x20263a,
    prop: 0x556080, propDark: 0x2a3048, prop2: 0x8a96b6, prop2Dark: 0x556080,
    glow: 0x2ef2ff, glow2: 0xffd23f,
  },
};

export function paletteFor(style: FloorStyle): Palette {
  return PALETTES[style] ?? PALETTES.greybox;
}

/** sRGB hex -> [r, g, b] 0-255. */
export function rgb(hex: number): [number, number, number] {
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
}

/** sRGB hex -> css colour, optionally with alpha. */
export function css(hex: number, a = 1): string {
  const [r, g, b] = rgb(hex);
  return a >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${a})`;
}

/** Blend two sRGB hex colours (t = 0 -> a, t = 1 -> b). */
export function mix(a: number, b: number, t: number): number {
  const A = rgb(a), B = rgb(b);
  const c = (i: number) => Math.max(0, Math.min(255, Math.round(A[i] + (B[i] - A[i]) * t)));
  return (c(0) << 16) | (c(1) << 8) | c(2);
}

/** Lighten (d > 0, toward white) or darken (d < 0, toward black) by a fraction. */
export function tone(hex: number, d: number): number {
  return d >= 0 ? mix(hex, 0xffffff, d) : mix(hex, 0x000000, -d);
}
