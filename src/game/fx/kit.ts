import * as THREE from 'three';

// The effects kit: every in-match particle effect — hit stars, dust puffs,
// speed lines, KO bursts, pickup sparkles, respawn beams, confetti — comes
// from the pools in this file.
//
// Phone budget:
//   - ONE Points object (one draw call, one program) holds every sprite. The
//     sprite shapes (spark, glint, comic star, dust puff, confetti, streak,
//     ring) are drawn procedurally in the fragment shader: no textures.
//   - Ground shock rings and respawn beams are small fixed pools of meshes
//     that only draw while visible.
//   - Nothing is allocated per effect or per frame: all state lives in typed
//     arrays that are reused ring-buffer style (oldest sprite recycled first).
//
// The kit ticks ITSELF once per rendered frame (onBeforeRender of the Points
// object), on real time, so effects keep animating through hit-stop and work
// the same in offline matches, online matches and the victory parade without
// any of those loops knowing about it. The same per-frame hook drives the
// hero "juice" (squash, lean, state edges) through fxRegister().

export const K_SPARK = 0, K_GLINT = 1, K_STAR = 2, K_PUFF = 3, K_CONFETTI = 4, K_STREAK = 5, K_RING = 6;

/** Slots [0, PIN) are "pinned" sprites owned by a hero (dizzy stars, frost glints). */
const PIN = 32;
export const PINS_PER_ACTOR = 4;
const MAX = 288;
const RINGS = 10;
const BEAMS = 3;

const GRAV = [40, 18, 30, -2.5, 15, 0, 0];
const DRAG = [0, 0, 0.6, 3.2, 1.1, 2.4, 0];

const pos = new Float32Array(MAX * 3);
const col = new Float32Array(MAX * 3);
const aux = new Float32Array(MAX * 4); // x size (world units), y life 1..0, z kind, w angle
const vel = new Float32Array(MAX * 3);
const size0 = new Float32Array(MAX);
const decay = new Float32Array(MAX);
const spin = new Float32Array(MAX);
let head = PIN;
let live = 0;
let pinned = 0;

const geo = new THREE.BufferGeometry();
const posAttr = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
const colAttr = new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage);
const auxAttr = new THREE.BufferAttribute(aux, 4).setUsage(THREE.DynamicDrawUsage);
geo.setAttribute('position', posAttr);
geo.setAttribute('color', colAttr);
geo.setAttribute('aux', auxAttr);

