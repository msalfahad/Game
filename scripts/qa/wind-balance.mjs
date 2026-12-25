// Wind Gauntlet (sky-3) balance: can it be won, can it be lost?
//
// Plays N offline matches per kind of player on a 390x780 phone, steering the
// local hero through `window.__ba.input` (needs ?debug=1), and checks the
// targets the game was tuned to:
//
//   idle   never touches the stick                         -> last in >= 9 of 10
//   naive  holds its ground in the calm, pushes straight   -> loses a life in >= 8 of 10,
//          against the gust, never walks to the upwind side    wins <= 3 of 10
//   smart  in the calm runs to the side the wind comes     -> wins 4-7 of 10 and
//          from, in the gust pushes against it                 falls in some matches
//   every kind: somebody loses a life in >= 8 of 10 matches, no match ends with
//   four players on 3 lives, nobody is blown off in the first 6 s; median match
//   length (all matches) 45-90 s.
//
//   node scripts/qa/wind-balance.mjs [kinds=idle,naive,smart] [n=10] [difficulty=normal] [seed=1]
//
// The game is random (rivals, gust directions, bot mistakes), so the win counts
// move by one or two between runs; the limits above leave room for that.
import { launch, newPage, turbo, gotoTitle, startGame, checker } from './lib.mjs';

const [kindsArg = 'idle,naive,smart', nArg = '10', diff = 'normal', seedArg = '1'] = process.argv.slice(2);
const kinds = kindsArg.split(',');
const N = Number(nArg);

// Runs inside the page on the game's (virtual) timers: 20 decisions a second.
const CONTROLLER = (kind) => {
  clearInterval(window.__windCtl);
  window.__windLog = { firstFall: null, falls: 0 };
  window.__windCtl = setInterval(() => {
    const m = window.__ba.match, g = m.game, inp = window.__ba.input;
    const w = g?.windInfo?.(), ctx = m.ctx;
    if (!w || !ctx || !m.running) return;
    const log = window.__windLog;
    for (const p of ctx.players) {
      const prev = (p.__seenLives ??= 3);
      if (p.lives < prev) {
        p.__seenLives = p.lives;
        log.falls++;
        if (log.firstFall == null) log.firstFall = +w.t.toFixed(2);
      }
    }
    const you = ctx.players[0], half = ctx.halfSize;
    let ax = 0, ay = 0;
    if (!you.dead && kind !== 'idle') {
      const ux = -Math.cos(w.angle), uz = -Math.sin(w.angle); // straight into the wind
      if (kind === 'naive') {
        // Never repositions: cancels the breeze where it stands, full stick in a gust.
        const k = w.phase === 2 ? 1 : 0.16;
        ax = ux * k; ay = uz * k;
      } else {
        if (w.phase === 2) { ax = ux; ay = uz; }
        else {
          // Calm / warning: run to a spot well upwind of the middle for the gust that is coming.
          const tx = -Math.cos(w.next) * half * 0.75, tz = -Math.sin(w.next) * half * 0.75;
          const lim = half - 4;
          const dx = Math.max(-lim, Math.min(lim, tx)) - you.x, dz = Math.max(-lim, Math.min(lim, tz)) - you.z;
          const L = Math.hypot(dx, dz);
          if (L > 1) { ax = dx / L; ay = dz / L; } else { ax = ux * 0.16; ay = uz * 0.16; }
        }
      }
      // Nobody walks over the rim on purpose.
      const rim = half - 2.5;
      if ((you.x > rim && ax > 0) || (you.x < -rim && ax < 0)) ax = 0;
      if ((you.z > rim && ay > 0) || (you.z < -rim && ay < 0)) ay = 0;
    }
    inp.ax = ax; inp.ay = ay;
  }, 50);
};

