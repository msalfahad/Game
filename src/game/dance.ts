import * as THREE from 'three';
import { fadeFrom, fadeApply, type Rig } from './charanim';
import { DANCES, type DanceDef, type PoseSpec } from '../data/dances';

// Winner dances. A dance is DATA (src/data/dances.ts): a looping, beat-timed
// list of key poses. This file turns a key pose into bone rotations in a way
// that holds on all eight body shapes:
//
//   - everything is posed in MODEL space (x = the hero's left, y = up,
//     z = forward), never in a bone's own axes: the rigs disagree about those;
//   - legs are solved from where the FEET should be (two-bone IK), so a hip
//     sway or a squat keeps both feet planted on the floor instead of sliding
//     or sinking, and distances are in leg lengths (short heroes take short steps);
//   - arms are aimed by direction, with the rest pose of each hero deciding how
//     far "arms down" must stay from a wide body, and hands never cross the
//     middle of the chest (a clap meets exactly there on every hero);
//   - spins, hops and side-steps of the whole hero are returned to the caller.

const DEG = Math.PI / 180;

// Channels of one pose. Angles in degrees, distances in % of the leg length.
//  0 hop  1 spin  2 x  3 z | 4-6 hips x y z  7-9 hips pitch yaw roll
// 10-12 chest pitch yaw roll | 13-15 head pitch yaw roll
// 16-19 left arm: lift, azimuth, forearm lift, forearm azimuth | 20-23 right arm
// 24-28 left foot: out, up, forward, toe pitch, toe-out | 29-33 right foot
const N = 34;
const GROUPS: [keyof PoseSpec, number, number][] = [
  ['h', 4, 3], ['hr', 7, 3], ['c', 10, 3], ['n', 13, 3], ['l', 16, 4], ['r', 20, 4], ['fl', 24, 5], ['fr', 29, 5],
];
/** Relaxed stand: knees soft, arms hanging a little forward. */
const NEUTRAL: PoseSpec = { h: [0, -3, 0], l: [16, 0, 10, 70], r: [16, 0, 10, 70] };
/** Channels that change sign when a pose is mirrored left-right. */
const FLIP = [1, 2, 4, 8, 9, 11, 12, 14, 15];

type Pose = Float32Array;
interface Key { at: number; p: Pose; e: string }
interface Compiled { spb: number; beats: number; bounce: number; keys: Key[] }

function fill(dst: Pose, s: PoseSpec | undefined) {
  if (!s) return;
  if (s.y !== undefined) dst[0] = s.y;
  if (s.spin !== undefined) dst[1] = s.spin;
  if (s.x !== undefined) dst[2] = s.x;
  if (s.z !== undefined) dst[3] = s.z;
  for (const [k, at, n] of GROUPS) {
    const a = s[k] as number[] | undefined;
    if (a) for (let i = 0; i < n && i < a.length; i++) dst[at + i] = a[i];
  }
}

function mirror(src: Pose): Pose {
  const m = new Float32Array(src);
  for (const i of FLIP) m[i] = -m[i];
  for (let i = 0; i < 4; i++) { m[16 + i] = src[20 + i]; m[20 + i] = src[16 + i]; }
  for (let i = 0; i < 5; i++) { m[24 + i] = src[29 + i]; m[29 + i] = src[24 + i]; }
  return m;
}

const compiled: Record<string, Compiled | null> = {};
function compile(id: string): Compiled | null {
  if (id in compiled) return compiled[id];
  const d: DanceDef | undefined = DANCES[id];
  if (!d) return (compiled[id] = null);
  const poses: Record<string, Pose> = {};
  const pose = (name: string): Pose => {
    if (poses[name]) return poses[name];
    let p: Pose;
    if (name.endsWith('~')) p = mirror(pose(name.slice(0, -1)));
    else {
      p = new Float32Array(N);
      fill(p, NEUTRAL);
      fill(p, d.base);
      fill(p, d.poses[name]);
    }
    return (poses[name] = p);
  };
  const keys: Key[] = d.keys.map(([at, name, e, over]) => {
    let p = pose(name);
    if (over) fill((p = new Float32Array(p)), over);
    return { at, p, e: e ?? '' };
  });
  if (keys[keys.length - 1].at < d.beats) keys.push({ at: d.beats, p: keys[0].p, e: '' });
  return (compiled[id] = { spb: 60 / d.bpm, beats: d.beats, bounce: d.bounce ?? 0, keys });
}

