import * as THREE from 'three';
import type { GameModule, MatchContext } from '../context';
import type { Player } from '../player';
import { HITBOX_RADIUS } from '../player';
import { setupRoster, localMove, botMove, tickRoster, rankBy, botStick } from '../freeroam';
import { matchTime } from '../../core/tuning';
import type { SurfaceKind } from '../../data/surfaces';
import { SFX } from '../../core/audio';
import { markDead, setScore, setObjective } from '../../ui/hud';

// THE GREAT ESCAPE (Dune Clash). Top-down chase: 3 players are the ESCAPE TEAM,
// 1 random player is the GUARD (faster, carries a stick). Touch = caught/out.
// The guard navigates the walled maze with a waypoint graph (string-pulled
// shortest path) so it actually hunts you down instead of grinding on walls.
// Escapers grab pickups that let them SABOTAGE each other (it's every runner
// for themselves — outlast the others): SHOES (speed burst for yourself),
// FREEZE (freeze the nearest rival in place → guard bait), and a STUN BOLT
// (homing shot that stuns + knocks the nearest rival). With no rival left they
// fall back onto the guard. Guard wins by catching all 3 before time; any
// survivor wins otherwise. No power buttons — pure movement + auto pickups.

interface Crate { x: number; z: number; hw: number; hd: number; }
interface Box { x: number; z: number; kind: 'shoes' | 'freeze' | 'sling'; group: THREE.Group; }
interface Bolt { x: number; z: number; vx: number; vz: number; group: THREE.Group; life: number; target: Player; }
interface NavNode { x: number; z: number; }

// Yard layouts. The yard is 60 x 60 and a hero is 6 wide; every lane and
// doorway is at least 10 wide, so a thumb never has to thread a needle.
//   walls / rocks  [x, z, half width, half depth] — solid
//   nodes          [x, z, 1 = a spot runners may wait on] — the bots'
//                  waypoints; the links between them come from line of sight
//   room           half size of the tinted middle room (0 = none)
//   spawn          how far out the runners start, on the diagonals
interface Maze { name: string; walls: number[][]; rocks: number[][]; nodes: number[][]; room: number; spawn: number; }
/** The same points turned through the four quarter turns. */
const rot4 = (pts: number[][]): number[][] => {
  const out: number[][] = [];
  for (let k = 0; k < 4; k++) for (const q of pts) {
    let [x, z, hw, hd] = q;
    for (let i = 0; i < k; i++) { [x, z] = [-z, x]; [hw, hd] = [hd, hw]; }
    out.push(q.length > 3 ? [x, z, hw, hd] : [x, z, q[2] ?? 0]);
  }
  return out;
};
const MAZES: Maze[] = [
  { // The fort: a walled middle room with a door in each side, a loop around it.
    name: 'fort',
    walls: [
      [-10.25, -15, 4.75, 1.5], [10.25, -15, 4.75, 1.5], [-10.25, 15, 4.75, 1.5], [10.25, 15, 4.75, 1.5],
      [-15, -10.25, 1.5, 4.75], [-15, 10.25, 1.5, 4.75], [15, -10.25, 1.5, 4.75], [15, 10.25, 1.5, 4.75],
    ],
    // One big boulder wedged into each inside corner, flush with both walls:
    // the small loose rocks left a pocket behind them, too narrow to run
    // through, where a hero could hide or get stuck.
    rocks: rot4([[10.4, -10.4, 3.1, 3.1]]),
    nodes: [[0, 0, 0], ...rot4([[0, -15, 0], [0, -22.5, 1], [22.5, -22.5, 1]])],
    room: 15, spawn: 20.4,
  },
  { // The pinwheel: four long walls spin off a middle room; each door faces a different bay.
    name: 'pinwheel',
    walls: rot4([[11.5, -9, 8.5, 1.3]]),
    rocks: rot4([[17, -20, 1.8, 1.8]]),
    nodes: [[0, 0, 0], ...rot4([[-2.3, -9, 0], [-3, -17, 1], [5, -24.5, 1], [-9, -25.5, 0], [24.5, -24.5, 1]])],
    room: 9, spawn: 24,
  },
  { // Four blocks: a crossroads between four big rocks, a ring road around them. No dead ends.
    name: 'blocks',
    walls: rot4([[12.5, -12.5, 6, 6]]),
    rocks: [],
    nodes: [[0, 0, 0], ...rot4([[0, -12.5, 0], [0, -24.5, 1], [24.5, -24.5, 1]])],
    room: 0, spawn: 24.5,
  },
];
/** Which yard to build. `?maze=1|2|3` picks one for a look; otherwise the first. */
function pickMaze(): Maze {
  let n = 1;
  try { n = Number(new URLSearchParams(location.search).get('maze') ?? 1); } catch { /* no page address (tests) */ }
  return MAZES[n - 1] ?? MAZES[0];
}

// Everybody's pace, guard and runners alike (their ratios are unchanged). At
// 1.0 the yard took four seconds to cross and the chase read as slow motion.
// The yard is paved stone, not loose sand: full grip and no sand wobble.
const PACE = 1.3;
const YARD: SurfaceKind = 'metal';
// Along a wall the sideways part of the push counts this much (never more than the whole push).
const WALL_SLIDE = 1.35;
const GUARD_SPEED = 1.3; // guard's flat speed advantage — reels runners in
// The guard sprints to close a big gap (more than 20 / 12 units to the nearest
// runner), then eases off for the tag.
const GUARD_SPRINT_FAR = 1.3;
const GUARD_SPRINT_MID = 1.15;
// A PLAYER guard runs at this share of guard speed. A bot guard already runs
// at cap / stick of it (78 % on normal); a player got all of it — twice a
// runner's pace — and tagged all three bots in 6-9 s. A player guard also gets
// no automatic sprint: closing the gap is the player's job.
const GUARD_YOU = 0.67;
// A bot guard's share of guard speed. At the faster PACE its lead over the
// runners (in units per second) grew with everything else while the head
// starts stayed the same length, and it caught all three 5 s sooner.
const GUARD_BOT = 0.87;
// Head start after GO, and the pause after each tag, before the guard can tag (s).
const START_GRACE = 3.5;
const TAG_GRACE = 2.5;
const RUNNER_PACE = 0.6;
const RUNNER_PACE_CAP = 0.4;
const SHOES_SPEED = 1.62; // escaper speed while shod (still beats the guard)
const CATCH_R = HITBOX_RADIUS * 2 + 3.2; // stick reach
const GUARD_BERTH = 18; // a runner's route keeps this far from the guard where it can
const HIDE_SAFE = 20; // a bot runner stays on its hideout while the guard is farther than this

