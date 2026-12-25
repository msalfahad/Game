// Foot Brawl (wild-4) played the way a person plays it on a phone: one thumb
// dragging the floating stick, the other tapping SMASH / WIDEN, through real
// touch events on a 390x780 viewport. The "human" has limits a script that
// reads the game state does not:
//   - it sees the ball 250-350 ms late (reaction time, re-drawn every 0.6 s),
//   - it aims its hero at the ball with an error of about one ball width,
//   - its thumb moves at a finite speed, taps land 0-120 ms late, a few pixels
//     off the button centre, and never more often than every 0.3-0.5 s,
//   - it looks at the pitch, not at the buttons: it taps SMASH when the ball
//     LOOKS near, whether or not the button can fire.
//
//   node scripts/qa/foot-human.mjs [human|idle|cue] [matches=10] [easy|normal|hard|expert] [seed=1]
//     human  the player described above
//     cue    the same player, but SMASH is only tapped while the button shows
//            its "ready" cue (class `go`), i.e. a player who has learnt the cue
//     idle   nobody touches the screen
// Prints one line per match and a summary table; exits 1 when the targets of
// the chosen mode are missed (targets apply to normal difficulty only).
//
// The game module is observed, not changed: the script wraps doSmash /
// applyStun / onGoal / doFinish / tickBall of the running FoosballGame.
import { launch, newPage, gotoTitle, pickGame, BASE } from './lib.mjs';

const args = process.argv.slice(2);
const MODE = args[0] ?? 'human';
const N = Number(args[1] ?? 10);
const DIFF = args[2] ?? 'normal';
const SEED0 = Number(args[3] ?? 1);
const STEP = 50; // ms of game time per decision step (3 frames)

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0; let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Installed in the page once the match exists: per-frame statistics.
const HOOK = () => {
  const game = window.__ba.match.game;
  const g = game.core ?? game; // the rules moved into `core` (footcore.ts); the old build kept them on the game
  const pz = () => g.pz ?? game.ctx.players.map((p) => p.z);
  const S = window.__fb = {
    t: 0, dizzy: 0, stunAt: [], stunBy: [], thirds: [0, 0, 0], redLine: 0, blueLine: 0,
    tries: 0, fired: 0, fail: { cd: 0, stun: 0, reset: 0, far: 0 }, botSmash: [0, 0, 0, 0],
    touches: [0, 0, 0, 0], goals: [], winner: null, final: null, lastHit: -1,
  };
  const BALL_R = 1.1;
  const wrap = (name, fn, on = g) => { const o = on[name].bind(on); on[name] = (...a) => fn(o, ...a); };
  wrap('doSmash', (o, i) => {
    const pre = g.smashCd[i];
    const why = g.finished || g.resetT > 0 ? 'reset' : g.stunT[i] > 0 ? 'stun' : pre > 0 ? 'cd' : 'far';
    o(i);
    const fired = g.smashCd[i] > pre;
    if (fired) S.lastHit = i;
    // (the new build also remembers an early tap and fires when the ball arrives: counted at the end from smashCount)
    if (i === 0) { S.tries++; if (fired) S.fired++; else S.fail[why]++; } else if (fired) S.botSmash[i]++;
  });
  wrap('applyStun', (o, i, ...r) => {
    const pre = g.stunT[i];
    o(i, ...r);
    if (i === 0 && g.stunT[0] > pre) { S.stunAt.push(+(g.time ?? S.t).toFixed(2)); S.stunBy.push(S.lastHit); } // match seconds (the old build: seconds of play)
  });
  wrap('onGoal', (o, scorer, ...r) => { S.goals.push({ t: +S.t.toFixed(1), team: scorer, by: g.lastTouch ?? S.lastHit }); o(scorer, ...r); });
  wrap('doFinish', (o, w, ...r) => { if (S.winner == null) { S.winner = w; S.final = [...g.score]; if (g.smashCount) S.fired = g.smashCount[0]; } o(w, ...r); }, game);
  wrap('tickBall', (o, dt) => {
    const vx0 = g.bvx, vz0 = g.bvz, s0 = g.score[0] + g.score[1];
    o(dt);
    S.t += dt;
    if (g.stunT[0] > 0) S.dizzy += dt;
    const third = g.bx < -g.X / 3 ? 0 : g.bx > g.X / 3 ? 2 : 1;
    S.thirds[third] += dt;
    const scored = g.score[0] + g.score[1] > s0;
    if (scored) { if (vx0 > 0) S.redLine++; else S.blueLine++; return; }
    const atEnd = Math.abs(Math.abs(g.bx) - (g.X - BALL_R)) < 0.02, atSide = Math.abs(Math.abs(g.bz) - (g.Z - BALL_R)) < 0.02;
    if (atEnd && Math.sign(g.bvx) !== Math.sign(vx0)) { if (vx0 > 0) S.redLine++; else S.blueLine++; return; }
    // A change of direction away from the walls = a hero touched the ball.
    const cross = vx0 * g.bvz - vz0 * g.bvx, dot = vx0 * g.bvx + vz0 * g.bvz;
    if (!atSide && (Math.abs(cross) > 1e-3 * (Math.abs(dot) + 1) || dot < 0)) {
      let best = -1, bd = 1e9;
      pz().forEach((z, i) => { const d = Math.hypot(g.bx - g.railX[i], g.bz - z); if (d < bd) { bd = d; best = i; } });
      if (bd < 7) { S.touches[best]++; S.lastHit = best; }
    }
  });
};
const SNAP = async (ms) => {
  await window.__advance(ms, false);
  const game = window.__ba.match.game, pr = window.__baProbe?.();
  if (!pr || !game) return null;
  const g = game.core ?? game;
  const sm = document.getElementById('fbSmash');
  return {
    count: pr.countT, t: window.__fb?.t ?? 0, bx: g.bx, bz: g.bz, pz: g.pz ?? game.ctx.players.map((p) => p.z), px: g.railX,
    stun: g.stunT[0], scd: g.smashCd[0], wcd: g.widenCd[0], reset: g.resetT, fin: game.finished, cue: !!sm && sm.classList.contains('go'),
  };
};