// Start the next match straight from the match object (same hero, same difficulty) and catch its result.
const START = (diff) => {
  const m = window.__ba.match;
  const hero = m.ctx.players[0].hero;
  window.__windRes = null;
  if (!m.__wrapped) {
    m.__wrapped = true;
    const fin = m.finish;
    m.finish = function (ranked, sub) {
      const w = this.game?.windInfo?.();
      window.__windRes = {
        place: ranked.findIndex((p) => p.you) + 1,
        lives: this.ctx.players.map((p) => Math.max(0, p.lives)),
        sec: w ? +w.t.toFixed(1) : -1,
        sub,
        tiltAfter: window.__ba.engine.scene.quaternion.w,
      };
      return fin.call(this, ranked, sub);
    };
  }
  m.start({ hero, diff, gameId: 'sky-3', onFinish: () => {} });
};

const browser = await launch();
const { page, log } = await newPage(browser, { clock: 'fast', seed: Number(seedArg) });
await gotoTitle(page, '?debug=1');
await startGame(page, 'sky-3'); // through the menus once; later matches restart from the match object
const c = checker('wind-balance');
const all = [];
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN; };
for (const kind of kinds) {
  const rows = [];
  for (let i = 0; i < N; i++) {
    await page.evaluate(START, diff);
    await page.evaluate(CONTROLLER, kind);
    let res = null;
    for (let t = 0; t < 120 && !res; t++) { await turbo(page, 1000, 1000); res = await page.evaluate(() => window.__windRes); }
    const extra = await page.evaluate(() => window.__windLog);
    if (!res) { rows.push({ place: 0, lives: [], sec: -1, falls: 0, firstFall: null }); continue; }
    rows.push({ ...res, ...extra });
  }
  all.push(...rows);
  const wins = rows.filter((r) => r.place === 1).length, last = rows.filter((r) => r.place === 4).length;
  const youFell = rows.filter((r) => r.lives[0] < 3).length;
  const anyFell = rows.filter((r) => r.lives.some((l) => l < 3)).length;
  const allThree = rows.filter((r) => r.lives.length && r.lives.every((l) => l === 3)).length;
  const early = rows.filter((r) => r.firstFall != null && r.firstFall < 6).length;
  const secs = rows.map((r) => r.sec);
  console.log(`\n${kind} (${diff}, ${N} matches)`);
  console.log('  #  place  lives[you,b,b,b]  length  first fall');
  rows.forEach((r, i) => console.log(`  ${String(i + 1).padStart(2)}  ${r.place}      ${r.lives.join(',').padEnd(16)}  ${String(r.sec).padStart(5)}s  ${r.firstFall ?? '-'}`));
  console.log(`  wins ${wins}/${N}, last ${last}/${N}, you lost a life in ${youFell}/${N}, somebody lost a life in ${anyFell}/${N}, median length ${median(secs)} s`);
  const scale = N / 10;
  if (kind === 'idle') c.ok(last >= 9 * scale, `idle: last place in at least 9 of 10`, `${last}/${N}`);
  if (kind === 'naive') {
    c.ok(youFell >= 8 * scale, 'naive: loses a life in at least 8 of 10', `${youFell}/${N}`);
    c.ok(wins <= 3 * scale, 'naive: wins at most 3 of 10', `${wins}/${N}`);
  }
  if (kind === 'smart') {
    c.ok(wins >= 4 * scale && wins <= 7 * scale, 'smart: wins 4 to 7 of 10', `${wins}/${N}`);
    c.ok(youFell >= 1, 'smart: still falls in some matches', `${youFell}/${N}`);
  }
  c.ok(anyFell >= 8 * scale, `${kind}: somebody loses a life in at least 8 of 10 matches`, `${anyFell}/${N}`);
  c.ok(allThree === 0, `${kind}: no match ends with all four on 3 lives`, `${allThree}`);
  c.ok(early === 0, `${kind}: nobody is blown off in the first 6 s`, `${early}`);
  c.ok(rows.every((r) => r.tiltAfter === 1), `${kind}: the island is level again when the match ends`);
}
const med = median(all.map((r) => r.sec));
c.ok(med >= 45 && med <= 90, 'median match length 45-90 s (all matches)', `${med} s`);
c.ok(log.pageerrors.length === 0 && log.console.length === 0, '0 page errors / console errors', [...log.pageerrors, ...log.console].slice(0, 3));
await browser.close();
c.done();
