// Wind Gauntlet (sky-3) ONLINE: one phone in a friends room, the server's three
// bots in the other seats, played in real time to the result (about 2 minutes).
//
//   QA_BASE=http://localhost:3016/ node scripts/qa/wind-online.mjs [outDir]
//
// Checks: the match starts and reaches the podium; the phone draws the wind
// from the seed the server sends (arrow, warning, lean) and its picture agrees
// with what the server does to the heroes; lives are lost; the local hero's
// prediction stays close to the server through the gusts; the scene is level
// again afterwards. The local hero is steered by the "smart" player of
// wind-balance.mjs. Screenshots: <outDir>/wind-online-{warning,gust,end}.png
import fs from 'node:fs';
import { launch, newPage, screens, checker, BASE, OUT } from './lib.mjs';

const dir = process.argv[2] ?? `${OUT}/wind`;
fs.mkdirSync(dir, { recursive: true });
const c = checker('wind-online');
const browser = await launch();
const { page, log } = await newPage(browser, { turbo: false });
page.on('dialog', (d) => d.accept(/name/i.test(d.message()) ? 'QA Wind' : ''));
const vis = (id) => page.evaluate((i) => { const e = document.getElementById(i); return !!e && !e.classList.contains('hidden'); }, id).catch(() => false);
const waitScr = async (id, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await vis(id)) return true; await page.waitForTimeout(150); } return false; };

