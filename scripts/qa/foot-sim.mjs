// Foot Brawl balance, without a browser: the game's own rules (src/game/games/
// footcore.ts, compiled on the fly) played by the same limited "thumb" as
// scripts/qa/foot-human.mjs — it sees the ball 250-350 ms late, aims with an
// error, moves its thumb at a finite speed and taps late. Thousands of matches
// per second, so numbers can be tuned on 200 matches instead of 10; the touch
// harness then confirms them in the real game.
//
//   node scripts/qa/foot-sim.mjs [human|cue|idle|all] [matches=200] [easy|normal|hard|expert] [key=value …]
//     key=value   override a tuning number of footcore.ts `T` for this run (e.g. stun=1.2)
//     all         human + cue + idle on normal, human on easy / hard / expert, and the pass/fail targets
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const esbuild = createRequire(import.meta.url)('esbuild');
const src = fs.readFileSync(path.join(here, '../../src/game/games/footcore.ts'), 'utf8');
const tmp = path.join(os.tmpdir(), `footcore-${process.pid}.mjs`);
fs.writeFileSync(tmp, esbuild.transformSync(src, { loader: 'ts', format: 'esm' }).code);
const { FootCore, T, WIN_GOALS, MATCH_SECS } = await import(pathToFileURL(tmp).href);
fs.unlinkSync(tmp);

const args = process.argv.slice(2);
const sets = args.filter((a) => a.includes('='));
const pos = args.filter((a) => !a.includes('='));
for (const s of sets) { const [k, v] = s.split('='); if (!(k in T)) throw new Error('no tuning number ' + k); T[k] = Number(v); }
const MODE = pos[0] ?? 'all', N = Number(pos[1] ?? 200), DIFF = pos[2] ?? 'normal';
const DIFFS = { easy: { cap: 0.5, err: 0.3, lapse: 0.6 }, normal: { cap: 0.66, err: 0.18, lapse: 0.38 }, hard: { cap: 0.82, err: 0.08, lapse: 0.18 }, expert: { cap: 0.95, err: 0.03, lapse: 0.08 } };

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

