import * as THREE from 'three';
import type { FloorStyle } from '../../data/maps';
import { paletteFor, rgb, css, tone, mix, type Palette } from './palette';

// Procedural arena floors. Each world gets a SEAMLESS 512 px tile painted in
// code at match start (slabs, planks, plates, ice cracks ... with baked bevel
// light, wear and colour variation), repeated across the arena at a fixed world
// scale, instead of one canvas stretched over the whole board whatever its
// size. The centre emblem is a small separate texture and the edge wear and
// border line are computed in the floor shader, so they stay crisp at any size
// and cost no extra draw call or overdraw.
//
// Phone cost per match: one 512 px tile (mipmapped) + one 256 px emblem.
// Everything is owned by the floor material, so the per-match GPU sweep
// (core/gpu.ts) frees it with the arena.

/** World units covered by one repeat of the tile (procedural or image). */
export const FLOOR_TILE_UNITS = 16;
const S = 512;

/**
 * Painted floor images shipped in public/textures/floor-<family>.webp. Add the
 * family id here when you add the file: it then replaces the procedural tile
 * for that world. The list is explicit so a match never asks for a file that
 * is not there (a 404 is a console error and a wasted round trip).
 */
export const FLOOR_IMAGES: ReadonlySet<string> = new Set<string>([]);

// --- small deterministic helpers ----------------------------------------------
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth value noise that wraps at the tile edge. `cells` lattice points per side (`cellsY` to stretch it). */
function tileNoise(cells: number, rand: () => number, cellsY = cells): Float32Array {
  const lat = new Float32Array(cells * cellsY);
  for (let i = 0; i < lat.length; i++) lat[i] = rand();
  const out = new Float32Array(S * S);
  const kx = cells / S, ky = cellsY / S;
  for (let y = 0; y < S; y++) {
    const fy = y * ky, y0 = Math.floor(fy), ty = fy - y0;
    const sy = ty * ty * (3 - 2 * ty);
    const r0 = (y0 % cellsY) * cells, r1 = ((y0 + 1) % cellsY) * cells;
    for (let x = 0; x < S; x++) {
      const fx = x * kx, x0 = Math.floor(fx), tx = fx - x0;
      const sx = tx * tx * (3 - 2 * tx);
      const c0 = x0 % cells, c1 = (x0 + 1) % cells;
      const a = lat[r0 + c0] + (lat[r0 + c1] - lat[r0 + c0]) * sx;
      const b = lat[r1 + c0] + (lat[r1 + c1] - lat[r1 + c0]) * sx;
      out[y * S + x] = a + (b - a) * sy;
    }
  }
  return out;
}

/** Layered noise, 0..1, wraps. */
function fbm(rand: () => number, base = 4, octaves = 4): Float32Array {
  const out = new Float32Array(S * S);
  let amp = 0.5, total = 0;
  for (let o = 0; o < octaves; o++) {
    const n = tileNoise(base << o, rand);
    for (let i = 0; i < out.length; i++) out[i] += n[i] * amp;
    total += amp;
    amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

// A "cell field" describes a slab layout: for every pixel, which slab it is in,
// how far it is from the slab's edge (px) and the outward normal of the nearest
// edge. Every slab style is shaded from these three numbers.
interface CellField {
  id: Uint16Array;
  edge: Float32Array;
  nx: Float32Array;
  ny: Float32Array;
  count: number;
}

/**
 * Organic slabs: Voronoi cells on a jittered n x n grid, wrapping. With
 * `round` > 0 the cell corners are rounded off by that radius (px), for
 * boulders and stepping stones instead of cut slabs.
 */
function voronoiField(n: number, jitter: number, rand: () => number, round = 0): CellField {
  const px = new Float32Array(n * n), py = new Float32Array(n * n);
  const cs = S / n;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    px[j * n + i] = (i + 0.5 + (rand() - 0.5) * jitter) * cs;
    py[j * n + i] = (j + 0.5 + (rand() - 0.5) * jitter) * cs;
  }
  // Solved at half resolution and upsampled: the wall distance is piecewise
  // linear, so interpolating it loses nothing visible and costs a quarter.
  const H = S / 2;
  const hid = new Uint16Array(H * H), he = new Float32Array(H * H), hnx = new Float32Array(H * H), hny = new Float32Array(H * H);
  const sx = new Float32Array(25), sy = new Float32Array(25);
  for (let hy = 0; hy < H; hy++) {
    const y = hy * 2 + 0.5;
    const gj = Math.floor(y / cs);
    for (let hx = 0; hx < H; hx++) {
      const x = hx * 2 + 0.5;
      const gi = Math.floor(x / cs);
      let d1 = 1e9, k1 = 0, i1 = 0, k = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++, k++) {
        const ci = gi + di, cj = gj + dj;
        const wi = ((ci % n) + n) % n, wj = ((cj % n) + n) % n;
        const idx = wj * n + wi;
        const qx = px[idx] + (ci - wi) * cs, qy = py[idx] + (cj - wj) * cs;
        sx[k] = qx; sy[k] = qy;
        const d = (qx - x) * (qx - x) + (qy - y) * (qy - y);
        if (d < d1) { d1 = d; k1 = k; i1 = idx; }
      }
      // Exact distance to the two nearest cell walls (bisectors with the neighbours).
      const x1 = sx[k1], y1 = sy[k1];
      let e1 = 1e9, e2 = 1e9, n1x = 0, n1y = 0, n2x = 0, n2y = 0;
      for (k = 0; k < 25; k++) {
        if (k === k1) continue;
        let ex = sx[k] - x1, ey = sy[k] - y1;
        const el = Math.hypot(ex, ey) || 1;
        ex /= el; ey /= el;
        const e = ((x1 + sx[k]) / 2 - x) * ex + ((y1 + sy[k]) / 2 - y) * ey;
        if (e < e1) { e2 = e1; n2x = n1x; n2y = n1y; e1 = e; n1x = ex; n1y = ey; }
        else if (e < e2) { e2 = e; n2x = ex; n2y = ey; }
      }
      const o = hy * H + hx;
      hid[o] = i1;
      if (round > 0 && e2 < round) {
        // Inside a corner: measure from the corner's rounding circle instead.
        const a = round - e1, b = round - e2;
        const l = Math.hypot(a, b) || 1;
        he[o] = round - l;
        const mx = n1x * a + n2x * b, my = n1y * a + n2y * b, ml = Math.hypot(mx, my) || 1;
        hnx[o] = mx / ml; hny[o] = my / ml;
      } else {
        he[o] = e1;
        hnx[o] = n1x; hny[o] = n1y;
      }
    }
  }
  const f: CellField = { id: new Uint16Array(S * S), edge: new Float32Array(S * S), nx: new Float32Array(S * S), ny: new Float32Array(S * S), count: n * n };
  for (let y = 0; y < S; y++) {
    const fy = (y - 0.5) / 2, y0 = Math.floor(fy), ty = fy - y0;
    const r0 = ((y0 + H) % H) * H, r1 = ((y0 + 1) % H) * H, rn = (y >> 1) * H;
    for (let x = 0; x < S; x++) {
      const fx = (x - 0.5) / 2, x0 = Math.floor(fx), tx = fx - x0;
      const c0 = (x0 + H) % H, c1 = (x0 + 1) % H;
      const o = y * S + x, on = rn + (x >> 1);
      const a = he[r0 + c0] + (he[r0 + c1] - he[r0 + c0]) * tx, b = he[r1 + c0] + (he[r1 + c1] - he[r1 + c0]) * tx;
      f.edge[o] = a + (b - a) * ty;
      f.id[o] = hid[on]; f.nx[o] = hnx[on]; f.ny[o] = hny[on];
    }
  }
  return f;
}

