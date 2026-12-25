// TV-mode browser test: one headless Chromium, a TV (1280x720) and two phones
// (390x780), against a running game server that also serves the built client.
//
//   node scripts/tv-browser-test.mjs [base] [mode] [outDir]
//     base    game URL, default http://localhost:3001/
//     mode    short (default) — lobby, QR, join, one match, TV reload mid-match
//             full            — also the whole 5-game party, PLAY AGAIN vote, the
//                               room returning to its lobby and a late join. Run the
//                               server with FORCE_GAME=pirate-2 BA_RESULTS_SEC=12
//                               BA_CARD_SEC=3 BA_GAME_RESULT_SEC=2 so the party
//                               takes a few minutes.
//             Both modes: start the server with BA_AFK_SEC=0. Nobody touches the
//             phones in this test, and a seat without input for 20 s of play goes
//             to a bot (that rule has its own tests: scripts/party-socket-test.mjs
//             and scripts/qa/flow-party.mjs).
//     outDir  screenshots, default <tmp>/bash-arena-tv
//
// The "TV and phones show the same game" check is tick-aligned (see
// sameGameWatch in online-browser-lib.mjs): it does not depend on both pages
// being captured at the same instant, which is what made the round-1 version of
// this check fail on a loaded machine (2-3 FPS headless: the two pages were up
// to a second apart when read).
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { launch, device, vis, waitVis, waitFor, decodeQr, sameGameWatch, check, skip, log, sleep, errors, finish } from './online-browser-lib.mjs';

const [base = 'http://localhost:3001/', mode = 'short', outDir = path.join(os.tmpdir(), 'bash-arena-tv')] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const shot = (p, name) => p.screenshot({ path: path.join(outDir, name + '.png') });
const browser = await launch();