let KIND = {};
const teamOfSeat = (i) => (i < 2 ? 0 : 1);
function match(mode, diff, seed) {
  const rand = rng(seed * 7919 + 13), grand = rng(seed * 104729 + 7);
  const gauss = () => (rand() + rand() + rand() - 1.5) * 1.15;
  const c = new FootCore(30, DIFFS[diff], grand);
  const S = { t: 0, dizzy: 0, stunAt: [], thirds: [0, 0, 0], redLine: 0, blueLine: 0, tries: 0, by: [], touches: [0, 0, 0, 0], youBlockedHot: 0 };
  let knob = 0, react = 0.3, reactT = 0, aimErr = 0, aimT = 0, tapBusy = -1, nextTap = 0, pending = null, widenSeen = -1;
  const hist = [];
  const DT = 1 / 60;
  let left = MATCH_SECS, frame = 0, ay = 0;
  while (left > 0 && c.score[0] < WIN_GOALS && c.score[1] < WIN_GOALS) {
    // --- the thumb decides every 50 ms ---
    if (frame++ % 3 === 0 && mode !== 'idle' && c.resetT <= 0) {
      const now = c.time;
      hist.push({ t: now, bx: c.bx, bz: c.bz });
      if (hist.length > 40) hist.shift();
      if (now >= reactT) { react = 0.25 + rand() * 0.1; reactT = now + 0.6; }
      if (now >= aimT) { aimErr = gauss() * 2.0; aimT = now + 0.5; }
      let seen = hist[0];
      for (let i = hist.length - 1; i >= 0; i--) if (hist[i].t <= now - react) { seen = hist[i]; break; }
      const me = c.pz[0], err = seen.bz + aimErr - me;
      const want = Math.abs(err) < 0.8 ? 0 : Math.max(-1, Math.min(1, err / 3)) * 58 + gauss() * 5;
      knob = Math.max(-58, Math.min(58, knob + Math.max(-45, Math.min(45, want - knob))));
      const L = Math.abs(knob); ay = L < 9 ? 0 : Math.sign(knob) * (L - 9) / 49;
      if (pending && now >= pending.at && now >= tapBusy) {
        if (pending.smash) { S.tries++; c.doSmash(0); } else c.doWiden(0);
        tapBusy = now + 0.07 + rand() * 0.04; nextTap = now + 0.3 + rand() * 0.2; pending = null;
      }
      if (!pending && now >= tapBusy && now >= nextTap) {
        const d = Math.hypot(seen.bx - c.railX[0], seen.bz - me);
        const near = mode === 'cue' ? c.canSmash(0) : d < 7.5;
        if (near) pending = { smash: true, at: now + (mode === 'cue' ? 0.12 : 0) + rand() * 0.12 };
        else {
          if (c.widenCd[0] <= 0) { if (widenSeen < 0) widenSeen = now + 0.4 + rand() * 0.8; } else widenSeen = -1;
          if (widenSeen > 0 && now >= widenSeen && seen.bx > c.railX[0] - 3) { pending = { smash: false, at: now + rand() * 0.1 }; widenSeen = -1; }
        }
      }
    }
    const vx0 = c.bvx, live = c.resetT <= 0;
    c.step(DT, mode === 'idle' ? 0 : ay);
    left -= DT;
    if (live) {
      S.t += DT;
      if (c.stunT[0] > 0) S.dizzy += DT;
      S.thirds[c.bx < -c.X / 3 ? 0 : c.bx > c.X / 3 ? 2 : 1] += DT;
    }
    for (const e of c.events) {
      if (e.k === 'stun' && e.i === 0) S.stunAt.push(c.time);
      else if (e.k === 'goal') { S.by.push([e.team, e.by]); KIND[`${['you', 'mate', 'redA', 'redD'][e.by] ?? '?'}${e.hot ? ' smash' : ' kick'}${teamOfSeat(e.by) !== e.team ? ' (own goal)' : ''}`] = (KIND[`${['you', 'mate', 'redA', 'redD'][e.by] ?? '?'}${e.hot ? ' smash' : ' kick'}${teamOfSeat(e.by) !== e.team ? ' (own goal)' : ''}`] ?? 0) + 1; if (e.team === 0) S.redLine++; else S.blueLine++; }
      else if (e.k === 'wall' && e.end) { if (vx0 > 0) S.redLine++; else S.blueLine++; }
      else if (e.k === 'touch') S.touches[e.i]++;
    }
    c.events.length = 0;
  }
  const f = c.score;
  const win = f[0] !== f[1] ? f[0] > f[1] : grand() < 0.5;
  const gaps = S.stunAt.slice(1).map((t, k) => t - S.stunAt[k]);
  return { f: [...f], win, draw: f[0] === f[1], S, fired: c.smashCount[0], botSmash: c.smashCount.slice(1), minGap: gaps.length ? Math.min(...gaps) : Infinity, len: MATCH_SECS - Math.max(0, left) };
}