try {
  await page.goto(BASE + '?debug=1', { waitUntil: 'load' });
  await page.waitForTimeout(800);
  await page.click('#onlineBtn');
  c.ok(await waitScr('scrOnlineHome', 15000), 'signed in: PLAY WITH FRIENDS opens');
  await page.click('#btnCreateParty');
  await waitScr('scrParty', 8000);
  await page.selectOption('#partyGameSel', 'sky-3');
  await page.waitForTimeout(400);
  await page.click('#partyStart');
  const started = await page.waitForFunction(() => document.querySelectorAll('#screens .screen:not(.hidden)').length === 0 && !!window.__ONLINE_DEBUG?.().wind, null, { timeout: 40000 }).then(() => true, () => false);
  c.ok(started, 'the host picked Wind Gauntlet: the match starts and the phone has the wind (seed received)');

  // The smart player, 10 decisions a second, plus a log of what the phone shows.
  await page.evaluate(() => {
    window.__wl = { errs: [], gustErrs: [], phases: new Set(), maxTilt: 0, minLives: [3, 3, 3, 3] };
    window.__wc = setInterval(() => {
      const d = window.__ONLINE_DEBUG?.(), w = d?.wind, inp = window.__ba.input;
      if (!w) return;
      const L = window.__wl, you = d[d.net.youSlot], half = 30;
      L.phases.add(w.phase);
      L.maxTilt = Math.max(L.maxTilt, w.tilt);
      // Size of the last correction of the local hero (a respawn is a jump of many units: not a prediction error).
      if (d.net.predError < 5) { L.errs.push(d.net.predError); if (w.phase === 2) L.gustErrs.push(d.net.predError); }
      for (let i = 0; i < 4; i++) L.minLives[i] = Math.min(L.minLives[i], d[i].lives);
      let ax = 0, ay = 0;
      if (you && !you.dead) {
        const ux = -Math.cos(w.angle), uz = -Math.sin(w.angle);
        if (w.phase === 2) { ax = ux; ay = uz; }
        else {
          const lim = half - 4, cl = (v) => Math.max(-lim, Math.min(lim, v));
          const dx = cl(-Math.cos(w.next) * half * 0.75) - you.x, dz = cl(-Math.sin(w.next) * half * 0.75) - you.z, len = Math.hypot(dx, dz);
          if (len > 1) { ax = dx / len; ay = dz / len; } else { ax = ux * 0.16; ay = uz * 0.16; }
        }
        const rim = half - 2.5;
        if ((you.x > rim && ax > 0) || (you.x < -rim && ax < 0)) ax = 0;
        if ((you.z > rim && ay > 0) || (you.z < -rim && ay < 0)) ay = 0;
      }
      inp.ax = ax; inp.ay = ay;
    }, 100);
  });

  // Follow the match; one screenshot in a warning and one in a (later, stronger) gust.
  let shotWarn = false, shotGust = false, over = false;
  const t0 = Date.now();
  const carriedCheck = [];
  while (Date.now() - t0 < 130000 && !over) {
    const d = await page.evaluate(() => { const d = window.__ONLINE_DEBUG?.(); return d ? { wind: d.wind, pos: d.net.pos, dead: d.net.dead, tick: d.net.newestTick } : null; }).catch(() => null);
    if (d?.wind) {
      if (!shotWarn && d.wind.phase === 1) { await page.screenshot({ path: `${dir}/wind-online-warning.png` }); shotWarn = true; }
      if (!shotGust && d.wind.phase === 2 && d.wind.carry > 15 && d.wind.tilt > 3.5) { await page.screenshot({ path: `${dir}/wind-online-gust.png` }); shotGust = true; }
      // In a strong gust the heroes that are still in the game really are moving the way the arrow points.
      if (d.wind.phase === 2 && d.wind.carry > 16) carriedCheck.push(d);
    }
    over = await vis('scrOnlineOver');
    await page.waitForTimeout(250);
  }
  c.ok(over, 'the match runs to the result (podium)', `${Math.round((Date.now() - t0) / 1000)} s`);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${dir}/wind-online-end.png` });
  const L = await page.evaluate(() => { clearInterval(window.__wc); const L = window.__wl; const q = window.__ba.engine.scene.quaternion; return { ...L, phases: [...L.phases].sort(), level: q.w === 1 && q.x === 0 && q.z === 0 }; });
  c.ok(L.phases.join() === '0,1,2', 'the phone showed calm, warning and gust', L.phases.join());
  c.ok(shotWarn && shotGust, 'screenshots of a warning and of a gust were taken');
  c.ok(L.maxTilt > 4, 'the island leaned in the gusts', `up to ${L.maxTilt.toFixed(1)} degrees`);
  c.ok(L.minLives.some((v) => v < 3), 'lives were lost', `lowest lives per seat: ${L.minLives.join(', ')}`);
  // Drift between two samples of the same gust, projected on the arrow: positive = downwind.
  let down = 0, n = 0;
  for (let i = 1; i < carriedCheck.length; i++) {
    const a = carriedCheck[i - 1], b = carriedCheck[i];
    if (b.tick - a.tick > 20 || b.tick <= a.tick) continue;
    for (let s = 1; s < 4; s++) { // the three bots (seat 0 is the host)
      if (a.dead[s] || b.dead[s]) continue;
      const dx = b.pos[s][0] - a.pos[s][0], dz = b.pos[s][1] - a.pos[s][1];
      if (Math.hypot(dx, dz) > 12) continue; // a respawn
      down += dx * Math.cos(b.wind.angle) + dz * Math.sin(b.wind.angle); n++;
    }
  }
  c.ok(n > 5 && down / n > 0.3, 'in a strong gust the bots drift the way the phone\'s arrow points (the phone and the server agree on the wind)', `${n} samples, mean drift ${(down / Math.max(1, n)).toFixed(2)} units downwind`);
  const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : NaN; };
  c.ok(L.gustErrs.length > 20 && pct(L.gustErrs, 0.9) < 1, 'the local hero is predicted WITH the wind: corrections stay small during gusts', `in gusts: median ${pct(L.gustErrs, 0.5).toFixed(2)}, 90th percentile ${pct(L.gustErrs, 0.9).toFixed(2)} units (${L.gustErrs.length} samples); whole match 90th percentile ${pct(L.errs, 0.9).toFixed(2)}`);
  c.ok(L.level, 'the scene is level again after the match');
  c.ok(log.pageerrors.length === 0, '0 page errors', log.pageerrors.slice(0, 3));
  c.note('screens now: ' + (await screens(page)).join());
} catch (e) {
  c.ok(false, 'the test itself threw', String(e?.stack ?? e).slice(0, 500));
}
await browser.close();
console.log(`screenshots in ${dir}`);
c.done();
