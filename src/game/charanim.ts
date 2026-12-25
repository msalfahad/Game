import * as THREE from 'three';

// Procedural skeletal animation for the rigged 3D heroes. Meshy exports the
// characters rigged (standard humanoid skeleton) but with only a static rest
// pose — no walk/run/etc. clips. Rather than ship baked clips (which we can't
// generate here), we drive the bones directly: leg + arm swings for locomotion,
// a hip bounce, spine lean, a jump tuck, a celebration dance and a wave.
//
// The rig uses Mixamo-style names: Hips, {Left,Right}{UpLeg,Leg,Foot},
// Spine/Spine01/Spine02, {Left,Right}{Shoulder,Arm,ForeArm,Hand}, neck, Head.
// Poses are applied RELATIVE to each bone's captured rest orientation, so any
// hero whose rig matches these names animates; bones that are missing are
// simply skipped.

const WANT = [
  'Hips', 'Spine', 'Spine01', 'Spine02', 'neck', 'Head',
  'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'RightUpLeg', 'RightLeg', 'RightFoot',
  'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand',
  'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand',
];

export interface Rig {
  /** The model the bones belong to (the dances pose in its space). */
  root: THREE.Object3D;
  bones: Record<string, THREE.Bone>;
  rest: Record<string, THREE.Quaternion>;
  hipsRestY: number;
  /** Rest position of the hips (a dance also moves them sideways; every pose starts from here). */
  hipsRest: THREE.Vector3;
  /** Same bones as flat lists (no per-frame object iteration). */
  list: THREE.Bone[];
  restList: THREE.Quaternion[];
  // Cross-fade between states (poseRigBlended): the pose the fade started from.
  from: THREE.Quaternion[];
  fromHipsY: number;
  state: AnimState | '' | 'dance2';
  blend: number;
}

export type AnimState =
  | 'idle' | 'walk' | 'run' | 'sidewalk' | 'jump' | 'dance' | 'wave' | 'sit' | 'sitcheer' | 'fall'
  // Reactions and podium poses (round 2).
  | 'hit' | 'dizzy' | 'frozen' | 'cast' | 'cheer' | 'clap' | 'defeat';

/** Find the animatable bones on a cloned model and snapshot their rest pose. */
export function buildRig(model: THREE.Object3D): Rig | null {
  const bones: Record<string, THREE.Bone> = {};
  const rest: Record<string, THREE.Quaternion> = {};
  model.traverse((o: THREE.Object3D) => {
    const b = o as THREE.Bone;
    if (b.isBone && WANT.includes(b.name) && !bones[b.name]) {
      bones[b.name] = b;
      rest[b.name] = b.quaternion.clone();
    }
  });
  if (!bones['Hips'] || !bones['LeftUpLeg'] || !bones['RightUpLeg']) return null;
  const list = Object.keys(bones).map((k) => bones[k]);
  return {
    root: model, bones, rest, hipsRestY: bones['Hips'].position.y, hipsRest: bones['Hips'].position.clone(),
    list, restList: list.map((b) => rest[b.name]), from: list.map((b) => b.quaternion.clone()),
    fromHipsY: bones['Hips'].position.y, state: '', blend: 1,
  };
}

const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();

/**
 * poseRig with a short cross-fade whenever the state changes, so a hero eases
 * from a run into a jump tuck, a hit recoil or a dizzy sway instead of
 * snapping. Costs one slerp per bone only while a fade is running.
 * @param dt   real seconds since the last call (drives the fade)
 * @param fade fade length in seconds
 */
export function poseRigBlended(rig: Rig, state: AnimState, phase: number, t: number, amt: number, dt: number, fade = 0.14) {
  fadeFrom(rig, state);
  poseRig(rig, state, phase, t, amt);
  fadeApply(rig, dt, fade);
}

/** Cross-fade, step 1 (before posing): remember the pose on screen when the state changes. */
export function fadeFrom(rig: Rig, state: Rig['state']) {
  const hips = rig.bones['Hips'];
  if (state !== rig.state) {
    if (rig.state !== '') {
      for (let i = 0; i < rig.list.length; i++) rig.from[i].copy(rig.list[i].quaternion);
      rig.fromHipsY = hips.position.y;
      rig.blend = 0;
    }
    rig.state = state;
  }
}