function run(mode, diff, n = N) {
  const rows = [];
  KIND = {};
  for (let i = 0; i < n; i++) rows.push(match(mode, diff, i + 1));
  const sum = (fn) => rows.reduce((a, r) => a + fn(r), 0);
  const tot = sum((r) => r.S.t);
  const out = {
    mode, diff, n,
    win: sum((r) => +r.win) / n, scored: sum((r) => +(r.f[0] > 0)) / n, nil: sum((r) => +(r.f[0] + r.f[1] === 0)) / n, draw: sum((r) => +r.draw) / n,
    goals: sum((r) => r.f[0] + r.f[1]) / n, blue: sum((r) => r.f[0]) / n, red: sum((r) => r.f[1]) / n,
    youGoals: sum((r) => r.S.by.filter(([t, i]) => t === 0 && i === 0).length) / n, mateGoals: sum((r) => r.S.by.filter(([t, i]) => t === 0 && i !== 0).length) / n,
    redLine: sum((r) => r.S.redLine) / n, blueLine: sum((r) => r.S.blueLine) / n,
    fired: sum((r) => r.fired), tries: sum((r) => r.S.tries), botSmash: [0, 1, 2].map((k) => sum((r) => r.botSmash[k]) / n),
    dizzy: 100 * sum((r) => r.S.dizzy) / tot, worstDizzy: Math.max(...rows.map((r) => 100 * r.S.dizzy / (r.S.t || 1))), stuns: sum((r) => r.S.stunAt.length) / n,
    minGap: Math.min(...rows.map((r) => r.minGap)), len: sum((r) => r.len) / n, lens: rows.map((r) => r.len).sort((a, b) => a - b),
    thirds: [0, 1, 2].map((k) => Math.round(100 * sum((r) => r.S.thirds[k]) / tot)),
    touches: [0, 1, 2, 3].map((k) => +(sum((r) => r.S.touches[k]) / n).toFixed(1)),
  };
  const p = (v) => (100 * v).toFixed(0).padStart(3) + '%';
  console.log(`${mode.padEnd(5)} ${diff.padEnd(6)} win ${p(out.win)}  scored ${p(out.scored)}  0-0 ${p(out.nil)}  draw ${p(out.draw)}  goals ${out.goals.toFixed(2)} (blue ${out.blue.toFixed(2)}: you ${out.youGoals.toFixed(2)} mate ${out.mateGoals.toFixed(2)} | red ${out.red.toFixed(2)})  len ${out.len.toFixed(0)}s (10% under ${out.lens[Math.floor(n * 0.1)].toFixed(0)}s, 10% over ${out.lens[Math.floor(n * 0.9)].toFixed(0)}s)`);
  console.log(`      line red/blue ${out.redLine.toFixed(1)}/${out.blueLine.toFixed(1)}  smash ${out.fired}/${out.tries} (${out.tries ? Math.round(100 * out.fired / out.tries) : 0}%) = ${(out.fired / n).toFixed(1)}/match, bots ${out.botSmash.map((v) => v.toFixed(1)).join('/')}  dizzy ${out.dizzy.toFixed(1)}% worst ${out.worstDizzy.toFixed(1)}% stuns ${out.stuns.toFixed(1)} minGap ${out.minGap === Infinity ? '-' : out.minGap.toFixed(1)}  ball L/M/R ${out.thirds.join('/')}  touches ${out.touches.join('/')}`);
  if (process.env.FOOT_KINDS) console.log('      goals per match by kind: ' + Object.entries(KIND).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${(v / n).toFixed(2)}`).join(', '));
  return out;
}

if (MODE !== 'all') { run(MODE, DIFF); process.exit(0); }
const h = run('human', 'normal'), cue = run('cue', 'normal'), idle = run('idle', 'normal');
const easy = run('human', 'easy'), hard = run('human', 'hard'), expert = run('human', 'expert');
let fail = 0;
const check = (ok, text) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`); if (!ok) fail = 1; };
check(h.scored >= 0.9, `the player scores in at least 9 of 10 matches (${(h.scored * 10).toFixed(1)})`);
check(h.win >= 0.4 && h.win <= 0.7, `the player wins 4-7 of 10 (${(h.win * 10).toFixed(1)})`);
check(h.goals >= 3 && h.goals <= 5, `3-5 goals per match (${h.goals.toFixed(2)})`);
check(idle.win <= 0.3, `an idle player loses at least 7 of 10 (${((1 - idle.win) * 10).toFixed(1)})`);
check(h.worstDizzy < 10, `DIZZY under 10 % of the match, every match (mean ${h.dizzy.toFixed(1)} %, worst ${h.worstDizzy.toFixed(1)} %)`);
check(Math.min(h.minGap, cue.minGap, idle.minGap) >= 4, `never DIZZY twice within 4 s (${Math.min(h.minGap, cue.minGap, idle.minGap).toFixed(1)} s)`);
check(h.nil <= 0.1, `at most 1 of 10 matches ends 0-0 (${(h.nil * 10).toFixed(1)})`);
check(easy.win > h.win + 0.1 && hard.win < h.win - 0.1, `easy is easier and hard is harder (wins of 10: easy ${(easy.win * 10).toFixed(1)}, normal ${(h.win * 10).toFixed(1)}, hard ${(hard.win * 10).toFixed(1)}, expert ${(expert.win * 10).toFixed(1)})`);
process.exitCode = fail;
