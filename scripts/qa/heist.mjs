// Night Heist (dune-4) balance: scripted players against the bots.
//
//   node scripts/qa/heist.mjs [scenarios=all] [matches=10] [difficulty=normal] [--sim] [--tune=<json>]
//
// Scenarios (the human is seat 0; the role is forced through the ?debug=1 test handle):
//   robber-decent  finds the cop, shines, backs off when the cop comes for him
//   robber-idle    never moves, never shines
//   cop-decent     runs through the nearest robber he can see, never stops
//   cop-idle       never moves
//   cop-smart      (only on request) like cop-decent, but runs from the torches while one is on him
// For each one: who won, the length of the match, how long the human was
// stunned (total and worst 6 s window), seconds of light per robber, the
// human's place. The "bots" line counts only matches of robber-idle: one bot
// cop against two bot robbers plus a robber who does nothing.
//
// Default: every match runs through the real match loop (fast clock, no
// drawing). --sim calls the game's tick directly, about 20x faster, for trying
// numbers; --tune={"gain":0.2} overrides the game's numbers for the run.
// Exit code 1 if a target in TARGETS is missed (only checked at normal, 10+ matches).
import { launch, newPage, turbo, gotoTitle, startGame, checker } from './lib.mjs';

const args = process.argv.slice(2);
const SIM = args.includes('--sim');
const tuneArg = args.find((a) => a.startsWith('--tune='));
const TUNE = tuneArg ? JSON.parse(tuneArg.slice(7)) : null;
const pos = args.filter((a) => !a.startsWith('--'));
const ALL = ['robber-decent', 'robber-idle', 'cop-decent', 'cop-idle'];
const scenarios = pos[0] && pos[0] !== 'all' ? pos[0].split(',') : ALL;
const N = Number(pos[1] ?? 10);
const DIFF = pos[2] ?? 'normal';
const DIFFS = { easy: { cap: 0.5, err: 0.3, lapse: 0.6 }, normal: { cap: 0.66, err: 0.18, lapse: 0.38 }, hard: { cap: 0.82, err: 0.08, lapse: 0.18 }, expert: { cap: 0.95, err: 0.03, lapse: 0.08 } };

