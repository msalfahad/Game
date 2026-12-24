import * as THREE from 'three';
import { artMaterial, ball, bevelBox, blob, box, cone, cyl, lathe, merge, paint, place, seeded, torus, type Geo } from './geo';
import { tone } from './palette';

// Game objects (tiles, crates, pickups, projectiles, hazards) restyled from bare
// primitives: bevels, painted two-tone colour, emissive accents. Same sizes and
// centres as the primitives they replace, so nothing about the game changes.
//
// Every geometry is built once and cached, and all of them share two materials,
// so twenty crates cost twenty draws of one program instead of twenty materials.
// The per-match GPU sweep may dispose any of these; three.js re-uploads a
// disposed geometry or material the next time it is drawn.

const cache = new Map<string, Geo>();
function cached(key: string, build: () => Geo): Geo {
  let g = cache.get(key);
  if (!g) { g = build(); cache.set(key, g); }
  return g;
}

let matteMat: THREE.Material | null = null;
let shinyMat: THREE.Material | null = null;
/** Shared matte material for painted objects. */
export function matte(): THREE.Material { return (matteMat ??= artMaterial()); }
/** Shared glossy material (coins, gems, metal, ice). */
export function shiny(): THREE.Material { return (shinyMat ??= artMaterial({ shiny: true, roughness: 0.32, metalness: 0.25 })); }

const WOOD = 0xc08a48, WOOD_DARK = 0x7a4e26, IRON = 0x4a505c, IRON_DARK = 0x262a34;

// --- tiles ---------------------------------------------------------------------
/**
 * Bevelled floor tile. Vertex colours shade it (bright top, darker chamfer and
 * sides) and MULTIPLY the material colour, so a tile can still be tinted,
 * painted in a player colour or flashed by its game.
 */
export function tileGeo(w: number, h: number, d: number): Geo {
  return cached(`tile-${w.toFixed(3)}-${h}-${d.toFixed(3)}`, () => {
    const g = bevelBox(w, h, d, Math.min(0.28, h * 0.4), 0xffffff);
    const pos = g.attributes.position, nor = g.attributes.normal, col = g.attributes.color;
    for (let i = 0; i < pos.count; i++) {
      const ny = nor.getY(i);
      // Top face full brightness, chamfer a lit edge, sides fall off toward the bottom.
      const t = (pos.getY(i) + h / 2) / h;
      const v = ny > 0.9 ? 1 : ny > 0.3 ? 1.12 : ny > -0.3 ? 0.42 + 0.3 * t : 0.3;
      col.setXYZ(i, v, v, v);
    }
    return g;
  });
}

/**
 * Tile material that samples the WORLD floor texture by world position: a grid
 * of these tiles shows the same continuous floor as the rest of the family,
 * cut into pieces. `map` is the arena floor's own texture (nothing new is uploaded).
 */
export function floorTileMaterial(map: THREE.Texture | null, o: { color?: number; emissive?: number; emissiveIntensity?: number; roughness?: number } = {}): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    map, vertexColors: true, color: o.color ?? 0xffffff, roughness: o.roughness ?? 0.85,
    emissive: o.emissive ?? 0x000000, emissiveIntensity: o.emissiveIntensity ?? 0,
  });
  if (map) {
    mat.onBeforeCompile = (shader) => {
      // Same mapping as the arena floor (art/floors.ts): one repeat every 16
      // units, centred on the board. Only the top face shows the picture;
      // the sides get a flat sample so they read as a cut edge.
      shader.vertexShader = shader.vertexShader.replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
#ifdef USE_MAP
  vec4 tileWorld = modelMatrix * vec4( position, 1.0 );
  vMapUv = vec2( tileWorld.x, -tileWorld.z ) / 16.0 + 0.5;
#endif`,
      );
    };
    mat.customProgramCacheKey = () => 'floor-tile-world-uv';
  }
  return mat;
}