const mat = new THREE.ShaderMaterial({
  uniforms: { uHalfH: { value: 400 } },
  transparent: true,
  depthWrite: false,
  vertexShader: /* glsl */ `
    attribute vec3 color;
    attribute vec4 aux;
    uniform float uHalfH;
    varying vec3 vCol;
    varying vec2 vAux;
    varying vec2 vRot;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mv;
      // World-unit size -> pixels (dead sprites have size 0 and are skipped).
      gl_PointSize = aux.x * projectionMatrix[1][1] * uHalfH / max(0.1, -mv.z);
      vCol = color;
      vAux = aux.yz;
      vRot = vec2(cos(aux.w), sin(aux.w));
    }
  `,
  fragmentShader: /* glsl */ `
    varying vec3 vCol;
    varying vec2 vAux;
    varying vec2 vRot;
    void main() {
      vec2 p = gl_PointCoord * 2.0 - 1.0;
      p = vec2(p.x * vRot.x + p.y * vRot.y, p.y * vRot.x - p.x * vRot.y);
      float d = length(p);
      float life = vAux.x;
      float kind = vAux.y;
      float a;
      vec3 c;
      if (kind < 0.5) {
        // Round spark: hot centre, colour body, slightly darker edge so it
        // reads on pale ice as well as on dark neon floors.
        a = 1.0 - smoothstep(0.78, 1.0, d);
        c = mix(vCol, vec3(1.0), (1.0 - smoothstep(0.0, 0.6, d)) * 0.75);
        c *= 1.0 - 0.35 * smoothstep(0.55, 0.9, d);
      } else if (kind < 1.5) {
        // Four-point glint: bright core + thin cross arms.
        vec2 q = abs(p);
        float arms = (1.0 - smoothstep(0.0, 0.07, q.x * q.y)) * (1.0 - smoothstep(0.55, 1.0, d));
        float core = 1.0 - smoothstep(0.1, 0.3, d);
        a = max(arms, core) * life;
        c = mix(vCol, vec3(1.0), 0.75);
      } else if (kind < 2.5) {
        // Comic five-point star with a dark outline (the classic "hit" star).
        float ang = atan(p.x, -p.y);
        float seg = 1.2566371;
        ang = abs(mod(ang + seg * 0.5, seg) - seg * 0.5);
        vec2 q = d * vec2(cos(ang), sin(ang));
        float sd = dot(q - vec2(0.95, 0.0), vec2(0.3751, 0.9270));
        a = (1.0 - smoothstep(-0.03, 0.02, sd)) * smoothstep(0.0, 0.25, life);
        float fill = 1.0 - smoothstep(-0.22, -0.15, sd);
        c = mix(vCol * 0.22, mix(vCol, vec3(1.0), 0.35 * (1.0 - d)), fill);
      } else if (kind < 3.5) {
        // Dust puff: soft cloud that thins out as it grows.
        a = (1.0 - smoothstep(0.25, 1.0, d)) * life * 0.5;
        c = vCol * (0.86 + 0.14 * (1.0 - d));
      } else if (kind < 4.5) {
        // Confetti: a small paper rectangle (the CPU spins it).
        vec2 q = abs(p);
        a = (1.0 - step(0.8, q.x)) * (1.0 - step(0.42, q.y)) * smoothstep(0.0, 0.2, life);
        c = vCol * (0.8 + 0.4 * step(0.0, p.y));
      } else if (kind < 5.5) {
        // Speed line: a tapered streak along the sprite's x axis.
        float w = 0.11 * (1.0 - abs(p.x));
        a = (1.0 - smoothstep(w * 0.4, w, abs(p.y))) * (1.0 - smoothstep(0.7, 1.0, abs(p.x))) * life;
        c = mix(vCol, vec3(1.0), 0.6);
      } else {
        // Camera-facing ring (air pop).
        a = smoothstep(0.6, 0.7, d) * (1.0 - smoothstep(0.86, 1.0, d)) * life;
        c = mix(vCol, vec3(1.0), 0.45);
      }
      if (a < 0.02) discard;
      gl_FragColor = vec4(c, a);
    }
  `,
});

const points = new THREE.Points(geo, mat);
points.frustumCulled = false; // positions move every frame; the pool is tiny
points.renderOrder = 5;

// --- ground shock rings -----------------------------------------------------
const ringGeo = new THREE.RingGeometry(0.8, 1, 40);
ringGeo.rotateX(-Math.PI / 2);
const ringThinGeo = new THREE.RingGeometry(0.91, 1, 40);
ringThinGeo.rotateX(-Math.PI / 2);
interface Ring { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; t: number; speed: number; from: number; to: number; alpha: number }
const rings: Ring[] = [];
for (let i = 0; i < RINGS; i++) {
  const m = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false });
  const mesh = new THREE.Mesh(ringGeo, m);
  mesh.visible = false;
  mesh.renderOrder = 4;
  rings.push({ mesh, mat: m, t: 0, speed: 2.8, from: 1.5, to: 7.5, alpha: 0.85 });
}
let ringHead = 0;