// Everything below runs inside the page.
const PAGE = () => {
  const RANGE = [0, 11, 16, 22];
  const H = {
    kind: 'robber-idle', rec: null, t: 0, think: 0, mem: { x: 0, z: 0, age: 99 }, plan: { ax: 0, ay: 0, torch: false }, lastHit: -1,
    game: () => window.__ba.match.game,
    begin(kind) {
      const g = H.game();
      H.kind = kind; H.t = 0; H.think = 0; H.mem = { x: 0, z: 0, age: 99 }; H.plan = { ax: 0, ay: 0, torch: false }; H.lastHit = -1;
      H.rec = { kind, cop: g.policeIdx, dur: 0, stun: 0, worst6: 0, stuns: 0, line: [], ranked: null, policeWon: null };
    },
    // --- the scripted human --------------------------------------------------
    control(dt) {
      const g = H.game(), inp = window.__ba.input, P = g.ctx.players, you = P[0], cop = P[g.policeIdx];
      H.t += dt; H.think -= dt; H.mem.age += dt;
      if (H.kind.endsWith('idle')) { inp.ax = 0; inp.ay = 0; return; }
      if (H.think <= 0) {
        H.think = 0.2; // a person does not re-decide every frame
        if (H.kind === 'robber-decent') H.robber(g, you, cop);
        else H.cop(g, you, P);
      }
      inp.ax = H.plan.ax; inp.ay = H.plan.ay;
      if (!g.youPolice && you.freezeT <= 0 && g.lightOn[0] !== H.plan.torch && (H.plan.torch ? g.battery[0] > 0.2 : true)) g.ability();
    },
    go(you, x, z, sign = 1) {
      const dx = x - you.x, dz = z - you.z, L = Math.hypot(dx, dz) || 1;
      H.plan.ax = (dx / L) * sign; H.plan.ay = (dz / L) * sign;
    },
    robber(g, you, cop) {
      const vis = g.litForLocal(cop, you); // only what a player can see on the screen
      if (vis) H.mem = { x: cop.x, z: cop.z, age: 0 };
      const d = Math.hypot(cop.x - you.x, cop.z - you.z);
      const range = RANGE[g.bars(0)];
      if (vis) {
        const los = g.segClear(you.x, you.z, cop.x, cop.z);
        const cv = Math.hypot(cop.vx, cop.vz);
        const atMe = cv > 4 && (cop.vx * (you.x - cop.x) + cop.vz * (you.z - cop.z)) / (cv * (d || 1)) > 0.8;
        if (d < 9 || (atMe && d < 14)) H.go(you, cop.x, cop.z, -1);        // he is coming: back off
        else if (!los || d > range - 3) H.go(you, cop.x, cop.z, 1);        // close in
        else if (!g.lock0) H.go(you, cop.x, cop.z, 0.4);                   // turn the torch onto him
        else { H.plan.ax = 0; H.plan.ay = 0; }                             // hold the beam
        H.plan.torch = g.nightFell && los && d < range + 1 && (g.lightOn[0] ? true : g.battery[0] >= 3);
      } else {
        H.plan.torch = false;
        const mate = g.robbers().find((q) => q.index !== 0 && g.emitting(q.index)); // a lit torch: the action is there
        if (H.mem.age < 4) H.go(you, H.mem.x, H.mem.z);
        else if (mate) H.go(you, mate.x, mate.z);
        else H.go(you, Math.sin(H.t * 0.4) * 12, Math.cos(H.t * 0.4) * 12);
      }
    },
    cop(g, you, P) {
      if (H.kind === 'cop-smart') {
        // Keeps out of the light first: with a torch on him he runs from the torches, and only hunts in the dark.
        const on = g.robbers().filter((q) => q.freezeT <= 0 && g.emitting(q.index) && Math.hypot(q.x - you.x, q.z - you.z) < 24);
        if (on.length) {
          let ax = 0, az = 0;
          for (const q of on) { const d = Math.hypot(you.x - q.x, you.z - q.z) || 1; ax += (you.x - q.x) / d; az += (you.z - q.z) / d; }
          // Along the wall rather than into the corner.
          const R = 24;
          if (Math.abs(you.x + ax * 6) > R) ax = 0;
          if (Math.abs(you.z + az * 6) > R) az = 0;
          if (!ax && !az) { ax = -Math.sign(you.x); az = -Math.sign(you.z); }
          const L = Math.hypot(ax, az) || 1;
          H.plan.ax = ax / L; H.plan.ay = az / L;
          return;
        }
      }
      const seen = g.robbers().filter((q) => g.litForLocal(q, you) && q.freezeT <= 0 && g.immuneT[q.index] <= 0);
      let t = null, best = 1e9;
      for (const q of seen) {
        const d = Math.hypot(q.x - you.x, q.z - you.z) + (q.index === H.lastHit ? 10 : 0);
        if (d < best) { best = d; t = q; }
      }
      const down = g.robbers().find((q) => q.freezeT > 1.6);
      if (down) H.lastHit = down.index;
      if (t) {
        const dx = t.x - you.x, dz = t.z - you.z, L = Math.hypot(dx, dz) || 1;
        H.go(you, t.x + (dx / L) * 5, t.z + (dz / L) * 5); // run through him: the tag lands from behind
      } else H.go(you, Math.sin(H.t * 0.7) * 16, Math.cos(H.t * 0.5) * 16); // nobody in sight: keep moving
    },
    // --- bookkeeping -----------------------------------------------------------
    record(dt) {
      const g = H.game(), r = H.rec, you = g.ctx.players[0];
      r.dur += dt;
      const st = !g.youPolice && you.freezeT > 0;
      if (st) r.stun += dt;
      r.line.push(st ? dt : 0);
    },
    end(ranked, policeWon) {
      const g = H.game(), r = H.rec;
      r.ranked = ranked.map((p) => p.index); r.policeWon = policeWon;
      r.lit = g.litSec.map((v) => +v.toFixed(2)); r.exposure = +g.exposure.toFixed(2);
      r.stuns = g.stunCount.slice();
      // Worst 6 s window of stun time (frames are 1/60 s).
      let sum = 0, worst = 0; const W = 360;
      for (let i = 0; i < r.line.length; i++) { sum += r.line[i]; if (i >= W) sum -= r.line[i - W]; if (sum > worst) worst = sum; }
      r.worst6 = +worst.toFixed(2); r.stun = +r.stun.toFixed(2); r.dur = +r.dur.toFixed(1); delete r.line;
      const robbers = r.ranked.filter((i) => i !== r.cop);
      r.youPlace = r.cop === 0 ? null : robbers.indexOf(0) + 1; // 1..3 among the robbers
      return r;
    },
    // Real loop: wrap the running game's tick and finish.
    hook(kind) {
      const g = H.game();
      H.begin(kind);
      const tick = g.tick.bind(g), fin = g.ctx.finish;
      g.tick = (dt, el) => { if (g.finished) return tick(dt, el); H.control(dt); tick(dt, el); if (dt > 0 && !g.finished) H.record(dt); };
      g.ctx.finish = (ranked, sub) => { H.done = H.end(ranked, /cop survived/.test(sub)); fin(ranked, sub); };
    },
    // Direct ticking: many matches in one call, nothing is drawn.
    sim(kind, n, diff) {
      const g = H.game(), ctx = g.ctx, out = [];
      ctx.diff = diff;
      for (let m = 0; m < n; m++) {
        let res = null;
        ctx.finish = (ranked, sub) => { res = H.end(ranked, /cop survived/.test(sub)); };
        g.init(ctx);
        H.begin(kind);
        for (let f = 0; f < 6000 && !res; f++) { H.control(1 / 60); g.tick(1 / 60, f / 60); if (!res) H.record(1 / 60); }
        out.push(res ?? { kind, error: 'no finish' });
      }
      return out;
    },
  };
  window.__heist = H;
};

