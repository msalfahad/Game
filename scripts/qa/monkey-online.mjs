// Online monkey: the real client against a real server, random thumbs.
//
//   node scripts/qa/monkey-online.mjs [only=O1,O2,O3] [games=id,id]
//
// O1  QUICK PLAY with bots through a whole best-of-5 series, rematch vote, a
//     second series starts, leave. Runs against a server this script starts with
//     FORCE_GAME (default pirate-2, the shortest game) so the series takes minutes.
// O2  Party room with two browsers: leaving at every stage (lobby, countdown,
//     mid-match with ✕, phone BACK mid-match, between games, at the series end).
//     After each leave the leaver must be on a clean menu with the 3D loop
//     stopped, and the one who stayed must keep playing.
// O3  Every online game once (party room, host picks the map): 12 s of random
//     input, then ✕. Catches client-side crashes of each online controller.
// O2 and O3 use the server at QA_BASE.
//
// Real time (the server owns the clock); WebGL draws are skipped so the client
// runs at full logic speed on a software renderer.
// FAIL on: page errors, console errors, a HUD / button left behind, a match that
// does not start, a series that never ends, a leaver that is not on a clean menu.
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { launch, newPage, screens, domState, checker, BASE } from './lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const only = (process.argv.find((a) => a.startsWith('only=')) ?? '').slice(5).split(',').filter(Boolean);
const want = (id) => only.length === 0 || only.includes(id);
const gamesArg = (process.argv.find((a) => a.startsWith('games=')) ?? '').slice(6).split(',').filter(Boolean);
const c = checker('monkey-online');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await launch();

const SKIP = () => {
  for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
    if (!C) continue;
    for (const n of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'clear', 'blitFramebuffer']) { const o = C.prototype[n]; if (o) C.prototype[n] = function () {}; }
  }
};
async function mk(name, base = BASE, query = '?debug=1') {
  const P = await newPage(browser, { turbo: false, init: SKIP });
  P.name = name;
  P.page.on('dialog', (d) => d.accept(/name/i.test(d.message()) ? name : /code/i.test(d.message()) ? (P.code ?? 'ZZZZ') : '').catch(() => {}));
  await P.page.goto(base + query, { waitUntil: 'load' }); await P.page.waitForTimeout(700);
  return P;
}
const waitScr = (P, id, ms = 15000) => P.page.waitForFunction((i) => document.getElementById(i)?.classList.contains('hidden') === false, id, { timeout: ms }).then(() => true, () => false);
const waitHud = (P, ms = 25000) => P.page.waitForFunction(() => !document.getElementById('hudHeads').classList.contains('hidden') || !document.getElementById('clock').classList.contains('hidden'), null, { timeout: ms }).then(() => true, () => false);
const hudOn = (P) => P.page.evaluate(() => !document.getElementById('hudHeads').classList.contains('hidden') || !document.getElementById('clock').classList.contains('hidden'));
const loopOn = (P) => P.page.evaluate(() => window.__ba.engine.update !== null);
const errs = (P) => [...new Set([...P.log.pageerrors.map((e) => e.split('\n')[0]), ...P.log.console])];
const goOnline = async (P) => { await P.page.click('#onlineBtn'); return waitScr(P, 'scrOnlineHome'); };
/** Random thumbs for `ms`: direction keys, ability, jump, taps on game buttons. Stops early when `until()` is true. */
async function mash(P, ms, until = async () => false) {
  const keys = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
  const held = new Set();
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      for (const k of [...held]) if (Math.random() < 0.5) { await P.page.keyboard.up(k); held.delete(k); }
      if (Math.random() < 0.8) { const k = keys[Math.floor(Math.random() * 4)]; await P.page.keyboard.down(k); held.add(k); }
      if (Math.random() < 0.4) await P.page.keyboard.press('Space');
      if (Math.random() < 0.2) await P.page.keyboard.press('ShiftLeft');
      if (Math.random() < 0.25) {
        const b = await P.page.evaluate(() => [...document.querySelectorAll('body > div[id$="UI"] button, #abilityHint')].map((el) => { const r = el.getBoundingClientRect(); return r.width > 4 && getComputedStyle(el).display !== 'none' ? [r.left + r.width / 2, r.top + r.height / 2] : null; }).filter(Boolean));
        if (b.length) { const p = b[Math.floor(Math.random() * b.length)]; await P.page.touchscreen.tap(p[0], p[1]); }
      }
    } catch { /* page navigated / closed */ }
    await sleep(180 + Math.random() * 250);
    if (await until().catch(() => false)) break;
  }
  for (const k of held) await P.page.keyboard.up(k).catch(() => {});
}
/** A menu with nothing of the match left on it. */
async function cleanMenu(P, wantScreen, label) {
  await P.page.waitForTimeout(500);
  const d = await domState(P.page);
  const stray = d.kids.filter((k) => k.vis && /UI$|countNum|howLine|youMark|climbMap|taunt/.test(k.id)).map((k) => k.id);
  const ok = d.screen.join() === wantScreen && !d.clock && !d.heads && stray.length === 0 && !(await loopOn(P));
  c.ok(ok, label, ok ? '' : { screens: d.screen, clock: d.clock, heads: !!d.heads, stray, loopRunning: await loopOn(P) });
  return ok;
}

