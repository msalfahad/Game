import * as THREE from 'three';

// Hit / KO burst effect shared by the offline match and the online controllers.
//
// It used to be up to 22 separate cube meshes per burst, each with a brand-new
// BoxGeometry and material that were never disposed. Now every burst in a match
// draws from ONE pooled Points object (one draw call, one program) plus a small
// pool of ground shock rings. Nothing is allocated per burst or per frame: all
// state lives in typed arrays that are reused ring-buffer style.
//
// A burst is: candy-coloured round sparks with a hot core that arc and shrink,
// a few white four-point glints, and a ring that snaps outward on the floor so
// the hit position reads even on a 390 px wide screen.

const MAX = 192; // live sparks across all bursts; the oldest are recycled first
const RINGS = 6;
const GRAVITY = 40;

const pos = new Float32Array(MAX * 3);
const col = new Float32Array(MAX * 3);
const aux = new Float32Array(MAX * 3); // x = size in world units, y = life 1..0, z = kind (0 spark, 1 glint)
const vel = new Float32Array(MAX * 3);
const size0 = new Float32Array(MAX);
const decay = new Float32Array(MAX);
let head = 0;
let live = 0;

const geo = new THREE.BufferGeometry();
const posAttr = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
const colAttr = new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage);
const auxAttr = new THREE.BufferAttribute(aux, 3).setUsage(THREE.DynamicDrawUsage);
geo.setAttribute('position', posAttr);
geo.setAttribute('color', colAttr);
geo.setAttribute('aux', auxAttr);

const mat = new THREE.ShaderMaterial({
  uniforms: { uHalfH: { value: 400 } },
  transparent: true,
  depthWrite: false,
  vertexShader: /* glsl */ `
    attribute vec3 color;
    attribute vec3 aux;
    uniform float uHalfH;
    varying vec3 vCol;
    varying vec2 vAux;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mv;
      // World-unit size -> pixels (dead sparks have size 0 and are skipped).
      gl_PointSize = aux.x * projectionMatrix[1][1] * uHalfH / max(0.1, -mv.z);
      vCol = color;
      vAux = aux.yz;
    }
  `,
  fragmentShader: /* glsl */ `
    varying vec3 vCol;
    varying vec2 vAux;
    void main() {
      vec2 p = gl_PointCoord * 2.0 - 1.0;
      float d = length(p);
      float a;
      vec3 c;
      if (vAux.y > 0.5) {
        // Four-point glint: bright core + thin cross arms.
        vec2 q = abs(p);
        float arms = (1.0 - smoothstep(0.0, 0.07, q.x * q.y)) * (1.0 - smoothstep(0.55, 1.0, d));
        float core = 1.0 - smoothstep(0.1, 0.3, d);
        a = max(arms, core) * vAux.x;
        c = mix(vCol, vec3(1.0), 0.75);
      } else {
        // Round spark: hot centre, colour body, slightly darker edge so it
        // reads on pale ice as well as on dark neon floors.
        a = 1.0 - smoothstep(0.78, 1.0, d);
        c = mix(vCol, vec3(1.0), (1.0 - smoothstep(0.0, 0.6, d)) * 0.75);
        c *= 1.0 - 0.35 * smoothstep(0.55, 0.9, d);
      }
      if (a < 0.02) discard;
      gl_FragColor = vec4(c, a);
    }
  `,
});

const points = new THREE.Points(geo, mat);
points.frustumCulled = false; // positions move every frame; the pool is tiny
points.renderOrder = 5;
points.onBeforeRender = (renderer) => {
  // The scene is drawn into the post-fx target, whose height can differ from
  // the canvas (separate pixel-ratio caps), so read the live target.
  const rt = renderer.getRenderTarget();
  mat.uniforms.uHalfH.value = (rt ? rt.height : renderer.domElement.height) * 0.5;
};

const ringGeo = new THREE.RingGeometry(0.8, 1, 40);
ringGeo.rotateX(-Math.PI / 2);
const rings: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; t: number }[] = [];
for (let i = 0; i < RINGS; i++) {
  const m = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false });
  const mesh = new THREE.Mesh(ringGeo, m);
  mesh.visible = false;
  mesh.renderOrder = 4;
  rings.push({ mesh, mat: m, t: 0 });
}
let ringHead = 0;