const browser = await launch();
const all = {};
for (const sc of scenarios) {
  const role = sc.startsWith('cop') ? 'cop' : 'robber';
  const runs = [];
  if (SIM) {
    const { ctx, page, log } = await newPage(browser, { clock: 'fast' });
    await gotoTitle(page, '?debug=1');
    await page.evaluate(([r, t]) => { window.__mazeRole = r; window.__mazeTune = t; }, [role, TUNE]);
    await page.evaluate(PAGE);
    await startGame(page, 'dune-4');
    await turbo(page, 4000);
    await page.evaluate(() => { window.__natural = false; });
    runs.push(...await page.evaluate(([k, n, d]) => window.__heist.sim(k, n, d), [sc, N, DIFFS[DIFF]]));
    if (log.pageerrors.length) console.log('PAGE ERRORS', log.pageerrors);
    await ctx.close();
  } else {
    for (let m = 0; m < N; m++) {
      const { ctx, page, log } = await newPage(browser, { clock: 'fast' });
      await gotoTitle(page, '?debug=1');
      await page.evaluate(([r, t]) => { window.__mazeRole = r; window.__mazeTune = t; }, [role, TUNE]);
      await page.evaluate(PAGE);
      if (DIFF !== 'normal') await page.evaluate((d) => document.querySelector(`.diff[data-d="${d}"]`)?.click(), DIFF);
      await startGame(page, 'dune-4');
      await page.evaluate((k) => {
        window.__heist.hook(k);
        const post = window.__ba.engine.post, render = post.render.bind(post);
        let n = 0; post.render = (dt) => { if (++n % 30) return; render(dt); }; // logic every frame, a picture now and then
      }, sc);
      let done = null;
      for (let s = 0; s < 90 && !done; s++) { await turbo(page, 1000); done = await page.evaluate(() => window.__heist.done ?? null); }
      runs.push(done ?? { kind: sc, error: 'no finish' });
      if (log.pageerrors.length) console.log('PAGE ERRORS', log.pageerrors);
      await ctx.close();
    }
  }
  all[sc] = runs;
}
await browser.close();

