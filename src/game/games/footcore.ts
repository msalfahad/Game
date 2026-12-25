// FOOT BRAWL — the rules, with no rendering and no DOM, so the same code runs
// in the match (games/foosball.ts draws it) and in the balance harness
// (scripts/qa/foot-sim.mjs plays thousands of matches in Node).
//
// 2v2 table football. BLUE (seats 0-1, left) vs RED (seats 2-3, right); seat 0
// and 2 are the ATTACKERS on the mid-field rails, 1 and 3 the DEFENDERS in
// front of their own goal. Heroes only slide up/down their rail. Touching the
// ball kicks it toward the rival goal.
//   SMASH — a cannon shot when the ball is in reach (3 s). A rival who blocks it
//           is DIZZY for a moment (then immune for a while).
//   WIDEN — opens the RIVAL goal wide for a few seconds (6 s).
// First team to 3 goals in a one-minute match.
//
// What was wrong before (measured with scripts/qa/foot-human.mjs, a thumb with
// a 0.3 s reaction): 0.1 shots per match reached the red goal line, 7 of 10
// matches ended 0-0, and the player was DIZZY for 31 % of the match.
//   - a hero blocked a third of the pitch width each and the red defender
//     followed the ball perfectly, so it covered the whole goal;
//   - a SMASH flew where the ball happened to sit beside the hero: into a wall;
//   - every SMASH stunned whoever stood in its line at once, the player's own
//     team-mate included, for 1.2 s, with nothing to stop the next one.

export const BALL_R = 1.0;
/** Body radius that stops the ball (the heroes are drawn to match). */
export const HERO_R = 1.7;
export const PAD = HERO_R + BALL_R;   // centre distance at which a hero touches the ball
export const WIN_GOALS = 3;
export const MATCH_SECS = 60;

export const T = {
  ballSpeed: 18,        // a rolling ball never drops under this
  ballMax: 30,          // ... and bleeds back to this after a cannon shot
  smashV: 43,
  smashDecay: 16,       // u/s lost per second above ballMax
  move: 22,             // a hero's slide speed
  smashCd: 3,
  smashReach: PAD + 4.3, // how near the ball must be for SMASH
  smashBuffer: 0.4,     // a tap this early still fires when the ball arrives
  stun: 0.5,
  immune: 7,            // no second DIZZY for this long after one ends
  widenCd: 6,
  widenTime: 3.5,
  widenMul: 1.6,
  resetTime: 1.4,
  kickoffLock: 1.2,     // no SMASH for this long after a kick-off (no goal straight from the centre spot)
  // --- bots ---
  botSpeed: 0.58,       // + cap x botSpeedCap of a player's slide speed
  botSpeedCap: 0.44,
  botAway: 0.7,         // pace while the ball is in the other half
  botDelay: 0.13,       // how late a bot sees the ball (s): botDelay + diff.lapse x botLapse
  botLapse: 0.42,
  botErr: 5.5,            // x diff.err = how far off its spot it stands (units)
  botSmash: 3.6,        // (x (0.4 + cap)) SMASH decisions per second with the ball in reach
  botWiden: 0.5,       // WIDEN decisions per second when it makes sense
  botSpread: 1.4,       // aim scatter at the goal line: botSpread + diff.err x botSpreadErr
  botSpreadErr: 6.5,
  youSpread: 1.4,       // the player's aim scatter at the goal line
  rubber: 0.45,          // the rivals react this much later / aim this much worse per goal they lead by (and the reverse), 2 goals at most
  edge: 0.2,               // the rivals are this much sharper than their difficulty says while the score is level
};

export interface FootDiff { cap: number; err: number; lapse: number }

export type FootEvent =
  | { k: 'goal'; team: number; x: number; z: number; hot: boolean; by: number }
  | { k: 'smash'; i: number; x: number; z: number }
  | { k: 'stun'; i: number }
  | { k: 'touch'; i: number; x: number; z: number; hot: boolean }
  | { k: 'wall'; end: boolean; x: number; z: number }
  | { k: 'kickoff' }
  | { k: 'widen'; i: number; side: number }
  | { k: 'miss'; i: number };

interface Seen { t: number; bx: number; bz: number; bvx: number; bvz: number }