// --- pickup item models: each looks like the power it grants ----------------
function makeShoe(): THREE.Group {
  const g = new THREE.Group();
  const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 });
  const green = new THREE.MeshStandardMaterial({ color: 0x2fbf4a, roughness: 0.5, emissive: 0x0d3a12, emissiveIntensity: 0.35 });
  const sole = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.5, 1.25), white);
  sole.position.y = 0.25; g.add(sole);
  const upper = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.0, 1.15), green);
  upper.position.set(-0.35, 0.95, 0); g.add(upper);
  const toe = new THREE.Mesh(new THREE.SphereGeometry(0.62, 10, 8), green);
  toe.position.set(0.8, 0.7, 0); toe.scale.set(1.25, 0.9, 0.95); g.add(toe);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.2, 1.2), white);
  stripe.position.set(-0.2, 0.9, 0); stripe.rotation.z = 0.35; g.add(stripe);
  return g;
}
function makeIce(): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x9fdcff, roughness: 0.1, metalness: 0.15, transparent: true, opacity: 0.88, emissive: 0x2a6aa0, emissiveIntensity: 0.55, flatShading: true });
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(1.4, 0), mat);
  core.scale.y = 1.5; g.add(core);
  for (let i = 0; i < 3; i++) { const s = new THREE.Mesh(new THREE.OctahedronGeometry(0.5, 0), mat); const a = (i / 3) * Math.PI * 2; s.position.set(Math.cos(a) * 1.25, -0.5 + Math.random() * 1.1, Math.sin(a) * 1.25); s.scale.y = 1.4; g.add(s); }
  return g;
}
function makeSling(): THREE.Group {
  const g = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x8a5a2e, roughness: 0.8 });
  const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 1.7, 7), wood);
  g.add(handle);
  const forkL = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.27, 1.5, 6), wood);
  forkL.position.set(-0.55, 1.25, 0); forkL.rotation.z = 0.55; g.add(forkL);
  const forkR = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.27, 1.5, 6), wood);
  forkR.position.set(0.55, 1.25, 0); forkR.rotation.z = -0.55; g.add(forkR);
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.09, 6, 16, Math.PI), new THREE.MeshStandardMaterial({ color: 0xff3d9e, emissive: 0x7a1040, emissiveIntensity: 0.4 }));
  band.position.y = 1.9; band.rotation.x = Math.PI / 2; g.add(band);
  return g;
}

export class ChaseGame implements GameModule {
  readonly stickMode = 'float' as const;
  title = 'The Great Escape';
  objective = 'Escape the guard!';

  private ctx!: MatchContext;
  private guardIdx = 0;
  private timeLeft = 55;
  private finished = false;
  private crates: Crate[] = [];
  private boxes: Box[] = [];
  private bolts: Bolt[] = [];
  private boxT = 3;
  private caughtOrder = 0;
  private guardSlowT = 0;
  private startGrace = START_GRACE;
  private nav: NavNode[] = [];
  private navEdges: number[][] = [];
  private maze: Maze = MAZES[0];
  private hideNodes: number[] = []; // nav nodes runners may run to and wait on
  private fleeGoalIdx: number[] = []; // per-escaper hideout nav node they're running to
  private hiding: boolean[] = []; // per-escaper: standing on their hideout, guard far away

  init(ctx: MatchContext) {
    this.ctx = ctx;
    this.title = ctx.game.name;
    this.finished = false;
    this.timeLeft = matchTime(55);
    this.crates = [];
    this.boxes = [];
    this.bolts = [];
    this.boxT = 2 + Math.random() * 3;
    this.caughtOrder = 0;
    this.guardSlowT = 0;
    this.startGrace = START_GRACE;
    this.guardTarget = null;
    this.guardTargetT = 0;
    this.fleeGoalIdx = [];
    this.hiding = [];

    setupRoster(ctx, '', 0.7);
    this.guardIdx = Math.floor(Math.random() * ctx.players.length);
    this.maze = pickMaze();
    this.buildCrates();
    this.buildNav();

    // Guard starts in the middle room; escapers wait out in the corridor
    // corners, so the guard has to break out through a gap to chase.
    const H = ctx.halfSize;
    // Open corridor corners (no rocks there now) so escapers never spawn stuck.
    const sp = Math.min(this.maze.spawn, H - 4);
    const corners = [[sp, sp], [-sp, sp], [-sp, -sp], [sp, -sp]];
    let ci = 0;
    ctx.players.forEach((p, i) => {
      p.invulnT = 0;
      if (i === this.guardIdx) { p.x = 0; p.z = 0; }
      else { const c = corners[ci++ % 4]; p.x = c[0]; p.z = c[1]; }
      p.vx = 0; p.vz = 0;
      setScore(p, i === this.guardIdx ? '🥢 GUARD' : '🏃');
    });
    this.attachStick();

    const youGuard = this.guardIdx === 0;
    this.objective = youGuard ? '🥢 GUARD: touch all 3 runners!' : '🏃 RUNNER: don\'t get caught!';
    setObjective(this.objective);
    ctx.fx.banner(youGuard ? 'YOU ARE THE GUARD! 🥢' : 'YOU ARE A RUNNER! 🏃', youGuard ? '#FF4D4D' : '#7ED321');
  }

  private guard(): Player { return this.ctx.players[this.guardIdx]; }
  private escapers(): Player[] { return this.ctx.players.filter((p) => p.index !== this.guardIdx); }
  private aliveEscapers(): Player[] { return this.escapers().filter((p) => !p.dead); }