const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '-');
console.log(`\nNight Heist · ${DIFF} · ${N} matches each · ${SIM ? 'direct ticks' : 'real match loop'}${TUNE ? ' · tune ' + JSON.stringify(TUNE) : ''}`);
console.log('scenario        robbers win  cop wins  length med (min-max)   stunned % (worst match)  worst 6s  you last/3  light you / mates');
const sum = {};
for (const [sc, runs] of Object.entries(all)) {
  const ok = runs.filter((r) => !r.error);
  const copW = ok.filter((r) => r.policeWon).length, robW = ok.length - copW;
  const durs = ok.map((r) => r.dur);
  const stunPct = ok.map((r) => (100 * r.stun) / r.dur);
  const worst6 = Math.max(0, ...ok.map((r) => r.worst6));
  const robber = sc.startsWith('robber');
  const last = robber ? ok.filter((r) => r.youPlace === 3).length : null;
  const you = robber ? med(ok.map((r) => r.lit[0])) : NaN;
  const mates = med(ok.flatMap((r) => r.lit.filter((_, i) => i !== r.cop && i !== 0)));
  const earliestLoss = Math.min(Infinity, ...ok.filter((r) => !r.policeWon).map((r) => r.dur));
  sum[sc] = { n: ok.length, robW, copW, med: med(durs), min: Math.min(...durs), max: Math.max(...durs), stunAvg: stunPct.reduce((a, b) => a + b, 0) / (ok.length || 1), stunMax: Math.max(0, ...stunPct), worst6, last, earliestLoss, errors: runs.length - ok.length };
  const s = sum[sc];
  console.log(`${sc.padEnd(15)} ${String(robW).padStart(6)}/${ok.length}   ${String(copW).padStart(4)}/${ok.length}   ${f1(s.med).padStart(6)} (${f1(s.min)}-${f1(s.max)})`.padEnd(64)
    + `${robber ? `${f1(s.stunAvg)} (${f1(s.stunMax)})` : '-'}`.padEnd(25) + `${robber ? f1(worst6) : '-'}`.padEnd(10) + `${robber ? `${last}/${ok.length}` : '-'}`.padEnd(12) + `${f1(you)} / ${f1(mates)}`);
  if (s.errors) console.log(`   ${s.errors} match(es) did not finish`);
}
const lens = Object.values(all).flat().filter((r) => !r.error).map((r) => r.dur);
console.log(`all matches: median length ${f1(med(lens))} s`);
if (process.env.HEIST_RAW) console.log(JSON.stringify(all));

// Targets (normal difficulty, at least 10 matches of every scenario).
if (DIFF === 'normal' && N >= 10 && !TUNE && scenarios.length === ALL.length) {
  const c = checker('heist');
  const per10 = (v, n) => (v * 10) / n;
  const rd = sum['robber-decent'], ri = sum['robber-idle'], cd = sum['cop-decent'], ci = sum['cop-idle'];
  c.ok(per10(rd.robW, rd.n) >= 5 && per10(rd.robW, rd.n) <= 8, 'decent robber: robbers win 5-8 of 10', `${rd.robW}/${rd.n}`);
  c.ok(rd.stunMax < 20, 'decent robber: stunned under 20 % of every match', `worst ${f1(rd.stunMax)} %`);
  c.ok(Math.max(rd.worst6, ri.worst6) <= 2.05, 'a robber is never stunned for more than 2 s in any 6 s', `${Math.max(rd.worst6, ri.worst6)} s`);
  c.ok(per10(ri.last, ri.n) >= 9, 'idle robber: last of the three robbers in 9 of 10', `${ri.last}/${ri.n}`);
  c.ok(per10(cd.copW, cd.n) >= 3 && per10(cd.copW, cd.n) <= 6, 'decent cop: wins 3-6 of 10', `${cd.copW}/${cd.n}`);
  c.ok(per10(ci.robW, ci.n) >= 9 && ci.earliestLoss >= 25, 'idle cop: loses 9 of 10, never before 25 s', `${ci.robW}/${ci.n}, earliest ${f1(ci.earliestLoss)} s`);
  c.ok(ri.robW > 0 && ri.copW > 0, 'bot cop against bot robbers: both sides win sometimes', `robbers ${ri.robW}, cop ${ri.copW} of ${ri.n}`);
  c.ok(med(lens) >= 40 && med(lens) <= 75, 'median match length 40-75 s', `${f1(med(lens))} s`);
  process.exit(c.done() ? 1 : 0);
}
