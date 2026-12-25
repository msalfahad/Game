// The winner dances, as data. The engine is src/game/dance.ts.
//
// A dance loops over `beats` beats at `bpm`. `keys` are [beat, pose, ease?, changes?]:
// the hero is exactly in that pose on that beat and eases to it from the key
// before ('s' snaps in, 'o' overshoots, 'i' accelerates into it — a stomp —,
// 'l' is even; nothing = smooth). A pose name ending in '~' is the same pose
// mirrored left-right; `changes` are laid over the pose (a spin that has to end
// on 360). The same pose on two keys in a row is a hold.
//
// A pose only lists what differs from the dance's `base` (and that from a
// relaxed stand). Angles are degrees, distances are % of the hero's leg length:
//   y / spin / x / z   the whole hero: hop height, turn, side-step, step forward
//   h  [x, y, z]            hips: to the hero's left, up (negative = knees bend), forward
//   hr [pitch, yaw, roll]   hips turned: bow forward, turn left, lean right
//   c  [pitch, yaw, roll]   chest, on top of the hips      n [...] head, on top of the chest
//   l / r [lift, az, lift2, az2]   arm: upper arm, then forearm. lift 0 = down, 90 = level,
//                           180 = up; az 0 = out to the side, 90 = forward, 180 = across the body
//   fl / fr [out, up, forward, toes, turn-out]   where the foot is, from its place in a stand;
//                           toes > 0 points them down (tiptoe), < 0 lifts them (heel dig)
// The feet go exactly where the pose says and the knees follow, so nothing
// slides or sinks; a hand cannot cross the middle of the chest, so arms aimed
// "across" meet in a clap on every hero.
//
// Ids: a hero's key is that hero's own (free) dance; the others are unlocked in
// the locker (src/data/cosmetics.ts). The server knows the ids of the others
// (DANCE_IDS in src/net/protocol.ts): keep the two in step.

export interface PoseSpec {
  y?: number; spin?: number; x?: number; z?: number;
  h?: number[]; hr?: number[]; c?: number[]; n?: number[];
  l?: number[]; r?: number[]; fl?: number[]; fr?: number[];
}
export interface DanceDef {
  bpm: number;
  beats: number;
  /** Knee dip on every beat (% of leg length). */
  bounce?: number;
  base?: PoseSpec;
  poses: Record<string, PoseSpec>;
  keys: [number, string, string?, PoseSpec?][];
}

const UP = [165, 10, 172, 0], T = [90, 0, 90, 0], HIP = [38, -25, 62, 150], FLEX = [98, 0, 166, 180], CLAP = [150, 20, 128, 180];
const S360: PoseSpec = { spin: 360 };