// --- containers ----------------------------------------------------------------
/** Wooden crate: bevelled body, frame boards on every edge, iron corners. Centred, `s` across. */
export function crateGeo(s: number): Geo {
  return cached(`crate-${s}`, () => {
    const parts: Geo[] = [bevelBox(s * 0.94, s * 0.94, s * 0.94, s * 0.04, WOOD, { bottom: tone(WOOD, -0.25) })];
    const b = s * 0.13, L = s, h = s / 2 - b / 2;
    // 12 edge boards.
    for (const a of [-1, 1]) for (const c of [-1, 1]) {
      parts.push(place(box(L, b, b, WOOD_DARK), 0, a * h, c * h));
      parts.push(place(box(b, L, b, WOOD_DARK), a * h, 0, c * h));
      parts.push(place(box(b, b, L, WOOD_DARK), a * h, c * h, 0));
    }
    // A diagonal brace on the four upright faces.
    const dl = s * 1.02;
    for (let i = 0; i < 4; i++) {
      const br = place(box(dl, b * 0.8, b * 0.3, tone(WOOD_DARK, 0.12)), 0, 0, s * 0.48, 0, 0, Math.PI / 4);
      parts.push(place(br, 0, 0, 0, 0, (i * Math.PI) / 2, 0));
    }
    // Iron corner caps.
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
      parts.push(place(bevelBox(b * 1.5, b * 1.5, b * 1.5, b * 0.3, IRON), x * (s / 2 - b * 0.6), y * (s / 2 - b * 0.6), z * (s / 2 - b * 0.6)));
    }
    return merge(parts);
  });
}

/** Barrel standing on its end, centred. `r` radius at the belly, `len` tall. */
export function barrelGeo(r: number, len: number, hex = 0xa8683a): Geo {
  return cached(`barrel-${r}-${len}-${hex}`, () => {
    const hoop = (y: number, rr: number) => place(cyl(rr, rr, len * 0.07, 12, IRON), 0, y, 0);
    return merge([
      place(cyl(r, r * 0.82, len * 0.5, 12, hex, { bottom: tone(hex, -0.3), flat: false }), 0, -len / 2, 0),
      place(cyl(r * 0.82, r, len * 0.5, 12, hex, { flat: false }), 0, 0, 0),
      hoop(-len * 0.36, r * 0.94), hoop(len * 0.29, r * 0.94), hoop(-len * 0.035, r * 1.03),
      place(cyl(r * 0.7, r * 0.7, len * 0.02, 12, tone(hex, 0.22)), 0, len * 0.49, 0),
      place(cyl(r * 0.7, r * 0.7, len * 0.02, 12, tone(hex, 0.22)), 0, -len * 0.51, 0),
    ]);
  });
}

/** Log lying along Y (like a CylinderGeometry), centred: bark, lighter cut ends with a ring. */
export function logGeo(r: number, len: number): Geo {
  return cached(`log-${r}-${len}`, () => {
    const bark = 0x7a5232, cut = 0xe0b878;
    const parts: Geo[] = [place(cyl(r, r, len, 10, bark, { flat: false }), 0, -len / 2, 0)];
    // Bark ridges: a few slimmer, darker bands.
    for (const t of [-0.3, 0.05, 0.34]) parts.push(place(cyl(r * 1.03, r * 1.03, len * 0.06, 10, tone(bark, -0.25), { flat: false }), 0, len * t, 0));
    for (const s of [-1, 1]) {
      parts.push(place(cyl(r * 0.88, r * 0.88, len * 0.012, 10, cut), 0, s * len * 0.5 - (s > 0 ? 0 : len * 0.012), 0));
      parts.push(place(cyl(r * 0.5, r * 0.5, len * 0.016, 10, tone(cut, -0.18)), 0, s * len * 0.502 - (s > 0 ? 0 : len * 0.016), 0));
      parts.push(place(cyl(r * 0.2, r * 0.2, len * 0.02, 8, tone(cut, -0.35)), 0, s * len * 0.504 - (s > 0 ? 0 : len * 0.02), 0));
    }
    // A snapped branch stub.
    parts.push(place(cyl(r * 0.2, r * 0.26, r * 0.5, 6, bark), 0, len * 0.18, r * 0.85, Math.PI / 2 - 0.3, 0, 0));
    return merge(parts);
  });
}