/** Cut slabs: rows of rectangles (pavers, planks, plates) with rounded corners. */
function rectField(rows: { h: number; cuts: number[] }[], radius: number): CellField {
  const f: CellField = { id: new Uint16Array(S * S), edge: new Float32Array(S * S), nx: new Float32Array(S * S), ny: new Float32Array(S * S), count: 0 };
  let y0 = 0, id = 0;
  for (const row of rows) {
    const cuts = row.cuts;
    for (let c = 0; c < cuts.length; c++) {
      const xa = cuts[c], xb = c + 1 < cuts.length ? cuts[c + 1] : cuts[0] + S;
      const hw = (xb - xa) / 2, hh = row.h / 2, cx = xa + hw, cy = y0 + hh;
      const r = Math.min(radius, hw, hh);
      for (let yy = Math.floor(y0); yy < y0 + row.h; yy++) {
        if (yy < 0 || yy >= S) continue;
        for (let xx = Math.floor(xa); xx < xb; xx++) {
          const x = ((xx % S) + S) % S;
          // Signed distance to a rounded box, and the direction it grows in.
          const qx = Math.abs(xx + 0.5 - cx) - (hw - r), qy = Math.abs(yy + 0.5 - cy) - (hh - r);
          const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
          const outside = Math.hypot(ox, oy);
          const sd = outside + Math.min(Math.max(qx, qy), 0) - r;
          let nx: number, ny: number;
          if (outside > 0) { nx = ox / outside; ny = oy / outside; }
          else if (qx > qy) { nx = 1; ny = 0; }
          else { nx = 0; ny = 1; }
          const o = yy * S + x;
          f.id[o] = id;
          f.edge[o] = -sd;
          f.nx[o] = nx * Math.sign(xx + 0.5 - cx || 1);
          f.ny[o] = ny * Math.sign(yy + 0.5 - cy || 1);
        }
      }
      id++;
    }
    y0 += row.h;
  }
  f.count = id;
  return f;
}

// Bevel light baked into the albedo. The key light comes from the camera's
// upper left; on the canvas (top = far side of the board) that is left + down.
const LX = -0.55, LY = 0.83;

const sm = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

type RGB = [number, number, number];
const lerp3 = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

interface Painter {
  /** Per-pixel base (slabs, seams, noise). Writes sRGB 0-255 into `out`. */
  pixels(out: Uint8ClampedArray, pal: Palette, rand: () => number): void;
  /** Vector details on top (nails, rivets, scratches). `wrap` repeats a drawing across the tile edges. */
  details?(g: CanvasRenderingContext2D, pal: Palette, rand: () => number, wrap: (x: number, y: number, r: number, draw: () => void) => void): void;
}

function put(out: Uint8ClampedArray, o: number, c: RGB, mul = 1) {
  out[o * 4] = c[0] * mul; out[o * 4 + 1] = c[1] * mul; out[o * 4 + 2] = c[2] * mul; out[o * 4 + 3] = 255;
}

/** Per-slab random numbers, so a slab keeps one tint across the tile seam. */
function slabRand(count: number, rand: () => number): Float32Array {
  const a = new Float32Array(count * 2);
  for (let i = 0; i < a.length; i++) a[i] = rand();
  return a;
}