async function playMatch(browser, seed) {
  const rand = rng(seed * 7919 + 13);
  const gauss = () => (rand() + rand() + rand() - 1.5) * 1.15; // roughly N(0, 0.57)
  const { ctx, page, log } = await newPage(browser, { clock: 'fast', seed });
  await gotoTitle(page, '?debug=1');
  await pickGame(page, 'wild-4');
  if (DIFF !== 'normal') await page.evaluate((d) => document.querySelector(`.diff[data-d="${d}"]`).click(), DIFF);
  await page.click('#startBtn', { force: true });
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.__natural = false; });
  await page.evaluate(HOOK);
  const cdp = await ctx.newCDPSession(page);
  const box = async (sel) => { const b = await page.locator(sel).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, r: b.width / 2 }; };
  const smashBtn = await box('#fbSmash'), widenBtn = await box('#fbWiden');

  // Touch points currently on the glass: 1 = left thumb (stick), 2 = right thumb (a tap).
  const pts = new Map();
  const send = (type) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [...pts].map(([id, p]) => ({ id, x: Math.round(p.x), y: Math.round(p.y) })) });
  // touchEnd lists the fingers that LIFT (an empty list lifts all of them).
  const lift = async (id) => { const p = pts.get(id); pts.delete(id); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ id, x: Math.round(p.x), y: Math.round(p.y) }] }); };
  const ORIGIN = { x: 104, y: 612 };
  let knob = 0; // stick offset in px, -58..58 (up = negative)
  let react = 0.3, reactT = 0, aimErr = 0, aimT = 0;
  let tapUntil = -1, nextTap = 0, pending = null, widenSeen = -1;
  const hist = [];
  let last = null, steps = 0;

  for (;;) {
    const s = await page.evaluate(SNAP, STEP);
    steps++;
    if (!s || s.fin || steps > 2400) break;
    last = s;
    if (s.count > 0 || MODE === 'idle') continue;
    const now = s.t;
    hist.push(s);
    if (now >= reactT) { react = 0.25 + rand() * 0.1; reactT = now + 0.6; }
    if (now >= aimT) { aimErr = gauss() * 2.0; aimT = now + 0.5; }
    let seen = hist[0];
    for (let i = hist.length - 1; i >= 0; i--) if (hist[i].t <= now - react) { seen = hist[i]; break; }
    if (hist.length > 40) hist.shift();

    // --- left thumb: slide to where the ball was seen ---
    if (!pts.has(1)) { pts.set(1, { ...ORIGIN }); await send('touchStart'); }
    const me = s.pz[0], err = seen.bz + aimErr - me;
    const want = Math.abs(err) < 0.8 ? 0 : Math.max(-1, Math.min(1, err / 3)) * 58 + gauss() * 5;
    const maxMove = 900 * STEP / 1000;
    const next = Math.max(-58, Math.min(58, knob + Math.max(-maxMove, Math.min(maxMove, want - knob))));
    if (Math.abs(next - knob) > 0.5) { knob = next; pts.set(1, { x: ORIGIN.x, y: ORIGIN.y + knob }); await send('touchMove'); }

    // --- right thumb: one tap at a time ---
    if (pts.has(2) && now >= tapUntil) await lift(2);
    if (pending && now >= pending.at && !pts.has(2)) {
      const b = pending.btn;
      pts.set(2, { x: b.x + gauss() * 12, y: b.y + gauss() * 12 });
      await send('touchStart');
      tapUntil = now + 0.07 + rand() * 0.04;
      nextTap = now + 0.3 + rand() * 0.2;
      pending = null;
    }
    if (!pending && !pts.has(2) && now >= nextTap && s.reset <= 0) {
      const d = Math.hypot(seen.bx - s.px[0], seen.bz - me);
      const near = MODE === 'cue' ? s.cue : d < 7.5; // 'cue': the button itself says SMASH NOW
      if (near) pending = { btn: smashBtn, at: now + (MODE === 'cue' ? 0.12 : 0) + rand() * 0.12 };
      else {
        // WIDEN: noticed 0.4-1.2 s after the button comes back, used when the ball is not behind the hero.
        if (s.wcd <= 0) { if (widenSeen < 0) widenSeen = now + 0.4 + rand() * 0.8; } else widenSeen = -1;
        if (widenSeen > 0 && now >= widenSeen && seen.bx > s.px[0] - 3) { pending = { btn: widenBtn, at: now + rand() * 0.1 }; widenSeen = -1; }
      }
    }
  }
  if (pts.size) { pts.clear(); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }).catch(() => {}); }
  const S = await page.evaluate(() => window.__fb);
  const errors = [...log.pageerrors, ...log.console];
  await ctx.close();
  return { S, errors };
}