// --- respawn beams ------------------------------------------------------------
const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 18, 1, true);
beamGeo.translate(0, 0.5, 0);
const beamVert = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const beamFrag = /* glsl */ `
  uniform vec3 uCol;
  uniform float uA;
  varying vec2 vUv;
  void main() {
    // Bright at the feet, fading up; soft vertical bands so it reads as light.
    float up = pow(1.0 - vUv.y, 1.6);
    float bands = 0.72 + 0.28 * sin(vUv.x * 37.7);
    gl_FragColor = vec4(mix(uCol, vec3(1.0), up * 0.55), up * bands * uA);
  }
`;
interface Beam { mesh: THREE.Mesh; mat: THREE.ShaderMaterial; t: number }
const beams: Beam[] = [];
for (let i = 0; i < BEAMS; i++) {
  const m = new THREE.ShaderMaterial({
    uniforms: { uCol: { value: new THREE.Color(1, 1, 1) }, uA: { value: 0 } },
    vertexShader: beamVert, fragmentShader: beamFrag,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(beamGeo, m);
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  beams.push({ mesh, mat: m, t: 0 });
}
let beamHead = 0;

// --- per-frame driver -------------------------------------------------------
/** Anything that wants one real-time tick per rendered frame (hero juice). */
export interface FxActor {
  group: THREE.Object3D;
  fxFrame(dt: number, now: number): void;
}
const actors: FxActor[] = [];
let lastFrame = 0;
let cam: THREE.Camera | null = null;
let attached: THREE.Scene | null = null;

/** Live counters for tests and frame-time reports. */
export const fxStats = { live: 0, peak: 0, spawned: 0, rings: 0, beams: 0 };
(globalThis as any).__fxStats = fxStats;

points.onBeforeRender = (renderer, _scene, camera) => {
  // The scene is drawn into the post-fx target, whose height can differ from
  // the canvas (separate pixel-ratio caps), so read the live target.
  const rt = renderer.getRenderTarget();
  mat.uniforms.uHalfH.value = (rt ? rt.height : renderer.domElement.height) * 0.5;
  cam = camera;
  const now = performance.now();
  let dt = (now - lastFrame) / 1000;
  if (dt < 0.002) return; // a second scene pass in the same frame
  lastFrame = now;
  if (dt > 0.25) dt = 0.016; // first frame after a pause
  else if (dt > 0.05) dt = 0.05;
  tick(dt);
  for (let i = actors.length - 1; i >= 0; i--) {
    const a = actors[i];
    if (!a.group.parent) { actors[i] = actors[actors.length - 1]; actors.pop(); continue; }
    a.fxFrame(dt, now / 1000);
  }
};

/** Put the kit in `scene` (no-op when it already is). A new scene starts from empty pools. */
export function fxAttach(scene: THREE.Scene) {
  if (points.parent === scene && attached === scene) return;
  attached = scene;
  for (let i = 0; i < MAX; i++) { aux[i * 4] = 0; aux[i * 4 + 1] = 0; }
  live = 0;
  pinned = 0;
  head = PIN;
  auxAttr.needsUpdate = true;
  scene.add(points);
  for (const r of rings) { r.t = 0; r.mesh.visible = false; scene.add(r.mesh); }
  for (const b of beams) { b.t = 0; b.mesh.visible = false; scene.add(b.mesh); }
}

export function fxRegister(a: FxActor) {
  if (actors.indexOf(a) < 0) actors.push(a);
}
/** Every rider currently registered (read-only; pruned as their scenes are cleared). */
export function fxActors(): readonly FxActor[] {
  return actors;
}

function emit(kind: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, r: number, g: number, b: number, angle = 0, spn = 0) {
  const i = head;
  head = head + 1 >= MAX ? PIN : head + 1;
  const j3 = i * 3, j4 = i * 4;
  if (aux[j4 + 1] <= 0) live++;
  pos[j3] = x; pos[j3 + 1] = y; pos[j3 + 2] = z;
  vel[j3] = vx; vel[j3 + 1] = vy; vel[j3 + 2] = vz;
  col[j3] = r; col[j3 + 1] = g; col[j3 + 2] = b;
  size0[i] = size;
  decay[i] = 1 / life;
  spin[i] = spn;
  aux[j4] = kind === K_PUFF || kind === K_RING ? size * 0.5 : size;
  aux[j4 + 1] = 1; aux[j4 + 2] = kind; aux[j4 + 3] = angle;
  colAttr.needsUpdate = true;
  fxStats.spawned++;
}

function ring(x: number, y: number, z: number, c: THREE.Color, whiten: number, from: number, to: number, life: number, thin: boolean, alpha = 0.85) {
  const r = rings[ringHead];
  ringHead = (ringHead + 1) % RINGS;
  r.t = 1;
  r.speed = 1 / life;
  r.from = from;
  r.to = to;
  r.alpha = alpha;
  r.mesh.geometry = thin ? ringThinGeo : ringGeo;
  r.mat.color.copy(c).lerp(WHITE, whiten);
  r.mesh.position.set(x, y, z);
  r.mesh.scale.setScalar(from);
  r.mesh.visible = true;
}

function tick(dt: number) {
  if (live > 0) {
    let alive = 0;
    for (let i = PIN; i < MAX; i++) {
      const j4 = i * 4;
      let life = aux[j4 + 1];
      if (life <= 0) continue;
      life -= dt * decay[i];
      if (life <= 0) { aux[j4] = 0; aux[j4 + 1] = 0; continue; }
      alive++;
      const j3 = i * 3;
      const kind = aux[j4 + 2];
      const drag = DRAG[kind];
      if (drag > 0) {
        const k = Math.max(0, 1 - drag * dt);
        vel[j3] *= k; vel[j3 + 1] *= k; vel[j3 + 2] *= k;
      }
      vel[j3 + 1] -= GRAV[kind] * dt;
      pos[j3] += vel[j3] * dt;
      pos[j3 + 1] += vel[j3 + 1] * dt;
      pos[j3 + 2] += vel[j3 + 2] * dt;
      // Sparks and stars bounce once off the floor instead of sinking into it.
      if (pos[j3 + 1] < 0.3 && vel[j3 + 1] < 0 && kind !== K_PUFF) { pos[j3 + 1] = 0.3; vel[j3 + 1] *= -0.35; }
      let s = size0[i];
      if (kind === K_PUFF) s *= 0.5 + 0.9 * (1 - life);
      else if (kind === K_STAR) s *= life > 0.82 ? 0.5 + (1 - life) * 3.6 : 0.3 + life * 1.03; // pop, then shrink
      else if (kind === K_CONFETTI) s *= 0.75 + 0.25 * Math.cos(spin[i] * life * 2.2); // flutter
      else if (kind === K_RING) s *= 0.35 + 0.65 * Math.sqrt(1 - life);
      else if (kind === K_STREAK) s *= 0.55 + 0.45 * life;
      else s *= 0.35 + 0.65 * life;
      aux[j4] = s;
      aux[j4 + 1] = life;
      if (spin[i] !== 0) aux[j4 + 3] += spin[i] * dt;
    }
    live = alive;
    posAttr.needsUpdate = true;
    auxAttr.needsUpdate = true;
  }
  let nr = 0;
  for (let i = 0; i < RINGS; i++) {
    const r = rings[i];
    if (r.t <= 0) continue;
    r.t -= dt * r.speed;
    if (r.t <= 0) { r.mesh.visible = false; continue; }
    nr++;
    const k = 1 - r.t;
    r.mesh.scale.setScalar(r.from + (1 - (1 - k) * (1 - k)) * (r.to - r.from));
    r.mat.opacity = r.alpha * r.t;
  }
  let nb = 0;
  for (let i = 0; i < BEAMS; i++) {
    const b = beams[i];
    if (b.t <= 0) continue;
    b.t -= dt * 1.5;
    if (b.t <= 0) { b.mesh.visible = false; continue; }
    nb++;
    // Wide flash that narrows into a column, then fades.
    const k = 1 - b.t;
    const w = 3.4 - 2.6 * Math.min(1, k * 2.2);
    b.mesh.scale.set(w, 26 + k * 8, w);
    b.mat.uniforms.uA.value = Math.min(1, b.t * 2.2) * 0.85;
  }
  fxStats.live = live;
  fxStats.rings = nr;
  fxStats.beams = nb;
  if (live > fxStats.peak) fxStats.peak = live;
}

const WHITE = new THREE.Color(1, 1, 1);
const GOLD = new THREE.Color('#FFD23F');
const DUST = new THREE.Color('#EFE6D8');
const ICE = new THREE.Color('#BFEAFF');
const tmpCol = new THREE.Color();
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const rnd = Math.random;

/** Screen-space angle of a world direction at a world point (for streak sprites). */
function screenAngle(x: number, y: number, z: number, dx: number, dy: number, dz: number): number {
  if (!cam) return 0;
  // Through the kit's world matrix: Wind Gauntlet leans the whole scene, and a
  // point given in scene coordinates is not where it is drawn any more.
  v1.set(x, y, z).applyMatrix4(points.matrixWorld).project(cam);
  v2.set(x + dx, y + dy, z + dz).applyMatrix4(points.matrixWorld).project(cam);
  const aspect = (cam as THREE.PerspectiveCamera).aspect || 1;
  // gl_PointCoord has y pointing down, NDC has y up.
  return Math.atan2(-(v2.y - v1.y), (v2.x - v1.x) * aspect);
}

// --- effects ------------------------------------------------------------------

/** Classic spark burst (kept for every existing `fx.burst` call site). */
export function fxBurst(scene: THREE.Scene, x: number, z: number, colr: string, n = 16) {
  fxAttach(scene);
  tmpCol.set(colr);
  const r = tmpCol.r, g = tmpCol.g, b = tmpCol.b;
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2;
    const sp = rnd() * 16 + 7;
    emit(K_SPARK, x, 2, z, Math.cos(a) * sp, rnd() * 14 + 7, Math.sin(a) * sp, 0.75 + rnd() * 0.65, 0.5 + rnd() * 0.25, r, g, b);
  }
  // A few slower white glints that hang in the air a moment longer.
  const glints = Math.max(3, n >> 2);
  for (let i = 0; i < glints; i++) {
    const a = rnd() * Math.PI * 2;
    const sp = rnd() * 7 + 3;
    emit(K_GLINT, x, 2.5, z, Math.cos(a) * sp, rnd() * 10 + 9, Math.sin(a) * sp, 2.8 + rnd() * 1.2, 0.5 + rnd() * 0.2, r, g, b);
  }
  ring(x, 0.35, z, tmpCol, 0.35, 1.5, 7.5, 0.36, false);
}

/**
 * A hero got hit. `strength` 0..1 sizes everything: number and size of the
 * comic stars, the white flash and the floor ring. (dx, dz) is the direction
 * the victim is knocked, so the stars fly that way.
 */
export function fxImpact(x: number, y: number, z: number, c: THREE.Color, strength: number, dx = 0, dz = 0) {
  const s = Math.max(0.15, Math.min(1, strength));
  // White flash + an expanding air ring at the point of contact.
  emit(K_GLINT, x, y, z, 0, 0, 0, 5 + 5 * s, 0.13, 1, 1, 0.85);
  emit(K_RING, x, y, z, 0, 0, 0, 6 + 6 * s, 0.24, c.r, c.g, c.b);
  const n = Math.round(3 + 6 * s);
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2;
    const sp = (7 + rnd() * 9) * (0.6 + 0.6 * s);
    const yellow = i % 2 === 0;
    emit(K_STAR, x, y, z,
      Math.cos(a) * sp + dx * 9 * s, 8 + rnd() * 9 * (0.5 + s), Math.sin(a) * sp + dz * 9 * s,
      (2.1 + rnd() * 1.1) * (0.75 + 0.7 * s), 0.5 + rnd() * 0.25 + 0.2 * s,
      yellow ? GOLD.r : c.r, yellow ? GOLD.g : c.g, yellow ? GOLD.b : c.b,
      rnd() * 6.28, (rnd() - 0.5) * 9);
  }
  ring(x, 0.32, z, c, 0.4, 1.2, 3 + 4.5 * s, 0.3 + 0.1 * s, true, 0.8);
}

