// Smoke sweep: every game, offline, phone portrait 390x780, player idle, played
// to the results screen. Honest frames at 2 s / 8 s / 20 s of game time, then a
// logic-only fast-forward until the match ends.
//
// PASS per game = it starts, reaches the results screen, and produces
// 0 uncaught errors, 0 console errors/warnings, 0 HTTP errors (404…),
// 0 failed requests, leaves no stray DOM behind, and no on-screen control
// overlaps another control or the HUD in the normal, left-handed and
// large-button layouts (checked at 8 s and 20 s).
//
// Balance information per game (printed, NOT a pass criterion — one idle run
// proves little, but a change in these lines after a merge is worth a look):
//   - the idle player won,
//   - the match was decided in under 25 s of play, or took more than 120 s.
//
//   node scripts/qa/sweep.mjs [all | id,id,…] [capSeconds=420] [--fast] [--no-shots]
//     --fast      quicker: opens the game with ?debug=1 and lets three.js render
//                 only every 6th frame while fast-forwarding (game logic still
//                 runs every frame); screenshots at 8 s and at the end only.
//                 Used by `all.sh merged`.
// Output: <QA_OUT>/sweep/<game>-{a,b,c,end}.png, results.json, and a table on stdout.
import fs from 'node:fs';
import { launch, newPage, turbo, shot, gotoTitle, pickGame, domState, layoutProblems, GAMES, OUT } from './lib.mjs';
const args = process.argv.slice(2);
const FAST = args.includes('--fast'), SHOTS = !args.includes('--no-shots');
const pos = args.filter((a) => !a.startsWith('--'));
const ids = pos[0] && pos[0] !== 'all' ? pos[0].split(',') : GAMES;
const CAP = Number(pos[1] ?? 420);
const SHORT = 25, LONG = 120;
const dir = `${OUT}/sweep`; fs.mkdirSync(dir, { recursive: true });
const browser = await launch();
const results = [];
const T0 = Date.now();
// --fast: render one frame in six while window.__ff is set (the sweep sets it around the long fast-forward).
const THIN = () => {
  const post = window.__ba?.engine?.post;
  if (!post) return;
  const render = post.render.bind(post);
  let n = 0;
  post.render = (dt) => { if (window.__ff && ++n % 6) return; render(dt); };
};
for (const id of ids) {
  const t0 = Date.now();
  const rec = { id, steps: [] };
  let P;
  try {
    P = await newPage(browser, { clock: 'fast' });
    const { page, log } = P;
    rec.log = log;
    await gotoTitle(page, FAST ? '?debug=1' : '');
    if (FAST) await page.evaluate(THIN);
    const base = await domState(page);
    rec.baseKids = base.kids.map((k) => k.tag + '#' + k.id);
    await pickGame(page, id);
    rec.name = (await page.textContent('#vsMap')).split(' · ')[0].trim();
    await page.click('#startBtn', { force: true });
    await page.waitForTimeout(300);
    let gt = 0, goAt = null, endAt = null;
    // Step in half seconds so the length of the match is known to 0.5 s.
    const step = async (until) => {
      while (gt < until && endAt == null) {
        const ph = await page.evaluate(async () => { await window.__advance(500, false); const p = window.__baProbe?.(); return p ? p.countT : -1; });
        gt += 0.5;
        if (goAt == null && ph === 0) goAt = gt;
        if (ph < 0 && gt > 1) endAt = gt;
      }
    };
    for (const [label, at] of [['a', 2], ['b', 8], ['c', 20]]) {
      await step(at);
      if (endAt != null) break;
      const s = await domState(page);
      if (label === 'a') rec.started = !!(s.clock || s.objective) && s.screen.length === 0; // Sprint hides the global clock (it has its own race timer)
      if (s.over) break;
      if (SHOTS && (!FAST || label === 'b')) await shot(page, `${dir}/${id}-${label}.png`); // an honest frame also surfaces GL errors
      // buttons must not cover each other or the HUD — normal, left-handed and large layouts
      if (label !== 'a') (rec.layout ??= []).push(...(await layoutProblems(page)).map((p) => `${p} @${at}s`));
      rec.steps.push({ at, clock: s.clock, obj: s.objective, heads: s.heads, off: s.inter.filter((i) => i.off).map((i) => `${i.id}:${i.r.join(',')}`) });
    }
    if (rec.started === undefined) rec.started = goAt != null || endAt != null;
    await page.evaluate(() => { window.__ff = true; });
    await step(CAP);
    // The finishing parade runs before the results screen appears.
    for (let i = 0; i < 40 && !(await domState(page)).over; i++) await turbo(page, 500, 500);
    await page.evaluate(() => { window.__ff = false; });
    rec.playSec = endAt != null ? +(endAt - (goAt ?? 0)).toFixed(1) : null;
    rec.endGameTime = endAt ?? gt;
    const fin = await domState(page);
    rec.finished = !!fin.over; rec.over = fin.over;
    if (SHOTS) await shot(page, `${dir}/${id}-end.png`);
    await page.waitForTimeout(350); // CSS fades of banners / taunt bubbles run on real time
    const after = await domState(page);
    rec.leftover = after.kids.filter((k) => k.vis && !rec.baseKids.includes(k.tag + '#' + k.id)).map((k) => k.tag + '#' + k.id);
    rec.offscreen = [...new Set(rec.steps.flatMap((s) => s.off))];
  } catch (e) {
    rec.crash = String(e.stack || e).slice(0, 500);
  }
  rec.realSec = Math.round((Date.now() - t0) / 1000);
  const L = rec.log ?? { pageerrors: [], console: [], bad: [], failed: [] };
  rec.problems = [
    ...(rec.crash ? ['HARNESS CRASH ' + rec.crash] : []),
    ...(rec.started ? [] : ['did not start']),
    ...(rec.finished ? [] : [`no results screen after ${CAP}s`]),
    ...[...new Set(L.pageerrors)].map((e) => 'PAGE ERROR ' + e.split('\n')[0]),
    ...[...new Set(L.bad)].map((e) => 'HTTP ' + e),
    ...[...new Set(L.failed)].map((e) => 'REQUEST FAILED ' + e),
    ...[...new Set(L.console)].map((e) => 'CONSOLE ' + e),
    ...(rec.leftover?.length ? ['LEFTOVER DOM ' + rec.leftover.join(',')] : []),
    ...[...new Set(rec.layout ?? [])].map((e) => 'LAYOUT ' + e),
  ];
  rec.pass = rec.problems.length === 0;
  rec.idleWin = /YOU WIN/.test(rec.over ?? '');
  rec.balance = [
    ...(rec.idleWin ? ['the idle player WON'] : []),
    ...(rec.playSec != null && rec.playSec < SHORT ? [`decided after ${rec.playSec} s of play (under ${SHORT} s)`] : []),
    ...(rec.playSec != null && rec.playSec > LONG ? [`took ${rec.playSec} s of play (over ${LONG} s)`] : []),
  ];
  results.push(rec);
  fs.writeFileSync(`${dir}/results.json`, JSON.stringify(results, null, 1));
  console.log(`${rec.pass ? 'PASS' : 'FAIL'}  ${id.padEnd(10)} ${String(rec.name ?? '').padEnd(20)} play ${String(rec.playSec ?? '?').padStart(5)}s real=${String(rec.realSec).padStart(3)}s  ${String(rec.over ?? '').slice(0, 70)}`);
  for (const p of rec.problems) console.log('        ' + p);
  for (const b of rec.balance) console.log(`        (balance) ${id}: ${b}`);
  if (rec.offscreen?.length) console.log('        (info) off-screen controls: ' + rec.offscreen.join(' | '));
  await P?.ctx.close().catch(() => {});
}
await browser.close();
const n = results.length, ok = results.filter((r) => r.pass).length;
const sum = (k) => results.reduce((a, r) => a + (r.log ? new Set(r.log[k]).size : 0), 0);
const n404 = results.reduce((a, r) => a + (r.log ? r.log.bad.filter((b) => b.startsWith('404')).length : 0), 0);
const idleWins = results.filter((r) => r.idleWin).map((r) => r.id);
const short = results.filter((r) => r.playSec != null && r.playSec < SHORT).map((r) => `${r.id} ${r.playSec}s`);
const long = results.filter((r) => r.playSec != null && r.playSec > LONG).map((r) => `${r.id} ${r.playSec}s`);
console.log(`\n(balance, information only) idle player won: ${idleWins.join(', ') || 'none'}`);
console.log(`(balance, information only) decided in under ${SHORT} s: ${short.join(', ') || 'none'}`);
console.log(`(balance, information only) longer than ${LONG} s: ${long.join(', ') || 'none'}`);
console.log(`sweep: ${ok}/${n} games passed in ${Math.round((Date.now() - T0) / 60000)} min — page errors ${sum('pageerrors')}, console errors ${sum('console')}, HTTP errors ${sum('bad')} (404s: ${n404}), failed requests ${sum('failed')}; idle wins ${idleWins.length}, under ${SHORT} s ${short.length}, over ${LONG} s ${long.length}`);
process.exitCode = ok === n ? 0 : 1;