export const teamOf = (i: number) => (i < 2 ? 0 : 1);
/** The skill of the player's bot team-mate, whatever difficulty the rivals play at ("normal"). */
const MATE: FootDiff = { cap: 0.66, err: 0.18, lapse: 0.38 };

export class FootCore {
  readonly X: number; readonly Z: number; readonly goalHalf: number;
  readonly railX: number[];
  pz = [0, 0, 0, 0]; pvz = [0, 0, 0, 0];
  bx = 0; bz = 0; bvx = 0; bvz = 0;
  /** Team whose SMASH the ball is carrying; -1 = an ordinary ball. */
  hot = -1;
  score = [0, 0];               // [blue, red]
  resetT = 1.6;
  time = 0;
  finished = false;
  smashCd = [0, 0, 0, 0]; widenCd = [0, 0, 0, 0];
  stunT = [0, 0, 0, 0]; immuneT = [0, 0, 0, 0];
  armT = [0, 0, 0, 0];           // a SMASH tap waiting for the ball to arrive
  widenT = [0, 0];               // per goal (0 = left / blue's, 1 = right / red's)
  smashCount = [0, 0, 0, 0];
  events: FootEvent[] = [];
  /** Who touched the ball last (seat), for the "who scored" call. */
  lastTouch = -1;

  private hist: Seen[] = [];
  private botOff = [0, 0, 0, 0];
  private botOffT = [0, 0, 0, 0];
  private kickTo = -1;           // side the next kick-off rolls to (0 = random); the opening one rolls to the player's team

  constructor(halfSize: number, private diff: FootDiff, private rand: () => number = Math.random) {
    this.X = halfSize * 0.52; this.Z = halfSize * 0.42; this.goalHalf = this.Z * 0.44;
    // Attackers in mid-field, defenders in front of their own goal.
    this.railX = [-this.X * 0.34, -this.X * 0.80, this.X * 0.34, this.X * 0.80];
    this.placeHeroes();
  }

  private placeHeroes() {
    for (let i = 0; i < 4; i++) { this.pz[i] = (i % 2 === 0 ? -1 : 1) * this.Z * 0.28; this.pvz[i] = 0; }
  }

  dirOf(i: number): number { return i < 2 ? 1 : -1; }
  enemyGoalSide(team: number): number { return team === 0 ? 1 : 0; }
  effGoalHalf(side: number): number { return this.goalHalf * (this.widenT[side] > 0 ? T.widenMul : 1); }
  private live(): boolean { return !this.finished && this.resetT <= 0; }

  /** The ball is close enough for seat `i` to SMASH it. */
  inReach(i: number): boolean {
    return Math.hypot(this.bx - this.railX[i], this.bz - this.pz[i]) < T.smashReach;
  }
  /** SMASH would fire right now (what the button's "SMASH NOW" cue shows). */
  canSmash(i: number): boolean {
    return this.live() && this.stunT[i] <= 0 && this.smashCd[i] <= 0 && this.inReach(i);
  }

  // --- the two buttons --------------------------------------------------------
  /** A SMASH tap. Fires now if it can; otherwise it is remembered for a moment
   *  and fires when the ball comes into reach (a thumb is never frame-perfect).
   *  A tap that meets no ball costs nothing. */
  doSmash(i: number): boolean {
    if (!this.live() || this.stunT[i] > 0) return false;
    if (this.canSmash(i)) { this.fire(i); return true; }
    this.armT[i] = T.smashBuffer;
    this.events.push({ k: 'miss', i });
    return false;
  }

  private fire(i: number) {
    const dir = this.dirOf(i), team = teamOf(i);
    this.smashCd[i] = T.smashCd; this.armT[i] = 0; this.smashCount[i]++;
    // The ball is struck from the hero's foot ...
    this.bx = this.railX[i] + dir * (PAD + 0.4);
    this.bz = this.pz[i] + Math.max(-1.4, Math.min(1.4, this.bz - this.pz[i]));
    // ... at the open part of the goal.
    const gx = dir * (this.X - BALL_R), tz = this.aim(i);
    const dx = gx - this.bx, dz = tz - this.bz, L = Math.hypot(dx, dz) || 1;
    this.bvx = (dx / L) * T.smashV; this.bvz = (dz / L) * T.smashV;
    this.hot = team; this.lastTouch = i;
    this.events.push({ k: 'smash', i, x: this.bx, z: this.bz });
  }