/** Dust kicked up at the feet: `n` puffs, optionally thrown along (dx, dz). */
export function fxDust(x: number, z: number, n: number, speed = 5, dx = 0, dz = 0, size = 2.4) {
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2;
    const sp = speed * (0.5 + rnd() * 0.7);
    emit(K_PUFF, x + Math.cos(a) * 0.8, 0.5 + rnd() * 0.5, z + Math.sin(a) * 0.8,
      Math.cos(a) * sp * 0.5 + dx * speed, 1.2 + rnd() * 1.6, Math.sin(a) * sp * 0.5 + dz * speed,
      size * (0.8 + rnd() * 0.5), 0.42 + rnd() * 0.22, DUST.r, DUST.g, DUST.b);
  }
}

/** Landing: a ring of dust thrown outward plus a thin floor ring, sized by the impact. */
export function fxLand(x: number, z: number, strength: number) {
  const s = Math.max(0.2, Math.min(1.3, strength));
  const n = Math.round(4 + 3 * s);
  const a0 = rnd() * 6.28;
  for (let i = 0; i < n; i++) {
    const a = a0 + (i / n) * Math.PI * 2;
    const sp = 7 + 5 * s;
    emit(K_PUFF, x + Math.cos(a) * 1.6, 0.55, z + Math.sin(a) * 1.6, Math.cos(a) * sp, 1.2 + rnd() * 1.2, Math.sin(a) * sp,
      1.9 + 1.0 * s + rnd() * 0.5, 0.4 + rnd() * 0.15, DUST.r, DUST.g, DUST.b);
  }
  ring(x, 0.3, z, DUST, 0.5, 1.6, 3.6 + 2 * s, 0.3, true, 0.5);
}