// ============================================================ O1 full series
if (want('O1')) {
  const entry = join(ROOT, 'server', 'dist', 'index.js');
  const port = await new Promise((res) => { const s = createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
  const game = process.env.ONLINE_MONKEY_GAME ?? 'pirate-2';
  const log = [];
  const child = existsSync(entry) ? spawn(process.execPath, [entry], { cwd: ROOT, env: { ...process.env, PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), 'omonkey-')), FORCE_GAME: game }, stdio: ['ignore', 'pipe', 'pipe'] }) : null;
  child?.stdout.on('data', (d) => log.push(String(d)));
  child?.stderr.on('data', (d) => log.push('ERR ' + String(d)));
  await sleep(1500);
  try {
    const A = await mk('Monkey_A', `http://localhost:${port}/`);
    c.ok(await goOnline(A), 'O1 sign in on the series server');
    await A.page.click('#btnQuickPlay');
    c.ok(await waitScr(A, 'scrSeries', 15000), 'O1 QUICK PLAY: bots fill the queue and the series intro appears');
    let games = 0, ended = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 9 * 60000 && !ended) {
      if (await waitHud(A, 12000)) {
        games++;
        await mash(A, 200000, async () => !(await hudOn(A)));
        const heads = await A.page.evaluate(() => document.getElementById('scrSeries').classList.contains('hidden') && document.getElementById('scrOnlineOver').classList.contains('hidden'));
        if (heads) await A.page.waitForTimeout(800);
      }
      ended = await A.page.evaluate(() => !document.getElementById('scrOnlineOver').classList.contains('hidden'));
    }
    c.ok(ended && games >= 3 && games <= 5, `O1 a best-of-5 of ${game} runs to the series end screen`, `${games} games in ${Math.round((Date.now() - t0) / 1000)} s`);
    await cleanMenu(A, 'scrOnlineOver', 'O1 series end screen is clean (no HUD, no game buttons, 3D loop stopped)');
    const txt = await A.page.evaluate(() => document.getElementById('scrOnlineOver').innerText.replace(/\s+/g, ' ').slice(0, 300));
    c.ok(!/NaN|undefined|null|Infinity/.test(txt), 'O1 no broken value on the series end screen', txt);
    await A.page.click('#onlineRematch');
    const again = await waitScr(A, 'scrSeries', 10000);
    c.ok(again, 'O1 REMATCH vote (only human) starts a new series');
    c.ok(await waitHud(A, 15000), 'O1 … and its first game starts');
    await mash(A, 4000);
    await A.page.evaluate(() => history.back());
    await cleanMenu(A, 'scrOnlineHome', 'O1 phone BACK in the rematch game returns to a clean online home');
    c.ok(errs(A).length === 0, 'O1 0 page errors / console errors in the whole series', errs(A).slice(0, 4));
    c.ok(!log.some((l) => /ERR |\[lobby\]|threw|watchdog|stopped ticking|overran/.test(l)), 'O1 the server log is clean', log.filter((l) => /ERR |\[lobby\]|threw/.test(l)).slice(0, 3).join(' | ').slice(0, 300));
    await A.ctx.close();
  } catch (e) { c.ok(false, 'O1 ran to the end', String(e.stack || e).slice(0, 300)); }
  child?.kill('SIGTERM');
}