const PAINTERS: Partial<Record<FloorStyle, Painter>> = {
  // Glacier ice: big plates of deep and pale blue, white frost cracks along the
  // plate edges, finer cracks under the surface, skate scratches.
  ice: {
    pixels(out, pal, rand) {
      const plates = voronoiField(3, 0.9, rand), fine = voronoiField(7, 1, rand);
      const sr = slabRand(plates.count, rand);
      const low = fbm(rand, 3, 3), mid = fbm(rand, 8, 3), grain = tileNoise(128, rand);
      const deep = rgb(tone(pal.floor, -0.22)), base = rgb(pal.floor), pale = rgb(pal.floorAlt), frost = rgb(pal.seam);
      for (let o = 0; o < S * S; o++) {
        const e = plates.edge[o], id = plates.id[o];
        let c = lerp3(deep, base, sm(0.3, 0.62, low[o]));
        c = lerp3(c, pale, sm(0.5, 0.8, mid[o]) * 0.7);
        // Each plate has its own tint and a lit / shaded bevel.
        let mul = 0.94 + sr[id * 2] * 0.12;
        mul += (plates.nx[o] * LX + plates.ny[o] * LY) * 0.07 * (1 - sm(0, 16, e));
        mul *= 0.97 + grain[o] * 0.06;
        // Frost cracks: a white core with a soft halo, fading in and out along the edge.
        const strength = 0.35 + 0.65 * sm(0.35, 0.6, mid[o]);
        let w = (1 - sm(0.6, 2.2, e)) * 0.95 + (1 - sm(1, 9, e)) * 0.3;
        // Finer, fainter cracks below the surface.
        w = Math.max(w * strength, (1 - sm(0.3, 1.6, fine.edge[o])) * 0.3 * sm(0.45, 0.7, low[o]));
        c = lerp3([c[0] * mul, c[1] * mul, c[2] * mul], frost, Math.min(1, w));
        put(out, o, c);
      }
    },
    details(g, pal, rand, wrap) {
      // Skate scratches and a few sparkles.
      g.lineCap = 'round';
      for (let i = 0; i < 26; i++) {
        const x = rand() * S, y = rand() * S, a = rand() * Math.PI, len = 20 + rand() * 60;
        g.strokeStyle = css(pal.seam, 0.1 + rand() * 0.16);
        g.lineWidth = 0.8 + rand() * 0.9;
        wrap(x, y, len, () => { g.beginPath(); g.moveTo(-Math.cos(a) * len / 2, -Math.sin(a) * len / 2); g.quadraticCurveTo(0, (rand() - 0.5) * 6, Math.cos(a) * len / 2, Math.sin(a) * len / 2); g.stroke(); });
      }
      g.fillStyle = css(0xffffff, 0.75);
      for (let i = 0; i < 34; i++) {
        const x = rand() * S, y = rand() * S, r = 0.7 + rand() * 1.1;
        wrap(x, y, 2, () => { g.beginPath(); g.arc(0, 0, r, 0, 7); g.fill(); });
      }
    },
  },

  // Basalt slabs with molten seams: some seams glow, others have cooled to crust.
  lava: {
    pixels(out, pal, rand) {
      const slabs = voronoiField(4, 0.85, rand);
      const sr = slabRand(slabs.count, rand);
      const low = fbm(rand, 3, 3), rough = fbm(rand, 12, 3), grain = tileNoise(128, rand);
      const a = rgb(pal.floor), b = rgb(pal.floorAlt), crust = rgb(tone(pal.wallDark, -0.2));
      const hot: RGB = [255, 226, 120], orange = rgb(pal.seam), ember: RGB = [150, 30, 8];
      for (let o = 0; o < S * S; o++) {
        const e = slabs.edge[o], id = slabs.id[o];
        let c = lerp3(a, b, sr[id * 2]);
        let mul = 0.86 + sr[id * 2 + 1] * 0.26;
        mul *= 0.84 + rough[o] * 0.32;
        mul *= 0.96 + grain[o] * 0.08;
        // Chunky bevel: lit on the side facing the key light, shaded on the other.
        mul += (slabs.nx[o] * LX + slabs.ny[o] * LY) * 0.3 * (1 - sm(3, 15, e));
        c = [c[0] * mul, c[1] * mul, c[2] * mul];
        // Seam: glowing where the lava is live, dark crust where it has cooled.
        const live = sm(0.5, 0.62, low[o]);
        const seam = 1 - sm(2.2, 4.2, e);
        c = lerp3(c, crust, seam);
        const glow = (1 - sm(3, 10, e)) * 0.4 * live;
        c = lerp3(c, ember, glow);
        c = lerp3(c, orange, (1 - sm(1.4, 3.6, e)) * live);
        c = lerp3(c, hot, (1 - sm(0.3, 1.6, e)) * live);
        put(out, o, c);
      }
    },
    details(g, pal, rand, wrap) {
      // Hairline cracks and pits in the rock, a few cooling embers.
      g.lineCap = 'round';
      for (let i = 0; i < 16; i++) {
        let x = rand() * S, y = rand() * S;
        g.strokeStyle = css(pal.wallDark, 0.5); g.lineWidth = 1.2;
        wrap(x, y, 60, () => {
          g.beginPath(); g.moveTo(0, 0); x = 0; y = 0;
          for (let j = 0; j < 3; j++) { x += (rand() - 0.5) * 34; y += (rand() - 0.5) * 34; g.lineTo(x, y); }
          g.stroke();
        });
      }
      for (let i = 0; i < 40; i++) {
        const x = rand() * S, y = rand() * S, r = 1 + rand() * 2.2;
        g.fillStyle = css(pal.wallDark, 0.45);
        wrap(x, y, 4, () => { g.beginPath(); g.arc(0, 0, r, 0, 7); g.fill(); });
      }
    },
  },

  // Sandstone pavers in a running bond, sand drifted into the joints.
  desert: {
    pixels(out, pal, rand) {
      const rows: { h: number; cuts: number[] }[] = [];
      for (let r = 0; r < 4; r++) {
        // Three or four stones per row, never lined up with the row above.
        const n = r % 2 ? 4 : 3, off = rand() * S;
        const cuts: number[] = [];
        for (let i = 0; i < n; i++) cuts.push(off + (i + (rand() - 0.5) * 0.3) * (S / n));
        rows.push({ h: S / 4, cuts });
      }
      const f = rectField(rows, 16);
      const sr = slabRand(f.count, rand);
      const low = fbm(rand, 4, 3), rough = fbm(rand, 16, 3), grain = tileNoise(128, rand);
      const honey = rgb(pal.floor), terra = rgb(pal.floorAlt), sand = rgb(tone(pal.rim, 0.08)), joint = rgb(pal.seam);
      for (let o = 0; o < S * S; o++) {
        const e = f.edge[o], id = f.id[o];
        const y = (o / S) | 0, x = o % S;
        let c = lerp3(honey, terra, sr[id * 2] < 0.3 ? 0.75 : sr[id * 2] * 0.22);
        let mul = 0.93 + sr[id * 2 + 1] * 0.14;
        mul *= 0.9 + rough[o] * 0.2;
        mul *= 0.97 + grain[o] * 0.06;
        // Wind ripples running across the stone.
        mul *= 1 + Math.sin((y + Math.sin(x * Math.PI * 2 / S * 2) * 14) * Math.PI * 2 / S * 12) * 0.025;
        mul += (f.nx[o] * LX + f.ny[o] * LY) * 0.2 * (1 - sm(4, 13, e));
        c = [c[0] * mul, c[1] * mul, c[2] * mul];
        // Joint: a dark line right at the stone, sand filling the gap.
        c = lerp3(c, joint, (1 - sm(2.5, 5.5, e)) * 0.7);
        c = lerp3(c, sand, (1 - sm(0.5, 3.2, e)) * 0.95);
        // Sand drifting over the stones in soft patches.
        c = lerp3(c, sand, sm(0.6, 0.8, low[o]) * 0.3);
        put(out, o, c);
      }
    },
    details(g, pal, rand, wrap) {
      // Chips and small cracks.
      g.lineCap = 'round';
      for (let i = 0; i < 12; i++) {
        const x = rand() * S, y = rand() * S;
        g.strokeStyle = css(pal.seam, 0.4); g.lineWidth = 1.3;
        wrap(x, y, 40, () => {
          g.beginPath(); g.moveTo(0, 0);
          let px = 0, py = 0;
          for (let j = 0; j < 3; j++) { px += (rand() - 0.5) * 26; py += (rand() - 0.5) * 26; g.lineTo(px, py); }
          g.stroke();
        });
      }
      for (let i = 0; i < 46; i++) {
        const x = rand() * S, y = rand() * S, r = 0.8 + rand() * 1.6;
        g.fillStyle = css(rand() < 0.5 ? pal.seam : tone(pal.rim, 0.2), 0.4);
        wrap(x, y, 3, () => { g.beginPath(); g.arc(0, 0, r, 0, 7); g.fill(); });
      }
    },
  },

  // Rounded mossy stepping stones set in bright grass.
  forest: (() => {
    let isGrass: Uint8Array = new Uint8Array(0);
    const painter: Painter = {
      pixels(out, pal, rand) {
        const f = voronoiField(4, 0.8, rand, 30);
        const sr = slabRand(f.count, rand);
        const low = fbm(rand, 4, 3), rough = fbm(rand, 14, 3), grain = tileNoise(128, rand), turf = fbm(rand, 10, 3);
        const stoneA = rgb(pal.floor), stoneB = rgb(pal.floorAlt), moss = rgb(mix(pal.seam, pal.floor, 0.3));
        const grassA = rgb(pal.seam), grassB = rgb(tone(pal.seam, -0.25));
        isGrass = new Uint8Array(S * S);
        for (let o = 0; o < S * S; o++) {
          const e = f.edge[o], id = f.id[o];
          // Grass: in the gaps, and one cell in five is a grass patch.
          const meadow = sr[id * 2] < 0.2;
          const gap = 6 + low[o] * 5;
          const grass = lerp3(grassB, grassA, sm(0.3, 0.7, turf[o]));
          const d = meadow ? -9 : e - gap;
          if (d < 0.5) isGrass[o] = 1;
          if (d <= -6) { put(out, o, grass, 0.97 + grain[o] * 0.06); continue; }
          let c = lerp3(stoneA, stoneB, sr[id * 2 + 1]);
          let mul = 0.92 + sr[id * 2] * 0.16;
          mul *= 0.9 + rough[o] * 0.2;
          mul *= 0.97 + grain[o] * 0.06;
          // Round the stone over: lit toward the key light, darker at the far shoulder.
          mul += (f.nx[o] * LX + f.ny[o] * LY) * 0.24 * (1 - sm(0, 22, d));
          c = [c[0] * mul, c[1] * mul, c[2] * mul];
          // Moss creeping over the top.
          c = lerp3(c, moss, sm(0.5, 0.68, low[o]) * 0.55 * sm(3, 14, d));
          // Contact shadow where the stone meets the grass.
          const shade = 1 - (1 - sm(-6, 0, d)) * 0.3;
          put(out, o, lerp3([grass[0] * shade, grass[1] * shade, grass[2] * shade], c, sm(-1.2, 1.2, d)));
        }
      },
      details(g, pal, rand, wrap) {
        // Grass blades (only where there is grass), clover, tiny flowers.
        g.lineCap = 'round';
        const shades = [tone(pal.seam, 0.25), tone(pal.seam, 0.4), tone(pal.seam, -0.3)];
        for (let k = 0; k < 3; k++) {
          g.strokeStyle = css(shades[k], 0.75);
          g.lineWidth = 1.2;
          g.beginPath();
          for (let i = 0; i < 800; i++) {
            const x = rand() * S, y = rand() * S;
            if (!isGrass[(y | 0) * S + (x | 0)]) continue;
            g.moveTo(x, y); g.lineTo(x + (rand() - 0.5) * 3, y - 3 - rand() * 4);
          }
          g.stroke();
        }
        for (let i = 0; i < 70; i++) {
          const x = rand() * S, y = rand() * S, r = 1.5 + rand() * 1.2;
          if (!isGrass[(y | 0) * S + (x | 0)]) continue;
          if (i % 3 === 0) {
            g.fillStyle = css(i % 2 ? 0xffffff : 0xffe07a, 0.9);
            wrap(x, y, 3, () => { g.beginPath(); g.arc(0, 0, 1.6, 0, 7); g.fill(); });
          } else {
            g.fillStyle = css(tone(pal.seam, 0.32), 0.7);
            wrap(x, y, 6, () => {
              for (let k = 0; k < 3; k++) { const a = k * 2.094 + i; g.beginPath(); g.arc(Math.cos(a) * r, Math.sin(a) * r, r, 0, 7); g.fill(); }
            });
          }
        }
      },
    };
    return painter;
  })(),

  // Polished blue marble tiles, white veins, thin gold inlay between them.
  sky: {
    pixels(out, pal, rand) {
      const n = 4, cs = S / n;
      const sr = slabRand(n * n, rand);
      const warp = fbm(rand, 3, 3), vein = fbm(rand, 5, 4), vein2 = fbm(rand, 9, 3), grain = tileNoise(128, rand);
      const a = rgb(pal.floor), b = rgb(pal.floorAlt), white: RGB = [244, 250, 255], gold = rgb(pal.seam), goldDark = rgb(tone(pal.seam, -0.45)), goldHi = rgb(tone(pal.seam, 0.45));
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const o = y * S + x;
        const gi = Math.floor(x / cs), gj = Math.floor(y / cs), id = gj * n + gi;
        const lx = x - gi * cs, ly = y - gj * cs;
        const e = Math.min(lx, ly, cs - lx, cs - ly);
        let c = (gi + gj) % 2 ? lerp3(a, b, 0.75) : lerp3(a, b, 0.1);
        let mul = 0.95 + sr[id * 2] * 0.1;
        // Polished sheen: each tile brightens toward the light.
        mul *= 1 + ((lx / cs - 0.5) * LX + (ly / cs - 0.5) * LY) * 0.1;
        mul *= 0.98 + grain[o] * 0.04;
        c = [c[0] * mul, c[1] * mul, c[2] * mul];
        // Veins: thin ridges of warped noise, broken up so they fade in and out.
        const v = Math.abs(vein[o] - 0.5 + (warp[o] - 0.5) * 0.35);
        const v2 = Math.abs(vein2[o] - 0.5 + (warp[o] - 0.5) * 0.2);
        c = lerp3(c, white, (1 - sm(0.004, 0.022, v)) * 0.6 * sm(0.3, 0.6, warp[o]));
        c = lerp3(c, white, (1 - sm(0.003, 0.014, v2)) * 0.3);
        c = lerp3(c, white, sm(0.55, 0.9, vein[o]) * 0.18);
        // Gold inlay line with a dark groove either side and a lit top edge.
        c = lerp3(c, goldDark, (1 - sm(3.5, 5.5, e)) * 0.55);
        const inl = 1 - sm(2.6, 3.6, e);
        const top = ly < cs / 2 && e === ly || lx < cs / 2 && e === lx;
        c = lerp3(c, e < 1.2 && top ? goldHi : gold, inl);
        put(out, o, c);
      }
    },
    details(g, pal) {
      // Gold studs where four tiles meet.
      const cs = S / 4;
      for (let j = 0; j <= 4; j++) for (let i = 0; i <= 4; i++) {
        g.save(); g.translate(i * cs, j * cs); g.rotate(Math.PI / 4);
        g.fillStyle = css(tone(pal.seam, -0.45)); g.fillRect(-9, -9, 18, 18);
        g.fillStyle = css(pal.seam); g.fillRect(-7, -7, 14, 14);
        g.fillStyle = css(tone(pal.seam, 0.5), 0.9); g.fillRect(-7, -7, 14, 4);
        g.restore();
      }
    },
  },

  // Steel deck plates: brushed and diamond-tread panels, rivets, cyan light strips.
  mech: {
    pixels(out, pal, rand) {
      const n = 4, cs = S / n;
      const sr = slabRand(n * n, rand);
      const low = fbm(rand, 4, 3), grain = tileNoise(128, rand);
      // Brushed steel: noise stretched along x.
      const brush = tileNoise(8, rand, 256);
      const a = rgb(pal.floor), b = rgb(pal.floorAlt), seam = rgb(pal.seam), glow = rgb(pal.glow), white: RGB = [235, 255, 255];
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const o = y * S + x;
        const gi = Math.floor(x / cs), gj = Math.floor(y / cs), id = gj * n + gi;
        const lx = x - gi * cs, ly = y - gj * cs;
        const e = Math.min(lx, ly, cs - lx, cs - ly);
        const tread = sr[id * 2] < 0.38;
        let c = lerp3(a, b, sr[id * 2 + 1]);
        let mul = 0.84 + sr[id * 2] * 0.3;
        mul *= 0.88 + low[o] * 0.24;
        if (tread) {
          // Diamond tread: raised lozenges in two directions, lit from the key light.
          const u = (lx + ly) / 16, v = (lx - ly) / 16;
          const fu = u - Math.floor(u) - 0.5, fv = v - Math.floor(v) - 0.5;
          const dir = (Math.floor(u) + Math.floor(v)) & 1;
          const dd = dir ? Math.abs(fu) * 3.2 + Math.abs(fv) * 0.9 : Math.abs(fu) * 0.9 + Math.abs(fv) * 3.2;
          const bump = 1 - sm(0.3, 0.5, dd);
          const inset = sm(8, 12, e);
          mul *= 1 + bump * inset * (0.2 + (dir ? fu : fv) * -0.5);
        } else {
          mul *= 0.94 + brush[o] * 0.12;
        }
        mul *= 0.98 + grain[o] * 0.04;
        // Plate bevel.
        const nx = e === lx ? -1 : e === cs - lx ? 1 : 0, ny = e === ly ? -1 : e === cs - ly ? 1 : 0;
        mul += (nx * LX + ny * LY) * 0.22 * (1 - sm(2.5, 6, e));
        c = [c[0] * mul, c[1] * mul, c[2] * mul];
        c = lerp3(c, seam, 1 - sm(1.2, 2.6, e));
        // Light strips: one line each way per tile repeat, so they form a 16-unit grid.
        const sx = Math.min(x, S - x), sy = Math.min(y, S - y), sd = Math.min(sx, sy);
        c = lerp3(c, seam, (1 - sm(5.5, 7.5, sd)) * 0.9);
        c = lerp3(c, glow, (1 - sm(7, 16, sd)) * 0.1);
        c = lerp3(c, glow, (1 - sm(2.2, 3.4, sd)) * 0.62);
        c = lerp3(c, white, (1 - sm(0.5, 1.6, sd)) * 0.3);
        put(out, o, c);
      }
    },
    details(g, pal, rand) {
      // Rivets in every plate corner, a few scuffs and oil stains.
      const cs = S / 4;
      for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
        for (const [dx, dy] of [[13, 13], [cs - 13, 13], [13, cs - 13], [cs - 13, cs - 13]]) {
          const x = i * cs + dx, y = j * cs + dy;
          // Skip the rivets that would sit on a light strip.
          if (Math.min(x, S - x) < 10 || Math.min(y, S - y) < 10) continue;
          g.fillStyle = css(pal.seam, 0.8); g.beginPath(); g.arc(x + 0.8, y - 0.8, 3.6, 0, 7); g.fill();
          g.fillStyle = css(tone(pal.rim, 0.1)); g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill();
          g.fillStyle = css(0xffffff, 0.6); g.beginPath(); g.arc(x - 0.9, y + 0.9, 1.1, 0, 7); g.fill();
        }
      }
      g.lineCap = 'round';
      for (let i = 0; i < 14; i++) {
        const x = 30 + rand() * (S - 60), y = 30 + rand() * (S - 60), a = rand() * Math.PI, len = 14 + rand() * 30;
        g.strokeStyle = css(rand() < 0.5 ? pal.rim : pal.seam, 0.22); g.lineWidth = 1;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); g.stroke();
      }
    },
  },

  // Ship deck: long planks running across, tar seams, grain, iron nails.
  pirate: (() => {
    let rows: { h: number; cuts: number[] }[] = [];
    const painter: Painter = {
    pixels(out, pal, rand) {
      rows = [];
      for (let r = 0; r < 8; r++) {
        const off = rand() * S;
        rows.push({ h: S / 8, cuts: [off, off + S * (0.42 + rand() * 0.16)] });
      }
      const f = rectField(rows, 3);
      const sr = slabRand(f.count, rand);
      const low = fbm(rand, 4, 3), grain = tileNoise(128, rand);
      // Wood grain: fine noise stretched along the plank.
      const g1 = tileNoise(6, rand, 128), g2 = tileNoise(14, rand, 256);
      const a = rgb(pal.floor), b = rgb(pal.floorAlt), pale = rgb(tone(pal.rim, 0.1)), tar = rgb(pal.seam);
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const o = y * S + x;
        const e = f.edge[o], id = f.id[o];
        let c = lerp3(a, b, sr[id * 2]);
        c = lerp3(c, pale, sr[id * 2 + 1] < 0.25 ? 0.3 : 0);
        // Shift the grain per plank so neighbours do not share streaks.
        const gs = (x + ((id * 97) % S)) % S;
        const gr = g1[y * S + gs] * 0.6 + g2[y * S + gs] * 0.4;
        let mul = 0.9 + sr[id * 2 + 1] * 0.18;
        mul *= 0.86 + gr * 0.28;
        mul *= 0.92 + low[o] * 0.16;
        mul *= 0.98 + grain[o] * 0.04;
        mul += (f.nx[o] * LX + f.ny[o] * LY) * 0.2 * (1 - sm(1.5, 5, e));
        c = [c[0] * mul, c[1] * mul, c[2] * mul];
        c = lerp3(c, tar, 1 - sm(0.8, 2.4, e));
        put(out, o, c);
      }
    },
    details(g, pal, rand, wrap) {
      // Two iron nails at each plank end, a few knots.
      let y0 = 0;
      for (const row of rows) {
        for (const cx of row.cuts) {
          for (const side of [-9, 9]) for (const dy of [0.28, 0.72]) {
            const x = cx + side, y = y0 + row.h * dy;
            wrap(((x % S) + S) % S, y, 4, () => {
              g.fillStyle = css(pal.seam, 0.85); g.beginPath(); g.arc(0, 0, 2.6, 0, 7); g.fill();
              g.fillStyle = css(0x9aa2ae, 0.9); g.beginPath(); g.arc(-0.5, 0.5, 1.5, 0, 7); g.fill();
            });
          }
        }
        y0 += row.h;
      }
      for (let i = 0; i < 9; i++) {
        const x = rand() * S, y = (Math.floor(rand() * 8) + 0.5) * (S / 8), r = 4 + rand() * 4;
        wrap(x, y, 16, () => {
          g.strokeStyle = css(pal.seam, 0.35); g.lineWidth = 1.2;
          g.beginPath(); g.ellipse(0, 0, r * 2.2, r, 0, 0, 7); g.stroke();
          g.fillStyle = css(pal.seam, 0.5); g.beginPath(); g.ellipse(0, 0, r * 1.1, r * 0.55, 0, 0, 7); g.fill();
        });
      }
    },
    };
    return painter;
  })(),

  // Arcade dance floor: big dark glass tiles, thin glowing cyan and magenta
  // lines between them, a faint sub-grid inside each tile.
  neon: {
    pixels(out, pal, rand) {
      const n = 2, cs = S / n, sub = cs / 2;
      const sr = slabRand(16, rand);
      const low = fbm(rand, 4, 3), grain = tileNoise(128, rand);
      const a = rgb(pal.floor), b = rgb(pal.floorAlt), cyan = rgb(pal.glow), mag = rgb(pal.glow2), white: RGB = [240, 252, 255];
      const lit: RGB[] = [cyan, mag, [255, 214, 80]];
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const o = y * S + x;
        const gi = Math.floor(x / cs), gj = Math.floor(y / cs);
        const lx = x - gi * cs, ly = y - gj * cs;
        const e = Math.min(lx, ly, cs - lx, cs - ly);
        // Sub-tiles (4 per glass tile) alternate tone; a few are switched on, dance-floor style.
        const si = Math.floor(x / sub), sj = Math.floor(y / sub), sid = (sj % 4) * 4 + (si % 4);
        const slx = x - si * sub, sly = y - sj * sub;
        const se = Math.min(slx, sly, sub - slx, sub - sly);
        let c = (si + sj) % 2 ? a : b;
        if (sr[sid] < 0.2) c = lerp3(c, lit[sid % 3], 0.2);
        // Glass: a soft diagonal sheen and a lighter bevel just inside the frame.
        let mul = 0.9 + low[o] * 0.2;
        mul *= 1 + ((slx / sub - 0.5) * LX + (sly / sub - 0.5) * LY) * 0.2;
        mul *= 0.98 + grain[o] * 0.04;
        mul *= 1 + (1 - sm(1.5, 4, se)) * 0.3;
        c = [c[0] * mul, c[1] * mul, c[2] * mul];
        // Lines: magenta one way, cyan the other, with a tight halo.
        const dx = Math.min(lx, cs - lx), dy = Math.min(ly, cs - ly);
        const lineCol = dx < dy ? mag : cyan;
        c = lerp3(c, lineCol, (1 - sm(2, 9, e)) * 0.25);
        c = lerp3(c, lineCol, 1 - sm(1.0, 2.4, e));
        c = lerp3(c, white, (1 - sm(0.1, 1.0, e)) * 0.6);
        put(out, o, c);
      }
    },
  },
};