export const DANCES: Record<string, DanceDef> = {
  // Zap — Quick Sparks: side-kick footwork at speed, then a spinning jump into a lightning point.
  zip: {
    bpm: 160, beats: 8, bounce: 3,
    poses: {
      a: { h: [-9, -8, 0], hr: [0, 0, 6], c: [0, 0, -8], n: [0, 0, 6], fl: [36, 4, 6, -30, 20], l: [50, 30, 150, 30], r: [35, 20, 60, 80] },
      b: { h: [3, -5, 0], fl: [-12, 7, -8, 45, 0], l: [35, 20, 60, 80], r: [50, 30, 150, 30] },
      c: { h: [0, -28, 0], c: [20, 0, 0], n: [-10, 0, 0], l: [45, -60, 60, -30], r: [45, -60, 60, -30] },
      d: { y: 40, spin: 180, c: [-6, 0, 0], l: UP, r: UP, fl: [6, 20, 0, 25, 0], fr: [6, 20, 0, 25, 0] },
      e: { spin: 360, h: [0, -22, 0], c: [10, 0, 0], l: [70, 0, 80, 30], r: [70, 0, 80, 30], fl: [10, 0, 0, 0, 8], fr: [10, 0, 0, 0, 8] },
      f: { spin: 360, h: [8, -6, 0], hr: [0, 0, -6], c: [-6, 0, 8], n: [-12, 15, 0], l: [150, 5, 152, 5], r: [48, 0, 50, 0], fr: [14, 3, 0, 30, 10] },
    },
    keys: [
      [0, 'a', 's'], [0.5, 'b'], [1, 'a~', 's'], [1.5, 'b~'], [2, 'a', 's'], [2.5, 'b'], [3, 'a~', 's'], [3.5, 'b~'],
      [4.2, 'c', 's'], [5, 'd', 's'], [5.8, 'e', 'i'], [6.4, 'f', 'o'], [7.5, 'f'], [8, 'a', 's', S360],
    ],
  },
  // Vex — Shadow Twirl: hides behind an arm, snaps a point, then a slow twirl and a bow.
  rax: {
    bpm: 118, beats: 8, bounce: 2,
    poses: {
      a: { h: [10, -10, 0], hr: [0, 18, 0], c: [8, 22, -6], n: [8, -18, 0], r: [95, 120, 150, 170], l: [40, -50, 30, -40], fr: [12, 3, -6, 35, 20] },
      b: { h: [-10, -6, 0], hr: [0, -8, 4], c: [-4, -16, 6], n: [-6, -24, 0], r: [112, 0, 116, 0], l: HIP, fl: [14, 0, 0, 0, 10] },
      t: { h: [0, 1, 0], c: [-6, 0, 0], n: [-10, 0, 0], r: [174, 0, 178, 0], l: [60, 30, 75, 130], fl: [-10, 6, 0, 30, 0], fr: [-10, 6, 0, 30, 0] },
      w: { spin: 360, h: [0, -20, 0], c: [24, 0, 0], n: [14, 0, 0], l: [58, -10, 62, -10], r: [58, -10, 62, -10], fr: [-4, 4, -26, 45, 0] },
    },
    keys: [
      [0, 'a'], [0.7, 'a'], [1, 'b', 's'], [1.7, 'b'], [2, 'a~'], [2.7, 'a~'], [3, 'b~', 's'], [3.6, 'b~'],
      [4, 't'], [6.2, 't', 'l', S360], [6.7, 'w', 's'], [7.4, 'w'], [8, 'a', '', S360],
    ],
  },
  // Luna — Moon Tide: both arms roll from side to side like a tide, then a slow turn under one arm and a curtsy.
  luna: {
    bpm: 100, beats: 8, bounce: 2,
    poses: {
      a: { h: [12, -8, 0], hr: [0, 0, -5], c: [0, 8, -10], n: [0, 18, -6], l: [72, 0, 82, 0], r: [72, 150, 84, 165], fr: [10, 3, 0, 30, 0] },
      b: { h: [0, 0, 0], c: [-8, 0, 0], n: [-14, 0, 0], l: [168, 0, 174, 0], r: [168, 0, 174, 0], fl: [0, 6, 0, 30, 0], fr: [0, 6, 0, 30, 0] },
      m: { h: [0, 1, 0], c: [-4, 0, -6], n: [-8, 0, 8], l: [160, 20, 150, 170], r: [62, 10, 72, 40], fl: [-8, 6, 0, 30, 0], fr: [-8, 6, 0, 30, 0] },
      k: { spin: 360, h: [0, -18, 0], c: [10, 0, 0], n: [12, 0, 0], l: [62, -10, 68, 0], r: [62, -10, 68, 0], fr: [-5, 4, -28, 45, 0] },
    },
    keys: [
      [0, 'a'], [1, 'b'], [2, 'a~'], [3, 'b'], [4, 'm'], [6.4, 'm', 'l', S360], [7.1, 'k'], [7.5, 'k'], [8, 'a', '', S360],
    ],
  },
  // Ollie — Gear Shift: arms click round in right angles like cogs, pistons pump, the whole body ratchets a full turn.
  ollie: {
    bpm: 124, beats: 8,
    poses: {
      a: { h: [8, -8, 0], hr: [0, 0, -4], c: [0, 0, -6], n: [0, 0, 8], l: [90, 0, 178, 0], r: [90, 0, 2, 0] },
      b: { h: [0, -16, 0], c: [6, 0, 0], l: [90, 0, 90, 90], r: [90, 0, 90, 90] },
      p: { h: [0, -10, 0], hr: [0, 18, 0], c: [0, 24, 0], n: [0, -30, 0], r: [90, 90, 90, 90], l: [60, -70, 100, 80], fl: [0, 0, -14, 0, 0], fr: [0, 0, 18, 0, 0] },
    },
    keys: [
      [0, 'a', 's'], [0.6, 'a'], [1, 'a~', 's'], [1.6, 'a~'], [2, 'a', 's'], [2.6, 'a'], [3, 'b', 's'], [3.6, 'b'],
      [4, 'p', 's'], [4.6, 'p'], [5, 'p~', 's'], [5.6, 'p~'], [6, 'b', 's'],
      [6.5, 'b', 's', { spin: 90 }], [7, 'b', 's', { spin: 180 }], [7.5, 'b', 's', { spin: 270 }], [8, 'a', 's', S360],
    ],
  },
  // Slam — Quake Stomp: a knee comes up high and slams down, twice; then a jump, both fists into the floor and a roar.
  slam: {
    bpm: 104, beats: 8,
    poses: {
      a: { h: [-10, -6, 0], hr: [0, 0, 6], c: [-10, 0, 6], n: [-10, 0, 0], l: [150, 20, 165, 20], r: [150, 20, 165, 20], fl: [12, 46, 10, 10, 0] },
      b: { h: [6, -28, 0], c: [22, 0, -4], n: [8, 0, 0], l: [52, 60, 70, 80], r: [52, 60, 70, 80], fl: [24, 0, 0, 0, 15] },
      g: { y: 32, c: [-8, 0, 0], l: UP, r: UP, fl: [8, 22, 0, 20, 0], fr: [8, 22, 0, 20, 0] },
      p: { h: [0, -40, 4], c: [38, 0, 0], n: [-22, 0, 0], l: [40, 80, 28, 90], r: [40, 80, 28, 90], fl: [18, 0, 0, 0, 20], fr: [18, 0, 0, 0, 20] },
      f: { h: [0, -5, 0], c: [-12, 0, 0], n: [-14, 0, 0], l: FLEX, r: FLEX, fl: [14, 0, 0, 0, 12], fr: [14, 0, 0, 0, 12] },
    },
    keys: [
      [0, 'a'], [0.6, 'a'], [1, 'b', 'i'], [1.6, 'b'], [2, 'a~'], [2.6, 'a~'], [3, 'b~', 'i'], [3.6, 'b~'],
      [4.4, 'g', 's'], [5, 'p', 'i'], [5.8, 'p'], [6.4, 'f', 'o'], [7.5, 'f'], [8, 'a'],
    ],
  },
  // Rolo — Reboot Bounce: "eureka!" points left and right, forearms spin like a loading wheel, then a happy star hop.
  rolo: {
    bpm: 132, beats: 8, bounce: 5,
    poses: {
      a: { h: [8, -6, 0], hr: [0, 0, -6], c: [0, 0, 8], n: [-8, 0, -8], l: [150, 10, 155, 10], r: HIP, fr: [12, 3, 0, 30, 10] },
      r: { h: [6, -12, 0], c: [6, 0, -6], n: [0, 0, 8], l: [62, 80, 152, 160], r: [48, 80, 44, 130] },
      c: { h: [0, -26, 0], c: [16, 0, 0], l: [40, -40, 50, -20], r: [40, -40, 50, -20] },
      j: { y: 30, c: [-6, 0, 0], n: [-10, 0, 0], l: [150, 0, 155, 0], r: [150, 0, 155, 0], fl: [26, 10, 0, 20, 10], fr: [26, 10, 0, 20, 10] },
      d: { h: [0, -16, 0], l: [80, 0, 84, 20], r: [80, 0, 84, 20], fl: [14, 0, 0, 0, 8], fr: [14, 0, 0, 0, 8] },
    },
    keys: [
      [0, 'a', 's'], [0.7, 'a'], [1, 'a~', 's'], [1.7, 'a~'], [2, 'a', 's'], [2.7, 'a'], [3, 'a~', 's'], [3.7, 'a~'],
      [4, 'r'], [4.5, 'r~'], [5, 'r'], [5.5, 'r~'], [6, 'r'], [6.5, 'c'], [7, 'j', 's'], [7.5, 'd', 'i'], [8, 'a', 's'],
    ],
  },
  // Pix — Jester Hop: hops from foot to foot with hands waggling by the ears, drops into a cheeky squat, pops up "ta-da!".
  pix: {
    bpm: 140, beats: 8,
    base: { l: [100, 10, 165, 180], r: [100, 10, 165, 180] },
    poses: {
      a: { y: 10, h: [-6, -4, 0], hr: [0, 0, 8], c: [0, 0, -12], n: [0, 0, -14], fl: [8, 42, 16, 25, 0] },
      g: { h: [0, -13, 0] },
      d: { h: [5, -42, 0], hr: [0, 0, 6], c: [20, 0, 0], n: [-25, 0, 8], l: [42, 70, 50, 90], r: [42, 70, 50, 90], fl: [16, 0, 0, 0, 30], fr: [16, 0, 0, 0, 30] },
      p: { y: 26, c: [-8, 0, 0], l: [122, 0, 126, 0], r: [122, 0, 126, 0], fl: [22, 8, 0, 15, 10], fr: [22, 8, 0, 15, 10] },
      t: { h: [-6, -6, 0], c: [-10, 0, 4], n: [-8, 0, -6], l: [128, 0, 132, 0], r: [128, 0, 132, 0], fl: [28, 3, 10, -30, 20] },
    },
    keys: [
      [0, 'a', 's'], [0.5, 'g'], [1, 'a~', 's'], [1.5, 'g'], [2, 'a', 's'], [2.5, 'g'], [3, 'a~', 's'], [3.5, 'g'],
      [4, 'd', 's'], [4.5, 'd~'], [5, 'd'], [5.5, 'd~'], [6, 'p', 's'], [6.6, 't', 'i'], [7.5, 't'], [8, 'a', 's'],
    ],
  },
  // Brutus — Iron Flex: a sumo stomp with one arm flexed, the other side, a double flex that pulses, then the big crunch.
  brutus: {
    bpm: 96, beats: 8,
    base: { fl: [26, 0, 0, 0, 25], fr: [26, 0, 0, 0, 25] },
    poses: {
      u: { h: [-14, -12, 0], hr: [0, 0, 8], c: [4, 0, -6], l: [58, 20, 46, 70], r: [58, 20, 46, 70], fl: [34, 32, 0, 0, 25] },
      a: { h: [10, -28, 0], c: [0, -8, -8], n: [0, 26, 0], l: FLEX, r: [52, 0, 62, 40], fl: [34, 0, 0, 0, 25] },
      d: { h: [0, -22, 0], c: [-10, 0, 0], n: [-8, 0, 0], l: FLEX, r: FLEX },
      e: { h: [0, -15, 0], c: [-12, 0, 0], n: [-8, 0, 0], l: [104, 0, 172, 180], r: [104, 0, 172, 180] },
      m: { h: [0, -26, 0], c: [26, 0, 0], n: [-18, 0, 0], l: [58, 70, 84, 160], r: [58, 70, 84, 160] },
    },
    keys: [
      [0, 'u'], [0.5, 'u'], [1, 'a', 'i'], [1.7, 'a'], [2, 'u~'], [2.5, 'u~'], [3, 'a~', 'i'], [3.7, 'a~'],
      [4, 'd', 's'], [4.5, 'e'], [5, 'd'], [5.5, 'e'], [6, 'm', 's'], [7, 'm'], [7.4, 'd', 'o'], [8, 'u'],
    ],
  },

  // Starburst: crouch, burst into a star jump, twice; then claps overhead from side to side and a spinning hop.
  star: {
    bpm: 126, beats: 8,
    poses: {
      c: { h: [0, -30, 0], c: [18, 0, 0], n: [-8, 0, 0], l: [46, 110, 60, 170], r: [46, 110, 60, 170] },
      s: { y: 34, c: [-6, 0, 0], n: [-10, 0, 0], l: [126, 0, 126, 0], r: [126, 0, 126, 0], fl: [38, 6, 0, 20, 10], fr: [38, 6, 0, 20, 10] },
      d: { h: [0, -14, 0], l: T, r: T, fl: [20, 0, 0, 0, 8], fr: [20, 0, 0, 0, 8] },
      k: { h: [9, -7, 0], hr: [0, 0, -5], c: [-4, 0, 8], n: [-12, 0, 0], l: CLAP, r: CLAP, fr: [10, 3, 0, 30, 0] },
      o: { h: [0, -10, 0], n: [-6, 0, 0], l: [132, 0, 142, 0], r: [132, 0, 142, 0] },
      h: { y: 24, spin: 180, l: [132, 0, 142, 0], r: [132, 0, 142, 0], fl: [4, 16, 0, 25, 0], fr: [4, 16, 0, 25, 0] },
    },
    keys: [
      [0, 'c'], [0.5, 'c'], [1, 's', 's'], [1.5, 'd', 'i'], [2, 'c'], [2.5, 'c'], [3, 's', 's'], [3.5, 'd', 'i'],
      [4, 'k', 's'], [4.5, 'o'], [5, 'k~', 's'], [5.5, 'o'], [6, 'k', 's'], [6.5, 'o'], [7, 'h'], [7.5, 'o', '', S360], [8, 'c', '', S360],
    ],
  },
  // Sidewinder: slide-steps to one side and back; one arm reaches long, the other folds across, then both gather low.
  side: {
    bpm: 112, beats: 8, bounce: 3,
    poses: {
      a: { h: [14, -12, 0], hr: [0, 0, -6], c: [0, -6, 12], n: [0, 22, -6], l: [96, 0, 100, 0], r: [84, 110, 92, 176], fl: [34, 0, 0, 0, 10] },
      b: { x: 22, h: [0, -20, 0], c: [10, 0, 0], n: [6, 0, 0], l: [40, 100, 52, 160], r: [40, 100, 52, 160] },
    },
    keys: [
      [0, 'a', 's'], [0.6, 'a'], [1, 'b'], [2, 'a', 's', { x: 22 }], [2.6, 'a', '', { x: 22 }], [3, 'b', '', { x: 44 }],
      [4, 'a~', 's', { x: 44 }], [4.6, 'a~', '', { x: 44 }], [5, 'b~', '', { x: 22 }], [6, 'a~', 's', { x: 22 }], [6.6, 'a~', '', { x: 22 }], [7, 'b~', '', { x: 0 }], [8, 'a', 's'],
    ],
  },
  // Thunder Clap: stomp, stomp, two big claps overhead; again the other way; then a spinning jump into the last clap.
  clap: {
    bpm: 120, beats: 8,
    poses: {
      k: { h: [-8, -6, 0], hr: [0, 0, 5], l: [48, 60, 112, 120], r: [48, 60, 112, 120], fl: [10, 30, 8, 15, 0] },
      d: { h: [6, -20, 0], c: [10, 0, -4], l: [44, 0, 48, 0], r: [44, 0, 48, 0], fl: [16, 0, 0, 0, 10] },
      u: { y: 12, c: [-6, 0, 0], n: [-14, 0, 0], l: CLAP, r: CLAP, fl: [0, 8, 0, 25, 0], fr: [0, 8, 0, 25, 0] },
      o: { h: [0, -8, 0], n: [-6, 0, 0], l: [112, 0, 116, 0], r: [112, 0, 116, 0], fl: [10, 0, 0, 0, 6], fr: [10, 0, 0, 0, 6] },
      c: { h: [0, -28, 0], c: [16, 0, 0], l: [50, -40, 56, -20], r: [50, -40, 56, -20] },
    },
    keys: [
      [0, 'k'], [0.5, 'd', 'i'], [1, 'k~'], [1.5, 'd~', 'i'], [2, 'u', 's'], [2.4, 'o', 's'], [3, 'u', 's'], [3.5, 'o', 's'],
      [4, 'k~'], [4.5, 'd~', 'i'], [5, 'k'], [5.5, 'd', 'i'], [6.2, 'c'], [7, 'u', 'l', { spin: 360, y: 30 }], [7.5, 'o', 'i', S360], [8, 'k', '', S360],
    ],
  },
  // Crown Spin: a deep bow, hands set a crown on the head, a slow royal turn on tiptoe, then a wave to the crowd.
  crown: {
    bpm: 108, beats: 8,
    poses: {
      b: { h: [0, -16, -6], c: [46, 0, 0], n: [16, 0, 0], r: [62, 120, 82, 170], l: [52, -60, 60, -60], fr: [0, 4, -26, 40, 0] },
      k: { h: [0, 1, 0], c: [-6, 0, 0], n: [-12, 0, 0], l: [136, 10, 118, 180], r: [136, 10, 118, 180], fl: [-8, 6, 0, 30, 0], fr: [-8, 6, 0, 30, 0] },
      w: { spin: 360, h: [8, -8, 0], hr: [0, 0, -5], c: [-4, 0, 6], n: [-6, -10, 0], l: HIP, r: [100, 10, 150, 0], fr: [12, 3, 0, 30, 10] },
      v: { spin: 360, h: [8, -8, 0], hr: [0, 0, -5], c: [-4, 0, 6], n: [-6, -10, 0], l: HIP, r: [100, 10, 160, 180], fr: [12, 3, 0, 30, 10] },
    },
    keys: [
      [0, 'b'], [0.5, 'b'], [1.3, 'k'], [1.6, 'k'], [4.6, 'k', 'l', S360], [5.2, 'w', 's'],
      [5.7, 'v'], [6.2, 'w'], [6.7, 'v'], [7.2, 'w'], [7.5, 'w'], [8, 'b', '', S360],
    ],
  },
};
