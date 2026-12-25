import * as THREE from 'three';
import { artMaterial, bevelBox, box, cyl, lathe, merge, place, seeded, type Geo } from './geo';

// The Foot Brawl stadium: a floodlit little ground at dusk. Everything that
// never moves is painted into four canvas textures and merged into a handful
// of meshes, so the whole surround costs about ten draw calls:
//   pitch      one plane; stripes, lines, rail tracks and goal boxes are paint
//   ground     one plane; concrete apron with lane lines, fading into the dark
//   atlas      one texture for every flat "card": the crowd (rows of fans that
//              jump in the vertex shader), the pitch-side boards, the banners
//   static     boards, corner posts, stands, the roof and its floodlights: one matte mesh that
//              casts shadows and one that does not; the polished rails: one more
// The parts that move (goals that slide open, the boards beside them, the ball,
// the team bases) are separate meshes that share geometry and materials.

export const BLUE = 0x2f6bd8, RED = 0xd8452f;
const CREAM = 0xefe7d3, NAVY = 0x242c4a, STEEL = 0xcfd6e4, CONCRETE = 0x8a93a8;
const css = (hex: number, a = 1) => `rgba(${(hex >> 16) & 255},${(hex >> 8) & 255},${hex & 255},${a})`;

export interface FootDims {
  X: number; Z: number; goalHalf: number; railX: number[];
  widenMul: number; heroR: number; ballR: number; reach: number;
}

export interface FootArena {
  ball: THREE.Mesh;
  /** Team-colour base under each hero (seat order). */
  bases: THREE.Mesh[];
  /** The player's SMASH ring on the grass: faint = ready, bright = ball in reach. */
  cue: THREE.Mesh;
  /** 0 = the goal at its normal width, 1 = thrown wide open (per side: 0 left, 1 right). */
  setOpen(side: number, k: number): void;
  /** The ball hit the back of this net at height z. */
  netHit(side: number, z: number): void;
  /** The crowd jumps (0..1), then settles by itself. */
  cheer(amount: number): void;
  tick(dt: number, time: number): void;
}

// --- canvas helpers ---------------------------------------------------------------
function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')!];
}
function texture(c: HTMLCanvasElement, aniso = 4): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  return t;
}

/** Mown stripes, painted lines, the four rail tracks and the tinted goal boxes. */
function pitchTexture(d: FootDims): THREE.CanvasTexture {
  const W = 1024, H = 832;
  const [c, g] = canvas(W, H);
  const sx = W / (d.X * 2), sz = H / (d.Z * 2);
  const px = (x: number) => (x + d.X) * sx, pz = (z: number) => (z + d.Z) * sz;
  const rnd = seeded(11);
  // Stripes across the pitch, with a fainter cross-cut (the mower went both ways).
  const bands = 8;
  for (let i = 0; i < bands; i++) { g.fillStyle = i % 2 ? '#35883b' : '#2c7634'; g.fillRect((i * W) / bands, 0, W / bands + 1, H); }
  for (let j = 0; j < 8; j += 2) { g.fillStyle = 'rgba(255,255,255,0.045)'; g.fillRect(0, (j * H) / 8, W, H / 8); }
  // Grass grain: short blades, lighter and darker.
  for (let i = 0; i < 9000; i++) {
    const x = rnd() * W, y = rnd() * H, l = 2 + rnd() * 4;
    g.strokeStyle = rnd() < 0.5 ? 'rgba(255,255,220,0.07)' : 'rgba(0,30,10,0.09)';
    g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rnd() - 0.5) * 2, y - l); g.stroke();
  }
  // Team-tinted boxes in front of each goal (as wide as the goal when it is thrown open).
  const boxD = 5.2, boxHalf = d.goalHalf * d.widenMul + 0.6, sixD = 2.2, sixHalf = d.goalHalf + 0.5;
  for (const [s, col] of [[-1, BLUE], [1, RED]] as const) {
    const x0 = s < 0 ? px(-d.X) : px(d.X - boxD);
    const grd = g.createLinearGradient(s < 0 ? px(-d.X) : px(d.X), 0, s < 0 ? px(-d.X + boxD) : px(d.X - boxD), 0);
    grd.addColorStop(0, css(col, 0.5)); grd.addColorStop(1, css(col, 0.12));
    g.fillStyle = grd; g.fillRect(x0, pz(-boxHalf), boxD * sx, boxHalf * 2 * sz);
  }
  // Rail tracks: a worn strip in the turf with a team-colour line and up/down chevrons.
  d.railX.forEach((x, i) => {
    const col = i < 2 ? BLUE : RED;
    g.fillStyle = 'rgba(8,40,20,0.30)'; g.fillRect(px(x) - 0.55 * sx, pz(-d.Z + 0.5), 1.1 * sx, (d.Z * 2 - 1) * sz);
    g.fillStyle = css(col, 0.85); g.fillRect(px(x) - 0.09 * sx, pz(-d.Z + 2.6), 0.18 * sx, (d.Z * 2 - 5.2) * sz);
    for (const s of [-1, 1]) {
      const y = pz(s * (d.Z - 1.5)), w = 0.75 * sx, h = 0.95 * sz * s;
      g.beginPath(); g.moveTo(px(x), y + h * 0.55); g.lineTo(px(x) - w, y - h * 0.45); g.lineTo(px(x) + w, y - h * 0.45); g.closePath();
      g.fillStyle = css(col); g.fill(); g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.9)'; g.stroke();
    }
  });
  // Painted lines.
  g.strokeStyle = 'rgba(255,255,255,0.94)'; g.lineWidth = 6; g.lineJoin = 'round';
  const m = 0.42;
  g.strokeRect(px(-d.X + m), pz(-d.Z + m), (d.X - m) * 2 * sx, (d.Z - m) * 2 * sz);
  g.beginPath(); g.moveTo(px(0), pz(-d.Z + m)); g.lineTo(px(0), pz(d.Z - m)); g.stroke();
  g.beginPath(); g.arc(px(0), pz(0), d.Z * 0.3 * sx, 0, Math.PI * 2); g.stroke();
  g.fillStyle = '#fff'; g.beginPath(); g.arc(px(0), pz(0), 0.3 * sx, 0, Math.PI * 2); g.fill();
  for (const s of [-1, 1]) {
    const edge = s * (d.X - m);
    g.strokeRect(Math.min(px(edge), px(edge - s * boxD)), pz(-boxHalf), boxD * sx, boxHalf * 2 * sz);
    g.strokeRect(Math.min(px(edge), px(edge - s * sixD)), pz(-sixHalf), sixD * sx, sixHalf * 2 * sz);
    g.beginPath(); g.arc(px(edge - s * boxD), pz(0), 2.1 * sx, s < 0 ? -Math.PI / 2 : Math.PI / 2, s < 0 ? Math.PI / 2 : Math.PI * 1.5); g.stroke();
    g.beginPath(); g.arc(px(edge - s * 3.6), pz(0), 0.22 * sx, 0, Math.PI * 2); g.fill();
    for (const t of [-1, 1]) { // corner arcs
      g.beginPath(); g.arc(px(edge), pz(t * (d.Z - m)), 0.9 * sx, 0, Math.PI * 2); g.save(); g.beginPath();
      g.rect(px(-d.X + m), pz(-d.Z + m), (d.X - m) * 2 * sx, (d.Z - m) * 2 * sz); g.clip();
      g.beginPath(); g.arc(px(edge), pz(t * (d.Z - m)), 0.9 * sx, 0, Math.PI * 2); g.stroke(); g.restore();
    }
  }
  // Floodlight pool: the middle a touch brighter than the corners.
  const v = g.createRadialGradient(W / 2, H / 2, H * 0.2, W / 2, H / 2, W * 0.72);
  v.addColorStop(0, 'rgba(255,255,230,0.07)'); v.addColorStop(1, 'rgba(0,10,20,0.26)');
  g.fillStyle = v; g.fillRect(0, 0, W, H);
  return texture(c, 8);
}