/** Lumpy rock / boulder, centred, about `r` in radius. */
export function boulderGeo(r: number, hex: number, hexDark: number, seed = 1, glow = 0): Geo {
  return cached(`boulder-${r}-${hex}-${seed}-${glow}`, () => {
    const rand = seeded(seed * 7919);
    const g = new THREE.IcosahedronGeometry(r, 1);
    const pos = g.attributes.position;
    // Push each corner in or out; shared corners must move together, so key by position.
    const moved = new Map<string, number>();
    for (let i = 0; i < pos.count; i++) {
      const k = `${pos.getX(i).toFixed(2)},${pos.getY(i).toFixed(2)},${pos.getZ(i).toFixed(2)}`;
      let m = moved.get(k);
      if (m === undefined) { m = 0.82 + rand() * 0.36; moved.set(k, m); }
      pos.setXYZ(i, pos.getX(i) * m, pos.getY(i) * m * 0.92, pos.getZ(i) * m);
    }
    const parts: Geo[] = [paint(g, hex, { bottom: hexDark })];
    if (glow > 0) {
      // Molten cracks: slivers sunk into the surface.
      for (let i = 0; i < 4; i++) {
        const a = rand() * 6.28, e = 0.5 + rand() * 2;
        parts.push(place(box(r * 0.16, r * 0.9, r * 0.16, 0xff7a1e, { glow }), Math.sin(e) * Math.cos(a) * r * 0.78, Math.cos(e) * r * 0.7, Math.sin(e) * Math.sin(a) * r * 0.78, rand() * 3, rand() * 3, rand() * 3));
      }
    }
    return merge(parts);
  });
}

// --- pickups -------------------------------------------------------------------
/** Gold coin, axis along Y (like a CylinderGeometry), centred: raised rim, sunk face, boss. */
export function coinGeo(r: number, thick: number): Geo {
  return cached(`coin-${r}-${thick}`, () => {
    const gold = 0xffc832, deep = 0xd89412, pale = 0xffe98a;
    const parts: Geo[] = [place(cyl(r, r, thick, 18, gold, { glow: 0.22, flat: false }), 0, -thick / 2, 0)];
    for (const s of [-1, 1]) {
      const y = s * thick * 0.5;
      const face = (rr: number, hh: number, hex: number, glow: number, seg = 18) => place(cyl(rr, rr, hh, seg, hex, { glow }), 0, s > 0 ? y : y - hh, 0);
      parts.push(face(r * 0.98, thick * 0.12, pale, 0.3)); // rim
      parts.push(face(r * 0.78, thick * 0.16, deep, 0.2)); // sunk face
      parts.push(face(r * 0.4, thick * 0.34, pale, 0.4, 4)); // diamond boss
    }
    return merge(parts);
  });
}

/** Cut gem, centred, about `r` in radius: table, crown, girdle, pavilion. */
export function gemGeo(r: number, hex: number): Geo {
  return cached(`gem-${r}-${hex}`, () => lathe([
    // Little self-light: a bright gem tone-maps to white and loses its colour.
    [0, r * 0.62, tone(hex, 0.12), 0.22],
    [r * 0.55, r * 0.62, hex, 0.2],
    [r, r * 0.2, tone(hex, -0.18), 0.2],
    [r, r * 0.02, tone(hex, -0.45), 0.15],
    [0, -r, tone(hex, -0.3), 0.18],
  ], 7));
}

/** Power-up core: a faceted star-burst the colour of its effect. */
export function powerupGeo(r: number, hex: number): Geo {
  return cached(`pwr-${r}-${hex}`, () => {
    const parts: Geo[] = [paint(new THREE.OctahedronGeometry(r * 0.78, 0), tone(hex, 0.25), { glow: 0.6 })];
    // Six short spikes: reads as a spark / star from any angle.
    const dirs: [number, number, number][] = [[0, 0, 0], [Math.PI, 0, 0], [Math.PI / 2, 0, 0], [-Math.PI / 2, 0, 0], [0, 0, Math.PI / 2], [0, 0, -Math.PI / 2]];
    for (const [rx, ry, rz] of dirs) parts.push(place(place(cone(r * 0.34, r * 0.7, 4, hex, { glow: 0.5 }), 0, r * 0.45, 0), 0, 0, 0, rx, ry, rz));
    return merge(parts);
  });
}