// ================================================= O2 leaving at every stage
if (want('O2')) {
  try {
    const A = await mk('Monkey_Host'), B = await mk('Monkey_Guest');
    await goOnline(A); await goOnline(B);
    const party = async () => {
      await A.page.click('#btnCreateParty'); await waitScr(A, 'scrParty', 6000);
      const code = (await A.page.textContent('#partyCode')).trim();
      B.code = code;
      await B.page.click('#btnJoinParty'); await B.page.fill('#codeAskIn', code); await B.page.click('#codeAskOk');
      const ok = await waitScr(B, 'scrParty', 6000);
      await A.page.waitForTimeout(300);
      return ok && code;
    };
    // --- lobby: guest leaves, rejoins
    c.ok(!!(await party()), 'O2 host creates a party, guest joins by code');
    await B.page.click('#partyLeave');
    await cleanMenu(B, 'scrOnlineHome', 'O2 lobby: guest LEAVE returns to the online home');
    await B.page.click('#btnJoinParty'); await B.page.fill('#codeAskIn', B.code); await B.page.click('#codeAskOk');
    c.ok(await waitScr(B, 'scrParty', 6000), 'O2 lobby: guest can join the same party again');
    await A.page.waitForTimeout(300);
    // --- countdown: guest leaves the series before game 1
    await A.page.click('#partyStart');
    c.ok((await waitScr(A, 'scrSeries', 8000)) && (await waitScr(B, 'scrSeries', 8000)), 'O2 host starts: both see the series intro');
    await B.page.click('#serLeave');
    await cleanMenu(B, 'scrOnlineHome', 'O2 countdown: guest ✕ LEAVE SERIES returns to the online home');
    c.ok(await waitHud(A), 'O2 countdown: the host still gets the match (guest seat is a bot)');
    await B.page.waitForTimeout(3000);
    c.ok((await screens(B.page)).join() === 'scrOnlineHome' && !(await hudOn(B)), 'O2 countdown: no match starts for the guest who left');
    // --- mid-match: host quits with ✕ (the room is now bots only)
    await mash(A, 3000);
    const q = await A.page.locator('#quit').boundingBox();
    await A.page.touchscreen.tap(q.x + q.width / 2, q.y + q.height / 2);
    await cleanMenu(A, 'scrOnlineHome', 'O2 mid-match: host ✕ returns to a clean online home');
    // --- new party: guest quits mid-match with the phone BACK button, host plays on
    c.ok(!!(await party()), 'O2 a new party can be made right after leaving a series');
    await A.page.click('#partyStart');
    c.ok((await waitHud(A)) && (await waitHud(B)), 'O2 second party: the match starts for both');
    await Promise.all([mash(A, 3000), mash(B, 3000)]);
    await B.page.evaluate(() => history.back());
    await cleanMenu(B, 'scrOnlineHome', 'O2 mid-match: guest phone BACK returns to a clean online home');
    c.ok(await hudOn(A), 'O2 mid-match: the host keeps playing after the guest left');
    // --- between games: host leaves at the next intermission
    await mash(A, 200000, async () => !(await hudOn(A)));
    const inter = await waitScr(A, 'scrSeries', 15000);
    c.ok(inter, 'O2 the game ends and the intermission screen shows');
    await cleanMenu(A, 'scrSeries', 'O2 intermission screen is clean (no HUD, no game buttons, loop stopped)');
    await A.page.click('#serLeave');
    await cleanMenu(A, 'scrOnlineHome', 'O2 between games: ✕ LEAVE SERIES returns to the online home');
    await A.page.waitForTimeout(7000);
    c.ok((await screens(A.page)).join() === 'scrOnlineHome' && !(await hudOn(A)), 'O2 between games: the next game does not start for a player who left');
    // --- both sockets must still be usable
    await A.page.click('#btnQuickPlay');
    c.ok(await waitScr(A, 'scrQueue', 5000), 'O2 QUICK PLAY still works after all that');
    await A.page.click('#queueCancel');
    await cleanMenu(A, 'scrOnlineHome', 'O2 queue CANCEL returns to the online home');
    c.ok(errs(A).length === 0 && errs(B).length === 0, 'O2 0 page errors / console errors on both phones', [...errs(A), ...errs(B)].slice(0, 4));
    await A.ctx.close(); await B.ctx.close();
  } catch (e) { c.ok(false, 'O2 ran to the end', String(e.stack || e).slice(0, 300)); }
}

// ================================================= O3 every online game
if (want('O3')) {
  const src = readFileSync(join(ROOT, 'server', 'src', 'catalog.ts'), 'utf8');
  const all = [...src.matchAll(/^\s*g\('([\w-]+)',\s*'(\w+)'/gm)].map((m) => m[1]);
  const list = gamesArg.length ? gamesArg : all;
  try {
    const A = await mk('Monkey_Solo');
    await goOnline(A);
    for (const id of list) {
      const n0 = errs(A).length;
      await A.page.click('#btnCreateParty'); await waitScr(A, 'scrParty', 6000);
      const picked = await A.page.evaluate((g) => { const s = document.getElementById('partyGameSel'); const o = [...s.options].find((x) => x.value === g); if (!o) return false; s.value = g; s.dispatchEvent(new Event('change', { bubbles: true })); return true; }, id);
      await A.page.waitForTimeout(250);
      await A.page.click('#partyStart');
      const started = await waitHud(A, 20000);
      const obj = started ? await A.page.evaluate(() => document.getElementById('objective').textContent) : '';
      await mash(A, 12000, async () => !(await hudOn(A)));
      const still = await hudOn(A);
      const moved = await A.page.evaluate(() => { const s = window.__ba.engine.scene; let n = 0; s.traverse(() => n++); return n; });
      if (still) { const q = await A.page.locator('#quit').boundingBox(); await A.page.touchscreen.tap(q.x + q.width / 2, q.y + q.height / 2); } else { await waitScr(A, 'scrSeries', 15000); await A.page.click('#serLeave').catch(() => {}); }
      await A.page.waitForTimeout(500);
      const d = await domState(A.page);
      const stray = d.kids.filter((k) => k.vis && /UI$|countNum|howLine|youMark|climbMap/.test(k.id)).map((k) => k.id);
      const e = errs(A).slice(n0);
      c.ok(picked && started && e.length === 0 && d.screen.join() === 'scrOnlineHome' && stray.length === 0 && !(await loopOn(A)), `O3 ${id.padEnd(10)} online: starts, 12 s of random input, leave — clean`, { picked, started, objective: obj?.slice(0, 40), sceneObjects: moved, endedEarly: !still, screens: d.screen, stray, errs: e.slice(0, 3) });
    }
    await A.ctx.close();
  } catch (e) { c.ok(false, 'O3 ran to the end', String(e.stack || e).slice(0, 300)); }
}

await browser.close();
c.done();
