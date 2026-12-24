// Lag / prediction browser test: one phone (390x780) in a Quick Play match
// through a link that delays every packet. Checks that your own hero is
// predicted (reacts before the round trip, runs ahead of the server's last
// word by about the lag), that the server's `ack` reconciliation keeps the
// corrections small, that the hero ends exactly where the server has it, that
// your hero and input stream keep real-time speed during a KO slow-motion, and
// that the connection chip shows the ping.
//
//   node scripts/lag-browser-test.mjs [base] [lagMsEachWay] [outDir]
//     base   game URL of a server that also serves the built client, default
//            http://localhost:3001/  — run it with FORCE_GAME=classic-1 (Ring
//            Rumble): this test reads the pushout controller's debug data.
//     lag    delay in each direction, default 100 (round trip 200 ms)
//
// Nothing here depends on the frame rate of the (software-rendered, often
// starved) headless browser: positions are compared with the server's own
// snapshots as received by the same page, never with wall-clock expectations.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { launch, device, waitVis, proxyTo, check, skip, sleep, errors, finish } from './online-browser-lib.mjs';

const [base = 'http://localhost:3001/', lagArg = '100', outDir = path.join(os.tmpdir(), 'bash-arena-lag')] = process.argv.slice(2);
const LAG = Number(lagArg);
fs.mkdirSync(outDir, { recursive: true });
const browser = await launch();
const proxy = await proxyTo(Number(new URL(base).port || 80));

/**
 * Sampler that runs INSIDE the page (every 15 ms, independent of this script's
 * round trips): where my hero is drawn, and the server's newest word on it.
 */
const startSampler = (p) => p.evaluate(() => {
  const w = window;
  clearInterval(w.__sampler);
  w.__S = [];
  w.__K = 0;
  addEventListener('keydown', () => { w.__K = performance.now(); }, { capture: true, once: true });
  w.__sampler = setInterval(() => {
    const n = w.__ONLINE_DEBUG?.().net;
    if (!n || !n.snaps.length) return;
    const last = n.snaps[n.snaps.length - 1];
    const prev = n.snaps[Math.max(0, n.snaps.length - 6)];
    const me = last.pos.find((q) => q[0] === n.youSlot), me0 = prev.pos.find((q) => q[0] === n.youSlot);
    w.__S.push({
      t: performance.now(), x: n.pos[n.youSlot][0], z: n.pos[n.youSlot][1], sx: me[1], sz: me[2],
      // server-side speed over the last 5 snapshots, units / second
      sv: last.tick > prev.tick ? Math.hypot(me[1] - me0[1], me[2] - me0[2]) / ((last.tick - prev.tick) / 30) : 0,
      err: n.predError, unacked: n.unacked, seq: n.seq, dead: n.dead[n.youSlot],
    });
  }, 15);
});
const stopSampler = (p) => p.evaluate(() => { clearInterval(window.__sampler); return { S: window.__S, K: window.__K }; });
/** One reading (waits until the page's timer got a turn: frames are long in a software-rendered browser). */
const read = async (p) => {
  await startSampler(p);
  for (let i = 0; i < 40; i++) { await sleep(100); if (await p.evaluate(() => window.__S.length > 0)) break; }
  const { S } = await stopSampler(p);
  return S[S.length - 1] ?? null;
};
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? NaN;