// Painted canvases are kept for the next match in the same world (a rematch or
// the next cup round costs no paint time). Only the last few: each tile is
// 1 MB of canvas memory.
const TILE_CACHE_MAX = 3;
const tileCache = new Map<FloorStyle, HTMLCanvasElement>();
const emblemCache = new Map<FloorStyle, HTMLCanvasElement>();

/** Paint the seamless floor tile for a world. Returns null for styles without a painter. */
export function paintFloorTile(style: FloorStyle): HTMLCanvasElement | null {
  const painter = PAINTERS[style];
  if (!painter) return null;
  const hit = tileCache.get(style);
  if (hit) {
    // Most recently used goes to the back of the queue.
    tileCache.delete(style); tileCache.set(style, hit);
    return hit;
  }
  const pal = paletteFor(style);
  // Fixed seed per style: the floor looks the same every match and on every client.
  const rand = rng(0x9e3779b1 ^ (style.length * 7919 + style.charCodeAt(0) * 104729 + style.charCodeAt(1) * 31));
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const img = g.createImageData(S, S);
  painter.pixels(img.data, pal, rand);
  g.putImageData(img, 0, 0);
  if (painter.details) {
    const wrap = (x: number, y: number, r: number, draw: () => void) => {
      for (const ox of [0, -S, S]) for (const oy of [0, -S, S]) {
        if (x + ox + r < 0 || x + ox - r > S || y + oy + r < 0 || y + oy - r > S) continue;
        g.save(); g.translate(x + ox, y + oy); draw(); g.restore();
      }
    };
    painter.details(g, pal, rand, wrap);
  }
  tileCache.set(style, c);
  if (tileCache.size > TILE_CACHE_MAX) tileCache.delete(tileCache.keys().next().value as FloorStyle);
  return c;
}