function ease(u: number, e: string): number {
  switch (e) {
    case 'l': return u;
    case 'i': return u * u;
    case 's': { const v = 1 - u; return 1 - v * v * v; } // snap: fast, then settle
    case 'o': { const v = u - 1; return 1 + 2.70158 * v * v * v + 1.70158 * v * v; } // overshoot
    default: return u * u * (3 - 2 * u);
  }
}

const cur = new Float32Array(N);
function sample(c: Compiled, t: number) {
  const beat = ((t / c.spb) % c.beats + c.beats) % c.beats;
  const ks = c.keys;
  let i = 0;
  while (i < ks.length - 2 && ks[i + 1].at <= beat) i++;
  const a = ks[i], b = ks[i + 1];
  const u = ease(Math.min(1, Math.max(0, (beat - a.at) / Math.max(1e-4, b.at - a.at))), b.e);
  for (let k = 0; k < N; k++) cur[k] = a.p[k] + (b.p[k] - a.p[k]) * u;
  // The groove: knees dip on every beat, on top of whatever the keys do.
  if (c.bounce) cur[5] -= c.bounce * (0.5 + 0.5 * Math.cos(beat * Math.PI * 2));
}

// --- the skeleton, measured once per hero instance -------------------------------
const NAMES = [
  'Hips', 'Spine02', 'Spine01', 'Spine', 'neck', 'Head',
  'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand',
  'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'RightUpLeg', 'RightLeg', 'RightFoot',
];
const PARENT = [-1, 0, 1, 2, 3, 4, 3, 6, 7, 8, 3, 10, 11, 12, 0, 14, 15, 0, 17, 18];
const B = NAMES.length;

interface Kit {
  b: (THREE.Bone | undefined)[];
  /** Rest rotation / position of every bone in model space, and the rotation inverted. */
  rw: THREE.Quaternion[]; rwi: THREE.Quaternion[]; rp: THREE.Vector3[];
  /** How far each bone is turned from rest right now (model space). */
  d: THREE.Quaternion[];
  /** Hips' parent: rotation (inverted) and scale, to turn a model-space offset into a hips position. */
  aqi: THREE.Quaternion; as: number;
  leg: number;
  /** Per side (0 left, 1 right): segment lengths, rest directions, rest leg frames (inverted). */
  l1: number[]; l2: number[]; la: number[]; lf: number[];
  dArm: THREE.Vector3[]; dFore: THREE.Vector3[];
  qThigh: THREE.Quaternion[]; qShin: THREE.Quaternion[];
  /** Extra lift (degrees) a low arm needs to stay clear of a wide body. */
  clear: number;
}
const kits = new WeakMap<Rig, Kit | null>();

const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4();
const _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _qp = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const _n = new THREE.Vector3(), _t1 = new THREE.Vector3(), _t2 = new THREE.Vector3(), _hj = new THREE.Vector3();
const _bx = new THREE.Vector3(), _bz = new THREE.Vector3();
const FWD = new THREE.Vector3(0, 0, 1);

/** Rotation whose Y axis is `y` and whose Z axis leans toward `ref`. */
function frame(out: THREE.Quaternion, y: THREE.Vector3, ref: THREE.Vector3) {
  _bx.crossVectors(y, ref).normalize();
  _bz.crossVectors(_bx, y);
  return out.setFromRotationMatrix(_m2.makeBasis(_bx, y, _bz));
}

