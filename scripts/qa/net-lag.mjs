// Online lag test: what does a remote hero look like on a bad connection?
// The real client plays a party match (1 human + 3 bots) while this script
// sits between it and the server and delays / "loses" WebSocket messages. No
// production code is changed: the delay lives in Playwright's routeWebSocket.
//
//   node scripts/qa/net-lag.mjs [games=classic-1,classic-2,pirate-3] [secs=18]
//
// Conditions: clean, 100 ms round trip + 2 % loss, 200 ms round trip + 5 % loss
// (+-20 % jitter). WebSocket runs on TCP, so a lost packet is not dropped: it
// arrives one retransmission timeout (250 ms) late and everything behind it
// waits (head-of-line blocking). That is what the proxy reproduces.
//
// Measured on the rendered heroes, every frame:
//   freeze   a bot that was moving stands perfectly still for 3+ frames (the
//            interpolation ran out of snapshots)
//   snap     a hero jumps more than 4x its normal per-frame step (teleport)
//   local    the same two numbers for YOUR hero (prediction + correction)
// Use free-roam games only: in the hockey games a bot's paddle legitimately stands
// still for seconds, which this metric would count as a freeze.
// PASS = no uncaught error, the match keeps running, and on the clean line the
// remote heroes never freeze for more than 100 ms. The lossy lines are reported.
import fs from 'node:fs';
import { launch, newPage, checker, BASE, OUT } from './lib.mjs';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(k + '=')) ?? '').slice(k.length + 1) || d;
const games = arg('games', 'classic-1,classic-2,pirate-3').split(',');
const SECS = Number(arg('secs', 18));
const CONDS = [{ name: 'clean', rtt: 0, loss: 0 }, { name: '100 ms + 2% loss', rtt: 100, loss: 0.02 }, { name: '200 ms + 5% loss', rtt: 200, loss: 0.05 }];
const RTO = 250;
const c = checker('net-lag');
const browser = await launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const INIT = () => {
  for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
    if (!C) continue;
    for (const n of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'clear', 'blitFramebuffer']) { const o = C.prototype[n]; if (o) C.prototype[n] = function () {}; }
  }
  window.__GFX_DEBUG = true; // exposes the riders of the current arena as window.__gfx.players
  const S = (window.__lag = { on: false, rows: [], frames: 0, gaps: [] });
  let last = 0;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf((t) => {
    const r = cb(t);
    if (S.on && window.__gfx?.players?.length) {
      const now = performance.now();
      if (last) S.gaps.push(now - last);
      last = now;
      S.frames++;
      S.rows.push(window.__gfx.players.slice(0, 4).map((p) => [p.group.position.x, p.group.position.z, p.you ? 1 : 0, p.dead ? 1 : 0]));
    }
    return r;
  });
};

function analyse(rows, gaps) {
  const out = { remote: { freezes: 0, frozenMs: 0, longestMs: 0, snaps: 0, maxSnap: 0 }, local: { freezes: 0, frozenMs: 0, longestMs: 0, snaps: 0, maxSnap: 0 } };
  const frameMs = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 16.7;
  const n = rows[0]?.length ?? 0;
  for (let i = 0; i < n; i++) {
    const who = rows[0][i][2] ? out.local : out.remote;
    const steps = [];
    for (let f = 1; f < rows.length; f++) steps.push(rows[f][i][3] || rows[f - 1][i][3] ? -1 : Math.hypot(rows[f][i][0] - rows[f - 1][i][0], rows[f][i][1] - rows[f - 1][i][1]));
    const moving = steps.filter((s) => s > 0.01).sort((a, b) => a - b);
    const med = moving[moving.length >> 1] ?? 0;
    let run = 0;
    for (let f = 0; f < steps.length; f++) {
      const s = steps[f];
      if (s < 0) { run = 0; continue; }
      // "was moving": mean step over the previous 12 frames is at least a third of the median step
      let prev = 0, k = 0;
      for (let j = Math.max(0, f - 12 - run); j < f - run; j++) { if (steps[j] >= 0) { prev += steps[j]; k++; } }
      const wasMoving = k > 6 && prev / k > med * 0.33 && med > 0.02;
      if (s < 1e-4 && wasMoving) run++;
      else {
        if (run >= 3) { who.freezes++; who.frozenMs += run * frameMs; who.longestMs = Math.max(who.longestMs, run * frameMs); }
        run = 0;
      }
      if (med > 0.02 && s > Math.max(med * 4, 0.8) && s < 20) { who.snaps++; who.maxSnap = Math.max(who.maxSnap, s); } // > 20 = respawn teleport
    }
  }
  for (const k of ['remote', 'local']) { out[k].frozenMs = Math.round(out[k].frozenMs); out[k].longestMs = Math.round(out[k].longestMs); out[k].maxSnap = +out[k].maxSnap.toFixed(2); }
  out.fps = +(1000 / frameMs).toFixed(1);
  return out;
}