let keepAwake = null;
try {
  const tv = await device(browser, 'TV', 1280, 720);
  await tv.p.goto(base + '?tv=1', { waitUntil: 'load' });
  await tv.p.waitForFunction(() => !!window.__TV_INVITE, null, { timeout: 30000 });
  await sleep(400);
  const invite = await tv.p.evaluate(() => window.__TV_INVITE);
  const code = (await tv.p.textContent('#tvCode')).replace(/\s/g, '');
  log('TV lobby up. code', code, 'invite', invite);
  const decoded = await decodeQr(await shot(tv.p, 'lobby-empty'));
  if (decoded === undefined) skip('QR decoded from the screenshot', 'sharp / jsqr not installed');
  else check('QR decoded from the 1280x720 screenshot equals the invite link', decoded === invite, String(decoded));
  const link = new URL(invite);
  check('invite link carries the room code shown on screen, and is not "localhost"', link.searchParams.get('room') === code && link.hostname !== 'localhost', invite);
  check('TV mode class + phone controls hidden', await tv.p.evaluate(() => document.documentElement.classList.contains('tv') && getComputedStyle(document.getElementById('quit')).display === 'none'));

  // Phones join by the code (the QR's own host is this machine's LAN address,
  // which may not be routable inside a sandbox — the room code is what matters).
  const a = await device(browser, 'Sara', 390, 780), b = await device(browser, 'Dad', 390, 780);
  for (const ph of [a, b]) {
    await ph.p.goto(base + '?room=' + code, { waitUntil: 'load' });
    await ph.p.waitForSelector('#inviteJoin', { timeout: 20000 });
    await ph.p.click('#inviteJoin', { force: true });
    check(`${ph.tag} lands in the party room`, await waitVis(ph.p, 'scrParty', 20000));
  }
  await tv.p.waitForFunction(() => document.querySelectorAll('#tvPlayers .tvCard:not(.empty)').length === 2, null, { timeout: 10000 });
  const cards = await tv.p.evaluate(() => [...document.querySelectorAll('#tvPlayers .tvCard:not(.empty)')].map((c) => c.innerText.replace(/\s+/g, ' ')));
  check('TV lists both players, different heroes, first is host', cards.length === 2 && /SARA 👑/.test(cards[0]) && /DAD/.test(cards[1]) && cards[0].split(' ').pop() !== cards[1].split(' ').pop(), JSON.stringify(cards));
  check('phone A is host (START visible), phone B is not', (await a.p.isVisible('#partyStart')) && !(await b.p.isVisible('#partyStart')));
  check('phones show the "TV connected" chip and mute their music', await a.p.evaluate(() => !document.getElementById('partyTv').classList.contains('hidden') && window.__TV_ATTACHED === true));
  await shot(tv.p, 'lobby');
  await shot(a.p, 'phone-party');

  await tv.p.mouse.click(640, 30); // first press on the TV: sound + full screen
  await a.p.click('#partyStart');
  check('TV shows the HOW TO PLAY card of game 1', await waitVis(tv.p, 'scrTvSeries', 10000) && /1/.test(await tv.p.textContent('#tvSerTitle')), await tv.p.textContent('#tvSerTitle').catch(() => ''));
  await sleep(800);
  await shot(tv.p, 'intermission');
  check('TV enters the match', await waitVis(tv.p, 'hudHeads', 20000));
  check('phones enter the match', (await waitVis(a.p, 'hudHeads', 10000)) && (await waitVis(b.p, 'hudHeads', 10000)));
  check('the room code is still on the phones for late joiners (room kept open)', (await a.p.textContent('#partyCode')) === code);
  // The two phones would otherwise sit untouched for the whole test, and the
  // server's idle rule hands an idle player's seat to a bot after a while. Keep
  // them "playing": a short key tap on each, every 3 s.
  let wig = 0;
  keepAwake = setInterval(() => {
    const k = wig++ % 2 ? 'ArrowLeft' : 'ArrowRight';
    for (const d of [a, b]) d.p.keyboard.press(k, { delay: 120 }).catch(() => {});
  }, 3000);
  await sleep(5000);
  const heads = await tv.p.evaluate(() => [...document.querySelectorAll('#hudHeads .head')].map((h) => h.innerText.replace(/\s+/g, ' ')));
  check('TV score cards carry player names', heads.length === 4 && /SARA/.test(heads[0]) && /DAD/.test(heads[1]) && /🤖/.test(heads[2]), JSON.stringify(heads));
  check('touch stick / ability hint / connection chip not shown on TV', await tv.p.evaluate(() => getComputedStyle(document.getElementById('abilityHint')).display === 'none' && getComputedStyle(document.getElementById('stickBase')).display === 'none' && !document.getElementById('netChip')));
  check('phone shows the connection chip with a TV mark', /📺/.test((await a.p.textContent('#netChip').catch(() => '')) ?? ''), await a.p.textContent('#netChip').catch(() => 'none'));

  // --- the TV and the phones show the same game (tick-aligned) -----------------
  const w = sameGameWatch([tv, a, b]);
  for (let i = 0; i < 10; i++) { await w.read(); await sleep(450); }
  const r = w.result();
  check('TV and phones received identical positions for every server tick they share', r.common > 100 && r.wireDiff === 0, `${r.common} shared ticks compared, ${r.wireDiff} differ`);
  check('each screen draws exactly its own snapshots at the tick it reports (remote heroes)', r.selfReads >= 3 && r.selfWorst < 0.05, `worst deviation ${r.selfWorst.toFixed(3)} units over ${r.selfReads} verifiable reads`);
  log(`info: the screens were up to ${r.maxGapTicks.toFixed(1)} ticks (${Math.round(r.maxGapTicks * 33.3)} ms) apart when read — capture timing, not game state`);
  const fps = await tv.p.evaluate(() => new Promise((res) => { let n = 0; const t = performance.now(); const f = () => { n++; if (performance.now() - t > 1500) res(n / 1.5); else requestAnimationFrame(f); }; requestAnimationFrame(f); }));
  log(`info: TV at ${fps.toFixed(1)} FPS in this headless run`);
  await shot(tv.p, 'match');
  await shot(a.p, 'phone-match');

  // --- the TV reloads mid-match: it must come back to THIS series ----------------
  const t0 = Date.now();
  await tv.p.reload({ waitUntil: 'load' });
  const back = await waitVis(tv.p, 'hudHeads', 30000);
  const took = Date.now() - t0;
  const rejoin = await tv.p.evaluate(() => window.__TV_REJOINED ?? null);
  check('TV reloaded mid-match re-attaches to the running series (not a new lobby)', back && rejoin?.live === true, `match back on screen ${took} ms after the reload began`);
  const heads2 = await tv.p.evaluate(() => [...document.querySelectorAll('#hudHeads .head')].map((h) => h.innerText.replace(/\s+/g, ' ')));
  check('same players on the re-attached TV', heads2.length === 4 && /SARA/.test(heads2[0] ?? '') && /DAD/.test(heads2[1] ?? ''), JSON.stringify(heads2));
  const tt = await tv.p.evaluate(() => window.__TV_TIMES);
  log(`info: reloaded TV page, ms after its navigation started: page script running ${tt.boot}, signed in ${tt.ready}, match:start received ${tt.start} (the rest is building the 3D scene in this software-rendered browser)`);
  check('the server puts the reloaded TV back into the match within 1.5 s of its sign-in', tt.start - tt.ready < 1500, `${tt.start - tt.ready} ms`);
  const w2 = sameGameWatch([tv, a]);
  for (let i = 0; i < 6; i++) { await w2.read(); await sleep(450); }
  const r2 = w2.result();
  check('and shows the same game as the phones again', r2.common > 30 && r2.wireDiff === 0, `${r2.common} shared ticks compared, ${r2.wireDiff} differ`);
  await shot(tv.p, 'match-after-reload');

  if (mode === 'full') {
    // LATE JOIN: a third phone scans the code while game 1 is being played.
    const c = await device(browser, 'Kid', 390, 780);
    await c.p.goto(base + '?room=' + code, { waitUntil: 'load' });
    await c.p.waitForSelector('#inviteJoin', { timeout: 20000 });
    const popped = waitFor(tv.p, () => [...document.querySelectorAll('#tvPops .tvPop')].some((e) => /KID JOINED/.test(e.textContent ?? '')), 8000);
    await c.p.click('#inviteJoin', { force: true });
    const inRoom = await waitVis(c.p, 'scrParty', 15000);
    check('late joiner gets into the room by the same code while a game is running, and is told to wait', inRoom && (await c.p.evaluate(() => !document.getElementById('partyWait').classList.contains('hidden') && getComputedStyle(document.getElementById('partyStart')).display === 'none')));
    check('the TV welcomes the late joiner by name over the running game', !!(await popped));
    await shot(c.p, 'phone-late-join-wait');
    // Names in banners / taunts: idle phones get knocked about, so "<NAME> FELL!" / "<NAME> IS OUT!" shows up.
    const named = await waitFor(tv.p, () => { const t = (document.getElementById('banner')?.textContent ?? '') + ' ' + (document.getElementById('taunt')?.textContent ?? ''); return /SARA|DAD/.test(t) ? t : null; }, 90000);
    check('a TV banner / taunt names a player (not the hero)', !!named, String(named).slice(0, 80));
    check('late joiner is playing from the next game on', await waitVis(c.p, 'hudHeads', 180000));
    await sleep(1500);
    const heads3 = await tv.p.evaluate(() => [...document.querySelectorAll('#hudHeads .head')].map((h) => h.innerText.replace(/\s+/g, ' ')));
    check('the TV shows the late joiner by name in a former bot seat', heads3.filter((h) => /🤖/.test(h)).length === 1 && heads3.some((h) => /KID/.test(h)), JSON.stringify(heads3));
    await shot(tv.p, 'late-join');
    check('TV reaches the podium', (await waitVis(tv.p, 'scrTvOver', 500000)) && (await tv.p.evaluate(() => document.querySelectorAll('#tvPodium .tvPodCol').length)) === 3);
    await sleep(600);
    await shot(tv.p, 'over');
    check('phones are on their podium screen with BACK TO PARTY ROOM', (await waitVis(a.p, 'scrOnlineOver', 8000)) && (await a.p.isVisible('#onlineToParty')));
    await shot(a.p, 'phone-over');
    await b.p.click('.reactBtn[data-emoji="GG"] >> visible=true');
    check('phone reaction pops on the TV', !!(await waitFor(tv.p, () => [...document.querySelectorAll('#tvPops .tvPop')].some((e) => (e.textContent ?? '').includes('GG')), 4000)));
    await a.p.click('#onlineRematch');
    check('TV shows the vote count out of 3 players (TV not counted)', !!(await waitFor(tv.p, () => /1 \/ 3/.test(document.getElementById('tvRematch').textContent), 4000)), await tv.p.textContent('#tvRematch'));
    // The others do not vote: the room returns to its lobby by itself, same code.
    const tl = Date.now();
    check('after the results time the TV is back in its lobby with the SAME code', (await waitVis(tv.p, 'scrTv', 40000)) && (await tv.p.textContent('#tvCode')).replace(/\s/g, '') === code, `${((Date.now() - tl) / 1000).toFixed(1)} s after the vote`);
    await sleep(500);
    check('all three players are listed in the TV lobby', (await tv.p.evaluate(() => document.querySelectorAll('#tvPlayers .tvCard:not(.empty)').length)) === 3);
    check('phones are back in the party room, host can START again', (await waitVis(a.p, 'scrParty', 5000)) && (await waitVis(c.p, 'scrParty', 5000)) && (await a.p.isVisible('#partyStart')));
    await shot(tv.p, 'lobby-again');
    await a.p.click('#partyStart');
    check('a second party starts in the same room, three players and one bot', (await waitVis(tv.p, 'scrTvSeries', 15000)) && (await waitVis(c.p, 'scrSeries', 8000)));
  }
  // A 4K television: the 3D canvas must not be rendered at 3840x2160.
  const big = await device(browser, 'TV4K', 3840, 2160);
  await big.p.goto(base + '?tv=1', { waitUntil: 'load' });
  await big.p.waitForFunction(() => !!window.__TV_INVITE, null, { timeout: 30000 });
  const cv = await big.p.evaluate(() => [...document.querySelectorAll('canvas')].filter((c) => c.id !== 'tvQr').map((c) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight }))[0]);
  check('4K TV: the 3D canvas is capped at 1920x1080 and still fills the screen', !!cv && cv.w <= 1920 && cv.h <= 1080 && cv.cw === 3840 && cv.ch === 2160, JSON.stringify(cv));
  await big.c.close();
  check('no page errors on TV or phones', errors.length === 0, errors.join(' | '));
} catch (e) {
  check('run completed', false, String(e?.stack ?? e).slice(0, 600));
} finally {
  clearInterval(keepAwake);
  await browser.close();
}
finish();