/** The ground around the pitch: a concrete apron with lane lines that fades into the dark field. */
function groundTexture(d: FootDims, size: number, edge: string): THREE.CanvasTexture {
  const N = 1024;
  const [c, g] = canvas(N, N);
  const s = N / size, mid = N / 2;
  const rnd = seeded(23);
  g.fillStyle = edge; g.fillRect(0, 0, N, N);
  // (not ctx.roundRect: older phone browsers do not have it)
  const rr = (hw: number, hl: number, r: number) => {
    const x0 = mid - hw * s, y0 = mid - hl * s, x1 = mid + hw * s, y1 = mid + hl * s, q = r * s;
    g.beginPath(); g.moveTo(x0 + q, y0);
    g.arcTo(x1, y0, x1, y1, q); g.arcTo(x1, y1, x0, y1, q); g.arcTo(x0, y1, x0, y0, q); g.arcTo(x0, y0, x1, y0, q);
    g.closePath();
  };
  // Apron slab under the stands, then the darker walkway next to the boards.
  const aw = d.X + 30, al = d.Z + 36;
  const slab = g.createRadialGradient(mid, mid, 10 * s, mid, mid, (aw + 4) * s);
  slab.addColorStop(0, '#59627f'); slab.addColorStop(0.55, '#3d4560'); slab.addColorStop(1, '#232941');
  rr(aw, al, 9); g.fillStyle = slab; g.fill();
  // Paving joints.
  g.save(); rr(aw, al, 9); g.clip();
  g.strokeStyle = 'rgba(20,24,40,0.22)'; g.lineWidth = 1.5;
  for (let x = -aw; x <= aw; x += 3.2) { g.beginPath(); g.moveTo(mid + x * s, mid - al * s); g.lineTo(mid + x * s, mid + al * s); g.stroke(); }
  for (let z = -al; z <= al; z += 3.2) { g.beginPath(); g.moveTo(mid - aw * s, mid + z * s); g.lineTo(mid + aw * s, mid + z * s); g.stroke(); }
  for (let i = 0; i < 2600; i++) { g.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.05)'; g.fillRect(rnd() * N, rnd() * N, 2 + rnd() * 5, 2 + rnd() * 5); }
  g.restore();
  // A running-track ring between the boards and the stands: the classic ground.
  const t0w = d.X + 1.4, t0l = d.Z + 1.4;
  rr(t0w + 3.0, t0l + 3.0, 4.5); g.fillStyle = '#9a4a38'; g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 2.5;
  for (const k of [0.25, 1.1, 1.95, 2.8]) { rr(t0w + k, t0l + k, 1.6 + k); g.stroke(); }
  // Grass verge the boards stand on.
  rr(t0w - 0.1, t0l - 0.1, 1.2); g.fillStyle = '#2c6a35'; g.fill();
  // Fade the far corners into the night.
  const fade = g.createRadialGradient(mid, mid, N * 0.36, mid, mid, N * 0.5);
  fade.addColorStop(0, 'rgba(0,0,0,0)'); fade.addColorStop(1, edge);
  g.fillStyle = fade; g.fillRect(0, 0, N, N);
  return texture(c, 4);
}

// --- the atlas: crowd strips, pitch-side boards, banners, lamp glow -----------------
const ATLAS = 1024, TILE = 128;
const SKIN = ['#f3cfa6', '#e0aa78', '#b97c4c', '#8a5a36', '#ffdfbd', '#6e4528'];
const HAIR = ['#2a1c14', '#5a3a1e', '#111318', '#c9a24a', '#8a2f1c', '#d8d8de', '#3a2a5a'];
const SHIRTS = ['#ff5a5a', '#4dc3ff', '#ffd23f', '#7cf07c', '#b06bff', '#ff8a3a', '#ffffff', '#2f6bd8', '#ef5da8', '#3ed6c0'];