// --- projectiles ---------------------------------------------------------------
/** Cartoon bomb: black shell with a highlight, collar, fuse and a lit spark. */
export function bombGeo(r: number, lit: boolean): Geo {
  return cached(`bomb-${r}-${lit}`, () => merge([
    ball(r, 14, 0x3a3a4a, { bottom: 0x14141c }),
    // Glossy highlight patch toward the key light.
    place(ball(r * 0.3, 8, 0x9aa0b4), -r * 0.42, r * 0.5, r * 0.5, 0, 0, 0, 1, 0.7, 0.5),
    // Warning band: the bomb reads at a glance, and glows hotter once thrown.
    place(torus(r * 0.98, r * 0.09, 18, 0xff5e2e, { glow: lit ? 0.9 : 0.45 }), 0, 0, 0, Math.PI / 2, 0, 0),
    place(cyl(r * 0.3, r * 0.34, r * 0.3, 8, 0x8a8f9a), 0, r * 0.9, 0),
    place(cyl(r * 0.07, r * 0.07, r * 0.5, 5, 0xd8c08a), r * 0.08, r * 1.15, 0, 0, 0, -0.5),
    place(blob(r * (lit ? 0.3 : 0.2), 0, 0xffe86a, { glow: 1 }), r * 0.36, r * 1.62, 0),
  ]));
}

/** Packed snowball: lumpy, white with cool blue shading. */
export function snowballGeo(r: number): Geo {
  return cached(`snow-${r}`, () => {
    const rand = seeded(41);
    const g = new THREE.IcosahedronGeometry(r, 2);
    const pos = g.attributes.position;
    const moved = new Map<string, number>();
    for (let i = 0; i < pos.count; i++) {
      const k = `${pos.getX(i).toFixed(2)},${pos.getY(i).toFixed(2)},${pos.getZ(i).toFixed(2)}`;
      let m = moved.get(k);
      if (m === undefined) { m = 0.93 + rand() * 0.12; moved.set(k, m); }
      pos.setXYZ(i, pos.getX(i) * m, pos.getY(i) * m, pos.getZ(i) * m);
    }
    return paint(g, 0xffffff, { bottom: 0xa8cdf0, glow: 0.12 });
  });
}

/** Iron cannonball: dark shell, lighter top, a riveted seam. */
export function cannonballGeo(r: number): Geo {
  return cached(`cannon-${r}`, () => merge([
    ball(r, 14, 0x5a6272, { bottom: 0x1c2028 }),
    place(ball(r * 0.28, 8, 0xb4bccc), -r * 0.42, r * 0.5, r * 0.5, 0, 0, 0, 1, 0.7, 0.5),
    place(torus(r * 0.99, r * 0.06, 18, IRON_DARK), 0, 0, 0, Math.PI / 2, 0, 0.5),
  ]));
}

// --- falling hazards -----------------------------------------------------------
/** Icicle pointing DOWN, centred like the cone it replaces (h tall, r wide at the top). */
export function icicleGeo(r: number, h: number): Geo {
  return cached(`icicle-${r}-${h}`, () => {
    const main = place(cone(r, h, 6, 0xd8f2ff, { bottom: 0x8fcaf0, glow: 0.2 }), 0, -h / 2, 0);
    const side = place(cone(r * 0.5, h * 0.55, 5, 0xc4e8ff, { glow: 0.2 }), r * 0.55, -h / 2, 0.1);
    const cap = place(blob(r * 1.05, 0, 0xffffff), 0, -h / 2, 0, 0, 0, 0, 1, 0.35, 1);
    return place(merge([main, side, cap]), 0, 0, 0, Math.PI, 0, 0);
  });
}

