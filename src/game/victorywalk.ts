import type { Engine } from '../core/engine';
import type { Player } from './player';
import { equippedDance } from '../data/cosmetics';
import { reducedMotion } from './dance';
import { DEBUG } from '../core/storage';

// End-of-match ceremony: everyone RUNS to a line-up in finishing order
// (best on the left), the camera zooms in, medals + scores float above
// heads, and the WINNER dances (src/game/dance.ts) before the results
// screen appears. In a team game both winners dance.

const MEDALS = ['🥇', '🥈', '🥉', '4.'];

/** The 2 v 2 games: `ranked` starts with the two winners. */
/** Online 2 v 2: the players of the winning team (undefined in a free-for-all: the first of the ranking dances). */
export function teamWinners(m: { mode: string; winnerTeam: number; ranking: { slot: number; team: number }[] }, players: Player[]): Player[] | undefined {
  return m.mode === '2v2' ? m.ranking.filter((r) => r.team === m.winnerTeam).map((r) => players[r.slot]).filter(Boolean) : undefined;
}
export const isTeamGame = (mechanic?: string) => mechanic === 'dodgeball' || mechanic === 'coaster' || mechanic === 'foosball';

export function victoryWalk(
  engine: Engine,
  ranked: Player[],
  labels: string[],
  _opts: { z?: number; follow?: boolean; kart?: boolean; laneZ?: number; /** Who dances (a team game: both winners). Default: the first of `ranked`. */ dancers?: Player[] },
  done: () => void,
) {
  const kart = !!_opts.kart;
  const dancers = _opts.dancers?.length ? _opts.dancers : ranked.slice(0, 1);
  const still = reducedMotion();
  if (kart) return kartVictory(engine, ranked, labels, _opts.laneZ ?? 19, done);
  const spots = ranked.map((_, i) => ({ x: (i - (ranked.length - 1) / 2) * 7.5, z: 5 }));
  ranked.forEach((p, i) => {
    p.dead = false;
    p.group.visible = true;
    p.freezeT = 0;
    p.zapped = false;
    p.flinchT = 0;
    p.held = false;
    p.y = 0;
    p.vy = 0;
    p.sitting = false;       // stand up for the parade (e.g. Musical Chairs)
    p.fallen = false;
    p.standFacing = null;
    p.group.scale.setScalar(1);
    // Online the seat's dance came with the match (the same on every phone and the TV);
    // offline the player wears the dance chosen in the locker and a bot its hero's own.
    if (still) p.dance = '';
    else p.dance ||= p.you ? equippedDance(p.hero.key) : p.hero.key;
    if (DEBUG) (globalThis as Record<string, unknown>).__walk = ranked.map((q) => [q.index, q.hero.key, q.dance, dancers.includes(q)]); // tests: who dances what
    p.setStatusIcon(`${MEDALS[i] ?? i + 1 + '.'} ${labels[i] ?? ''}`.trim(), 6);
  });
  // Camera: frame the WHOLE line-up (4 heroes span ~22 units) with headroom
  // for the medals + the winner's jump — not a tight zoom on the middle two.
  engine.camera.frameStage(14.5, 5);

  let t = 0;
  engine.start((dt, elapsed) => {
    t += dt;
    ranked.forEach((p, i) => {
      const s = spots[i];
      if (t < 1.15) {
        // Run to your place in line.
        const dx = s.x - p.x, dz = s.z - p.z;
        const L = Math.hypot(dx, dz);
        const step = Math.min(L, dt * Math.max(14, L * 3));
        if (L > 0.1) {
          p.vx = (dx / L) * 14; // facing follows velocity
          p.x += (dx / L) * step;
          p.z += (dz / L) * step;
        }
      } else {
        // In line: settle, face front.
        p.x += (s.x - p.x) * 0.2;
        p.z += (s.z - p.z) * 0.2;
        p.vx = 0;
        p.vz = 0;
        p.standFacing = 0; // everyone turns to the camera
        // The winner dances; everyone else reacts too: a polite clap, and the last-place slump.
        if (dancers.includes(p)) p.celebrate = true;
        else p.podium = i === ranked.length - 1 ? 'lose' : 'clap';
      }
      p.group.position.set(p.x, p.y, p.z);
      p.bob(elapsed, p.index);
      p.tickEffects(dt);
    });
    // Run to the line (~1.15s) then celebrate for a full 5s before results.
    if (t > 6.2) {
      for (const p of ranked) { p.celebrate = false; p.standFacing = null; }
      engine.stop();
      done();
    }
  });
}

// Kart victory: the drivers STAY in their karts, line up ON THE ROAD in
// finishing order facing the camera, and do a hands-only seated dance.
function kartVictory(engine: Engine, ranked: Player[], labels: string[], laneZ: number, done: () => void) {
  const spots = ranked.map((_, i) => ({ x: (i - (ranked.length - 1) / 2) * 6.5, z: laneZ }));
  ranked.forEach((p, i) => {
    p.dead = false;
    p.group.visible = true;
    p.freezeT = 0; p.zapped = false; p.flinchT = 0; p.held = false;
    p.y = 0.55; p.vy = 0; p.vx = 0; p.vz = 0;
    p.sitting = true;              // stay in the kart
    p.standFacing = 0;             // face the camera (+z)
    p.celebrate = true;            // hands-only seated cheer
    p.group.scale.setScalar(1);
    p.setStatusIcon(`${MEDALS[i] ?? i + 1 + '.'} ${labels[i] ?? ''}`.trim(), 6);
  });
  engine.camera.frameStage(13.5, laneZ);
  let t = 0;
  engine.start((dt, elapsed) => {
    t += dt;
    ranked.forEach((p, i) => {
      const s = spots[i];
      // Ease the kart + driver into the road line-up.
      p.x += (s.x - p.x) * Math.min(1, dt * 4);
      p.z += (s.z - p.z) * Math.min(1, dt * 4);
      p.vx = 0; p.vz = 0;
      p.group.position.set(p.x, p.y, p.z);
      const k = (p as any).kart as { position: { set: (x: number, y: number, z: number) => void }; rotation: { y: number } } | undefined;
      if (k) { k.position.set(p.x, 0, p.z); k.rotation.y = 0; }
      p.bob(elapsed, p.index);
      p.tickEffects(dt);
    });
    if (t > 6.2) {
      ranked.forEach((p) => (p.celebrate = false));
      engine.stop();
      done();
    }
  });
}