/** Cross-fade, step 2 (after posing): ease from the remembered pose into the new one. */
export function fadeApply(rig: Rig, dt: number, fade: number) {
  const hips = rig.bones['Hips'];
  if (rig.blend < 1) {
    rig.blend = Math.min(1, rig.blend + dt / fade);
    const w = rig.blend * rig.blend * (3 - 2 * rig.blend);
    for (let i = 0; i < rig.list.length; i++) {
      const b = rig.list[i];
      _q2.copy(b.quaternion);
      b.quaternion.copy(rig.from[i]).slerp(_q2, w);
    }
    hips.position.y = rig.fromHipsY + (hips.position.y - rig.fromHipsY) * w;
  }
}

/** bone.quaternion = rest · euler(x,y,z). No-op if the bone is absent. */
function rot(rig: Rig, name: string, x: number, y: number, z: number) {
  const b = rig.bones[name];
  if (!b) return;
  b.quaternion.copy(rig.rest[name]).multiply(_q.setFromEuler(_e.set(x, y, z)));
}

/**
 * Pose the whole skeleton for a state.
 * @param phase locomotion phase in radians (advance with distance travelled)
 * @param t     elapsed seconds (idle breathing / dance timing)
 * @param amt   0..1 blend strength (eases motion in/out)
 */