/** Speed lines around a dashing hero, flying back along (dx, dz) (unit vector = travel direction). */
export function fxStreaks(x: number, y: number, z: number, dx: number, dz: number, c: THREE.Color, n = 6) {
  const ang = screenAngle(x, y, z, dx, 0, dz);
  for (let i = 0; i < n; i++) {
    // Spread across the hero's width, perpendicular to the travel direction.
    const side = (rnd() - 0.5) * 6.5;
    const back = rnd() * 4;
    const white = i % 3 === 0;
    emit(K_STREAK, x - dz * side - dx * back, y + (rnd() - 0.3) * 4.5, z + dx * side - dz * back,
      -dx * (8 + rnd() * 10), 0, -dz * (8 + rnd() * 10),
      6 + rnd() * 5, 0.22 + rnd() * 0.16,
      white ? 1 : c.r, white ? 1 : c.g, white ? 1 : c.b, ang);
  }
}

/** One soft blob left behind a boosted hero; call it a few times a second. */
export function fxTrail(x: number, y: number, z: number, c: THREE.Color, size = 2.6) {
  emit(K_SPARK, x + (rnd() - 0.5) * 1.2, y + (rnd() - 0.5) * 1.6, z + (rnd() - 0.5) * 1.2, 0, 1.5, 0, size, 0.34, c.r, c.g, c.b);
}