/** Splintered branch along Y, centred. */
export function branchGeo(r: number, len: number): Geo {
  return cached(`branch-${r}-${len}`, () => merge([
    place(cyl(r * 0.8, r, len, 6, 0x7a5232, { bottom: 0x4e3320 }), 0, -len / 2, 0),
    place(cyl(r * 0.35, r * 0.5, len * 0.4, 5, 0x7a5232), 0, len * 0.05, 0, 0, 0, 0.8),
    place(blob(r * 1.5, 0, 0x4aa646, { bottom: 0x2c7434 }), len * 0.26, len * 0.32, 0),
    place(blob(r * 1.2, 0, 0x5cba50), -r * 0.6, len * 0.48, 0),
  ]));
}

/** Chunk of masonry / scrap, centred, `s` across. */
export function debrisGeo(s: number, hex: number, accent: number): Geo {
  return cached(`debris-${s}-${hex}-${accent}`, () => merge([
    bevelBox(s, s * 0.8, s * 0.9, s * 0.12, hex, { bottom: tone(hex, -0.4) }),
    place(bevelBox(s * 0.5, s * 0.5, s * 0.5, s * 0.08, tone(hex, 0.12)), s * 0.3, s * 0.45, -s * 0.1, 0.4, 0.5, 0.2),
    place(box(s * 1.02, s * 0.12, s * 0.5, accent, { glow: 0.5 }), 0, 0, s * 0.22),
  ]));
}

// --- mash targets --------------------------------------------------------------
/** Little repair robot, centred like the cube it replaces (`s` across), facing +z. */
export function robotGeo(s: number, gold: boolean): Geo {
  return cached(`robot-${s}-${gold}`, () => {
    const shell = gold ? 0xffd23f : 0xc4eef6, dark = gold ? 0xb8860e : 0x3f7f96, eye = gold ? 0xfff2a0 : 0x2ef2ff;
    const parts: Geo[] = [bevelBox(s, s * 0.82, s * 0.9, s * 0.14, shell, { bottom: dark, glow: gold ? 0.25 : 0.12 })];
    // Visor with two eyes, antenna, side bolts, tread base.
    parts.push(place(bevelBox(s * 0.78, s * 0.34, s * 0.1, s * 0.04, 0x161a26), 0, s * 0.1, s * 0.44));
    for (const x of [-1, 1]) parts.push(place(box(s * 0.16, s * 0.16, s * 0.06, gold ? eye : 0xff3040, { glow: 1 }), x * s * 0.2, s * 0.1, s * 0.49));
    parts.push(place(cyl(s * 0.03, s * 0.03, s * 0.34, 5, dark), 0, s * 0.41, 0));
    parts.push(place(blob(s * 0.09, 0, eye, { glow: 1 }), 0, s * 0.78, 0));
    for (const x of [-1, 1]) parts.push(place(cyl(s * 0.13, s * 0.13, s * 0.1, 8, dark), x * s * 0.5, 0, 0, 0, 0, -x * Math.PI / 2));
    parts.push(place(bevelBox(s * 1.06, s * 0.22, s * 0.98, s * 0.06, dark), 0, -s * 0.42, 0));
    return merge(parts);
  });
}

/** Pop-up mallet target: a striped dome on a post. Dome centred at the origin, post below. */
export function mashTargetGeo(r: number, gold: boolean): Geo {
  return cached(`mash-${r}-${gold}`, () => {
    const a = gold ? 0xffd23f : 0xff5ab0, b = gold ? 0xfff2a0 : 0xffffff;
    const parts: Geo[] = [ball(r, 14, a, { bottom: tone(a, -0.35), glow: gold ? 0.3 : 0.05 })];
    // Bullseye rings facing up and a star-burst cap.
    parts.push(place(torus(r * 0.72, r * 0.09, 18, b, { glow: gold ? 0.5 : 0.1 }), 0, r * 0.66, 0, Math.PI / 2, 0, 0));
    parts.push(place(cyl(r * 0.3, r * 0.34, r * 0.12, 10, b, { glow: gold ? 0.6 : 0.15 }), 0, r * 0.93, 0));
    parts.push(place(torus(r * 1.0, r * 0.1, 18, tone(a, -0.3)), 0, -r * 0.1, 0, Math.PI / 2, 0, 0));
    // Post + collar.
    parts.push(place(cyl(r * 0.42, r * 0.56, r * 1.15, 10, 0xeee0c0, { bottom: 0x9a8a6a }), 0, -r * 1.7, 0));
    parts.push(place(cyl(r * 0.66, r * 0.66, r * 0.14, 10, 0x6a5a48), 0, -r * 0.72, 0));
    return merge(parts);
  });
}

