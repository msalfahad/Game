import * as THREE from 'three';
import { WIND_PEAK, type WindState } from '../windmodel';

// Everything that makes Wind Gauntlet's wind READABLE (offline and online):
//   - streaks racing over the island the way the wind blows, faster, longer
//     and more of them as it strengthens;
//   - one big arrow on the floor that points downwind, turns with the wind,
//     blinks amber in the second before a gust and burns red during it;
//   - a red glow along the edge(s) the gust will push you over;
//   - the island itself leaning downwind, further in a gust.
// Three draw calls, no textures; every buffer is small and updated in place.
//
// The lean is a rotation of the SCENE ROOT about the island's centre, so
// everything standing on the island (heroes, shadows, rings, pick-ups, sparks)
// leans with it and stays glued to the floor. The camera is not in the scene
// and the background picture is not a scene object: both stay level. `rest()`
// puts the scene back — it MUST run when the match ends or is quit, because
// the scene is shared by every game.

const STREAKS = 44;
const DEG = Math.PI / 180;
/** Lean in a dead calm, plus this much per unit of carry speed (degrees). */
const TILT_BASE = 0.7;
const TILT_PER_CARRY = 0.27;

interface Streak { x: number; z: number; y: number; sp: number; len: number; w: number; lum: number; }

// The arrow, pointing +x, as quads of four xz corners each (on the standard 30-unit island).
const bar = (x0: number, x1: number, hw: number) => [x0, hw, x1, hw, x1, -hw, x0, -hw];
const head = (x0: number, tip: number, hw: number) => [x0, hw, tip, 0, x0, -hw, x0, 0];
/** Dark rim under the arrow: one long bar and the head, a little larger than the fill. */
const ARROW_RIM = [bar(-11.8, 3.2, 3.1), head(2, 13.2, 8.2)];
/** The fill: three shaft pieces and the head; a light runs through them tail to tip. */
const ARROW_FILL = [bar(-11, -6.9, 2.3), bar(-6.4, -2.3, 2.3), bar(-1.8, 2.8, 2.3), head(2.8, 11.6, 6.7)];
const RIM_VERTS = ARROW_RIM.length * 4;
/** Outward normals of the four edges, in the order their danger strips are built. */
const EDGES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export class WindFx {
  private root = new THREE.Group();
  private arrow = new THREE.Group();
  private arrowCol: THREE.BufferAttribute;
  private edgeCol: THREE.BufferAttribute;
  private streakPos: THREE.BufferAttribute;
  private streakCol: THREE.BufferAttribute;
  private streaks: Streak[] = [];
  private shown = 0; // streaks currently drawn (eases toward the wind's strength)
  private flow = 0; // phase of the light running along the arrow
  private blink = 0;
  // Lean of the island as a vector (radians, pointing downwind) on a soft spring.
  private tx = 0;
  private tz = 0;
  private tvx = 0;
  private tvz = 0;
  private axis = new THREE.Vector3();
  private resting = false;

  constructor(private scene: THREE.Scene, private half: number) {
    const S = half / 30; // art was sized on the standard 30-unit island
    const flat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide });

    // --- arrow: a shaft and a head, with a dark rim underneath so it reads on a pale floor ---
    const pos: number[] = [], idx: number[] = [];
    const add = (xz: number[], y: number) => {
      const b = pos.length / 3;
      for (let i = 0; i < 8; i += 2) pos.push(xz[i] * S, y, xz[i + 1] * S);
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    };
    for (const q of ARROW_RIM) add(q, 0.1); // vertices 0..7
    for (const q of ARROW_FILL) add(q, 0.16); // vertices 8..23
    const ag = new THREE.BufferGeometry();
    ag.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    // Rim colour (dark blue) is written once; update() only changes its alpha and the fill.
    const ac = new Float32Array((pos.length / 3) * 4);
    for (let o = 0; o < RIM_VERTS * 4; o += 4) { ac[o] = 0.03; ac[o + 1] = 0.07; ac[o + 2] = 0.2; }
    this.arrowCol = new THREE.BufferAttribute(ac, 4);
    ag.setAttribute('color', this.arrowCol);
    ag.setIndex(idx);
    const arrowMesh = new THREE.Mesh(ag, flat);
    arrowMesh.renderOrder = 2;
    this.arrow.add(arrowMesh);
    this.root.add(this.arrow);

    // --- danger glow: a strip along each edge, clear on the inside, red at the rim ---
    const ep: number[] = [], ei: number[] = [];
    const depth = half * 0.22;
    for (const [nx, nz] of EDGES) {
      const b = ep.length / 3;
      // inner pair then outer pair, running along the edge
      for (const d of [half - depth, half]) {
        for (const s of [-half, half]) ep.push(nx * d + nz * s, 0.08, nz * d + nx * s);
      }
      ei.push(b, b + 1, b + 3, b, b + 3, b + 2);
    }
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.Float32BufferAttribute(ep, 3));
    // Red, written once; update() only sets the alpha of the outer pair of each strip.
    const ec = new Float32Array(16 * 4);
    for (let o = 0; o < 64; o += 4) { ec[o] = 1; ec[o + 1] = 0.16; ec[o + 2] = 0.12; }
    this.edgeCol = new THREE.BufferAttribute(ec, 4);
    eg.setAttribute('color', this.edgeCol);
    eg.setIndex(ei);
    const edgeMesh = new THREE.Mesh(eg, flat);
    edgeMesh.renderOrder = 1;
    this.root.add(edgeMesh);

    // --- streaks: thin quads lying along the wind, bright head, dark tail (additive) ---
    const R = this.reach();
    for (let i = 0; i < STREAKS; i++) {
      const high = i % 3 === 2;
      this.streaks.push({
        x: (Math.random() * 2 - 1) * R, z: (Math.random() * 2 - 1) * R,
        y: high ? 2 + Math.random() * 5 : 0.3 + Math.random() * 0.5,
        sp: 0.75 + Math.random() * 0.5, len: 0.7 + Math.random() * 0.6,
        w: (0.4 + Math.random() * 0.35) * S, lum: 0.55 + Math.random() * 0.45,
      });
    }
    const sg = new THREE.BufferGeometry();
    // Heights never change: written once here (update() moves x and z only).
    const spos = new Float32Array(STREAKS * 4 * 3);
    for (let i = 0; i < spos.length; i += 3) spos[i + 1] = this.streaks[Math.floor(i / 12)].y;
    this.streakPos = new THREE.BufferAttribute(spos, 3);
    this.streakCol = new THREE.BufferAttribute(new Float32Array(STREAKS * 4 * 3), 3);
    this.streakPos.setUsage(THREE.DynamicDrawUsage);
    this.streakCol.setUsage(THREE.DynamicDrawUsage);
    sg.setAttribute('position', this.streakPos);
    sg.setAttribute('color', this.streakCol);
    const si: number[] = [];
    for (let i = 0; i < STREAKS; i++) { const b = i * 4; si.push(b, b + 1, b + 2, b + 2, b + 1, b + 3); }
    sg.setIndex(si);
    const streakMesh = new THREE.Mesh(sg, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide,
    }));
    streakMesh.frustumCulled = false; // its vertices move every frame
    streakMesh.renderOrder = 3;
    this.root.add(streakMesh);

    scene.add(this.root);
  }

  /** Half-width of the square the streaks live in (a little wider than the island). */
  private reach() { return this.half * 1.35; }

  /** Once per frame with the wind of this moment. */
  update(dt: number, w: WindState) {
    if (this.resting) return;
    const gust = w.phase === 2 ? w.k : 0;
    const warn = w.phase === 1;
    const strength = Math.min(1, w.carry / WIND_PEAK[1]);
    const dx = Math.cos(w.angle), dz = Math.sin(w.angle);

    // --- arrow ---
    this.arrow.rotation.y = -w.angle;
    this.blink += dt * 11;
    this.flow += dt * (2.2 + strength * 16);
    const pulse = warn ? 0.5 + 0.5 * Math.sin(this.blink) : 0;
    this.arrow.scale.setScalar(1 + (warn ? 0.1 + 0.07 * pulse : 0) + gust * 0.16);
    // calm: pale sky-white; warning: amber, blinking; gust: red.
    let r = 0.9, g = 0.97, b = 1, a = 0.5;
    if (warn) { r = 1; g = 0.74; b = 0.1; a = 0.55 + 0.45 * pulse; }
    if (gust > 0) { r = 0.9 + 0.1 * gust; g = 0.97 - 0.67 * gust; b = 1 - 0.85 * gust; a = 0.5 + 0.45 * gust; }
    const col = this.arrowCol.array as Float32Array;
    for (let v = 0; v < col.length / 4; v++) {
      const o = v * 4;
      if (v < RIM_VERTS) { col[o + 3] = a * 0.62; continue; }
      // a light runs from the tail to the head, the way the wind blows
      const run = 0.7 + 0.3 * Math.max(0, Math.sin(this.flow - ((v - RIM_VERTS) >> 2) * 1.1));
      col[o] = r * run; col[o + 1] = g * run; col[o + 2] = b * run; col[o + 3] = a;
    }
    this.arrowCol.needsUpdate = true;

    // --- danger edges: where THIS gust (or the next one) throws you off ---
    const na = w.idx >= 0 ? w.next : w.angle;
    const ex = Math.cos(na), ez = Math.sin(na);
    const level = w.idx < 0 ? 0 : warn ? 0.45 + 0.4 * pulse : gust > 0 ? 0.3 + 0.5 * gust : 0.16;
    const ec = this.edgeCol.array as Float32Array;
    for (let e = 0; e < 4; e++) {
      const face = Math.max(0, EDGES[e][0] * ex + EDGES[e][1] * ez);
      // inner pair of the strip stays clear, the outer pair (at the rim) is lit
      ec[e * 16 + 11] = ec[e * 16 + 15] = level * Math.min(1, face * 1.6);
    }
    this.edgeCol.needsUpdate = true;

    // --- streaks ---
    const R = this.reach();
    const speed = 16 + w.carry * 2.3;
    const length = (2.6 + w.carry * 0.5) * (this.half / 30);
    const want = STREAKS * (0.3 + 0.7 * Math.min(1, w.carry / 16));
    this.shown += (want - this.shown) * Math.min(1, dt * 5);
    const bright = 0.3 + 0.6 * strength;
    const sp = this.streakPos.array as Float32Array, sc = this.streakCol.array as Float32Array;
    for (let i = 0; i < STREAKS; i++) {
      const s = this.streaks[i];
      s.x += dx * speed * s.sp * dt;
      s.z += dz * speed * s.sp * dt;
      // Off one side: come back in on the opposite one, somewhere new along it.
      if (Math.abs(s.x) > R) { s.x -= Math.sign(s.x) * 2 * R; s.z = (Math.random() * 2 - 1) * R; }
      if (Math.abs(s.z) > R) { s.z -= Math.sign(s.z) * 2 * R; s.x = (Math.random() * 2 - 1) * R; }
      const L = length * s.len, hw = s.w * 0.5;
      const txx = s.x - dx * L, tzz = s.z - dz * L;
      const px = -dz * hw, pz = dx * hw;
      const o = i * 12;
      sp[o] = txx + px; sp[o + 2] = tzz + pz;
      sp[o + 3] = txx - px; sp[o + 5] = tzz - pz;
      sp[o + 6] = s.x + px; sp[o + 8] = s.z + pz;
      sp[o + 9] = s.x - px; sp[o + 11] = s.z - pz;
      // Fade toward the rim of the field and for the streaks that are not "on" at this strength.
      const rim = Math.min(1, (R - Math.max(Math.abs(s.x), Math.abs(s.z))) / (R * 0.2));
      const on = Math.max(0, Math.min(1, this.shown - i));
      const lum = bright * s.lum * rim * on;
      // (the tail pair stays black: additive, so invisible)
      sc[o + 6] = sc[o + 9] = lum * 0.9; sc[o + 7] = sc[o + 10] = lum * 0.97; sc[o + 8] = sc[o + 11] = lum;
    }
    this.streakPos.needsUpdate = true;
    this.streakCol.needsUpdate = true;

    // --- the island leans downwind (soft spring, so it sways into a gust and back) ---
    const lean = (TILT_BASE + w.carry * TILT_PER_CARRY) * DEG;
    const gx = dx * lean, gz = dz * lean;
    const step = Math.min(dt, 0.05);
    this.tvx += ((gx - this.tx) * 26 - this.tvx * 6.5) * step;
    this.tvz += ((gz - this.tz) * 26 - this.tvz * 6.5) * step;
    this.tx += this.tvx * step;
    this.tz += this.tvz * step;
    this.applyTilt();
  }

  /** Current lean in degrees (tests). */
  get tiltDeg(): number { return Math.hypot(this.tx, this.tz) / DEG; }

  private applyTilt() {
    const a = Math.hypot(this.tx, this.tz);
    if (a < 1e-5) { this.scene.quaternion.identity(); return; }
    // Turning about this axis lowers the side the lean vector points at.
    this.axis.set(this.tz / a, 0, -this.tx / a);
    this.scene.quaternion.setFromAxisAngle(this.axis, a);
  }

  /** The match is over or was quit: level the scene and take the wind off the screen. Safe to call again. */
  rest() {
    this.resting = true;
    this.tx = this.tz = this.tvx = this.tvz = 0;
    this.scene.quaternion.identity();
    this.root.visible = false;
  }
}