  /** Where on the goal line a SMASH is aimed: the side the rival defender (and,
   *  if it stands in the way, the rival attacker) leaves open, plus scatter. */
  private aim(i: number): number {
    const dir = this.dirOf(i), team = teamOf(i), side = this.enemyGoalSide(team);
    const h = Math.max(1, this.effGoalHalf(side) - BALL_R * 1.5);
    const keeper = team === 0 ? 3 : 1, mid = team === 0 ? 2 : 0;
    const gx = dir * (this.X - BALL_R);
    let best = 0, bestScore = -1;
    for (const c of [-0.8, -0.4, 0, 0.4, 0.8]) {
      const tz = c * h;
      let s = 99;
      for (const o of [keeper, mid]) {
        if (this.stunT[o] > 0.25) continue;                    // dizzy: cannot block
        const f = (this.railX[o] - this.bx) / (gx - this.bx);  // where along the shot its rail is
        if (f <= 0 || f >= 1) continue;                        // already behind the ball
        s = Math.min(s, Math.abs(this.bz + (tz - this.bz) * f - this.pz[o]));
      }
      s += (1 - Math.abs(c)) * 0.3;                            // all else equal, the middle
      if (s > bestScore) { bestScore = s; best = tz; }
    }
    const spread = i === 0 ? T.youSpread : (T.botSpread + (team === 0 ? MATE : this.diff).err * T.botSpreadErr) * this.form(team);
    return best + this.gauss() * spread;
  }

  private gauss(): number { return (this.rand() + this.rand() + this.rand() + this.rand() - 2) * 0.87; } // about N(0, 0.5)

  /** WIDEN — throw the rival goal wide open for a few seconds. */
  doWiden(i: number): boolean {
    if (!this.live() || this.stunT[i] > 0 || this.widenCd[i] > 0) return false;
    this.widenCd[i] = T.widenCd;
    const side = this.enemyGoalSide(teamOf(i));
    this.widenT[side] = T.widenTime;
    this.events.push({ k: 'widen', i, side });
    return true;
  }

  applyStun(i: number) {
    this.stunT[i] = T.stun; this.immuneT[i] = T.stun + T.immune; this.armT[i] = 0;
    this.events.push({ k: 'stun', i });
  }

  // --- one frame --------------------------------------------------------------
  /** `ay` is the player's stick, -1 (up the screen, -z) .. 1. */
  step(dt: number, ay: number) {
    if (this.finished) return;
    this.time += dt;
    for (let i = 0; i < 4; i++) {
      this.smashCd[i] = Math.max(0, this.smashCd[i] - dt);
      this.widenCd[i] = Math.max(0, this.widenCd[i] - dt);
      this.stunT[i] = Math.max(0, this.stunT[i] - dt);
      this.immuneT[i] = Math.max(0, this.immuneT[i] - dt);
      this.armT[i] = Math.max(0, this.armT[i] - dt);
    }
    for (const side of [0, 1]) this.widenT[side] = Math.max(0, this.widenT[side] - dt);

    if (this.resetT > 0) {
      this.resetT -= dt;
      if (this.resetT <= 0) this.kickoff();
      return;
    }
    this.moveHero(0, ay * T.move, dt);
    for (let i = 1; i < 4; i++) this.moveBot(i, dt);
    for (let i = 0; i < 4; i++) if (this.armT[i] > 0 && this.canSmash(i)) this.fire(i);
    this.tickBall(dt);
    this.hist.push({ t: this.time, bx: this.bx, bz: this.bz, bvx: this.bvx, bvz: this.bvz });
    while (this.hist.length > 2 && this.hist[1].t < this.time - 0.8) this.hist.shift();
  }

  private moveHero(i: number, v: number, dt: number) {
    if (this.stunT[i] > 0) { this.pvz[i] = 0; return; }
    const lim = this.Z - HERO_R, z0 = this.pz[i];
    this.pz[i] = Math.max(-lim, Math.min(lim, z0 + v * dt));
    this.pvz[i] = dt > 0 ? (this.pz[i] - z0) / dt : 0;
  }