const tmpCol = new THREE.Color();
const WHITE = new THREE.Color(1, 1, 1);

function attach(scene: THREE.Scene) {
  if (points.parent === scene) return;
  // New match (the scene was cleared): start from an empty pool.
  for (let i = 0; i < MAX; i++) { aux[i * 3] = 0; aux[i * 3 + 1] = 0; }
  live = 0;
  auxAttr.needsUpdate = true;
  scene.add(points);
  for (const r of rings) { r.t = 0; r.mesh.visible = false; scene.add(r.mesh); }
}

function spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, kind: number, r: number, g: number, b: number) {
  const i = head;
  head = (head + 1) % MAX;
  const j = i * 3;
  if (aux[j + 1] <= 0) live++;
  pos[j] = x; pos[j + 1] = y; pos[j + 2] = z;
  vel[j] = vx; vel[j + 1] = vy; vel[j + 2] = vz;
  col[j] = r; col[j + 1] = g; col[j + 2] = b;
  size0[i] = size;
  decay[i] = 1 / life;
  aux[j] = size; aux[j + 1] = 1; aux[j + 2] = kind;
}

/** Spawn a burst of `n` sparks at (x, z) in colour `colr` (CSS colour string). */
export function fxBurst(scene: THREE.Scene, x: number, z: number, colr: string, n = 16) {
  attach(scene);
  tmpCol.set(colr);
  const r = tmpCol.r, g = tmpCol.g, b = tmpCol.b;
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = Math.random() * 16 + 7;
    spawn(x, 2, z, Math.cos(a) * sp, Math.random() * 14 + 7, Math.sin(a) * sp, 1.5 + Math.random() * 1.1, 0.55 + Math.random() * 0.25, 0, r, g, b);
  }
  // A few slower white glints that hang in the air a moment longer.
  const glints = Math.max(3, n >> 2);
  for (let i = 0; i < glints; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = Math.random() * 7 + 3;
    spawn(x, 2.5, z, Math.cos(a) * sp, Math.random() * 10 + 9, Math.sin(a) * sp, 3.2 + Math.random() * 1.4, 0.5 + Math.random() * 0.2, 1, r, g, b);
  }
  colAttr.needsUpdate = true;
  const ring = rings[ringHead];
  ringHead = (ringHead + 1) % RINGS;
  ring.t = 1;
  ring.mat.color.copy(tmpCol).lerp(WHITE, 0.35);
  ring.mesh.position.set(x, 0.35, z);
  ring.mesh.scale.setScalar(1.5);
  ring.mesh.visible = true;
}

/** Advance every live spark and ring. Call once per frame with the game dt. */
export function fxTick(dt: number) {
  if (dt <= 0) return;
  if (live > 0) {
    let alive = 0;
    for (let i = 0; i < MAX; i++) {
      const j = i * 3;
      let life = aux[j + 1];
      if (life <= 0) continue;
      life -= dt * decay[i];
      if (life <= 0) { aux[j] = 0; aux[j + 1] = 0; continue; }
      alive++;
      vel[j + 1] -= GRAVITY * dt * (aux[j + 2] > 0.5 ? 0.45 : 1);
      pos[j] += vel[j] * dt;
      pos[j + 1] += vel[j + 1] * dt;
      pos[j + 2] += vel[j + 2] * dt;
      aux[j] = size0[i] * (0.35 + 0.65 * life);
      aux[j + 1] = life;
    }
    live = alive;
    posAttr.needsUpdate = true;
    auxAttr.needsUpdate = true;
  }
  for (let i = 0; i < RINGS; i++) {
    const r = rings[i];
    if (r.t <= 0) continue;
    r.t -= dt * 2.8;
    if (r.t <= 0) { r.mesh.visible = false; continue; }
    const k = 1 - r.t;
    r.mesh.scale.setScalar(1.5 + (1 - (1 - k) * (1 - k)) * 8.5);
    r.mat.opacity = 0.85 * r.t;
  }
}