// --- centre emblems -----------------------------------------------------------
function starPath(g: CanvasRenderingContext2D, pts: number, r1: number, r2: number, rot = 0) {
  g.beginPath();
  for (let i = 0; i < pts * 2; i++) {
    const a = rot + (i / (pts * 2)) * Math.PI * 2 - Math.PI / 2, r = i % 2 ? r2 : r1;
    i ? g.lineTo(Math.cos(a) * r, Math.sin(a) * r) : g.moveTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  g.closePath();
}

/** The world's centre emblem on a transparent 256 px canvas (drawn as an inlay: dark groove, fill, lit edge). */
export function paintEmblem(style: FloorStyle): HTMLCanvasElement {
  const hit = emblemCache.get(style);
  if (hit) return hit;
  const pal = paletteFor(style);
  const c = document.createElement('canvas');
  emblemCache.set(style, c);
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.translate(128, 128);
  g.lineJoin = 'round'; g.lineCap = 'round';
  const groove = css(tone(pal.wallDark, -0.3), 0.55);
  const fill = css(pal.inlay, 0.92), fill2 = css(pal.glow, 0.9), dark = css(mix(pal.wallDark, pal.floor, 0.3), 0.85);
  // Every emblem sits in a double ring so it reads as a set piece, not a sticker.
  const ring = (r: number, w: number, col: string) => { g.strokeStyle = groove; g.lineWidth = w + 5; g.beginPath(); g.arc(0, 0, r, 0, 7); g.stroke(); g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.arc(0, 0, r, 0, 7); g.stroke(); };
  const inlay = (draw: () => void, col: string, w = 0) => {
    g.save(); g.translate(1.5, -2); g.fillStyle = groove; g.strokeStyle = groove; g.lineWidth = w + 6; draw(); w ? g.stroke() : (g.lineWidth = 6, g.stroke(), g.fill()); g.restore();
    g.fillStyle = col; g.strokeStyle = col; g.lineWidth = w; draw(); w ? g.stroke() : g.fill();
  };
  ring(116, 5, fill);
  if (style === 'ice') {
    ring(104, 2, css(pal.glow, 0.7));
    inlay(() => {
      g.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        g.moveTo(0, 0); g.lineTo(ca * 92, sa * 92);
        for (const [d, l] of [[44, 26], [70, 18]]) for (const s of [-1, 1]) {
          const b = a + s * 0.75;
          g.moveTo(ca * d, sa * d); g.lineTo(ca * d + Math.cos(b) * l, sa * d + Math.sin(b) * l);
        }
      }
    }, fill, 7);
    inlay(() => starPath(g, 6, 20, 10), fill2);
  } else if (style === 'lava') {
    inlay(() => starPath(g, 8, 100, 40), css(pal.glow, 0.95));
    inlay(() => starPath(g, 8, 62, 26, Math.PI / 8), css(pal.inlay, 0.98));
    inlay(() => { g.beginPath(); g.arc(0, 0, 15, 0, 7); }, css(0xfff0b0));
  } else if (style === 'desert') {
    ring(100, 3, dark);
    inlay(() => starPath(g, 8, 92, 34), dark);
    inlay(() => starPath(g, 4, 92, 22), css(pal.glow, 0.95));
    inlay(() => { g.beginPath(); g.arc(0, 0, 20, 0, 7); }, css(pal.glow2));
    inlay(() => { g.beginPath(); g.arc(0, 0, 9, 0, 7); }, css(tone(pal.rim, 0.3)));
  } else if (style === 'forest') {
    ring(98, 4, css(pal.glow, 0.85));
    inlay(() => {
      g.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
        // Leaf pointing outward.
        const tx = Math.cos(a), ty = Math.sin(a), nx = -ty, ny = tx;
        g.moveTo(tx * 30, ty * 30);
        g.quadraticCurveTo(tx * 58 + nx * 22, ty * 58 + ny * 22, tx * 88, ty * 88);
        g.quadraticCurveTo(tx * 58 - nx * 22, ty * 58 - ny * 22, tx * 30, ty * 30);
      }
    }, fill);
    inlay(() => { g.beginPath(); g.arc(0, 0, 18, 0, 7); }, css(pal.glow));
  } else if (style === 'sky') {
    ring(102, 3, css(0xffffff, 0.85));
    inlay(() => starPath(g, 8, 96, 30), css(0xffffff, 0.9));
    inlay(() => starPath(g, 4, 96, 20), css(pal.seam, 0.98));
    inlay(() => { g.beginPath(); g.arc(0, 0, 16, 0, 7); }, css(tone(pal.seam, 0.4)));
  } else if (style === 'mech') {
    // Gear.
    inlay(() => {
      g.beginPath();
      const teeth = 10;
      for (let i = 0; i < teeth * 4; i++) {
        const a = (i / (teeth * 4)) * Math.PI * 2, r = (i % 4) < 2 ? 98 : 76;
        i ? g.lineTo(Math.cos(a) * r, Math.sin(a) * r) : g.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      g.closePath();
    }, css(pal.inlay, 0.95));
    inlay(() => { g.beginPath(); g.arc(0, 0, 56, 0, 7); }, css(pal.seam, 0.95));
    inlay(() => { g.beginPath(); g.arc(0, 0, 40, 0, 7); }, css(pal.glow, 0.95), 7);
    inlay(() => { g.beginPath(); g.arc(0, 0, 14, 0, 7); }, css(pal.glow));
  } else if (style === 'pirate') {
    ring(100, 3, dark);
    inlay(() => starPath(g, 4, 84, 24, Math.PI / 4), dark);
    inlay(() => starPath(g, 4, 104, 26), fill);
    // Half of each point shaded, like an engraved compass rose.
    g.fillStyle = css(tone(pal.inlay, -0.4), 0.55);
    for (let i = 0; i < 4; i++) { g.save(); g.rotate((i * Math.PI) / 2); g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -104); g.lineTo(18.4, -18.4); g.closePath(); g.fill(); g.restore(); }
    inlay(() => { g.beginPath(); g.arc(0, 0, 12, 0, 7); }, css(pal.glow2));
  } else {
    ring(100, 4, css(pal.glow2, 0.9));
    inlay(() => starPath(g, 5, 92, 38), fill, 8);
    inlay(() => starPath(g, 5, 52, 22), css(pal.glow2, 0.95));
  }
  return c;
}