/** One 1024x128 strip of 24 fans (three per 128 px tile). `back` = seen from behind. */
function paintCrowd(g: CanvasRenderingContext2D, y0: number, seed: number, shirts: string[], back: boolean) {
  const rnd = seeded(seed);
  const pick = <T>(a: T[]) => a[(rnd() * a.length) | 0];
  const slot = ATLAS / 24;
  for (let i = 0; i < 24; i++) {
    const cx = (i + 0.5) * slot + (rnd() - 0.5) * 3;
    const up = rnd() < 0.42, shirt = pick(shirts), skin = pick(SKIN), hair = pick(HAIR);
    const hy = y0 + 58 + (rnd() - 0.5) * 9, r = 11.5 + rnd() * 1.8;
    const ink = 'rgba(16,18,36,0.6)';
    g.lineCap = 'round';
    if (up) for (const s of [-1, 1]) {
      const hx = cx + s * (15 + rnd() * 3), hyy = hy - 26 - rnd() * 10;
      g.strokeStyle = ink; g.lineWidth = 9.5; g.beginPath(); g.moveTo(cx + s * 12, hy + 24); g.lineTo(hx, hyy); g.stroke();
      g.strokeStyle = shirt; g.lineWidth = 6.5; g.beginPath(); g.moveTo(cx + s * 12, hy + 24); g.lineTo(hx, hyy); g.stroke();
      g.fillStyle = skin; g.beginPath(); g.arc(hx, hyy - 2, 4.6, 0, Math.PI * 2); g.fill(); g.strokeStyle = ink; g.lineWidth = 1.5; g.stroke();
    }
    // Body: shoulders down to the bottom of the strip, darker toward the feet.
    const bg = g.createLinearGradient(0, hy + 8, 0, y0 + TILE);
    bg.addColorStop(0, shirt); bg.addColorStop(1, 'rgba(20,22,44,1)');
    g.beginPath(); g.ellipse(cx, y0 + TILE + 14, 18.5, TILE - (hy - y0) + 4, 0, Math.PI, Math.PI * 2); g.closePath();
    g.fillStyle = shirt; g.fill(); g.globalAlpha = 0.55; g.fillStyle = bg; g.fill(); g.globalAlpha = 1;
    g.strokeStyle = ink; g.lineWidth = 2; g.stroke();
    if (rnd() < 0.35) { g.fillStyle = rnd() < 0.5 ? '#ffffff' : '#ffd23f'; g.fillRect(cx - 11, hy + 11, 22, 6); } // scarf
    // Head.
    g.beginPath(); g.arc(cx, hy, r, 0, Math.PI * 2); g.fillStyle = back ? hair : skin; g.fill(); g.strokeStyle = ink; g.lineWidth = 2; g.stroke();
    if (back) { g.fillStyle = skin; g.fillRect(cx - 5, hy + r - 3, 10, 6); } else {
      g.beginPath(); g.arc(cx, hy - 1.5, r, Math.PI * 1.05, Math.PI * 1.95); g.lineTo(cx, hy - r * 0.35); g.closePath(); g.fillStyle = hair; g.fill();
      g.fillStyle = '#1a1c2c';
      g.beginPath(); g.arc(cx - 4.4, hy + 1.5, 1.7, 0, Math.PI * 2); g.arc(cx + 4.4, hy + 1.5, 1.7, 0, Math.PI * 2); g.fill();
      g.beginPath();
      if (up) g.ellipse(cx, hy + 6.8, 2.8, 2.6, 0, 0, Math.PI * 2); else g.arc(cx, hy + 4.6, 3.6, 0.15 * Math.PI, 0.85 * Math.PI);
      if (up) g.fill(); else { g.strokeStyle = '#1a1c2c'; g.lineWidth = 1.5; g.stroke(); }
    }
  }
}

function paintBall(g: CanvasRenderingContext2D, x: number, y: number, r: number) {
  g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#1a1c2c';
  const pent = (cx: number, cy: number, pr: number, a0: number) => { g.beginPath(); for (let k = 0; k < 5; k++) { const a = a0 + (k / 5) * Math.PI * 2; g.lineTo(cx + Math.cos(a) * pr, cy + Math.sin(a) * pr); } g.closePath(); g.fill(); };
  pent(x, y, r * 0.36, -Math.PI / 2);
  g.save(); g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.clip();
  for (let k = 0; k < 5; k++) { const a = -Math.PI / 2 + (k / 5) * Math.PI * 2; pent(x + Math.cos(a) * r * 0.95, y + Math.sin(a) * r * 0.95, r * 0.34, a); }
  g.restore();
  g.strokeStyle = '#1a1c2c'; g.lineWidth = Math.max(1.5, r * 0.09); g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.stroke();
}
function paintBolt(g: CanvasRenderingContext2D, x: number, y: number, s: number, col: string) {
  g.fillStyle = col; g.beginPath();
  for (const [dx, dy] of [[0.25, -1], [-0.55, 0.12], [-0.08, 0.12], [-0.3, 1], [0.55, -0.2], [0.08, -0.2]]) g.lineTo(x + dx * s, y + dy * s);
  g.closePath(); g.fill();
}
function paintStar(g: CanvasRenderingContext2D, x: number, y: number, r: number, col: string) {
  g.fillStyle = col; g.beginPath();
  for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + (k / 10) * Math.PI * 2, rr = k % 2 ? r * 0.45 : r; g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
  g.closePath(); g.fill();
}

/** Wordless pitch-side boards (pictures only, so they read the same in every language). */
function paintBoards(g: CanvasRenderingContext2D, y0: number, row: number) {
  const P = 256, Hh = 64;
  const themes: [string, string, string][] = row === 0
    ? [['#1b2550', '#ffffff', '#ffd23f'], ['#ffd23f', '#1a1c2c', '#d8452f'], ['#f4f1e6', '#2f6bd8', '#d8452f'], ['#16824a', '#ffffff', '#ffd23f']]
    : [['#d8452f', '#ffffff', '#ffd23f'], ['#f4f1e6', '#16824a', '#1b2550'], ['#2f6bd8', '#ffffff', '#ffd23f'], ['#1a1c2c', '#ffd23f', '#ffffff']];
  themes.forEach(([bg, a, b], i) => {
    const x0 = i * P;
    g.fillStyle = bg; g.fillRect(x0, y0, P, Hh);
    const kind = (i + row) % 4;
    if (kind === 0) { for (let k = 0; k < 3; k++) paintBall(g, x0 + 54 + k * 74, y0 + 32, 19); }
    else if (kind === 1) { for (let k = 0; k < 4; k++) paintBolt(g, x0 + 40 + k * 58, y0 + 32, 24, k % 2 ? b : a); }
    else if (kind === 2) {
      for (let k = 0; k < 6; k++) { g.fillStyle = k % 2 ? a : b; g.beginPath(); const x = x0 + 22 + k * 38; g.moveTo(x, y0 + 12); g.lineTo(x + 22, y0 + 32); g.lineTo(x, y0 + 52); g.lineTo(x + 12, y0 + 52); g.lineTo(x + 34, y0 + 32); g.lineTo(x + 12, y0 + 12); g.closePath(); g.fill(); }
    } else { for (let k = 0; k < 4; k++) paintStar(g, x0 + 44 + k * 56, y0 + 33, 19, k % 2 ? b : a); }
    // Frame + a soft top highlight so the board reads as a lit panel.
    g.strokeStyle = 'rgba(10,12,30,0.85)'; g.lineWidth = 5; g.strokeRect(x0 + 2.5, y0 + 2.5, P - 5, Hh - 5);
    const hl = g.createLinearGradient(0, y0, 0, y0 + Hh); hl.addColorStop(0, 'rgba(255,255,255,0.22)'); hl.addColorStop(0.5, 'rgba(255,255,255,0)');
    g.fillStyle = hl; g.fillRect(x0 + 5, y0 + 5, P - 10, Hh - 10);
  });
}