// --- walls / power crates ------------------------------------------------------
/** Breakable ice-wall segment, centred, same box as before (len x h x d): a bevelled block with a frosted cap and crystal teeth. */
export function iceWallGeo(len: number, h: number, d: number): Geo {
  return cached(`icewall-${len.toFixed(3)}-${h}-${d}`, () => {
    const parts: Geo[] = [bevelBox(len, h, d, 0.3, 0xa8dcff, { bottom: 0x4f9ad8, glow: 0.18 })];
    parts.push(place(bevelBox(len * 0.98, h * 0.14, d * 1.12, 0.12, 0xf4fbff, { glow: 0.3 }), 0, h * 0.44, 0));
    // Frozen-in facets on both faces so the wall is not a flat slab.
    for (const z of [-1, 1]) for (const x of [-0.3, 0.05, 0.33]) {
      parts.push(place(box(len * 0.2, h * 0.5, d * 0.1, 0xd8f2ff, { glow: 0.25 }), x * len, -h * 0.05 + x * 0.6, z * d * 0.5, 0, 0, 0.25 * z));
    }
    return merge(parts);
  });
}

let iceMat: THREE.Material | null = null;
/** Shared see-through ice material (players behind the near wall stay visible). */
export function iceMaterial(): THREE.Material {
  if (!iceMat) {
    iceMat = artMaterial({ shiny: true, roughness: 0.2, metalness: 0.15 });
    iceMat.transparent = true;
    iceMat.opacity = 0.78;
  }
  return iceMat;
}

/** Glowing power crate (mystery box), centred, `s` across: lit panels in a dark frame. */
export function powerCrateGeo(s: number, hex: number): Geo {
  return cached(`pcrate-${s}-${hex}`, () => {
    const frame = tone(hex, -0.55);
    const parts: Geo[] = [bevelBox(s * 0.92, s * 0.92, s * 0.92, s * 0.06, hex, { glow: 0.55, bottom: tone(hex, -0.2) })];
    const b = s * 0.12, h = s / 2 - b / 2;
    for (const a of [-1, 1]) for (const c of [-1, 1]) {
      parts.push(place(box(s, b, b, frame), 0, a * h, c * h));
      parts.push(place(box(b, s, b, frame), a * h, 0, c * h));
      parts.push(place(box(b, b, s, frame), a * h, c * h, 0));
    }
    // A bright diamond stud on each upright face.
    for (let i = 0; i < 4; i++) parts.push(place(place(box(s * 0.3, s * 0.3, s * 0.06, 0xffffff, { glow: 0.9 }), 0, 0, s * 0.47, 0, 0, Math.PI / 4), 0, 0, 0, 0, (i * Math.PI) / 2, 0));
    return merge(parts);
  });
}

/** Crusher wall (conveyor arenas): a heavy press plate with warning chevrons. Centred, same box as before. */
export function crusherGeo(w: number, h: number, len: number): Geo {
  return cached(`crusher-${w}-${h}-${len}`, () => {
    const parts: Geo[] = [bevelBox(w, h, len, 0.3, 0xa02c2c, { bottom: 0x4a1414 })];
    const n = Math.max(4, Math.round(len / 5));
    for (let i = 0; i < n; i++) {
      const z = -len / 2 + (len / n) * (i + 0.5);
      // Hazard stripes on both faces and a row of studs.
      for (const sx of [-1, 1]) {
        parts.push(place(box(0.12, h * 0.62, len / n * 0.34, i % 2 ? 0xffd23f : 0x1a1a22, { glow: i % 2 ? 0.35 : 0 }), sx * w * 0.5, 0, z, 0.5, 0, 0));
        parts.push(place(cyl(0.28, 0.28, 0.2, 6, 0x3a3f4a), sx * (w * 0.5 + 0.02), h * 0.4, z, 0, 0, -sx * Math.PI / 2));
      }
    }
    parts.push(place(bevelBox(w * 1.2, h * 0.1, len * 1.01, 0.1, 0x3a3f4a), 0, h * 0.47, 0));
    parts.push(place(bevelBox(w * 1.2, h * 0.1, len * 1.01, 0.1, 0x3a3f4a), 0, -h * 0.47, 0));
    return merge(parts);
  });
}