  /** How sharp the rival bots are right now: 1 = as the difficulty says; a
   *  team that leads eases off, a team that trails wakes up. Keeps a match
   *  close instead of running away 3-0 (the player's team-mate never changes). */
  private form(team: number): number {
    if (team === 0) return 1;
    return Math.max(0.5, 1 - T.edge + T.rubber * Math.max(-2, Math.min(2, this.score[1] - this.score[0])));
  }

  /** The ball as a bot saw it `delay` seconds ago. */
  private seen(delay: number): Seen {
    const t = this.time - delay, h = this.hist;
    for (let k = h.length - 1; k >= 0; k--) if (h[k].t <= t) return h[k];
    return h[0] ?? { t: 0, bx: this.bx, bz: this.bz, bvx: this.bvx, bvz: this.bvz };
  }
  /** z folded back into the pitch (side-wall bounces). */
  private fold(z: number): number {
    const lim = this.Z - BALL_R;
    for (let k = 0; k < 4 && Math.abs(z) > lim; k++) z = z > 0 ? 2 * lim - z : -2 * lim - z;
    return Math.max(-lim, Math.min(lim, z));
  }

  private moveBot(i: number, dt: number) {
    if (this.stunT[i] > 0) { this.pvz[i] = 0; return; }
    // The rivals play at the chosen difficulty; the player's team-mate is always an average one.
    const team = teamOf(i), dir = this.dirOf(i), x = this.railX[i], d = team === 0 ? MATE : this.diff;
    const keeper = i % 2 === 1;
    const form = this.form(team);
    const s = this.seen(T.botDelay + d.lapse * T.botLapse * form);
    // Where will the ball cross my rail? (as far as I can tell from what I saw)
    const tx = (x - s.bx) / (s.bvx || 1e-6);
    let target = tx > 0 && tx < 1.6 ? this.fold(s.bz + s.bvz * tx) : s.bz * (keeper ? 0.55 : 1);
    if (this.time >= this.botOffT[i]) { this.botOff[i] = (this.rand() - 0.5) * 2 * d.err * T.botErr * form; this.botOffT[i] = this.time + 0.45; }
    target += this.botOff[i];
    if (keeper) { const m = this.effGoalHalf(team) + 0.6; target = Math.max(-m, Math.min(m, target)); }
    const mine = team === 0 ? s.bx < 3 : s.bx > -3;
    const spd = T.move * (mine ? 1 : T.botAway) * (T.botSpeed + d.cap * T.botSpeedCap);
    const dz = target - this.pz[i];
    this.moveHero(i, Math.abs(dz) < 0.25 ? 0 : Math.max(-spd, Math.min(spd, dz / Math.max(dt, 1e-3))), dt);

    if (this.canSmash(i) && this.rand() < T.botSmash * (0.4 + d.cap) * dt) this.fire(i);
    // WIDEN when the ball is on its way to a team-mate (or me) in the rival half and the goal is still shut.
    const side = this.enemyGoalSide(team);
    const attacking = dir * this.bx > -2 && dir * this.bvx > 0;
    if (this.widenCd[i] <= 0 && this.widenT[side] <= 0 && attacking && this.rand() < T.botWiden * (0.5 + d.cap) * dt) this.doWiden(i);
  }

  tickBall(dt: number) {
    const sp0 = Math.hypot(this.bvx, this.bvz);
    const n = Math.max(1, Math.ceil(sp0 * dt / 0.9));
    const h = dt / n;
    for (let k = 0; k < n; k++) if (this.subStep(h)) return;
    // Speed: an ordinary ball keeps rolling; a cannon shot bleeds back to the cap.
    let sp = Math.hypot(this.bvx, this.bvz);
    if (sp < 1e-6) return;
    let to = sp;
    if (sp < T.ballSpeed) to = Math.min(T.ballSpeed, sp + 40 * dt);
    else if (sp > T.ballMax) to = Math.max(T.ballMax, sp - T.smashDecay * dt);
    if (to !== sp) { this.bvx *= to / sp; this.bvz *= to / sp; sp = to; }
    // Never a ball that only bounces between the side walls.
    if (Math.abs(this.bvx) < 6) this.bvx += (this.bvx >= 0 ? 1 : -1) * 24 * dt;
  }