function paintBanner(g: CanvasRenderingContext2D, x0: number, y0: number, col: number, bolt: boolean) {
  const S = 256;
  g.save(); g.beginPath(); g.moveTo(x0 + 14, y0 + 8); g.lineTo(x0 + S - 14, y0 + 8); g.lineTo(x0 + S - 14, y0 + 190); g.lineTo(x0 + S / 2, y0 + 248); g.lineTo(x0 + 14, y0 + 190); g.closePath();
  const grd = g.createLinearGradient(0, y0, 0, y0 + S); grd.addColorStop(0, css(col)); grd.addColorStop(1, css(col, 1));
  g.fillStyle = grd; g.fill(); g.clip();
  g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(x0, y0 + 150, S, 110);
  g.fillStyle = 'rgba(255,255,255,0.16)'; for (let k = 0; k < 4; k++) g.fillRect(x0 + 30 + k * 58, y0, 22, S);
  g.restore();
  g.strokeStyle = '#fff'; g.lineWidth = 8; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(x0 + 14, y0 + 8); g.lineTo(x0 + S - 14, y0 + 8); g.lineTo(x0 + S - 14, y0 + 190); g.lineTo(x0 + S / 2, y0 + 248); g.lineTo(x0 + 14, y0 + 190); g.closePath(); g.stroke();
  if (bolt) paintBolt(g, x0 + S / 2, y0 + 108, 74, '#ffd23f'); else paintBall(g, x0 + S / 2, y0 + 104, 56);
}

function atlasTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(ATLAS, ATLAS);
  paintCrowd(g, 0, 101, SHIRTS, false);
  paintCrowd(g, TILE, 202, SHIRTS, false);
  paintCrowd(g, TILE * 2, 303, SHIRTS, true);
  paintCrowd(g, TILE * 3, 404, ['#2f6bd8', '#4dc3ff', '#2f6bd8', '#ffffff', '#1f4fb0', '#4d8dff'], false);
  paintCrowd(g, TILE * 4, 505, ['#d8452f', '#ff7a5a', '#d8452f', '#ffffff', '#b0301f', '#ff5a5a'], false);
  paintBoards(g, 640, 0);
  paintBoards(g, 704, 1);
  paintBanner(g, 0, 768, BLUE, false);
  paintBanner(g, 256, 768, RED, true);
  // Lamp glow: a soft warm disc.
  const gl = g.createRadialGradient(640, 896, 4, 640, 896, 124);
  gl.addColorStop(0, 'rgba(255,250,225,1)'); gl.addColorStop(0.25, 'rgba(255,240,190,0.55)'); gl.addColorStop(1, 'rgba(255,230,160,0)');
  g.fillStyle = gl; g.fillRect(512, 768, 256, 256);
  return texture(c, 4);
}

/** Goal netting: a white square mesh on a faint veil, tiled. */
function netTexture(): THREE.CanvasTexture {
  const N = 64;
  const [c, g] = canvas(N, N);
  g.fillStyle = 'rgba(255,255,255,0.10)'; g.fillRect(0, 0, N, N);
  g.strokeStyle = 'rgba(255,255,255,0.95)'; g.lineWidth = 5;
  g.beginPath(); g.moveTo(0, 2.5); g.lineTo(N, 2.5); g.moveTo(2.5, 0); g.lineTo(2.5, N); g.moveTo(0, N / 2); g.lineTo(N, N / 2); g.moveTo(N / 2, 0); g.lineTo(N / 2, N); g.stroke();
  const t = texture(c, 4);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// --- flat cards drawn from the atlas ---------------------------------------------
class Cards {
  pos: number[] = []; uv: number[] = []; col: number[] = []; bob: number[] = [];
  /** A quad: bottom-left, bottom-right, top-right, top-left; atlas pixels (x0, y0) .. (x1, y1), y down. */
  quad(bl: number[], br: number[], tr: number[], tl: number[], x0: number, y0: number, x1: number, y1: number, shade = 1, phase = 0, amp = 0) {
    const u0 = x0 / ATLAS, u1 = x1 / ATLAS, vt = 1 - y0 / ATLAS, vb = 1 - y1 / ATLAS;
    this.pos.push(...bl, ...br, ...tr, ...bl, ...tr, ...tl);
    this.uv.push(u0, vb, u1, vb, u1, vt, u0, vb, u1, vt, u0, vt);
    for (let k = 0; k < 6; k++) { this.col.push(shade, shade, shade); this.bob.push(phase, amp); }
  }
  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('bob', new THREE.Float32BufferAttribute(this.bob, 2));
    return g;
  }
}

/** A football: white with the twelve black pentagons, round enough for a close look. */
function ballGeometry(r: number): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(1, 0), bp = base.attributes.position;
  const corners: THREE.Vector3[] = [];
  for (let i = 0; i < bp.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(bp, i).normalize();
    if (!corners.some((c) => c.distanceTo(v) < 1e-3)) corners.push(v);
  }
  base.dispose();
  const src = new THREE.IcosahedronGeometry(1, 2), sp = src.attributes.position; // 180 faces: 5 round each corner = a pentagon
  const P: number[] = [], C: number[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), m = new THREE.Vector3();
  const ab = new THREE.Vector3(), bc = new THREE.Vector3(), ca = new THREE.Vector3();
  for (let i = 0; i < sp.count; i += 3) {
    a.fromBufferAttribute(sp, i).normalize(); b.fromBufferAttribute(sp, i + 1).normalize(); c.fromBufferAttribute(sp, i + 2).normalize();
    m.copy(a).add(b).add(c).normalize();
    const dark = corners.some((k) => k.dot(m) > 0.955);
    const v = dark ? 0.085 : 1;
    ab.copy(a).add(b).normalize(); bc.copy(b).add(c).normalize(); ca.copy(c).add(a).normalize();
    for (const t of [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]) for (const p of t) { P.push(p.x * r, p.y * r, p.z * r); C.push(v, v, v * (dark ? 1.3 : 1)); }
  }
  src.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(P.map((v) => v / r), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  return g;
}

/** A striped post lying along +y from 0 to h (team colour and white bands). */
function stripedPost(r: number, h: number, hex: number, bands: number): Geo[] {
  const out: Geo[] = [];
  for (let k = 0; k < bands; k++) out.push(place(cyl(r, r, h / bands, 10, k % 2 ? 0xffffff : hex, { flat: false }), 0, (k * h) / bands, 0));
  return out;
}