const browser = await launch();
const rows = [];
console.log(`Foot Brawl, ${MODE} player, ${DIFF}, ${N} matches, ${BASE}`);
console.log('  #  score  win  redLine  smash fired/taps (cd/far/stun)  dizzy s (%)  minGap  ball L/M/R %  touches you/mate/redA/redD  goals by');
for (let i = 0; i < N; i++) {
  const { S, errors } = await playMatch(browser, SEED0 + i);
  const f = S.final ?? [NaN, NaN];
  const gaps = S.stunAt.slice(1).map((t, k) => t - S.stunAt[k]);
  const minGap = gaps.length ? Math.min(...gaps) : Infinity;
  const tot = S.thirds[0] + S.thirds[1] + S.thirds[2] || 1;
  const row = { f, win: S.winner === 0, S, minGap, dizzyPct: 100 * S.dizzy / (S.t || 1), errors };
  rows.push(row);
  const pct = (v) => Math.round(100 * v / tot);
  const who = ['you', 'mate', 'redA', 'redD'];
  console.log(`${String(i + 1).padStart(3)}  ${f[0]}-${f[1]}    ${row.win ? 'W' : 'L'}    ${String(S.redLine).padStart(3)}      ${S.fired}/${S.tries} (${S.fail.cd}/${S.fail.far}/${S.fail.stun})`.padEnd(54)
    + `${S.dizzy.toFixed(1)} (${row.dizzyPct.toFixed(0)}%)`.padEnd(13) + `${minGap === Infinity ? '-' : minGap.toFixed(1)}`.padEnd(8)
    + `${pct(S.thirds[0])}/${pct(S.thirds[1])}/${pct(S.thirds[2])}`.padEnd(14) + `${S.touches.join('/')}`.padEnd(18)
    + S.goals.map((g) => who[g.by] ?? '?').join(',') + (errors.length ? `  ERRORS ${errors.length}: ${errors[0]}` : ''));
}
await browser.close();