  /** Returns true when a goal ended the play. */
  private subStep(h: number): boolean {
    const X = this.X, Z = this.Z;
    this.bx += this.bvx * h; this.bz += this.bvz * h;
    if (this.bz > Z - BALL_R) { this.bz = Z - BALL_R; this.bvz = -Math.abs(this.bvz); this.events.push({ k: 'wall', end: false, x: this.bx, z: this.bz }); }
    if (this.bz < -Z + BALL_R) { this.bz = -Z + BALL_R; this.bvz = Math.abs(this.bvz); this.events.push({ k: 'wall', end: false, x: this.bx, z: this.bz }); }
    for (const sx of [-1, 1]) {
      if (sx < 0 ? this.bx < -X + BALL_R : this.bx > X - BALL_R) {
        const side = sx < 0 ? 0 : 1;
        if (Math.abs(this.bz) < this.effGoalHalf(side)) { this.onGoal(sx < 0 ? 1 : 0); return true; }
        this.bx = sx * (X - BALL_R); this.bvx = -this.bvx;
        if (this.hot >= 0) { this.hot = -1; this.bvx *= 0.6; this.bvz *= 0.6; } // a cannon shot dies on the end boards
        this.events.push({ k: 'wall', end: true, x: this.bx, z: this.bz });
      }
    }
    for (let i = 0; i < 4; i++) {
      if (this.stunT[i] > 0) continue;                       // dizzy: cannot block
      const team = teamOf(i);
      if (this.hot === team) continue;                       // a team-mate's cannon shot flies past
      const px = this.railX[i], dx = this.bx - px, dz = this.bz - this.pz[i], d = Math.hypot(dx, dz);
      if (d >= PAD || d < 1e-4) continue;
      const nz = dz / d, sp = Math.hypot(this.bvx, this.bvz), dir = this.dirOf(i);
      const wasHot = this.hot >= 0;
      this.bx = px + dir * (PAD + 0.3);
      this.bz = this.pz[i] + nz * PAD;
      if (wasHot && this.immuneT[i] <= 0) {
        // Blocked a cannon shot: the ball drops in front of the blocker, who is dizzy.
        this.bvx = dir * T.ballSpeed * 0.8; this.bvz = nz * sp * 0.3;
        this.applyStun(i);
      } else {
        this.bvx = dir * Math.max(sp * 0.72, T.ballSpeed * 0.85);
        this.bvz = nz * sp * 0.6 + this.pvz[i] * 0.5;
        if (wasHot) { const k = T.ballMax / Math.max(T.ballMax, Math.hypot(this.bvx, this.bvz)); this.bvx *= k; this.bvz *= k; }
      }
      this.hot = -1; this.lastTouch = i;
      this.events.push({ k: 'touch', i, x: this.bx, z: this.bz, hot: wasHot });
    }
    return false;
  }

  onGoal(scorer: number) {
    this.score[scorer]++;
    this.events.push({ k: 'goal', team: scorer, x: this.bx, z: this.bz, hot: this.hot >= 0, by: this.lastTouch });
    this.bx = 0; this.bz = 0; this.bvx = 0; this.bvz = 0; this.hot = -1;
    this.resetT = T.resetTime;
    this.widenT = [0, 0];
    this.kickTo = scorer === 0 ? 1 : -1;   // the kick-off rolls to the team that conceded: it attacks first
    this.placeHeroes();
    for (let i = 0; i < 4; i++) { this.stunT[i] = 0; this.armT[i] = 0; }
    this.hist.length = 0;
  }

  private kickoff() {
    const dir = this.kickTo || (this.rand() < 0.5 ? 1 : -1);
    this.kickTo = 0;
    this.bvx = dir * T.ballSpeed * 0.8; this.bvz = (this.rand() - 0.5) * T.ballSpeed * 0.6;
    for (let i = 0; i < 4; i++) this.smashCd[i] = Math.max(this.smashCd[i], T.kickoffLock);
    this.events.push({ k: 'kickoff' });
  }
}