try {
  const a = await device(browser, 'Lag', 390, 780);
  await a.p.goto(proxy.url + '/?debug=1', { waitUntil: 'load' });
  await sleep(600);
  await a.p.evaluate(() => document.getElementById('titleBanner')?.remove());
  await a.p.click('#onlineBtn');
  check('phone signs in', await waitVis(a.p, 'scrOnlineHome', 30000));
  await a.p.click('#btnQuickPlay');
  check('Quick Play reaches a match', await waitVis(a.p, 'hudHeads', 40000));
  proxy.lag(LAG);
  await sleep(4000); // let the ping, the tick clock and the input lead settle on the slow link

  const chip = (await a.p.textContent('#netChip').catch(() => '')) ?? '';
  const chipMs = Number((chip.match(/(\d+) ms/) ?? [])[1]);
  check(`connection chip shows a ping near the real round trip (${2 * LAG} ms + processing)`, chipMs >= 2 * LAG * 0.8 && chipMs < 2 * LAG + 600, chip);
  await a.p.screenshot({ path: path.join(outDir, 'chip.png') });

  // --- run toward the middle of the arena for 1 s ---------------------------------
  const r0 = await read(a.p);
  const key = r0.x > 0 ? 'ArrowLeft' : 'ArrowRight', dir = r0.x > 0 ? -1 : 1;
  await startSampler(a.p);
  await sleep(250);
  await a.p.keyboard.down(key);
  await sleep(1000);
  await a.p.keyboard.up(key);
  await sleep(100);
  const { S: samples, K } = await stopSampler(a.p);
  const run = samples.filter((s) => s.t >= K);
  const at = samples.filter((s) => s.t < K).pop() ?? samples[0]; // the moment the key went down
  const moving = run.filter((s) => !s.dead && s.sv > 2); // the server has it running too
  const lead = median(moving.map((s) => (s.x - s.sx) * dir));
  const speed = median(moving.map((s) => s.sv));
  // Without prediction the drawn hero trails the server (it is drawn in the past);
  // with it, it is in front by about speed x (time the server's word took + time our input takes).
  check('own hero runs AHEAD of the server\'s last word while moving (prediction, not echo)', moving.length >= 2 && lead > 0.3 * speed * (2 * LAG / 1000), `median lead ${lead.toFixed(2)} units at ${speed.toFixed(1)} u/s over ${moving.length} samples (the round trip alone is worth ${(speed * 2 * LAG / 1000).toFixed(2)})`);
  const first = run.find((s) => (s.x - at.x) * dir > 0.05);
  const firstSrv = run.find((s) => (s.sx - at.sx) * dir > 0.05);
  const tDrawn = first ? first.t - K : NaN, tSrv = firstSrv ? firstSrv.t - K : NaN;
  check('the drawn hero reacts to the stick a round trip before the server\'s answer is back', !!first && (!firstSrv || tSrv - tDrawn > LAG), `drawn hero moved ${Math.round(tDrawn)} ms after the key press, the server's echo arrived after ${Math.round(tSrv)} ms (round trip ${2 * LAG} ms)`);
  const un = median(run.map((s) => s.unacked));
  check('unconfirmed inputs match the round trip (about lag x 2 in 33 ms ticks)', un >= (2 * LAG) / 33.3 * 0.6 && un <= (2 * LAG) / 33.3 + 9, `median ${un} inputs in flight`);
  const errs = run.map((s) => s.err);
  check('reconciliation corrections stay small while running', median(errs) < 0.25, `median ${median(errs).toFixed(3)}, max ${Math.max(...errs).toFixed(2)} units over ${errs.length} samples`);

  // --- stand still: the drawn hero must settle exactly on the server's position ---------
  await sleep(1200);
  await startSampler(a.p);
  await sleep(2000);
  // Only the moments the server has the hero at rest: while a bot shoves it, the
  // drawn hero is rightly ahead of the server's last word by the round trip.
  const rest = (await stopSampler(a.p)).S.filter((s) => !s.dead && s.sv < 0.3).map((s) => Math.hypot(s.x - s.sx, s.z - s.sz));
  if (rest.length === 0) skip('standing still, the drawn hero sits on the server position', 'the bots never left the hero alone in these 2 s');
  else check('standing still, the drawn hero sits on the server position', median(rest) < 0.15, `median distance ${median(rest).toFixed(3)} units over ${rest.length} samples at rest`);

  // --- KO slow-motion: your hero and your inputs keep real time ------------------------
  const r1 = await read(a.p);
  const key2 = r1.x > 0 ? 'ArrowLeft' : 'ArrowRight', dir2 = r1.x > 0 ? -1 : 1;
  await a.p.evaluate(() => window.__ba.engine.slowmo(0.4, 4)); // what a knock-out does, here for 4 s
  await startSampler(a.p);
  await sleep(200);
  await a.p.keyboard.down(key2);
  await sleep(1000);
  await a.p.keyboard.up(key2);
  const slow = await stopSampler(a.p);
  const sRun = slow.S.filter((s) => s.t >= slow.K);
  const secs = (sRun[sRun.length - 1].t - sRun[0].t) / 1000;
  const rate = (sRun[sRun.length - 1].seq - sRun[0].seq) / secs;
  check('during slow-motion inputs still go out at the server\'s 30 per second', rate > 30 * 0.85 && rate < 30 * 1.15, `${rate.toFixed(1)} inputs/s over ${secs.toFixed(2)} s of 0.4x slow-motion`);
  const sMoving = sRun.filter((s) => !s.dead && s.sv > 2);
  const sLead = median(sMoving.map((s) => (s.x - s.sx) * dir2));
  // A hero slowed to 0.4x would fall behind the server instead of leading it.
  check('during slow-motion the own hero keeps its normal lead over the server (it is not slowed)', sMoving.length >= 2 && sLead > 0.5 * lead, `median lead ${sLead.toFixed(2)} units in slow-motion, ${lead.toFixed(2)} at normal speed (${sMoving.length} samples)`);
  await a.p.screenshot({ path: path.join(outDir, 'match.png') });
  check('no page errors', errors.length === 0, errors.join(' | '));
} catch (e) {
  check('run completed', false, String(e?.stack ?? e).slice(0, 600));
} finally {
  await browser.close();
  proxy.close();
}
finish();