const sum = (fn) => rows.reduce((a, r) => a + fn(r), 0);
const wins = sum((r) => +r.win), scored = sum((r) => +(r.f[0] > 0)), nil = sum((r) => +(r.f[0] + r.f[1] === 0));
const goals = sum((r) => r.f[0] + r.f[1]) / N;
const tries = sum((r) => r.S.tries), fired = sum((r) => r.S.fired);
const dizzy = sum((r) => r.S.dizzy) / sum((r) => r.S.t || 1) * 100;
const worstDizzy = Math.max(...rows.map((r) => r.dizzyPct));
const minGap = Math.min(...rows.map((r) => r.minGap));
const youGoals = sum((r) => r.S.goals.filter((g) => g.team === 0 && g.by === 0).length), mateGoals = sum((r) => r.S.goals.filter((g) => g.team === 0 && g.by !== 0).length);
console.log(`\nSUMMARY ${MODE} / ${DIFF}: wins ${wins}/${N} · scored at least once ${scored}/${N} · 0-0 matches ${nil}/${N} · goals per match ${goals.toFixed(1)} (blue ${(sum((r) => r.f[0]) / N).toFixed(1)}, red ${(sum((r) => r.f[1]) / N).toFixed(1)})`);
console.log(`  blue goals struck by you ${youGoals}, by the bot team-mate (or a deflection) ${mateGoals} · shots reaching the red goal line ${(sum((r) => r.S.redLine) / N).toFixed(1)} per match, the blue line ${(sum((r) => r.S.blueLine) / N).toFixed(1)}`);
console.log(`  SMASH taps that fired ${fired}/${tries} (${tries ? Math.round(100 * fired / tries) : 0}%) — on cooldown ${sum((r) => r.S.fail.cd)}, ball out of reach ${sum((r) => r.S.fail.far)}, dizzy ${sum((r) => r.S.fail.stun)}, between kick-offs ${sum((r) => r.S.fail.reset)}`);
console.log(`  DIZZY ${dizzy.toFixed(1)}% of play (worst match ${worstDizzy.toFixed(1)}%), ${sum((r) => r.S.stunAt.length)} stuns, shortest gap between two ${minGap === Infinity ? '-' : minGap.toFixed(1) + ' s'}`);
const errs = sum((r) => r.errors.length);
if (errs) console.log(`  PAGE ERRORS: ${errs}`);

let fail = errs > 0;
if (DIFF === 'normal' && N >= 10) {
  const k = N / 10;
  const check = (ok, text) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`); if (!ok) fail = true; };
  if (MODE === 'idle') check(N - wins >= 7 * k, `an idle player's team loses at least 7 of 10 (${N - wins}/${N})`);
  else {
    check(scored >= 9 * k, `scores in at least 9 of 10 matches (${scored}/${N})`);
    check(wins >= 4 * k && wins <= 7 * k, `wins 4-7 of 10 (${wins}/${N})`);
    check(goals >= 3 && goals <= 5, `3-5 goals per match (${goals.toFixed(1)})`);
    check(dizzy < 10 && worstDizzy < 10, `DIZZY under 10% of the match (${dizzy.toFixed(1)}%, worst ${worstDizzy.toFixed(1)}%)`);
    check(minGap >= 4, `never DIZZY twice within 4 s (${minGap === Infinity ? 'never twice' : minGap.toFixed(1) + ' s'})`);
  }
  check(nil <= 1 * k, `at most 1 of 10 matches ends 0-0 (${nil}/${N})`);
}
process.exitCode = fail ? 1 : 0;