/** Knock-out: the big one, in the player's colour. */
export function fxKO(x: number, z: number, c: THREE.Color) {
  const y = 3;
  emit(K_GLINT, x, y, z, 0, 0, 0, 15, 0.16, 1, 1, 0.9); // flash flare
  emit(K_RING, x, y, z, 0, 0, 0, 18, 0.36, c.r, c.g, c.b);
  for (let i = 0; i < 20; i++) {
    const a = rnd() * Math.PI * 2;
    const sp = rnd() * 20 + 9;
    emit(K_SPARK, x, y, z, Math.cos(a) * sp, rnd() * 20 + 8, Math.sin(a) * sp, 0.9 + rnd() * 0.8, 0.6 + rnd() * 0.35, c.r, c.g, c.b);
  }
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + rnd() * 0.5;
    const sp = 11 + rnd() * 8;
    const yellow = i % 2 === 0;
    emit(K_STAR, x, y, z, Math.cos(a) * sp, 14 + rnd() * 10, Math.sin(a) * sp, 3.2 + rnd() * 1.4, 0.8 + rnd() * 0.3,
      yellow ? GOLD.r : c.r, yellow ? GOLD.g : c.g, yellow ? GOLD.b : c.b, rnd() * 6.28, (rnd() - 0.5) * 10);
  }
  for (let i = 0; i < 12; i++) {
    const a = rnd() * Math.PI * 2;
    const sp = 5 + rnd() * 9;
    const white = i % 4 === 0;
    emit(K_CONFETTI, x, y + 1, z, Math.cos(a) * sp, 18 + rnd() * 12, Math.sin(a) * sp, 1.5 + rnd() * 0.7, 1.1 + rnd() * 0.5,
      white ? 1 : c.r, white ? 1 : c.g, white ? 1 : c.b, rnd() * 6.28, (rnd() - 0.5) * 14);
  }
  ring(x, 0.34, z, c, 0.15, 2, 10, 0.48, false, 0.85);
  ring(x, 0.36, z, WHITE, 0, 1.5, 7, 0.34, true, 0.8);
}

/** Pickup / power-up sparkle: glints rising around the hero (gold + player colour). */
export function fxSparkle(x: number, y: number, z: number, c: THREE.Color, n = 6, spread = 2.6) {
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2;
    const r = spread * (0.5 + rnd() * 0.6);
    const gold = i % 2 === 0;
    emit(K_GLINT, x + Math.cos(a) * r, y + (rnd() - 0.4) * 3, z + Math.sin(a) * r, Math.cos(a) * 2, 9 + rnd() * 7, Math.sin(a) * 2,
      2.6 + rnd() * 1.6, 0.5 + rnd() * 0.3, gold ? GOLD.r : c.r, gold ? GOLD.g : c.g, gold ? GOLD.b : c.b);
  }
}