function buildKit(rig: Rig): Kit | null {
  const b = NAMES.map((n) => rig.bones[n] as THREE.Bone | undefined);
  const hips = b[0];
  if (!hips || !hips.parent || [7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19].some((i) => !b[i])) return null;
  // Hips' parent (the armature) in model space.
  const arm = new THREE.Matrix4();
  for (let o: THREE.Object3D | null = hips.parent; o && o !== rig.root; o = o.parent) { o.updateMatrix(); arm.premultiply(o.matrix); }
  const aq = new THREE.Quaternion();
  arm.decompose(_p, aq, _s);
  const world: THREE.Matrix4[] = [];
  const rw: THREE.Quaternion[] = [], rp: THREE.Vector3[] = [];
  for (let i = 0; i < B; i++) {
    const bone = b[i], parent = PARENT[i] < 0 ? arm : world[PARENT[i]];
    const w = parent.clone();
    if (bone) {
      // Other bones may sit between two of ours: walk up to the one we know.
      const stop = PARENT[i] < 0 ? hips.parent : b[PARENT[i]] ?? null;
      const chain: THREE.Object3D[] = [];
      for (let o: THREE.Object3D | null = bone; o && o !== stop; o = o.parent) chain.unshift(o);
      for (const o of chain) {
        const rest = o === hips ? rig.hipsRest : o.position;
        w.multiply(_m.compose(rest, rig.rest[o.name] ?? o.quaternion, o.scale));
      }
    }
    world.push(w);
    const q = new THREE.Quaternion(), p = new THREE.Vector3();
    w.decompose(p, q, _s);
    rw.push(q); rp.push(p);
  }
  const k: Kit = {
    b, rw, rwi: rw.map((q) => q.clone().invert()), rp, d: rw.map(() => new THREE.Quaternion()),
    aqi: aq.clone().invert(), as: _s.setFromMatrixScale(arm).y || 1, leg: 1,
    l1: [], l2: [], la: [], lf: [], dArm: [], dFore: [], qThigh: [], qShin: [], clear: 0,
  };
  let lift = 0;
  for (let s = 0; s < 2; s++) {
    const A = 7 + s * 4, L = 14 + s * 3;
    k.dArm.push(new THREE.Vector3().subVectors(rp[A + 1], rp[A]));
    k.dFore.push(new THREE.Vector3().subVectors(rp[A + 2], rp[A + 1]));
    k.la.push(k.dArm[s].length()); k.lf.push(k.dFore[s].length());
    k.dArm[s].normalize(); k.dFore[s].normalize();
    lift += Math.acos(Math.min(1, -k.dArm[s].y)) / DEG / 2;
    const thigh = new THREE.Vector3().subVectors(rp[L + 1], rp[L]), shin = new THREE.Vector3().subVectors(rp[L + 2], rp[L + 1]);
    k.l1.push(thigh.length()); k.l2.push(shin.length());
    k.qThigh.push(frame(new THREE.Quaternion(), thigh.normalize(), FWD).invert());
    k.qShin.push(frame(new THREE.Quaternion(), shin.normalize(), FWD).invert());
  }
  k.leg = (k.l1[0] + k.l2[0] + k.l1[1] + k.l2[1]) / 2;
  k.clear = Math.max(0, lift - 28);
  return k;
}

/** Turn bone `i` by `D` (model space) from its rest pose. */
function put(k: Kit, i: number, D: THREE.Quaternion) {
  k.d[i].copy(D);
  const bone = k.b[i];
  if (!bone) return;
  const p = PARENT[i];
  if (p < 0) _q3.copy(k.aqi);
  else _q3.copy(k.rwi[p]).multiply(_qp.copy(k.d[p]).invert());
  bone.quaternion.copy(_q3).multiply(k.d[i]).multiply(k.rw[i]);
}
const rotOf = (pitch: number, yaw: number, roll: number) => _q.setFromEuler(_e.set(pitch * DEG, yaw * DEG, roll * DEG));

export interface DanceRoot { x: number; y: number; z: number; yaw: number }
const ROOT: DanceRoot = { x: 0, y: 0, z: 0, yaw: 0 };

/** True if `id` names a dance. */
export function hasDance(id: string | undefined): id is string {
  return !!id && !!compile(id);
}