  // --- build -----------------------------------------------------------------
  // The yard: walls and rocks from the chosen layout (MAZES). Everything here
  // is a solid barrier you can't cross.
  private buildCrates() {
    const maze = this.maze;
    // OLD STONE WALLS: every wall is a dark core (the exact shape you bump
    // into) packed with rough, uneven stones in weathered sand and grey tones,
    // like the rubble walls of an old desert fort. Not bricks, not one flat
    // colour: the walls were orange like the floor, then teal, then brick-red.
    const coreMat = new THREE.MeshStandardMaterial({ color: 0x3d332b, roughness: 1, flatShading: true });
    const stoneGeo = new THREE.IcosahedronGeometry(1, 0); // 20 triangles a stone
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true });
    const tones = [0x9c8a70, 0x877661, 0xab9878, 0x75675a, 0xb7a383, 0x8f7c64, 0x6b5f54];
    let seed = 23; // own little generator: the same stones every match
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const stones: { x: number; y: number; z: number; r: number; h: number; tone: number; a: number; b: number }[] = [];
    const WALL_H = 3.4, STEP = 1.55;
    for (const [cx, cz, hw, hd] of maze.walls) {
      const core = new THREE.Mesh(new THREE.BoxGeometry(hw * 2, WALL_H, hd * 2), coreMat);
      core.position.set(cx, WALL_H / 2, cz); core.castShadow = true; core.receiveShadow = true;
      this.ctx.scene.add(core);
      // A cap of stones over the whole top, jittered so no two courses line
      // up, and a second, lower course bulging out of the sides.
      const nx = Math.max(2, Math.round(hw * 2 / STEP)), nz = Math.max(2, Math.round(hd * 2 / STEP));
      for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
        const x = cx - hw + (i + 0.5) * (hw * 2 / nx) + (rnd() - 0.5) * 0.5;
        const z = cz - hd + (j + 0.5) * (hd * 2 / nz) + (rnd() - 0.5) * 0.5;
        const r = 0.95 + rnd() * 0.4;
        stones.push({ x, z, y: WALL_H - 0.15 + rnd() * 0.35, r, h: 0.6 + rnd() * 0.25, tone: tones[Math.floor(rnd() * tones.length)], a: rnd() * 6, b: rnd() * 6 });
        const edge = i === 0 || j === 0 || i === nx - 1 || j === nz - 1;
        if (edge) stones.push({ x: x + (x - cx) * 0.03, z: z + (z - cz) * 0.03, y: 1.2 + rnd() * 0.5, r: r * 1.02, h: 0.9, tone: tones[Math.floor(rnd() * tones.length)], a: rnd() * 6, b: rnd() * 6 });
      }
      this.crates.push({ x: cx, z: cz, hw, hd });
    }
    const inst = new THREE.InstancedMesh(stoneGeo, stoneMat, stones.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), col = new THREE.Color();
    stones.forEach((st, i) => {
      q.setFromEuler(e.set(st.a, st.b, st.a * 0.7));
      m4.compose(new THREE.Vector3(st.x, st.y, st.z), q, new THREE.Vector3(st.r, st.r * st.h, st.r));
      inst.setMatrixAt(i, m4);
      inst.setColorAt(i, col.setHex(st.tone));
    });
    inst.receiveShadow = true; // the dark core under the stones casts the wall's shadow
    this.ctx.scene.add(inst);
    for (const [x, z, s] of maze.rocks) { this.ctx.scene.add(this.makeRock(x, z, s)); this.crates.push({ x, z, hw: s, hd: s }); }
    this.buildYardFloor();
    this.buildDesert();
  }

  /** The yard's own floor: calm pale paving with a tinted middle room and a
   *  dark edge line, in place of the busy orange brick that hid the walls. */
  private buildYardFloor() {
    const H = this.ctx.halfSize, S = 1024, N = 12, px = S / N;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d')!;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      g.fillStyle = (i + j) % 2 ? '#E4DDCE' : '#D8D0BE';
      g.fillRect(i * px, j * px, px + 1, px + 1);
    }
    // The middle room (inside the four walls) is tinted, so the layout reads at a glance.
    if (this.maze.room > 0) {
      const a = ((1 - this.maze.room / H) / 2) * S;
      g.fillStyle = 'rgba(196, 112, 62, .2)';
      g.fillRect(a, a, S - 2 * a, S - 2 * a);
    }
    g.strokeStyle = 'rgba(90, 80, 70, .28)';
    g.lineWidth = 3;
    for (let i = 1; i < N; i++) {
      g.beginPath(); g.moveTo(i * px, 0); g.lineTo(i * px, S); g.stroke();
      g.beginPath(); g.moveTo(0, i * px); g.lineTo(S, i * px); g.stroke();
    }
    g.strokeStyle = '#8A4A2C';
    g.lineWidth = 18;
    g.strokeRect(9, 9, S - 18, S - 18);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(H * 2, H * 2), new THREE.MeshStandardMaterial({ map: tex, roughness: 1 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0.03;
    floor.receiveShadow = true;
    this.ctx.scene.add(floor);
    this.ctx.world.floorMesh.visible = false;
  }

  private makeRock(x: number, z: number, s: number): THREE.Group {
    const g = new THREE.Group();
    const rock = new THREE.Mesh(
      new THREE.DodecahedronGeometry(s * 1.15, 0),
      new THREE.MeshStandardMaterial({ color: 0x8a7862, roughness: 1, flatShading: true, emissive: 0x0d0a08 }),
    );
    rock.position.y = s * 0.7;
    rock.scale.y = 0.9;
    rock.rotation.set(Math.random(), Math.random() * 6, Math.random());
    rock.castShadow = true; rock.receiveShadow = true;
    g.add(rock);
    g.position.set(x, 0, z);
    return g;
  }

  /** Seamless desert around the yard: one big sand floor so the arena and the
   *  surroundings are the SAME ground (no floating platform), then red-rock
   *  mountains, saguaro cacti, low dunes and rocks. */
  private buildDesert() {
    const H = this.ctx.halfSize;
    const scene = this.ctx.scene;

    // One continuous sand floor just under the arena, matching its tone, so the
    // yard reads as part of the desert rather than a slab on a backdrop.
    const sand = new THREE.Mesh(
      new THREE.PlaneGeometry(360, 360),
      new THREE.MeshStandardMaterial({ color: 0xc9a25b, roughness: 1 }),
    );
    sand.rotation.x = -Math.PI / 2;
    sand.position.y = -0.06;
    sand.receiveShadow = true;
    scene.add(sand);

    const mesaMats = [
      new THREE.MeshStandardMaterial({ color: 0xb5651d, roughness: 1, flatShading: true }),
      new THREE.MeshStandardMaterial({ color: 0x9c4f1a, roughness: 1, flatShading: true }),
    ];
    const duneMat = new THREE.MeshStandardMaterial({ color: 0xd7ad64, roughness: 1 });
    const cactusMat = new THREE.MeshStandardMaterial({ color: 0x3f7a34, roughness: 0.9 });

    // Big flat-topped MOUNTAINS/mesas on the far horizon + smaller buttes nearer.
    const butte = (x: number, z: number, rad: number, hgt: number) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.78, rad, hgt, 7), mesaMats[0]);
      m.position.set(x, hgt / 2 - 4, z); scene.add(m);
      const top = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.42, rad * 0.6, hgt * 0.5, 7), mesaMats[1]);
      top.position.set(x, hgt + hgt * 0.25 - 4, z); scene.add(top);
    };
    for (let i = 0; i < 6; i++) { // distant mountains
      const a = (i / 6) * Math.PI * 2 + 0.5;
      butte(Math.cos(a) * H * 2.7, Math.sin(a) * H * 2.7, 20 + Math.random() * 14, 34 + Math.random() * 26);
    }
    for (let i = 0; i < 6; i++) { // nearer buttes
      const a = (i / 6) * Math.PI * 2 + 0.9;
      butte(Math.cos(a) * H * 1.65, Math.sin(a) * H * 1.65, 7 + Math.random() * 5, 10 + Math.random() * 8);
    }

    // Nothing of the scenery may lie on the yard itself: dunes used to spill
    // over its corners and bury the paving (and a hero standing there). A
    // piece that would reach the square is slid outwards along its bearing.
    const outside = (x: number, z: number, rad: number): [number, number] => {
      const cheb = Math.max(Math.abs(x), Math.abs(z)), need = H + 2 + rad;
      return cheb >= need ? [x, z] : [x * need / cheb, z * need / cheb];
    };

    // Saguaro cacti (trunk + upswept arms) — a whole crowd around the yard.
    const saguaro = (x: number, z: number, sc: number) => {
      const g = new THREE.Group();
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.9 * sc, 1.1 * sc, 10 * sc, 8), cactusMat);
      trunk.position.y = 5 * sc; trunk.castShadow = true; g.add(trunk);
      const arm = (side: number, y: number) => {
        const horiz = new THREE.Mesh(new THREE.CylinderGeometry(0.5 * sc, 0.55 * sc, 2.4 * sc, 7), cactusMat);
        horiz.rotation.z = Math.PI / 2; horiz.position.set(side * 1.5 * sc, y, 0); g.add(horiz);
        const up = new THREE.Mesh(new THREE.CylinderGeometry(0.5 * sc, 0.55 * sc, 3 * sc, 7), cactusMat);
        up.position.set(side * 2.6 * sc, y + 1.5 * sc, 0); g.add(up);
      };
      arm(1, 6 * sc); arm(-1, 7.5 * sc);
      g.position.set(x, 0, z); g.rotation.y = Math.random() * 6;
      scene.add(g);
    };
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + 0.1;
      const r = H * (1.14 + Math.random() * 0.55);
      const sc = 0.7 + Math.random() * 0.6;
      const [cx, cz] = outside(Math.cos(a) * r, Math.sin(a) * r, 3.4 * sc);
      saguaro(cx, cz, sc);
    }

    // Low dunes + scattered rocks over the sand.
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * Math.PI * 2, r = H * (1.25 + Math.random() * 1.1);
      const rad = 9 + Math.random() * 10;
      const dune = new THREE.Mesh(new THREE.SphereGeometry(rad, 12, 6), duneMat);
      dune.scale.set(1, 0.14, 1);
      const [dx, dz] = outside(Math.cos(a) * r, Math.sin(a) * r, rad);
      dune.position.set(dx, -0.5, dz);
      scene.add(dune);
    }
    const rockMat = new THREE.MeshStandardMaterial({ color: 0xa8794c, roughness: 1, flatShading: true });
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * Math.PI * 2, r = H * (1.1 + Math.random() * 0.9);
      const rad = 1.2 + Math.random() * 2;
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(rad, 0), rockMat);
      const [rx, rz] = outside(Math.cos(a) * r, Math.sin(a) * r, rad);
      rock.position.set(rx, 0.4, rz);
      scene.add(rock);
    }
  }

  private attachStick() {
    const g = new THREE.Group();
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.28, 0.28, 6.5, 8),
      new THREE.MeshStandardMaterial({ color: 0x8a5a2e, roughness: 0.8, emissive: 0x1a0e04 }),
    );
    shaft.rotation.z = Math.PI / 2.4;
    shaft.position.set(2.2, 3.4, 0);
    g.add(shaft);
    this.guard().group.add(g);
    this.guard().setStatusIcon('🥢 GUARD', 9999);
  }

  // --- tick ------------------------------------------------------------------
  ability() {}

  tick(dt: number, elapsed: number) {
    if (this.finished) return;
    const ctx = this.ctx;
    this.timeLeft -= dt;
    ctx.setClock(this.timeLeft);
    this.startGrace = Math.max(0, this.startGrace - dt);
    this.guardSlowT = Math.max(0, this.guardSlowT - dt);

    const guard = this.guard();

    // --- movement (guard faster; shoes beat the guard; freeze/slow stop him) --
    if (this.guardIdx === 0) this.moveLocal(guard, dt);
    else this.moveBotGuard(guard, dt);
    for (const p of this.escapers()) {
      if (p.dead) continue;
      if (p.index === 0) this.moveLocal(p, dt);
      else this.moveBotEscaper(p, dt);
    }

    // --- crate + wall collision ----------------------------------------------
    for (const p of ctx.players) if (!p.dead) { this.resolveCrates(p); this.clampWalls(p); }

    // --- catches --------------------------------------------------------------
    if (this.startGrace <= 0 && guard.freezeT <= 0) {
      for (const p of this.aliveEscapers()) {
        if (Math.hypot(p.x - guard.x, p.z - guard.z) < CATCH_R) this.catchEscaper(p);
      }
    }

    // --- pickups + bolts ------------------------------------------------------
    this.boxT -= dt;
    if (this.boxT <= 0 && this.boxes.length < 3) { this.boxT = 3 + Math.random() * 5; this.spawnBox(); } // random timing
    for (const b of this.boxes) b.group.rotation.y += dt * 2;
    this.checkPickups();
    this.tickBolts(dt);

    tickRoster(ctx, dt, elapsed);

    // --- win / lose -----------------------------------------------------------
    if (this.aliveEscapers().length === 0) this.doFinish(true);
    else if (this.timeLeft <= 0) this.doFinish(false);
  }

  private speedMul(p: Player): number {
    if (p.index === this.guardIdx) {
      // The guard SPRINTS to close a big gap, then eases to base speed for the
      // precise tag — so runners get reeled in, but a fresh pair of SHOES still
      // outruns the guard at close range (the escape valve).
      let boost = 1;
      const prey = this.aliveEscapers();
      if (prey.length) {
        let d = Infinity;
        for (const q of prey) d = Math.min(d, Math.hypot(q.x - p.x, q.z - p.z));
        if (!p.you) boost = d > 20 ? GUARD_SPRINT_FAR : d > 12 ? GUARD_SPRINT_MID : 1;
      }
      return PACE * GUARD_SPEED * (p.you ? GUARD_YOU : GUARD_BOT) * boost * (this.guardSlowT > 0 ? 0.5 : 1);
    }
    return PACE * (p.shoesT > 0 ? SHOES_SPEED : 1);
  }

  private moveLocal(p: Player, dt: number) {
    if (p.freezeT > 0) return;
    // SLIDE ALONG WALLS. A thumb is never square to a wall: pushing half into
    // one used to throw away the half that pointed at it, so running along a
    // wall felt like wading (71 % pace at 45 degrees). The part of the push
    // that points into the wall is turned along it instead. Pushing almost
    // straight at a wall still stops you.
    const inp = this.ctx.input, ax = inp.ax, ay = inp.ay, m = Math.hypot(ax, ay);
    const n = m > 0.2 ? this.wallNormal(p) : null;
    const into = n ? ax * n.x + ay * n.z : 0;
    if (n && into < 0) {
      const tx = ax - into * n.x, tz = ay - into * n.z, tm = Math.hypot(tx, tz);
      if (tm > m * 0.25) {
        const k = Math.min(m, tm * WALL_SLIDE) / tm;
        inp.ax = tx * k; inp.ay = tz * k;
      }
    }
    localMove(this.ctx, dt, { noClamp: true, speedMul: this.speedMul(p), surfaceOverride: YARD });
    inp.ax = ax; inp.ay = ay;
  }

  /** Unit vector pointing away from the wall, rock or yard edge the hero is touching, if any. */
  private wallNormal(p: Player): { x: number; z: number } | null {
    const reach = HITBOX_RADIUS + 0.3;
    let best: { x: number; z: number } | null = null, bd = reach;
    for (const c of this.crates) {
      const qx = c.x + Math.max(-c.hw, Math.min(c.hw, p.x - c.x));
      const qz = c.z + Math.max(-c.hd, Math.min(c.hd, p.z - c.z));
      const ox = p.x - qx, oz = p.z - qz, d = Math.hypot(ox, oz);
      if (d > 0.001 && d < bd) { bd = d; best = { x: ox / d, z: oz / d }; }
    }
    if (best) return best;
    const H = this.ctx.halfSize - HITBOX_RADIUS - 0.3;
    if (p.x < -H) return { x: 1, z: 0 };
    if (p.x > H) return { x: -1, z: 0 };
    if (p.z < -H) return { x: 0, z: 1 };
    if (p.z > H) return { x: 0, z: -1 };
    return null;
  }

  // --- guard bot: hunts the nearest escaper through the maze ------------------
  private guardTarget: Player | null = null;
  private guardTargetT = 0;
  private moveBotGuard(p: Player, dt: number) {
    if (p.freezeT > 0) return;
    p.retarget -= dt;
    this.guardTargetT -= dt;
    const prey = this.aliveEscapers();
    if (!prey.length) return;

    // Pick a prey to commit to. Keep the current one for a dwell period so the
    // guard doesn't dither at a junction flipping between equidistant runners —
    // only switch when it expires, the target dies, or someone is much closer.
    let t = this.guardTarget && !this.guardTarget.dead ? this.guardTarget : null;
    if (!t || this.guardTargetT <= 0) {
      let best = Infinity, pick = prey[0];
      for (const q of prey) { const d = Math.hypot(q.x - p.x, q.z - p.z); if (d < best) { best = d; pick = q; } }
      if (t && t !== pick) {
        const cur = Math.hypot(t.x - p.x, t.z - p.z);
        if (cur > best * 1.6) t = pick; // current one drifted far — swap
      } else t = pick;
      this.guardTargetT = 1.6;
    }
    this.guardTarget = t;

    if (p.retarget <= 0) {
      p.retarget = 0.18;
      // Lead the target (intercept, don't tail) then route around the walls.
      const [nx, nz] = this.navTo(p, t.x + t.vx * 0.5, t.z + t.vz * 0.5);
      p.tx = nx; p.tz = nz;
    }
    // Bots walk faster since round 1 (botStick); the guard keeps its old pace
    // so the escape is not harder than before — only the bot runners sped up.
    const pace = Math.min(1, this.ctx.diff.cap / botStick(this.ctx));
    botMove(this.ctx, p, p.tx, p.tz, dt, { noClamp: true, speedMul: this.speedMul(p) * pace, surfaceOverride: YARD });
  }

  private moveBotEscaper(p: Player, dt: number) {
    if (p.freezeT > 0) return;
    const guard = this.guard();
    p.retarget -= dt;
    if (p.retarget <= 0) {
      p.retarget = 0.25 + Math.random() * 0.2;
      const gd = Math.hypot(guard.x - p.x, guard.z - p.z);
      const box = this.nearestBox(p);
      let tx: number, tz: number;
      // Grab a nearby pickup when the guard isn't breathing down your neck.
      const box0 = !!(box && gd > 16 && Math.hypot(box.x - p.x, box.z - p.z) < 24);
      if (box && box0) {
        tx = box.x; tz = box.z;
      } else {
        // RUN to the safest open hideout — the corridor spot FARTHEST from the
        // guard — routed through the wall gaps. Fleeing straight "away" used to
        // pin a corner-spawned runner into the wall (the guard starts dead
        // centre, so "away" pointed into the corner); heading to a real hideout
        // instead keeps them circling the yard and relocating as the guard
        // closes in.
        const g = this.pickHideout(p, guard);
        tx = this.nav[g].x; tz = this.nav[g].z;
      }
      const [nx, nz] = this.navTo(p, tx, tz, guard);
      p.tx = nx; p.tz = nz;
      // HIDING: standing on a hideout with the guard far away. Runners used to
      // leave a hideout the moment they reached it, so against a guard who
      // stood still they shuttled between two spots for the whole match.
      const cur = this.fleeGoalIdx[p.index];
      this.hiding[p.index] = !box0 && cur != null && cur >= 0 && gd > HIDE_SAFE
        && Math.hypot(p.x - this.nav[cur].x, p.z - this.nav[cur].z) < 4;
    }
    if (this.hiding[p.index]) {
      // Stop on the spot (no stick: a bot steering at a point it already
      // stands on jitters across it) and keep an eye on the guard.
      const k = Math.pow(0.002, dt);
      p.vx *= k; p.vz *= k;
      p.x += p.vx * dt; p.z += p.vz * dt;
      p.standFacing = Math.atan2(guard.x - p.x, guard.z - p.z);
      return;
    }
    p.standFacing = null;
    // Bot runners run at RUNNER_PACE + cap x RUNNER_PACE_CAP of a player's
    // sprint (80 / 87 / 93 / 98 %). Through the generic bot stick they managed
    // 65-82 %, slower than even a bot guard, so each was run down in seconds.
    const stick = botStick(this.ctx);
    const pace = Math.min(1, RUNNER_PACE + this.ctx.diff.cap * RUNNER_PACE_CAP) * (stick > 0.9 ? 1 : 1.15) / stick;
    botMove(this.ctx, p, p.tx, p.tz, dt, { noClamp: true, speedMul: this.speedMul(p) * pace, surfaceOverride: YARD });
  }

  /** Choose an outer-corridor hideout (nav nodes 5–12) for an escaper to run
   *  to: the one farthest from the guard, biased slightly toward nearer spots
   *  (so they don't sprint across the guard's lap) with a little randomness so
   *  runners don't all pile onto the same corner. Commits to the current goal
   *  until they nearly reach it or the guard gets close to it, so they don't
   *  dither at junctions. */
  private pickHideout(p: Player, guard: Player): number {
    const cand = this.hideNodes;
    const cur = this.fleeGoalIdx[p.index];
    if (cur != null && cur >= 0) {
      const w = this.nav[cur];
      const gToGoal = Math.hypot(guard.x - w.x, guard.z - w.z);
      const pToGoal = Math.hypot(p.x - w.x, p.z - w.z);
      const gToP = Math.hypot(guard.x - p.x, guard.z - p.z);
      // Mid-run to a safe hideout, or already on it with the guard far away: keep it.
      if (gToGoal > 16 && (pToGoal > 4 || gToP > HIDE_SAFE)) return cur;
    }
    let best = cand[0], bs = -Infinity;
    for (const i of cand) {
      if (i === cur) continue; // force a fresh spot so they keep moving
      const w = this.nav[i];
      const dg = Math.hypot(guard.x - w.x, guard.z - w.z);
      const dp = Math.hypot(p.x - w.x, p.z - w.z);
      const score = dg - dp * 0.1 + Math.random() * 5;
      if (score > bs) { bs = score; best = i; }
    }
    this.fleeGoalIdx[p.index] = best;
    return best;
  }

  // --- waypoint navigation ----------------------------------------------------
  // A tiny graph the bots steer along so they route through the doorways
  // instead of grinding on the walls. The waypoints come from the layout.
  private buildNav() {
    this.nav = this.maze.nodes.map(([x, z]) => ({ x, z }));
    this.hideNodes = this.maze.nodes.map((n, i) => (n[2] ? i : -1)).filter((i) => i >= 0);
    // Two waypoints are linked when a hero can walk the straight line between
    // them without touching a wall or rock.
    this.navEdges = this.nav.map((a, i) => this.nav.map((_, j) => j)
      .filter((j) => j !== i && this.segClear(a.x, a.z, this.nav[j].x, this.nav[j].z)));
  }

  /** True if a straight line from (x0,z0) to (x1,z1) clears every wall/rock. */
  private segClear(x0: number, z0: number, x1: number, z1: number): boolean {
    const dx = x1 - x0, dz = z1 - z0;
    const dist = Math.hypot(dx, dz);
    const steps = Math.max(2, Math.ceil(dist / 1.2));
    const pad = HITBOX_RADIUS + 0.3;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps, x = x0 + dx * t, z = z0 + dz * t;
      for (const c of this.crates) {
        if (Math.abs(x - c.x) < c.hw + pad && Math.abs(z - c.z) < c.hd + pad) return false;
      }
    }
    return true;
  }

  private nearestVisibleNode(x: number, z: number): number {
    let best = -1, bd = Infinity;
    for (let i = 0; i < this.nav.length; i++) {
      const w = this.nav[i], d = Math.hypot(x - w.x, z - w.z);
      if (d < bd && this.segClear(x, z, w.x, w.z)) { bd = d; best = i; }
    }
    if (best < 0) { // nothing visible — snap to the plain nearest as a fallback
      for (let i = 0; i < this.nav.length; i++) {
        const w = this.nav[i], d = Math.hypot(x - w.x, z - w.z);
        if (d < bd) { bd = d; best = i; }
      }
    }
    return best;
  }

  /** Shortest walk from waypoint a to waypoint b. With `avoid` (the guard, for
   *  a runner) a waypoint near that hero costs extra, so runners go round the
   *  guard instead of straight through the room it is standing in. */
  private route(a: number, b: number, avoid?: Player): number[] | null {
    const N = this.nav.length;
    const dist = new Array(N).fill(Infinity), prev = new Array(N).fill(-1), done = new Array(N).fill(false);
    dist[a] = 0;
    for (let k = 0; k < N; k++) {
      let n = -1;
      for (let i = 0; i < N; i++) if (!done[i] && (n < 0 || dist[i] < dist[n])) n = i;
      if (n < 0 || dist[n] === Infinity || n === b) break;
      done[n] = true;
      const w = this.nav[n];
      for (const m of this.navEdges[n]) {
        const v = this.nav[m];
        let cost = Math.hypot(v.x - w.x, v.z - w.z);
        if (avoid) cost += Math.max(0, GUARD_BERTH - Math.hypot(avoid.x - v.x, avoid.z - v.z)) * 4;
        if (dist[n] + cost < dist[m]) { dist[m] = dist[n] + cost; prev[m] = n; }
      }
    }
    if (dist[b] === Infinity) return null;
    const path: number[] = [];
    for (let cur = b; cur !== -1; cur = prev[cur]) path.unshift(cur);
    return path;
  }

  /** Immediate steering target toward (tx,tz), routed around walls. Uses
   *  string-pulling: aim at the farthest path waypoint still in clear sight. */
  private navTo(p: Player, tx: number, tz: number, avoid?: Player): [number, number] {
    if (this.segClear(p.x, p.z, tx, tz)) return [tx, tz];
    const start = this.nearestVisibleNode(p.x, p.z);
    const goal = this.nearestVisibleNode(tx, tz);
    if (start < 0 || goal < 0) return [tx, tz];
    if (start === goal) return [this.nav[start].x, this.nav[start].z];
    const path = this.route(start, goal, avoid);
    if (!path) return [this.nav[start].x, this.nav[start].z];
    // Farthest path node still in clear sight (string-pulling for smoothness)…
    let aim = path[0];
    for (const n of path) if (this.segClear(p.x, p.z, this.nav[n].x, this.nav[n].z)) aim = n;
    // …but once we've basically reached that node, commit to the NEXT hop along
    // the (hand-verified, traversable) graph edge so we don't stall on a node
    // whose successor is hidden behind a wall corner.
    const ai = path.indexOf(aim);
    if (ai < path.length - 1 && Math.hypot(p.x - this.nav[aim].x, p.z - this.nav[aim].z) < 4.5) aim = path[ai + 1];
    return [this.nav[aim].x, this.nav[aim].z];
  }

  private catchEscaper(p: Player) {
    p.standFacing = null;
    p.dead = true;
    (p as any)._outAt = ++this.caughtOrder;
    markDead(p);
    SFX.hit();
    this.ctx.fx.burst(p.x, p.z, p.hero.col, 20);
    this.ctx.fx.shake(2);
    this.ctx.fx.banner(p.you ? 'YOU GOT CAUGHT!' : `${p.hero.name} caught!`, '#FF4D4D');
    setObjective(`Escapers left: ${this.aliveEscapers().length}`);
    this.startGrace = TAG_GRACE; // a beat before the next can be tagged
  }

  // --- crates / walls --------------------------------------------------------
  private resolveCrates(p: Player) {
    for (const c of this.crates) {
      const dx = p.x - c.x, dz = p.z - c.z;
      const clampX = Math.max(-c.hw, Math.min(c.hw, dx));
      const clampZ = Math.max(-c.hd, Math.min(c.hd, dz));
      const nx = c.x + clampX, nz = c.z + clampZ;
      let ox = p.x - nx, oz = p.z - nz;
      let d = Math.hypot(ox, oz);
      if (d >= HITBOX_RADIUS) continue;
      if (d < 0.0001) {
        // Centre is inside the box — pop out along the smallest penetration.
        const px = c.hw - Math.abs(dx), pz = c.hd - Math.abs(dz);
        if (px < pz) { ox = Math.sign(dx) || 1; oz = 0; d = 1; }
        else { ox = 0; oz = Math.sign(dz) || 1; d = 1; }
      }
      const push = HITBOX_RADIUS - d;
      const ux = ox / d, uz = oz / d;
      p.x += ux * push; p.z += uz * push;
      const into = p.vx * ux + p.vz * uz;
      if (into < 0) { p.vx -= into * ux; p.vz -= into * uz; }
    }
  }

  private clampWalls(p: Player) {
    const H = this.ctx.halfSize - HITBOX_RADIUS;
    if (p.x < -H) { p.x = -H; if (p.vx < 0) p.vx = 0; }
    if (p.x > H) { p.x = H; if (p.vx > 0) p.vx = 0; }
    if (p.z < -H) { p.z = -H; if (p.vz < 0) p.vz = 0; }
    if (p.z > H) { p.z = H; if (p.vz > 0) p.vz = 0; }
  }

  // --- pickups ---------------------------------------------------------------
  private openSpot(): { x: number; z: number } {
    const H = this.ctx.halfSize - 4;
    for (let tries = 0; tries < 40; tries++) {
      const x = (Math.random() - 0.5) * 2 * H;
      const z = (Math.random() - 0.5) * 2 * H;
      const clearOfWalls = this.crates.every((c) => Math.abs(x - c.x) > c.hw + 2.5 || Math.abs(z - c.z) > c.hd + 2.5);
      const clearOfBoxes = this.boxes.every((b) => Math.hypot(x - b.x, z - b.z) > 14); // never right next to another pickup
      if (clearOfWalls && clearOfBoxes) return { x, z };
    }
    return { x: (Math.random() - 0.5) * 2 * H, z: (Math.random() - 0.5) * 2 * H };
  }

  private spawnBox() {
    const kinds: Box['kind'][] = ['shoes', 'freeze', 'sling'];
    const kind = kinds[Math.floor(Math.random() * kinds.length)];
    const { x, z } = this.openSpot();
    this.placeBox(kind, x, z);
  }

  private placeBox(kind: Box['kind'], x: number, z: number) {
    // Each pickup looks like what it does — a real running shoe, an ice shard,
    // or a slingshot — so you can tell at a glance what you're grabbing.
    const item = kind === 'shoes' ? makeShoe() : kind === 'freeze' ? makeIce() : makeSling();
    const group = new THREE.Group();
    item.position.y = 2.4;
    group.add(item);
    // A soft coloured glow ring on the ground marks it as a pickup.
    const col = kind === 'shoes' ? 0x7ed321 : kind === 'freeze' ? 0x4da6ff : 0xff3d9e;
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.6, 2.2, 20),
      new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.55, side: THREE.DoubleSide, forceSinglePass: true }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.2;
    group.add(ring);
    group.position.set(x, 0, z);
    this.ctx.scene.add(group);
    this.boxes.push({ x, z, kind, group });
  }

  private nearestBox(p: Player): Box | null {
    let best: Box | null = null, bd = Infinity;
    for (const b of this.boxes) { const d = Math.hypot(b.x - p.x, b.z - p.z); if (d < bd) { bd = d; best = b; } }
    return best;
  }

  private checkPickups() {
    for (let i = this.boxes.length - 1; i >= 0; i--) {
      const b = this.boxes[i];
      // Only ESCAPERS benefit — the guard walks over boxes.
      const taker = this.aliveEscapers().find((p) => Math.hypot(p.x - b.x, p.z - b.z) < HITBOX_RADIUS + 1.5);
      if (!taker) continue;
      this.ctx.scene.remove(b.group);
      this.boxes.splice(i, 1);
      if (b.kind === 'shoes') {
        // Speed is the only self-buff — outrun the guard for a few seconds.
        taker.shoesT = Math.max(taker.shoesT, 5);
        this.ctx.fx.banner(taker.you ? '👟 SPEED!' : '', '#7ED321');
      } else if (b.kind === 'freeze') {
        // Freeze the nearest RIVAL escaper in place (guard bait). No rival? the
        // guard gets it instead so the pickup is never wasted.
        const victim = this.nearestRival(taker);
        if (victim) {
          victim.freezeT = Math.max(victim.freezeT, victim.index === this.guardIdx ? 2 : 1.8);
          victim.zapped = true;
          SFX.zap();
          this.ctx.fx.burst(victim.x, victim.z, '#4DA6FF', 14);
          const froze = victim.index === this.guardIdx ? 'GUARD FROZEN' : `${victim.hero.name} FROZEN`;
          this.ctx.fx.banner(taker.you ? '❄️ ' + froze + '!' : victim.you ? '❄️ YOU\'RE FROZEN!' : '', '#4DA6FF');
        }
      } else {
        // Stun bolt: homing shot at the nearest rival (or the guard if alone).
        const victim = this.nearestRival(taker);
        if (victim) {
          this.fireBolt(taker, victim);
          this.ctx.fx.banner(taker.you ? '💫 STUN BOLT!' : '', '#FF3D9E');
        }
      }
      SFX.power();
    }
  }

  /** Nearest OTHER alive escaper to attack; if you're the last runner, the
   *  guard becomes the target so freeze/stun still do something. */
  private nearestRival(p: Player): Player | null {
    let best: Player | null = null, bd = Infinity;
    for (const q of this.aliveEscapers()) {
      if (q === p) continue;
      const d = Math.hypot(q.x - p.x, q.z - p.z);
      if (d < bd) { bd = d; best = q; }
    }
    return best ?? this.guard();
  }

  // --- stun bolt (homes on its target: stuns a rival, or slows the guard) -----
  private fireBolt(from: Player, target: Player) {
    const dx = target.x - from.x, dz = target.z - from.z, L = Math.hypot(dx, dz) || 1;
    const group = new THREE.Group();
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(0.9, 10, 10),
      new THREE.MeshStandardMaterial({ color: 0xff3d9e, emissive: 0xff3d9e, emissiveIntensity: 0.8 }),
    );
    m.position.y = 3;
    group.add(m);
    group.position.set(from.x, 0, from.z);
    this.ctx.scene.add(group);
    this.bolts.push({ x: from.x, z: from.z, vx: (dx / L) * 46, vz: (dz / L) * 46, group, life: 2.5, target });
  }

  private tickBolts(dt: number) {
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      const tg = b.target;
      b.life -= dt;
      // Gentle homing so it reliably connects with whoever it's chasing.
      const dx = tg.x - b.x, dz = tg.z - b.z, L = Math.hypot(dx, dz) || 1;
      b.vx += (dx / L) * 90 * dt; b.vz += (dz / L) * 90 * dt;
      const sp = Math.hypot(b.vx, b.vz) || 1; const cap = 52;
      if (sp > cap) { b.vx = (b.vx / sp) * cap; b.vz = (b.vz / sp) * cap; }
      b.x += b.vx * dt; b.z += b.vz * dt;
      b.group.position.set(b.x, 0, b.z);
      if (!tg.dead && L < HITBOX_RADIUS + 1.2) {
        SFX.hit();
        this.ctx.fx.burst(tg.x, tg.z, '#FF3D9E', 14);
        if (tg.index === this.guardIdx) {
          this.guardSlowT = Math.max(this.guardSlowT, 4);
          if (tg.you) this.ctx.fx.banner('SLOWED!', '#FF3D9E');
        } else {
          // Stun a rival: brief freeze + a shove in the bolt's direction.
          tg.freezeT = Math.max(tg.freezeT, 1.1);
          tg.zapped = true;
          const kl = Math.hypot(b.vx, b.vz) || 1;
          tg.vx += (b.vx / kl) * 9; tg.vz += (b.vz / kl) * 9;
          if (tg.you) this.ctx.fx.banner('💫 STUNNED!', '#FF3D9E');
        }
        this.ctx.scene.remove(b.group);
        this.bolts.splice(i, 1);
      } else if (b.life <= 0 || tg.dead) {
        this.ctx.scene.remove(b.group);
        this.bolts.splice(i, 1);
      }
    }
  }

  private doFinish(guardCaughtAll: boolean) {
    if (this.finished) return;
    this.finished = true;
    for (const b of this.boxes) this.ctx.scene.remove(b.group);
    for (const b of this.bolts) this.ctx.scene.remove(b.group);
    const ctx = this.ctx;
    ctx.players.forEach((p) => {
      if (p.index === this.guardIdx) (p as any)._res = guardCaughtAll ? '🥢 CAUGHT ALL' : 'GUARD';
      else (p as any)._res = p.dead ? 'CAUGHT' : '🏃 ESCAPED';
    });
    const subtitle = guardCaughtAll ? 'The guard caught everyone!' : 'The escape team survived!';
    ctx.finish(rankBy(ctx, (p) => {
      if (p.index === this.guardIdx) return guardCaughtAll ? 1e6 : -1;
      if (!p.dead) return 1e5; // survived
      return (p as any)._outAt ?? 0; // caught later ranks higher
    }), subtitle);
  }
}