// --- the floor material ---------------------------------------------------------
export interface FloorOpts {
  style: FloorStyle;
  familyId: string;
  /** Board size in world units. */
  width: number;
  length: number;
  circle: boolean;
  /** Albedo tint (the per-family exposure trim from world.ts). */
  tint: number;
  /** Draw the centre emblem (off where a game paints its own centre markings). */
  emblem: boolean;
  /** Still the current world? Checked before a late image load is applied. */
  alive: () => boolean;
}

// Roughness / glow per style: polished ice and marble catch the key light,
// lava seams, deck light strips and neon grid lines feed the bloom pass.
const SURFACE: Partial<Record<FloorStyle, { rough: number; metal: number; glow: number; glowCol?: number; edge: number }>> = {
  ice: { rough: 0.55, metal: 0.1, glow: 0, edge: 0.82 },
  lava: { rough: 0.9, metal: 0.05, glow: 0.45, glowCol: 0xff8a40, edge: 0.7 },
  desert: { rough: 0.95, metal: 0, glow: 0, edge: 0.8 },
  forest: { rough: 0.95, metal: 0, glow: 0, edge: 0.78 },
  sky: { rough: 0.55, metal: 0.1, glow: 0, edge: 0.84 },
  // The factory and arcade floors stay matte: glossy, they mirror the cyan back
  // light straight into the camera and the whole board washes out.
  mech: { rough: 0.85, metal: 0.05, glow: 0.12, glowCol: 0x60f0ff, edge: 0.7 },
  pirate: { rough: 0.9, metal: 0, glow: 0, edge: 0.72 },
  neon: { rough: 0.85, metal: 0.05, glow: 0.15, glowCol: 0xc8e8ff, edge: 0.75 },
};