/** Stinging cactus, centred like the 6-tall cone it replaces (`r` wide at the base, `h` tall). */
export function cactusGeo(r: number, h: number): Geo {
  return cached(`cactus-${r}-${h}`, () => {
    const g = 0x4a9c4c, gd = 0x2a6a38, R = r * 0.5;
    const parts: Geo[] = [
      place(cyl(R, R * 1.1, h * 0.8, 8, g, { bottom: gd, flat: false }), 0, -h / 2, 0),
      place(blob(R, 0, g), 0, h * 0.3, 0, 0, 0, 0, 1, 1.2, 1),
      // Sandy mound so it sits in the floor instead of on it.
      place(blob(r * 0.95, 0, 0xd8b070, { bottom: 0xa87c48 }), 0, -h / 2, 0, 0, 0, 0, 1, 0.3, 1),
      place(blob(R * 0.5, 0, 0xff5aa0, { glow: 0.5 }), 0, h * 0.42, 0),
    ];
    for (const [sx, y0, len] of [[1, -0.08, 0.3], [-1, 0.06, 0.24]] as const) {
      parts.push(place(cyl(R * 0.55, R * 0.55, r * 0.7, 6, g, { flat: false }), sx * R * 0.6, h * y0, 0, 0, 0, -sx * Math.PI / 2));
      parts.push(place(cyl(R * 0.55, R * 0.6, h * len, 6, g, { flat: false }), sx * (R * 0.6 + r * 0.62), h * y0 - R * 0.3, 0));
      parts.push(place(blob(R * 0.56, 0, g), sx * (R * 0.6 + r * 0.62), h * (y0 + len) - R * 0.3, 0));
    }
    // Pale spines: read as "do not touch".
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2, y = -h * 0.3 + (i % 5) * h * 0.13;
      parts.push(place(cone(R * 0.12, R * 0.7, 3, 0xfff4c8), Math.cos(a) * R, y, Math.sin(a) * R, 0, -a, -Math.PI / 2));
    }
    return merge(parts);
  });
}

/** Sweeper arm (rotating gear bar), centred, same box as before: steel beam, hazard chevrons, lit edge. */
export function sweeperGeo(len: number, h: number, d: number): Geo {
  return cached(`sweeper-${len.toFixed(3)}-${h}-${d}`, () => {
    const parts: Geo[] = [bevelBox(len, h, d, 0.25, 0x9aa6b6, { bottom: 0x4a5462 })];
    const n = Math.max(4, Math.round(len / 2.4));
    for (let i = 0; i < n; i++) {
      const x = -len / 2 + (len / n) * (i + 0.5);
      for (const sz of [-1, 1]) parts.push(place(box((len / n) * 0.42, h * 0.74, 0.1, i % 2 ? 0xffd23f : 0x20242c, { glow: i % 2 ? 0.3 : 0 }), x, 0, sz * d * 0.5, 0, 0, 0.45));
      parts.push(place(cyl(0.22, 0.22, 0.12, 6, 0x3a424e), x, h * 0.5, 0));
    }
    parts.push(place(box(len * 0.96, 0.1, d * 0.14, 0x60f0ff, { glow: 0.6 }), 0, h * 0.5 + 0.02, 0));
    for (const sx of [-1, 1]) parts.push(place(bevelBox(0.7, h * 1.2, d * 1.2, 0.18, 0x3a424e), sx * (len / 2 - 0.3), 0, 0));
    return merge(parts);
  });
}

/** Mesh helper: an art object with the shared matte material. */
export function artMesh(geo: Geo, glossy = false): THREE.Mesh {
  return new THREE.Mesh(geo, glossy ? shiny() : matte());
}
