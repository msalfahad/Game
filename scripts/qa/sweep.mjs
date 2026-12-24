// Smoke sweep: every game, offline, phone portrait 390x780, player idle.
// Honest frames at 2 s / 8 s / 20 s of game time, then a logic-only
// fast-forward until the results screen.
//
// PASS per game = it starts, reaches the results screen, and produces
// 0 uncaught errors, 0 console errors/warnings, 0 HTTP errors (404…),
// 0 failed requests, leaves no stray DOM behind, and no on-screen control
// overlaps another control or the HUD in the normal, left-handed and
// large-button layouts (checked at 8 s and 20 s).
//
//   node scripts/qa/sweep.mjs [all | id,id,…] [capSeconds=420]
// Output: <QA_OUT>/sweep/<game>-{a,b,c,end}.png, results.json, and a table on stdout.
import fs from 'node:fs';
import { launch, newPage, turbo, shot, gotoTitle, pickGame, domState, layoutProblems, GAMES, OUT } from './lib.mjs';
const ids = process.argv[2] && process.argv[2] !== 'all' ? process.argv[2].split(',') : GAMES;
const CAP = Number(process.argv[3] ?? 420);
const dir = `${OUT}/sweep`; fs.mkdirSync(dir, { recursive: true });
const browser = await launch();
const results = [];
const T0 = Date.now();
for (const id of ids) {
  const t0 = Date.now();
  const rec = { id, steps: [] };
  let P;
  try {
    P = await newPage(browser, {});
    const { page, log } = P;
    rec.log = log;
    await gotoTitle(page);
    const base = await domState(page);
    rec.baseKids = base.kids.map((k) => k.tag + '#' + k.id);
    await pickGame(page, id);
    rec.name = (await page.textContent('#vsTitle')).trim();
    await page.click('#startBtn', { force: true });
    await page.waitForTimeout(300);
    let gt = 0;
    for (const [label, at] of [['a', 2], ['b', 8], ['c', 20]]) {
      await turbo(page, (at - gt) * 1000); gt = at;
      await page.waitForTimeout(150);
      const s = await domState(page);
      if (label === 'a') rec.started = !!(s.clock || s.objective) && s.screen.length === 0; // Sprint hides the global clock (it has its own race timer)
      if (s.over) break;
      await shot(page, `${dir}/${id}-${label}.png`);
      // buttons must not cover each other or the HUD — normal, left-handed and large layouts
      if (label !== 'a') (rec.layout ??= []).push(...(await layoutProblems(page)).map((p) => `${p} @${at}s`));
      rec.steps.push({ at, clock: s.clock, obj: s.objective, heads: s.heads, off: s.inter.filter((i) => i.off).map((i) => `${i.id}:${i.r.join(',')}`) });
    }
    while (gt < CAP) {
      if ((await domState(page)).over) break;
      await turbo(page, 5000); gt += 5;
    }
    rec.endGameTime = gt;
    const fin = await domState(page);
    rec.finished = !!fin.over; rec.over = fin.over;
    await shot(page, `${dir}/${id}-end.png`);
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
  results.push(rec);
  fs.writeFileSync(`${dir}/results.json`, JSON.stringify(results, null, 1));
  console.log(`${rec.pass ? 'PASS' : 'FAIL'}  ${id.padEnd(10)} ${String(rec.name ?? '').padEnd(20)} end@${String(rec.endGameTime ?? '?').padStart(3)}s real=${String(rec.realSec).padStart(3)}s  ${String(rec.over ?? '').slice(0, 70)}`);
  for (const p of rec.problems) console.log('        ' + p);
  if (rec.offscreen?.length) console.log('        (info) off-screen controls: ' + rec.offscreen.join(' | '));
  await P?.ctx.close().catch(() => {});
}
await browser.close();
const n = results.length, ok = results.filter((r) => r.pass).length;
const sum = (k) => results.reduce((a, r) => a + (r.log ? new Set(r.log[k]).size : 0), 0);
const n404 = results.reduce((a, r) => a + (r.log ? r.log.bad.filter((b) => b.startsWith('404')).length : 0), 0);
console.log(`\nsweep: ${ok}/${n} games passed in ${Math.round((Date.now() - T0) / 60000)} min — page errors ${sum('pageerrors')}, console errors ${sum('console')}, HTTP errors ${sum('bad')} (404s: ${n404}), failed requests ${sum('failed')}`);
const idleWins = results.filter((r) => /YOU WIN/.test(r.over ?? '')).map((r) => r.id);
const short = results.filter((r) => r.finished && r.endGameTime < 25).map((r) => `${r.id}@${r.endGameTime}s`);
console.log(`(info, balance — not a pass criterion) idle player won: ${idleWins.join(', ') || 'none'}; matches shorter than 25 s: ${short.join(', ') || 'none'}`);
process.exitCode = ok === n ? 0 : 1;