function tileTexture(src: HTMLCanvasElement | HTMLImageElement, o: FloorOpts, isCanvas: boolean): THREE.Texture {
  const tex = isCanvas ? new THREE.CanvasTexture(src as HTMLCanvasElement) : new THREE.Texture(src as HTMLImageElement);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  // Sharp at the camera's 35 degree tilt; three clamps this to what the GPU supports.
  tex.anisotropy = 4;
  const rx = o.width / FLOOR_TILE_UNITS, ry = o.length / FLOOR_TILE_UNITS;
  tex.repeat.set(rx, ry);
  // Centre the pattern on the board so the cut at the edges is symmetric.
  tex.offset.set(0.5 - rx / 2, 0.5 - ry / 2);
  tex.needsUpdate = true;
  return tex;
}

/**
 * The arena floor material: tiling world texture + centre emblem + edge wear
 * and border line. Falls back to a plain tinted material for styles without a
 * painter (the caller keeps its own texture then).
 */
export function makeFloorMaterial(o: FloorOpts): THREE.MeshStandardMaterial | null {
  const tile = paintFloorTile(o.style);
  if (!tile) return null;
  const pal = paletteFor(o.style);
  const surf = SURFACE[o.style] ?? { rough: 0.85, metal: 0.05, glow: 0, edge: 0.8 };
  const map = tileTexture(tile, o, true);
  const mat = new THREE.MeshStandardMaterial({ map, color: o.tint, roughness: surf.rough, metalness: surf.metal });
  if (surf.glow > 0) {
    // The bright seams / strips of the albedo light themselves; the dark slabs
    // are near zero in linear space, so they stay matte.
    mat.emissiveMap = map;
    mat.emissive = new THREE.Color(surf.glowCol ?? pal.glow);
    mat.emissiveIntensity = surf.glow;
  }

  let emblem: THREE.CanvasTexture | null = null;
  if (o.emblem) {
    emblem = new THREE.CanvasTexture(paintEmblem(o.style));
    emblem.colorSpace = THREE.SRGBColorSpace;
    emblem.anisotropy = 4;
    // Kept on the material so the GPU sweep finds and frees it.
    (mat as unknown as { emblemMap: THREE.Texture }).emblemMap = emblem;
  }
  const size = Math.min(o.width, o.length);
  const emblemSize = Math.max(9, Math.min(20, size * 0.34));
  const uniforms = {
    uEmblem: { value: emblem },
    uFloorSize: { value: new THREE.Vector2(o.width, o.length) },
    uEmblemSize: { value: emblemSize },
    uEdgeDark: { value: surf.edge },
    uLine: { value: new THREE.Color(pal.inlay) },
  };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFloorUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFloorUv = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec2 vFloorUv;
uniform sampler2D uEmblem;
uniform vec2 uFloorSize;
uniform float uEmblemSize;
uniform float uEdgeDark;
uniform vec3 uLine;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
{
  vec2 fp = (vFloorUv - 0.5) * uFloorSize; // position on the board, world units
  ${o.emblem ? `vec2 euv = clamp(fp / uEmblemSize + 0.5, 0.0, 1.0);
  vec4 em = texture2D(uEmblem, euv);
  diffuseColor.rgb = mix(diffuseColor.rgb, em.rgb, em.a);` : ''}
  ${o.circle
    ? 'float edgeDist = uFloorSize.x * 0.5 - length(fp);'
    : 'float edgeDist = min(uFloorSize.x * 0.5 - abs(fp.x), uFloorSize.y * 0.5 - abs(fp.y));'}
  // Worn, darker band toward the kerb and a painted border line just inside it.
  diffuseColor.rgb *= mix(uEdgeDark, 1.0, smoothstep(0.0, 3.2, edgeDist));
  float line = smoothstep(1.55, 1.7, edgeDist) * (1.0 - smoothstep(2.05, 2.2, edgeDist));
  diffuseColor.rgb = mix(diffuseColor.rgb, uLine, line * 0.55);
}`);
  };
  mat.customProgramCacheKey = () => `floor-${o.circle ? 'c' : 's'}-${o.emblem ? 'e' : 'n'}`;

  // A painted image for this world replaces the procedural tile once it has loaded.
  if (FLOOR_IMAGES.has(o.familyId)) {
    new THREE.ImageLoader().load(`textures/floor-${o.familyId}.webp`, (img) => {
      if (!o.alive()) return;
      const tex = tileTexture(img, o, false);
      const old = mat.map;
      mat.map = tex;
      if (mat.emissiveMap) mat.emissiveMap = tex;
      old?.dispose();
    }, undefined, () => { /* keep the procedural tile */ });
  }
  return mat;
}