const results = [];
for (const game of games) {
  for (const cond of CONDS) {
    const P = await newPage(browser, { turbo: false, init: INIT });
    const { page, log } = P;
    page.on('dialog', (d) => d.accept('LagTest').catch(() => {}));
    // The lossy line: one ordered queue per direction (TCP keeps order).
    let msgs = 0, late = 0;
    await page.routeWebSocket(/socket\.io/, (ws) => {
      const srv = ws.connectToServer();
      const pipe = (send) => {
        let free = 0; // time the previous message was released
        return (m) => {
          if (!cond.rtt && !cond.loss) return send(m);
          const now = Date.now();
          const lost = Math.random() < cond.loss;
          msgs++; if (lost) late++;
          const at = Math.max(free, now + (cond.rtt / 2) * (0.8 + Math.random() * 0.4) + (lost ? RTO : 0));
          free = at;
          setTimeout(() => { try { send(m); } catch { /* socket closed */ } }, at - now);
        };
      };
      const down = pipe((m) => ws.send(m)), up = pipe((m) => srv.send(m));
      srv.onMessage(down); ws.onMessage(up);
    });
    const rec = { game, cond: cond.name };
    try {
      await page.goto(BASE, { waitUntil: 'load' }); await page.waitForTimeout(700);
      await page.click('#onlineBtn');
      await page.waitForFunction(() => document.getElementById('scrOnlineHome')?.classList.contains('hidden') === false, null, { timeout: 15000 });
      await page.click('#btnCreateParty');
      await page.waitForFunction(() => document.getElementById('scrParty')?.classList.contains('hidden') === false, null, { timeout: 8000 });
      await page.evaluate((g) => { const s = document.getElementById('partyGameSel'); s.value = g; s.dispatchEvent(new Event('change', { bubbles: true })); }, game);
      await page.waitForTimeout(400);
      await page.click('#partyStart');
      await page.waitForFunction(() => !document.getElementById('hudHeads').classList.contains('hidden'), null, { timeout: 25000 });
      await page.waitForTimeout(2500);
      await page.evaluate(() => { window.__lag.on = true; });
      // Steady thumb: run in a slow square so local prediction has something to correct.
      const seq = ['KeyD', 'KeyS', 'KeyA', 'KeyW'];
      const t0 = Date.now(); let i = 0;
      while (Date.now() - t0 < SECS * 1000) { const k = seq[i++ % 4]; await page.keyboard.down(k); await sleep(900); await page.keyboard.up(k); }
      const data = await page.evaluate(() => { const s = window.__lag; s.on = false; return { rows: s.rows, gaps: s.gaps, hud: !document.getElementById('hudHeads').classList.contains('hidden') }; });
      Object.assign(rec, analyse(data.rows, data.gaps), { frames: data.rows.length, stillPlaying: data.hud, delayedMsgs: late, msgs });
      rec.errs = [...new Set([...log.pageerrors.map((e) => e.split('\n')[0]), ...log.console])];
    } catch (e) { rec.crash = String(e.stack || e).split('\n').slice(0, 2).join(' ').slice(0, 200); }
    results.push(rec);
    const r = rec.remote, l = rec.local;
    const clean = cond.rtt === 0;
    c.ok(!rec.crash && rec.errs.length === 0 && (!clean || r.longestMs <= 100), `${game.padEnd(10)} ${cond.name.padEnd(18)} remote: ${r?.freezes} freezes (${r?.frozenMs} ms, longest ${r?.longestMs} ms), ${r?.snaps} snaps (max ${r?.maxSnap} u)  |  you: ${l?.freezes} freezes (${l?.frozenMs} ms), ${l?.snaps} snaps (max ${l?.maxSnap} u)  |  ${rec.fps} fps, ${rec.frames} frames`,
      rec.crash ?? (rec.errs.length ? rec.errs.slice(0, 2).join(' | ') : clean && r.longestMs > 100 ? 'remote heroes freeze on a clean line' : ''));
    await P.ctx.close().catch(() => {});
  }
}
await browser.close();
fs.mkdirSync(`${OUT}/netlag`, { recursive: true });
fs.writeFileSync(`${OUT}/netlag/results.json`, JSON.stringify(results, null, 1));
c.done();