/** The system (or browser) asks for less motion: winners strike the old cheer pose instead of dancing. */
export function reducedMotion(): boolean {
  try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

/**
 * Pose `rig` for second `t` of dance `id`. Returns how the WHOLE hero should be
 * moved (in the units of the model's parent; yaw in radians) — or null if the
 * dance or the skeleton is unknown: the caller then uses a plain pose.
 */
export function poseDance(rig: Rig, id: string, t: number): DanceRoot | null {
  const dance = compile(id);
  let k = kits.get(rig);
  if (k === undefined) kits.set(rig, (k = buildKit(rig)));
  if (!dance || !k) return null;
  sample(dance, t);
  const c = cur, L = k.leg;
  for (let i = 0; i < rig.list.length; i++) rig.list[i].quaternion.copy(rig.restList[i]);

  // Hips, spine (the chest turn is shared by its three bones), neck and head.
  put(k, 0, rotOf(c[7], c[8], c[9]));
  _p.set(c[4], c[5], c[6]).multiplyScalar(L / 100);
  const hipsPos = _d.copy(k.rp[0]).add(_p);
  k.b[0]!.position.copy(rig.hipsRest).add(_p.applyQuaternion(k.aqi).divideScalar(k.as));
  for (let i = 1; i <= 3; i++) put(k, i, _q2.copy(k.d[i - 1]).multiply(rotOf(c[10] / 3, c[11] / 3, c[12] / 3)));
  put(k, 4, _q2.copy(k.d[3]).multiply(rotOf(c[13] * 0.4, c[14] * 0.4, c[15] * 0.4)));
  put(k, 5, _q2.copy(k.d[4]).multiply(rotOf(c[13] * 0.6, c[14] * 0.6, c[15] * 0.6)));

  for (let s = 0; s < 2; s++) {
    const side = s ? -1 : 1;
    // --- arm: shoulder follows the chest, upper arm and forearm aim where the pose says
    const A = 6 + s * 4, o = 16 + s * 4, chest = k.d[3];
    k.d[A].copy(chest);
    const lift = (c[o] + k.clear * Math.max(0, 1 - c[o] / 80)) * DEG, az = c[o + 1] * DEG;
    _t1.set(side * Math.sin(lift) * Math.cos(az), -Math.cos(lift), Math.sin(lift) * Math.sin(az));
    const l2 = c[o + 2] * DEG, az2 = c[o + 3] * DEG;
    _t2.set(side * Math.sin(l2) * Math.cos(az2), -Math.cos(l2), Math.sin(l2) * Math.sin(az2));
    // A hand never crosses the middle of the chest: the forearm is turned out until it stops there.
    const reach = (side * k.rp[A + 1].x + side * _t1.x * k.la[s] - 0.04 * L) / k.lf[s];
    if (side * _t2.x < -reach) {
      const x = Math.min(0.98, Math.max(-0.98, -reach)), f = Math.sqrt((1 - x * x) / Math.max(1e-6, 1 - _t2.x * _t2.x));
      _t2.set(side * x, _t2.y * f, _t2.z * f);
    }
    _t1.applyQuaternion(chest);
    _t2.applyQuaternion(chest);
    put(k, A + 1, _q.setFromUnitVectors(_a.copy(k.dArm[s]).applyQuaternion(chest), _t1).multiply(chest));
    put(k, A + 2, _q.setFromUnitVectors(_a.copy(k.dFore[s]).applyQuaternion(k.d[A + 1]), _t2).multiply(k.d[A + 1]));
    k.d[A + 3].copy(k.d[A + 2]);

    // --- leg: from the hip joint to where the ankle should be
    const G = 14 + s * 3, f = 24 + s * 5;
    _hj.subVectors(k.rp[G], k.rp[0]).applyQuaternion(k.d[0]).add(hipsPos);
    _a.copy(k.rp[G + 2]);
    _a.x = side * Math.max(0.07 * L, side * _a.x + c[f] * L / 100);
    _a.y += c[f + 1] * L / 100;
    _a.z += c[f + 2] * L / 100;
    const l1 = k.l1[s], l2b = k.l2[s];
    _b.subVectors(_a, _hj);
    const len = Math.min((l1 + l2b) * 0.999, Math.max(Math.abs(l1 - l2b) + 0.01, _b.length()));
    _b.normalize();
    // The knee points forward, a little outward, and follows the toes.
    const ky = (14 + c[f + 4] * 0.7) * DEG * side + c[8] * 0.5 * DEG;
    _n.set(Math.sin(ky), 0.3, Math.cos(ky));
    _n.addScaledVector(_b, -_n.dot(_b)).normalize();
    const ca = Math.min(1, Math.max(-1, (l1 * l1 + len * len - l2b * l2b) / (2 * l1 * len)));
    _c.copy(_b).multiplyScalar(l1 * ca).addScaledVector(_n, l1 * Math.sqrt(1 - ca * ca)); // hip -> knee
    _t1.copy(_c).normalize();
    _t2.copy(_b).multiplyScalar(len).sub(_c).normalize(); // knee -> ankle
    put(k, G, frame(_q, _t1, _n).multiply(k.qThigh[s]));
    put(k, G + 1, frame(_q, _t2, _n).multiply(k.qShin[s]));
    // Feet stay flat to the floor whatever the legs do; a pose may pitch the toes or turn them out.
    put(k, G + 2, rotOf(c[f + 3], side * c[f + 4], 0));
  }

  const sc = rig.root.scale.y * L / 100;
  ROOT.x = c[2] * sc; ROOT.y = c[0] * sc; ROOT.z = c[3] * sc; ROOT.yaw = c[1] * DEG;
  return ROOT;
}

/** poseDance with the same short cross-fade the other hero states use (in-match heroes). */
export function poseDanceBlended(rig: Rig, id: string, t: number, dt: number): DanceRoot | null {
  fadeFrom(rig, 'dance2');
  const r = poseDance(rig, id, t);
  if (r) fadeApply(rig, dt, 0.2);
  return r;
}