export function poseRig(rig: Rig, state: AnimState, phase: number, t: number, amt = 1) {
  const hips = rig.bones['Hips'];
  const s = Math.sin(phase);
  const s2 = Math.sin(phase * 2);
  // Start every pose from the rest pose: a state only writes the bones it
  // animates, so without this a bone kept whatever the previous state left on
  // it (knees stayed bent after a jump that landed into idle).
  for (let i = 0; i < rig.list.length; i++) rig.list[i].quaternion.copy(rig.restList[i]);
  if (hips) hips.position.copy(rig.hipsRest);

  switch (state) {
    case 'walk':
    case 'run': {
      const run = state === 'run';
      const k = (run ? 1 : 0.62) * amt; // run swings harder
      const c = Math.cos(phase);
      const lean = run ? 0.3 : 0.1;
      // Pelvis: twists with the stride, drops toward the swing leg, and bobs
      // twice a cycle — the biggest readability win for a natural walk.
      rot(rig, 'Hips', 0, s * 0.14 * k, c * 0.05 * k);
      if (hips) hips.position.y = rig.hipsRestY + Math.abs(s2) * 0.06 * (run ? 1.5 : 1);
      // Torso: forward lean + COUNTER-rotate the pelvis so the shoulders stay
      // squarer than the hips (contra-body motion), plus a little side bend.
      rot(rig, 'Spine02', lean * amt, -s * 0.14 * k, -c * 0.03 * k);
      rot(rig, 'Spine01', lean * 0.3 * amt, -s * 0.07 * k, 0);
      rot(rig, 'Spine', 0, -s * 0.05 * k, 0);
      // Head stabilises: counters the torso twist/lean so the gaze holds ahead.
      rot(rig, 'Head', -lean * 0.6 * amt, s * 0.1 * k, 0);
      // Legs: thigh swing (opposite), knee flex through swing + push-off.
      rot(rig, 'LeftUpLeg', s * 0.95 * k, 0, 0);
      rot(rig, 'RightUpLeg', -s * 0.95 * k, 0, 0);
      rot(rig, 'LeftLeg', (Math.max(0, -s) * 1.05 + Math.max(0, s) * 0.35) * k, 0, 0);
      rot(rig, 'RightLeg', (Math.max(0, s) * 1.05 + Math.max(0, -s) * 0.35) * k, 0, 0);
      // Ankles: toe lifts on the forward swing, points on push-off.
      rot(rig, 'LeftFoot', -s * 0.4 * k, 0, 0);
      rot(rig, 'RightFoot', s * 0.4 * k, 0, 0);
      // Arms: counter-swing to the legs, elbows flexing more on the forward
      // swing; a touch of outward flare so they clear the body.
      rot(rig, 'LeftArm', -s * 0.75 * k, 0, 0.12);
      rot(rig, 'RightArm', s * 0.75 * k, 0, -0.12);
      rot(rig, 'LeftForeArm', -(0.3 + Math.max(0, -s) * 0.55) * k, 0, 0);
      rot(rig, 'RightForeArm', -(0.3 + Math.max(0, s) * 0.55) * k, 0, 0);
      break;
    }
    case 'sidewalk': {
      // Facing forward, stepping sideways: thighs open/close laterally (Z),
      // arms held out a little for balance, gentle bob. No big fore/aft swing.
      rot(rig, 'LeftUpLeg', 0, 0, s * 0.5 * amt);
      rot(rig, 'RightUpLeg', 0, 0, s * 0.5 * amt);
      rot(rig, 'LeftLeg', Math.abs(Math.min(0, s)) * 0.5 * amt, 0, 0);
      rot(rig, 'RightLeg', Math.abs(Math.max(0, s)) * 0.5 * amt, 0, 0);
      rot(rig, 'LeftArm', 0, 0, 0.3 + s * 0.15 * amt);
      rot(rig, 'RightArm', 0, 0, -0.3 - s * 0.15 * amt);
      rot(rig, 'Spine02', 0.05, 0, s * 0.05 * amt);
      if (hips) hips.position.y = rig.hipsRestY + Math.abs(s2) * 0.05;
      break;
    }
    case 'jump': {
      // Airborne tuck: knees up, arms thrown up.
      rot(rig, 'LeftUpLeg', -0.6 * amt, 0, 0.1);
      rot(rig, 'RightUpLeg', -0.6 * amt, 0, -0.1);
      rot(rig, 'LeftLeg', 0.9 * amt, 0, 0);
      rot(rig, 'RightLeg', 0.9 * amt, 0, 0);
      rot(rig, 'LeftArm', -2.1 * amt, 0, 0.2);
      rot(rig, 'RightArm', -2.1 * amt, 0, -0.2);
      rot(rig, 'LeftForeArm', -0.4, 0, 0);
      rot(rig, 'RightForeArm', -0.4, 0, 0);
      rot(rig, 'Spine02', -0.12 * amt, 0, 0);
      break;
    }
    case 'dance': {
      // Celebration groove: bounce on the beat, hips circle, arms pump
      // overhead out of phase, knees lift alternately, head bobs.
      const beat = t * 6;
      const b = Math.sin(beat);
      const b2 = Math.sin(beat + Math.PI / 2);
      const bounce = Math.abs(Math.sin(beat)); // two dips per beat
      rot(rig, 'Hips', 0, b * 0.15, b * 0.14);
      rot(rig, 'Spine02', 0.06 + bounce * 0.05, -b * 0.18, -b * 0.1);
      rot(rig, 'Spine', 0, -b * 0.1, b * 0.05);
      // Arms punch up and alternate — right up while left dips and back.
      rot(rig, 'LeftArm', -2.35 + b2 * 0.6, 0, 0.35);
      rot(rig, 'RightArm', -2.35 - b2 * 0.6, 0, -0.35);
      rot(rig, 'LeftForeArm', -0.45 + b * 0.5, 0, 0);
      rot(rig, 'RightForeArm', -0.45 - b * 0.5, 0, 0);
      rot(rig, 'LeftHand', 0, 0, b * 0.5);
      rot(rig, 'RightHand', 0, 0, -b * 0.5);
      // Alternating knee lift with the beat.
      rot(rig, 'LeftUpLeg', Math.max(0, b) * 0.5, 0, 0.15);
      rot(rig, 'LeftLeg', Math.max(0, b) * 0.6, 0, 0);
      rot(rig, 'RightUpLeg', Math.max(0, -b) * 0.5, 0, -0.15);
      rot(rig, 'RightLeg', Math.max(0, -b) * 0.6, 0, 0);
      rot(rig, 'Head', bounce * 0.12, b * 0.22, 0);
      if (hips) hips.position.y = rig.hipsRestY + bounce * 0.16;
      break;
    }
    case 'wave': {
      // Right-hand wave (hand movement), left arm relaxed.
      const w = Math.sin(t * 7);
      rot(rig, 'RightArm', -2.3, 0, -0.2 + w * 0.05);
      rot(rig, 'RightForeArm', -0.3, w * 0.5, 0);
      rot(rig, 'RightHand', 0, 0, w * 0.4);
      rot(rig, 'LeftArm', 0.05, 0, 0.1);
      rot(rig, 'Spine02', 0, w * 0.05, 0);
      break;
    }
    case 'sit': {
      // Seated: thighs forward ~90°, knees bent, torso a touch back, hands on
      // the lap. The caller lowers the whole model onto the seat.
      rot(rig, 'LeftUpLeg', -1.5, 0, 0.12);
      rot(rig, 'RightUpLeg', -1.5, 0, -0.12);
      rot(rig, 'LeftLeg', 1.5, 0, 0);
      rot(rig, 'RightLeg', 1.5, 0, 0);
      rot(rig, 'Spine02', -0.12, 0, 0);
      rot(rig, 'LeftArm', 0.35, 0, 0.15);
      rot(rig, 'RightArm', 0.35, 0, -0.15);
      rot(rig, 'LeftForeArm', -0.5, 0, 0);
      rot(rig, 'RightForeArm', -0.5, 0, 0);
      rot(rig, 'Head', Math.sin(t * 1.5) * 0.05, Math.sin(t) * 0.1, 0);
      break;
    }
    case 'fall': {
      // Knocked flat on the back: legs sprawled and lifted, arms flung out to
      // the sides, a little dazed twitch. The caller lays the whole model down.
      const tw = Math.sin(t * 9) * 0.06; // dazed twitch
      rot(rig, 'LeftUpLeg', -0.5, 0, 0.5);
      rot(rig, 'RightUpLeg', -0.5, 0, -0.5);
      rot(rig, 'LeftLeg', 0.7 + tw, 0, 0);
      rot(rig, 'RightLeg', 0.7 - tw, 0, 0);
      rot(rig, 'LeftArm', 0, 0, 1.1 + tw);
      rot(rig, 'RightArm', 0, 0, -1.1 - tw);
      rot(rig, 'LeftForeArm', -0.3, 0, 0);
      rot(rig, 'RightForeArm', -0.3, 0, 0);
      rot(rig, 'Spine02', 0.12, 0, 0);
      rot(rig, 'Head', 0.25, tw * 2, 0);
      break;
    }
    case 'sitcheer': {
      // Seated victory celebration — legs stay in the kart, but the arms punch
      // up and wave overhead out of phase (hands-only dance). Slight torso bob.
      const beat = t * 6;
      const b = Math.sin(beat), b2 = Math.sin(beat + Math.PI / 2);
      rot(rig, 'LeftUpLeg', -1.5, 0, 0.12);
      rot(rig, 'RightUpLeg', -1.5, 0, -0.12);
      rot(rig, 'LeftLeg', 1.5, 0, 0);
      rot(rig, 'RightLeg', 1.5, 0, 0);
      rot(rig, 'Spine02', -0.05 + Math.abs(b) * 0.08, -b * 0.08, 0);
      rot(rig, 'LeftArm', -2.5 + b2 * 0.5, 0, 0.3);
      rot(rig, 'RightArm', -2.5 - b2 * 0.5, 0, -0.3);
      rot(rig, 'LeftForeArm', -0.3 + b * 0.4, 0, 0);
      rot(rig, 'RightForeArm', -0.3 - b * 0.4, 0, 0);
      rot(rig, 'LeftHand', 0, 0, b * 0.6);
      rot(rig, 'RightHand', 0, 0, -b * 0.6);
      rot(rig, 'Head', Math.abs(b) * 0.12, b * 0.18, 0);
      break;
    }
    case 'hit': {
      // Smacked: chest thrown back, arms flung wide, head snapped back, one
      // knee buckling. `t` jitters it so a held frame still reads as impact.
      const j = Math.sin(t * 46) * 0.05;
      rot(rig, 'Spine02', -0.42 + j, 0, 0.1);
      rot(rig, 'Spine01', -0.2, 0, 0);
      rot(rig, 'Head', -0.38 - j, 0, 0.18);
      rot(rig, 'LeftArm', -0.5, 0, 1.15 + j);
      rot(rig, 'RightArm', -0.7, 0, -1.3 - j);
      rot(rig, 'LeftForeArm', -0.7, 0, 0);
      rot(rig, 'RightForeArm', -0.5, 0, 0);
      rot(rig, 'LeftUpLeg', -0.35, 0, 0.14);
      rot(rig, 'LeftLeg', 0.75, 0, 0);
      rot(rig, 'RightUpLeg', 0.22, 0, -0.1);
      rot(rig, 'RightLeg', 0.2, 0, 0);
      break;
    }
    case 'dizzy': {
      // Stunned: the whole body sways in a slow circle, head lolls the other
      // way, arms hang and swing, knees soft.
      const a = t * 4.2;
      const cx = Math.sin(a), cz = Math.cos(a);
      rot(rig, 'Hips', cx * 0.07, 0, cz * 0.09);
      rot(rig, 'Spine01', cx * 0.1, 0, cz * 0.12);
      rot(rig, 'Spine02', 0.12 + cx * 0.12, 0, cz * 0.14);
      rot(rig, 'Head', 0.2 + Math.sin(a + 1.2) * 0.26, Math.sin(a * 0.5) * 0.25, Math.cos(a + 1.2) * 0.3);
      rot(rig, 'LeftArm', 0.12 + cx * 0.16, 0, 0.26 + cz * 0.12);
      rot(rig, 'RightArm', 0.12 - cx * 0.16, 0, -0.26 + cz * 0.12);
      rot(rig, 'LeftForeArm', -0.34, 0, 0);
      rot(rig, 'RightForeArm', -0.34, 0, 0);
      rot(rig, 'LeftUpLeg', -0.16, 0, 0.1);
      rot(rig, 'RightUpLeg', -0.16, 0, -0.1);
      rot(rig, 'LeftLeg', 0.34, 0, 0);
      rot(rig, 'RightLeg', 0.34, 0, 0);
      if (hips) hips.position.y = rig.hipsRestY - 0.04;
      break;
    }
    case 'frozen': {
      // Frozen solid mid-flinch: arms half raised, shoulders hunched, dead still.
      rot(rig, 'Spine02', -0.1, 0, 0);
      rot(rig, 'Head', -0.16, 0.12, 0);
      rot(rig, 'LeftShoulder', 0, 0, -0.12);
      rot(rig, 'RightShoulder', 0, 0, 0.12);
      rot(rig, 'LeftArm', -0.9, 0, 0.6);
      rot(rig, 'RightArm', -1.25, 0, -0.5);
      rot(rig, 'LeftForeArm', -1.3, 0, 0);
      rot(rig, 'RightForeArm', -1.1, 0, 0);
      rot(rig, 'LeftUpLeg', -0.28, 0, 0.16);
      rot(rig, 'LeftLeg', 0.5, 0, 0);
      rot(rig, 'RightUpLeg', 0.12, 0, -0.14);
      break;
    }
    case 'cast': {
      // Ability: `amt` runs 0 -> 1. First third = anticipation (crouch, arms
      // drawn back), then the release (lunge up, both arms thrown forward).
      const wind = Math.min(1, amt / 0.3);
      const rel = Math.max(0, (amt - 0.3) / 0.7);
      const out = rel > 0 ? Math.sin(Math.min(1, rel * 1.6) * Math.PI * 0.5) : 0;
      const crouch = wind * (1 - out);
      rot(rig, 'Spine02', 0.34 * crouch - 0.2 * out, 0, 0);
      rot(rig, 'Head', -0.2 * crouch + 0.1 * out, 0, 0);
      rot(rig, 'LeftUpLeg', -0.55 * crouch, 0, 0.1);
      rot(rig, 'RightUpLeg', -0.55 * crouch, 0, -0.1);
      rot(rig, 'LeftLeg', 0.95 * crouch, 0, 0);
      rot(rig, 'RightLeg', 0.95 * crouch, 0, 0);
      rot(rig, 'LeftArm', 0.75 * crouch - 1.75 * out, 0, 0.3 - 0.15 * out);
      rot(rig, 'RightArm', 0.75 * crouch - 1.75 * out, 0, -0.3 + 0.15 * out);
      rot(rig, 'LeftForeArm', -1.0 * crouch - 0.12 * out, 0, 0);
      rot(rig, 'RightForeArm', -1.0 * crouch - 0.12 * out, 0, 0);
      if (hips) hips.position.y = rig.hipsRestY - 0.13 * crouch;
      break;
    }
    case 'cheer': {
      // Victory pose: one fist punching the sky, the other on the hip, chest
      // out, bouncing on the toes.
      const b = Math.sin(t * 7);
      const up = Math.abs(Math.sin(t * 3.5));
      rot(rig, 'Spine02', -0.14 - up * 0.05, 0.12, -0.05);
      rot(rig, 'Head', -0.2, -0.1, 0);
      rot(rig, 'RightArm', -2.75 + b * 0.1, 0, -0.18);
      rot(rig, 'RightForeArm', -0.35 - up * 0.3, 0, 0);
      rot(rig, 'RightHand', 0, 0, b * 0.3);
      rot(rig, 'LeftArm', 0.1, 0, 0.7);
      rot(rig, 'LeftForeArm', -1.5, 0, 0);
      rot(rig, 'LeftUpLeg', -up * 0.12, 0, 0.1);
      rot(rig, 'RightUpLeg', -up * 0.12, 0, -0.1);
      rot(rig, 'LeftLeg', up * 0.24, 0, 0);
      rot(rig, 'RightLeg', up * 0.24, 0, 0);
      if (hips) hips.position.y = rig.hipsRestY + up * 0.05;
      break;
    }
    case 'clap': {
      // Good sport: hands clapping in front of the chest, a small nod.
      const c2 = Math.sin(t * 13);
      const open = 0.22 + Math.max(0, c2) * 0.3;
      rot(rig, 'Spine02', 0.06, 0, Math.sin(t * 2) * 0.03);
      rot(rig, 'Head', 0.05 + Math.sin(t * 6.5) * 0.05, 0, 0);
      rot(rig, 'LeftArm', -1.05, -0.5 + open, 0.2);
      rot(rig, 'RightArm', -1.05, 0.5 - open, -0.2);
      rot(rig, 'LeftForeArm', -1.2, 0, 0);
      rot(rig, 'RightForeArm', -1.2, 0, 0);
      break;
    }
    case 'defeat': {
      // Last place: shoulders dropped, head down and slowly shaking, arms
      // hanging, knees a little bent. A sigh every couple of seconds.
      const sigh = Math.sin(t * 1.4) * 0.5 + 0.5;
      rot(rig, 'Hips', 0.05, 0, 0);
      rot(rig, 'Spine01', 0.16 + sigh * 0.04, 0, 0);
      rot(rig, 'Spine02', 0.3 + sigh * 0.06, 0, 0);
      rot(rig, 'neck', 0.2, 0, 0);
      rot(rig, 'Head', 0.42, Math.sin(t * 2.6) * 0.16, 0);
      rot(rig, 'LeftShoulder', 0, 0, 0.14);
      rot(rig, 'RightShoulder', 0, 0, -0.14);
      rot(rig, 'LeftArm', 0.16, 0, 0.04);
      rot(rig, 'RightArm', 0.16, 0, -0.04);
      rot(rig, 'LeftForeArm', -0.1, 0, 0);
      rot(rig, 'RightForeArm', -0.1, 0, 0);
      rot(rig, 'LeftUpLeg', -0.14, 0, 0.04);
      rot(rig, 'RightUpLeg', -0.14, 0, -0.04);
      rot(rig, 'LeftLeg', 0.26, 0, 0);
      rot(rig, 'RightLeg', 0.26, 0, 0);
      if (hips) hips.position.y = rig.hipsRestY - 0.03;
      break;
    }
    case 'idle':
    default: {
      // Alive idle: breathing (chest), a slow weight shift hip-to-hip, arms
      // and shoulders easing with it, and the head glancing around.
      const br = Math.sin(t * 2) * 0.5 + 0.5; // breathing 0..1
      const sway = Math.sin(t * 0.8); // slow weight shift
      rot(rig, 'Hips', 0, sway * 0.03, sway * 0.05);
      rot(rig, 'Spine02', 0.02 + br * 0.035, -sway * 0.04, -sway * 0.03);
      rot(rig, 'Spine', 0, -sway * 0.02, 0);
      rot(rig, 'LeftUpLeg', 0, 0, Math.max(0, sway) * 0.05);
      rot(rig, 'RightUpLeg', 0, 0, Math.min(0, sway) * 0.05);
      rot(rig, 'LeftArm', -br * 0.02, 0, 0.09 + Math.max(0, sway) * 0.05);
      rot(rig, 'RightArm', -br * 0.02, 0, -0.09 - Math.max(0, -sway) * 0.05);
      rot(rig, 'LeftForeArm', -0.12 - br * 0.03, 0, 0);
      rot(rig, 'RightForeArm', -0.12 - br * 0.03, 0, 0);
      rot(rig, 'Head', Math.sin(t * 1.3) * 0.04 + sway * 0.02, Math.sin(t * 0.5) * 0.12, -sway * 0.03);
      if (hips) hips.position.y = rig.hipsRestY + br * 0.015;
      break;
    }
  }
}