export function buildFootArena(scene: THREE.Scene, d: FootDims): FootArena {
  const { X, Z } = d;
  const matte = artMaterial();
  const gloss = artMaterial({ shiny: true, roughness: 0.3, metalness: 0.35 });

  // --- ground, pitch, backdrop -----------------------------------------------------
  const EDGE = '#14261f';
  const GROUND = 150;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(GROUND, GROUND), new THREE.MeshLambertMaterial({ map: groundTexture(d, GROUND, EDGE) }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = 0.01; ground.receiveShadow = true;
  const pitch = new THREE.Mesh(new THREE.PlaneGeometry(X * 2, Z * 2), new THREE.MeshLambertMaterial({ map: pitchTexture(d) }));
  pitch.rotation.x = -Math.PI / 2; pitch.position.y = 0.04; pitch.receiveShadow = true;
  scene.add(ground, pitch);
  // The camera looks down at the table and never sees a horizon: the night beyond the stands is one colour.
  scene.background = new THREE.Color(EDGE);

  // --- static scenery ----------------------------------------------------------------
  const cast: Geo[] = [], still: Geo[] = [], shine: Geo[] = [];
  // Touchline boards: tall behind the pitch, low in front so nothing hides the near edge.
  const bw = X * 2 + 1.0;
  for (const [s, h] of [[-1, 1.7], [1, 0.95]] as const) {
    cast.push(place(bevelBox(bw, h, 1.2, 0.3, CREAM, { bottom: 0xb3a78f }), 0, h / 2, s * (Z + 0.7)));
    cast.push(place(bevelBox(bw, 0.32, 1.5, 0.12, NAVY), 0, h + 0.1, s * (Z + 0.7)));
    // Team-colour dashes along the top rail (blue half, red half).
    for (let k = 0; k < 8; k++) {
      const x = -X + (k + 0.5) * (X / 4);
      still.push(place(box(X / 4 - 0.9, 0.08, 0.7, x < 0 ? BLUE : RED, { glow: 0.25 }), x, h + 0.29, s * (Z + 0.7)));
    }
  }
  // Chunky corner posts with a team-colour collar and a lamp on top.
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const h = sz < 0 ? 3.3 : 2.1, col = sx < 0 ? BLUE : RED;
    const post = lathe([[0, h + 0.75, 0xfff3c4, 0.9], [0.5, h + 0.55, 0xfff3c4, 0.9], [0.62, h + 0.12, 0xfff3c4, 0.9], [0.95, h, col], [1.02, h - 0.5, col],
      [0.8, h - 0.6, CREAM], [0.86, 0.5, CREAM], [1.12, 0.38, NAVY], [1.18, 0, NAVY]], 12);
    cast.push(place(post, sx * (X + 0.75), 0, sz * (Z + 0.75)));
  }
  // Stands. Far side: six rising tiers and a back wall; near side: three low
  // tiers; behind each goal: four tiers (seen in landscape).
  const SW = X * 2 + 20, T_D = 2.3, T_H = 1.15;
  const farZ = (k: number) => -(Z + 6.6 + T_D * k), farY = (k: number) => 1.0 + T_H * k;
  for (let k = 0; k < 6; k++) still.push(place(box(SW, farY(k), T_D, CONCRETE, { bottom: 0x4d566e }), 0, farY(k) / 2, farZ(k)));
  still.push(place(box(SW + 1.6, farY(5) + 7, 0.9, NAVY, { bottom: 0x141a30 }), 0, (farY(5) + 7) / 2, farZ(5) - 1.6));
  still.push(place(box(SW + 2.2, 0.5, 1.5, 0x3a4570), 0, farY(5) + 7.2, farZ(5) - 1.6));
  for (const s of [-1, 1]) still.push(place(box(0.8, farY(5) + 2, T_D * 6 + 0.9, NAVY, { bottom: 0x141a30 }), s * (SW / 2 + 0.4), (farY(5) + 2) / 2, (farZ(0) + farZ(5)) / 2 - 0.2));
  const nearZ = (k: number) => Z + 6.4 + T_D * k, nearY = (k: number) => 0.8 + 0.95 * k;
  for (let k = 0; k < 3; k++) still.push(place(box(SW, nearY(k), T_D, 0x7a849c, { bottom: 0x464e66 }), 0, nearY(k) / 2, nearZ(k)));
  still.push(place(box(SW + 1.2, nearY(2) + 1.3, 0.7, NAVY), 0, (nearY(2) + 1.3) / 2, nearZ(2) + 1.5));
  const endX = (k: number) => X + 9.6 + T_D * k;
  for (const s of [-1, 1]) for (let k = 0; k < 4; k++) still.push(place(box(T_D, farY(k), Z * 2 + 6, CONCRETE, { bottom: 0x4d566e }), s * endX(k), farY(k) / 2, 0));
  for (const s of [-1, 1]) still.push(place(box(0.8, farY(3) + 4.5, Z * 2 + 7, s < 0 ? 0x1f3f8a : 0x8a2a1f, { bottom: 0x141a30 }), s * (endX(3) + 1.5), (farY(3) + 4.5) / 2, 0));
  // The far stand's roof, seen from above and in front: ribbed panels rising
  // away behind the back wall, and four banks of floodlights on its front edge.
  const lampAt: [number, number, number][] = [];
  {
    const RW = SW + 2.4, RD = 15, ry = farY(5) + 7.5, rz = farZ(5) - 1.2, tilt = 0.42;
    const roof: Geo[] = [place(box(RW, 0.5, RD, 0x2b3560, { bottom: 0x141a30 }), 0, 0, -RD / 2)];
    for (let x = -RW / 2 + 0.3; x <= RW / 2; x += 3.55) roof.push(place(box(0.42, 0.34, RD, 0x55629a), x, 0.4, -RD / 2));
    for (const z of [-RD * 0.36, -RD * 0.72]) roof.push(place(box(RW, 0.26, 0.4, 0x3f4b80), 0, 0.36, z));
    still.push(place(merge(roof), 0, ry, rz, tilt, 0, 0));
    still.push(place(bevelBox(RW + 0.4, 1.3, 0.9, 0.2, 0xe9edf6, { bottom: 0x8d97b4 }), 0, ry - 0.2, rz + 0.3));
    for (const bx of [-19.5, -8.5, 8.5, 19.5]) {
      const head: Geo[] = [bevelBox(6.2, 2.5, 0.8, 0.2, 0x20274a)];
      for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) head.push(place(box(1.1, 0.85, 0.3, 0xfff6d8, { glow: 1 }), (i - 1.5) * 1.42, (j - 0.5) * 1.08, 0.42));
      still.push(place(merge(head), bx, ry + 1.75, rz + 0.5, 0.15, 0, 0));
      lampAt.push([bx, ry + 1.75, rz + 1.1]);
    }
  }
  // Rails: a polished rod per hero with rubber bumpers inside the boards and a grip outside.
  d.railX.forEach((x, i) => {
    const col = i < 2 ? BLUE : RED;
    shine.push(place(cyl(0.17, 0.17, Z * 2 + 6.4, 8, STEEL, { flat: false }), x, 0.3, -(Z + 2.2), Math.PI / 2, 0, 0));
    for (const s of [-1, 1]) shine.push(place(cyl(0.5, 0.5, 0.55, 10, 0x20242e, { flat: false }), x, 0.3, s * (Z - 0.05) - 0.275, Math.PI / 2, 0, 0));
    shine.push(place(cyl(0.5, 0.44, 1.9, 10, col, { flat: false }), x, 0.3, Z + 2.25, Math.PI / 2, 0, 0));
    for (const k of [0.3, 0.9, 1.5]) shine.push(place(cyl(0.54, 0.54, 0.16, 10, 0x1c1f2a, { flat: false }), x, 0.3, Z + 2.25 + k, Math.PI / 2, 0, 0));
    shine.push(place(cyl(0.6, 0.6, 0.3, 10, 0xffffff, { flat: false }), x, 0.3, Z + 4.1, Math.PI / 2, 0, 0));
    shine.push(place(cyl(0.3, 0.3, 0.4, 8, col, { flat: false }), x, 0.3, -(Z + 2.4), Math.PI / 2, 0, 0));
  });
  const castMesh = new THREE.Mesh(merge(cast), matte);
  castMesh.castShadow = true; castMesh.receiveShadow = true;
  const stillMesh = new THREE.Mesh(merge(still), matte);
  const shineMesh = new THREE.Mesh(merge(shine), gloss);
  shineMesh.castShadow = true;
  for (const m of [castMesh, stillMesh, shineMesh]) { m.matrixAutoUpdate = false; scene.add(m); }

  // --- crowd, boards and banners: one mesh ------------------------------------------
  const cards = new Cards();
  const rnd = seeded(77);
  const CW = 3.3, CH = 3.3; // one card = three fans
  const aisle = (x: number) => Math.abs(Math.abs(x) - SW * 0.25) < 1.0; // two stairways per long stand
  for (let k = 0; k < 6; k++) {
    const y = farY(k), z = farZ(k) + 0.35, n = Math.floor((SW - 1.5) / CW);
    for (let j = 0; j < n; j++) {
      const x = (j - (n - 1) / 2) * CW;
      if (aisle(x)) continue;
      const tile = (rnd() * 8) | 0, row = k % 2;
      cards.quad([x - CW / 2, y, z], [x + CW / 2, y, z], [x + CW / 2, y + CH, z - 0.55], [x - CW / 2, y + CH, z - 0.55],
        tile * TILE, row * TILE, (tile + 1) * TILE, (row + 1) * TILE, 0.86 - k * 0.035, rnd() * 6.28, 1);
    }
  }
  for (let k = 0; k < 3; k++) {
    const y = nearY(k), z = nearZ(k) - 0.3, n = Math.floor((SW - 1.5) / CW);
    for (let j = 0; j < n; j++) {
      const x = (j - (n - 1) / 2) * CW + (k % 2) * 0.5;
      if (aisle(x)) continue;
      const tile = (rnd() * 8) | 0;
      cards.quad([x - CW / 2, y, z], [x + CW / 2, y, z], [x + CW / 2, y + CH, z + 0.35], [x - CW / 2, y + CH, z + 0.35],
        tile * TILE, 2 * TILE, (tile + 1) * TILE, 3 * TILE, 0.62 + k * 0.05, rnd() * 6.28, 1);
    }
  }
  // Behind the goals the rows run away from the camera, so the fans there stand
  // in pairs across each step and face it (a card seen edge-on is no crowd).
  for (const s of [-1, 1]) for (let k = 0; k < 4; k++) {
    const y = farY(k), x = s * endX(k), w = 1.1, slot = TILE / 3;
    for (let z = -Z - 2.2; z <= Z + 2.4; z += 1.25) {
      const col = (rnd() * 22) | 0, row = s < 0 ? 3 : 4;
      cards.quad([x - w, y, z], [x + w, y, z], [x + w, y + CH, z - 0.5], [x - w, y + CH, z - 0.5],
        col * slot, row * TILE, (col + 2) * slot, (row + 1) * TILE, 0.84 - k * 0.04, rnd() * 6.28, 1);
    }
  }
  // Pitch-side boards in front of the far stand, banners on its back wall.
  {
    const z = farZ(0) + T_D / 2 + 0.06, bwid = 6.4, n = Math.floor(SW / bwid);
    for (let j = 0; j < n; j++) {
      const x = (j - (n - 1) / 2) * bwid, panel = j % 4, row = (j >> 2) % 2;
      cards.quad([x - bwid / 2, 0.02, z], [x + bwid / 2, 0.02, z], [x + bwid / 2, 1.6, z - 0.18], [x - bwid / 2, 1.6, z - 0.18],
        panel * 256, 640 + row * 64, (panel + 1) * 256, 704 + row * 64);
    }
    const wz = farZ(5) - 1.1, wy = farY(5) + 2.2;
    for (let j = 0; j < 6; j++) {
      const x = (j - 2.5) * 8.2, red = j % 2 === 1;
      cards.quad([x - 2.4, wy, wz], [x + 2.4, wy, wz], [x + 2.4, wy + 4.8, wz], [x - 2.4, wy + 4.8, wz], red ? 256 : 0, 768, red ? 512 : 256, 1024);
    }
  }
  const atlas = atlasTexture();
  const cheer = { uT: { value: 0 }, uCheer: { value: 0 } };
  const cardMat = new THREE.MeshBasicMaterial({ map: atlas, vertexColors: true, alphaTest: 0.45, side: THREE.DoubleSide, fog: false });
  cardMat.onBeforeCompile = (sh) => {
    sh.uniforms.uT = cheer.uT; sh.uniforms.uCheer = cheer.uCheer;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 bob;\nuniform float uT;\nuniform float uCheer;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float fbIdle = 0.5 + 0.5 * sin(uT * 2.6 + bob.x);
        float fbWave = max(0.0, sin(uT * 7.5 - (position.x + position.z) * 0.22 + bob.x * 0.35));
        transformed.y += bob.y * (fbIdle * 0.16 + fbWave * uCheer * 1.25);`);
  };
  cardMat.customProgramCacheKey = () => 'foot-cards';
  const cardMesh = new THREE.Mesh(cards.geometry(), cardMat);
  cardMesh.matrixAutoUpdate = false; cardMesh.frustumCulled = false;
  scene.add(cardMesh);
  // Lamp halos (additive, so they are their own draw).
  {
    const glow = new Cards();
    for (const [x, y, z] of lampAt) glow.quad([x - 6.5, y - 4.5, z], [x + 6.5, y - 4.5, z], [x + 6.5, y + 4.5, z], [x - 6.5, y + 4.5, z], 512, 768, 768, 1024);
    const gm = new THREE.Mesh(glow.geometry(), new THREE.MeshBasicMaterial({ map: atlas, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, opacity: 0.8 }));
    gm.matrixAutoUpdate = false; gm.frustumCulled = false; gm.renderOrder = 3;
    scene.add(gm);
  }

  // --- goals ------------------------------------------------------------------------
  // A goal is two side frames that slide apart, a cross-bar piece and a net that
  // stretch between them, and two boards beside it that pull back when it opens.
  const GD = 4.3, GH = 3.5, BACK_H = 2.3, PR = 0.36;
  const net = netTexture();
  const netMat = new THREE.MeshBasicMaterial({ map: net, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false });
  const slope = Math.atan2(GH - BACK_H, GD - 0.4), slopeLen = Math.hypot(GH - BACK_H, GD - 0.4);
  const sideNetGeo = (() => { // trapezoid in the x/y plane, x = outward
    const g = new THREE.BufferGeometry();
    const p = [0.4, 0, 0, GD, 0, 0, GD, BACK_H, 0, 0.4, 0, 0, GD, BACK_H, 0, 0.4, GH, 0];
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0.4, 0, GD, 0, GD, BACK_H, 0.4, 0, GD, BACK_H, 0.4, GH].map((v) => v / 0.85), 2));
    return g;
  })();
  const NET_SEG = 10;
  const mkSpanNet = () => { // roof + back, one unit wide in z (scaled to the goal width); the back bulges on a goal
    const P: number[] = [], U: number[] = [];
    const rows: [number[], number[], number][] = [
      [[0.4, GH], [GD, BACK_H], slopeLen], // roof (x, y) from the bar to the back
      [[GD, BACK_H], [GD, 0], BACK_H],     // back
    ];
    for (const [a, b, len] of rows) for (let i = 0; i < NET_SEG; i++) {
      const z0 = i / NET_SEG - 0.5, z1 = (i + 1) / NET_SEG - 0.5;
      P.push(a[0], a[1], z0, b[0], b[1], z0, b[0], b[1], z1, a[0], a[1], z0, b[0], b[1], z1, a[0], a[1], z1);
      U.push(z0, 0, z0, len, z1, len, z0, 0, z1, len, z1, 0);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    return g;
  };
  const sideFrameGeo = (hex: number) => merge([
    ...stripedPost(PR, GH, hex, 5).map((g) => place(g, 0.4, 0, 0)),
    place(cyl(PR * 0.8, PR * 0.8, BACK_H, 8, hex, { flat: false }), GD, 0, 0),
    place(cyl(PR * 0.8, PR * 0.8, slopeLen, 8, hex, { flat: false }), 0.4, GH, 0, 0, 0, -(Math.PI / 2 + slope)),
    place(cyl(PR * 0.7, PR * 0.7, GD - 0.4, 8, 0xdfe3ee, { flat: false }), 0.4, 0.2, 0, 0, 0, -Math.PI / 2),
  ]);
  const barGeo = (hex: number) => merge([ // unit length along z, centred
    ...stripedPost(PR, 1, hex, 7).map((g) => place(g, 0.4, GH, -0.5, Math.PI / 2, 0, 0)),
    place(cyl(PR * 0.8, PR * 0.8, 1, 8, hex, { flat: false }), GD, BACK_H, -0.5, Math.PI / 2, 0, 0),
  ]);
  const endBoardGeo = (hex: number, len: number) => merge([ // from z = 0 (the corner) to z = len (the goal post)
    place(bevelBox(1.2, 1.5, len, 0.3, CREAM, { bottom: 0xb3a78f }), 0, 0.75, len / 2),
    place(bevelBox(1.5, 0.32, len, 0.12, NAVY), 0, 1.6, len / 2),
    place(box(0.7, 0.08, len - 0.8, hex, { glow: 0.25 }), 0, 1.79, len / 2),
  ]);
  const mouthGeo = (() => { // glow on the grass in front of the goal: bright at the line, gone 3.4 units out
    const g = new THREE.BufferGeometry();
    const p: number[] = [], col: number[] = [];
    const strip = (x0: number, x1: number, a0: number, a1: number) => {
      p.push(x0, 0, -0.5, x1, 0, -0.5, x1, 0, 0.5, x0, 0, -0.5, x1, 0, 0.5, x0, 0, 0.5);
      for (const a of [a0, a1, a1, a0, a1, a0]) col.push(1, 1, 1, a);
    };
    strip(0, 0.5, 1, 1); strip(0.5, 3.4, 0.55, 0);
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    return g;
  })();
  const wingGeo = (() => { // the two strips of goal line a WIDEN adds, lit on the grass (x = into the pitch)
    const g = new THREE.BufferGeometry();
    const p: number[] = [], col: number[] = [];
    const h0 = d.goalHalf, h1 = d.goalHalf * d.widenMul;
    for (const s of [-1, 1]) {
      const z0 = s * h0, z1 = s * h1;
      p.push(0, 0, z0, 4.6, 0, z0, 4.6, 0, z1, 0, 0, z0, 4.6, 0, z1, 0, 0, z1);
      for (const a of [1, 0, 0, 1, 0, 1]) col.push(1, 1, 1, a);
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    return g;
  })();
  const wingMat = new THREE.MeshBasicMaterial({ color: 0xffe36a, vertexColors: true, side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0, fog: false });
  const boardLen = Z + 0.1 - d.goalHalf - PR;

  interface Goal { frames: THREE.Mesh[]; bar: THREE.Mesh; net: THREE.Mesh; sideNets: THREE.Mesh[]; boards: THREE.Mesh[]; mouth: THREE.Mesh; wings: THREE.Mesh; open: number; hitT: number; hitZ: number; rest: Float32Array }
  const goals: Goal[] = [-1, 1].map((sx) => {
    const hex = sx < 0 ? BLUE : RED;
    const root = new THREE.Group();
    root.position.x = sx * (X + 0.1); root.scale.x = sx; // built pointing +x, mirrored for the left goal
    const fg = sideFrameGeo(hex);
    const frames = [-1, 1].map(() => { const m = new THREE.Mesh(fg, gloss); m.castShadow = true; root.add(m); return m; });
    const bar = new THREE.Mesh(barGeo(hex), gloss); bar.castShadow = true; root.add(bar);
    const spanNet = new THREE.Mesh(mkSpanNet(), netMat); root.add(spanNet);
    const sideNets = [-1, 1].map(() => { const m = new THREE.Mesh(sideNetGeo, netMat); root.add(m); return m; });
    const bg = endBoardGeo(hex, boardLen);
    const boards = [-1, 1].map((sz) => {
      const m = new THREE.Mesh(bg, matte);
      m.position.set(0.6, 0, sz * (Z + 0.1)); m.scale.z = -sz; m.castShadow = true; root.add(m); return m;
    });
    const mouth = new THREE.Mesh(mouthGeo, new THREE.MeshBasicMaterial({ color: hex, vertexColors: true, side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.4, fog: false }));
    mouth.position.set(-0.1, 0.07, 0); mouth.scale.x = -1; root.add(mouth);
    const wings = new THREE.Mesh(wingGeo, sx < 0 ? wingMat : wingMat.clone());
    wings.position.set(-0.1, 0.08, 0); wings.scale.x = -1; wings.visible = false; root.add(wings);
    scene.add(root);
    return { frames, bar, net: spanNet, sideNets, boards, mouth, wings, open: -1, hitT: 0, hitZ: 0, rest: (spanNet.geometry.attributes.position.array as Float32Array).slice() };
  });
  const layGoal = (g: Goal, k: number) => {
    if (Math.abs(k - g.open) < 1e-4) return;
    g.open = k;
    const half = d.goalHalf * (1 + (d.widenMul - 1) * k);
    g.frames[0].position.z = -half; g.frames[1].position.z = half;
    g.sideNets[0].position.z = -half; g.sideNets[1].position.z = half;
    g.bar.scale.z = half * 2; g.net.scale.z = half * 2; g.mouth.scale.z = half * 2;
    const s = Math.max(0.02, (Z + 0.1 - half - PR) / boardLen);
    g.boards[0].scale.z = s; g.boards[1].scale.z = -s;
  };
  goals.forEach((g) => layGoal(g, 0));

  // --- ball, team bases, the SMASH ring ------------------------------------------------
  const ball = new THREE.Mesh(ballGeometry(d.ballR), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.0 }));
  ball.castShadow = true;
  // A soft contact shadow so the ball never floats, whatever the sun is doing.
  const blob = (() => {
    const g = new THREE.CircleGeometry(d.ballR * 1.45, 20), n = g.attributes.position.count, col: number[] = [];
    for (let i = 0; i < n; i++) col.push(0, 0, 0, i === 0 ? 0.55 : 0);
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, fog: false }));
    m.rotation.x = -Math.PI / 2;
    return m;
  })();
  scene.add(ball, blob);
  const baseGeo = (hex: number) => merge([
    place(cyl(d.heroR * 0.98, d.heroR * 1.06, 0.34, 24, hex, { flat: false, bottom: 0x101426 }), 0, 0, 0),
    place(cyl(d.heroR * 0.8, d.heroR * 0.8, 0.06, 24, 0xffffff, { flat: false, glow: 0.35 }), 0, 0.34, 0),
    place(cyl(d.heroR * 0.68, d.heroR * 0.68, 0.07, 24, hex, { flat: false, glow: 0.3 }), 0, 0.36, 0),
  ]);
  const bgs = [baseGeo(BLUE), baseGeo(RED)];
  const bases = [0, 1, 2, 3].map((i) => { const m = new THREE.Mesh(bgs[i < 2 ? 0 : 1], gloss); m.receiveShadow = true; scene.add(m); return m; });
  const cue = new THREE.Mesh(new THREE.RingGeometry(d.reach - 0.42, d.reach, 48), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
  cue.rotation.x = -Math.PI / 2; cue.position.y = 0.09;
  scene.add(cue);

  let cheerAmt = 0;
  return {
    ball, bases, cue,
    setOpen(side, k) { layGoal(goals[side], k); },
    netHit(side, z) { const g = goals[side]; g.hitT = 1; g.hitZ = z / Math.max(1, g.net.scale.z); },
    cheer(amount) { cheerAmt = Math.max(cheerAmt, amount); },
    tick(dt, time) {
      cheerAmt = Math.max(0, cheerAmt - dt * 0.55);
      cheer.uT.value = time; cheer.uCheer.value = Math.min(1, cheerAmt);
      blob.position.set(ball.position.x, 0.1, ball.position.z); blob.visible = ball.visible;
      for (const g of goals) {
        const open = g.open > 0.02;
        const beat = 0.5 + 0.5 * Math.sin(time * 12);
        (g.mouth.material as THREE.MeshBasicMaterial).opacity = open ? 0.6 + 0.4 * beat : 0.32;
        g.wings.visible = open;
        if (open) (g.wings.material as THREE.MeshBasicMaterial).opacity = g.open * (0.55 + 0.45 * beat);
        if (g.hitT <= 0) continue;
        // The back of the net bulges where the ball went in, then swings back.
        g.hitT = Math.max(0, g.hitT - dt * 1.5);
        const amp = g.hitT > 0 ? Math.sin((1 - g.hitT) * 11) * g.hitT * g.hitT * 1.5 + g.hitT * g.hitT * 0.9 : 0;
        const pos = g.net.geometry.attributes.position as THREE.BufferAttribute, a = pos.array as Float32Array, rest = g.rest;
        for (let i = 0; i < a.length; i += 3) {
          const x = rest[i], y = rest[i + 1], z = rest[i + 2];
          const back = (x - 0.4) / (GD - 0.4), mid = Math.exp(-((z - g.hitZ) ** 2) * 14) * (0.35 + 0.65 * Math.sin(Math.min(1, y / GH + 0.25) * Math.PI));
          a[i] = x + amp * back * mid * 1.6;
        }
        pos.needsUpdate = true;
      }
    },
  };
}