/** A power-up landed on a hero: sparkle plus a rising floor ring in its colour. */
export function fxPower(x: number, y: number, z: number, c: THREE.Color) {
  fxSparkle(x, y, z, c, 8, 3);
  ring(x, 0.32, z, c, 0.2, 5.5, 2.4, 0.4, false, 0.85); // ring closes IN on the hero
  emit(K_RING, x, y, z, 0, 0, 0, 12, 0.3, c.r, c.g, c.b);
}

/** Respawn: a beam of light in the player's colour drops on the spot. */
export function fxBeam(x: number, z: number, c: THREE.Color) {
  const b = beams[beamHead];
  beamHead = (beamHead + 1) % BEAMS;
  b.t = 1;
  (b.mat.uniforms.uCol.value as THREE.Color).copy(c);
  b.mesh.position.set(x, 0.1, z);
  b.mesh.visible = true;
  ring(x, 0.33, z, c, 0.3, 1.2, 6.5, 0.5, false, 0.9);
  for (let i = 0; i < 7; i++) {
    const a = rnd() * Math.PI * 2;
    emit(K_GLINT, x + Math.cos(a) * 2.2, 0.8 + rnd() * 2, z + Math.sin(a) * 2.2, 0, 12 + rnd() * 10, 0, 2.4 + rnd() * 1.4, 0.6 + rnd() * 0.3, c.r, c.g, c.b);
  }
}

/** Ability fired / ability ready: a quick ring pulse at the feet in the player's colour. */
export function fxPulse(x: number, z: number, c: THREE.Color, big: boolean) {
  if (big) {
    ring(x, 0.34, z, c, 0.25, 2.4, 9.5, 0.34, false, 0.9);
    ring(x, 0.36, z, WHITE, 0, 2, 6.5, 0.26, true, 0.8);
  } else {
    ring(x, 0.34, z, c, 0.45, 5, 3.1, 0.38, true, 0.9);
  }
}

/** Frozen solid: icy shards + a pale ring. */
export function fxFrost(x: number, y: number, z: number) {
  for (let i = 0; i < 7; i++) {
    const a = rnd() * Math.PI * 2;
    const sp = 5 + rnd() * 6;
    emit(K_GLINT, x, y, z, Math.cos(a) * sp, 6 + rnd() * 8, Math.sin(a) * sp, 2.6 + rnd() * 1.4, 0.5 + rnd() * 0.25, ICE.r, ICE.g, ICE.b);
  }
  ring(x, 0.32, z, ICE, 0.3, 1.5, 6, 0.36, false, 0.85);
}

/** Confetti fountain in `c` (winner's celebration). */
export function fxConfetti(x: number, y: number, z: number, c: THREE.Color, n = 12) {
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2;
    const sp = 4 + rnd() * 9;
    const m = i % 3;
    emit(K_CONFETTI, x, y, z, Math.cos(a) * sp, 16 + rnd() * 12, Math.sin(a) * sp, 1.4 + rnd() * 0.7, 1.3 + rnd() * 0.6,
      m === 0 ? 1 : m === 1 ? GOLD.r : c.r, m === 0 ? 1 : m === 1 ? GOLD.g : c.g, m === 0 ? 1 : m === 1 ? GOLD.b : c.b,
      rnd() * 6.28, (rnd() - 0.5) * 14);
  }
}

/**
 * Pinned sprite: a slot a hero owns and re-positions every frame (dizzy stars
 * circling the head, frost twinkles). `slot` is 0..PIN-1; size 0 hides it.
 */
export function fxPin(slot: number, x: number, y: number, z: number, size: number, kind: number, r: number, g: number, b: number, angle = 0) {
  if (slot < 0 || slot >= PIN) return;
  const j3 = slot * 3, j4 = slot * 4;
  const was = aux[j4] > 0;
  pos[j3] = x; pos[j3 + 1] = y; pos[j3 + 2] = z;
  col[j3] = r; col[j3 + 1] = g; col[j3 + 2] = b;
  aux[j4] = size; aux[j4 + 1] = 1; aux[j4 + 2] = kind; aux[j4 + 3] = angle;
  if (size > 0 && !was) { pinned++; colAttr.needsUpdate = true; }
  else if (size <= 0 && was) pinned = Math.max(0, pinned - 1);
  if (size > 0 || was) { posAttr.needsUpdate = true; auxAttr.needsUpdate = true; colAttr.needsUpdate = true; }
}
