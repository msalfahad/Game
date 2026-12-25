// Reconnect browser test: a phone (390x780) whose connection is cut, stalled
// ("locked") or whose page is reloaded must come back into the SAME seat of
// the SAME party, and PLAY must never hang on "finding players…".
// Every recovery is timed.
//
//   node scripts/reconnect-browser-test.mjs [base] [outDir]
//     base    game URL of a server that also serves the built client,
//             default http://localhost:3001/  (FORCE_GAME=classic-1 keeps one
//             long game on screen, which makes the timings comparable).
//             Start it with BA_AFK_SEC=0: nobody touches the controls in this
//             test, and an idle seat would go to a bot after 20 s (the AFK rule
//             has its own tests: scripts/party-socket-test.mjs, scripts/qa/flow-party.mjs).
//     outDir  screenshots, default <tmp>/bash-arena-reconnect
//
// The phone talks to the server through a small TCP proxy inside this script
// (see proxyTo in online-browser-lib.mjs), so the link can be broken for real:
// the page, socket.io and the server all see what a dead Wi-Fi would do.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { launch, device, vis, waitVis, waitFor, netDebug, proxyTo, check, log, sleep, errors, finish } from './online-browser-lib.mjs';

const [base = 'http://localhost:3001/', outDir = path.join(os.tmpdir(), 'bash-arena-reconnect')] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const shot = (p, name) => p.screenshot({ path: path.join(outDir, name + '.png') });
const port = Number(new URL(base).port || 80);
const browser = await launch();
const proxy = await proxyTo(port);
const timings = [];

const heads = (p) => p.evaluate(() => [...document.querySelectorAll('#hudHeads .head')].map((h) => h.innerText.replace(/\s+/g, ' ')));
const overlay = (p) => p.evaluate(() => !!document.getElementById('netLost'));
/** Wait until fresh snapshots arrive again (the newest tick moves on); resolves the ms it took. */
async function untilLive(p, ms) {
  const t0 = Date.now();
  const ok = await waitFor(p, () => {
    const n = window.__ONLINE_DEBUG?.().net;
    if (!n || document.getElementById('netLost')) return false;
    const w = window;
    if (w.__lastTick !== undefined && n.newestTick > w.__lastTick && n.snaps.length >= 2) { delete w.__lastTick; return true; }
    w.__lastTick = n.newestTick;
    return false;
  }, ms);
  return ok ? Date.now() - t0 : -1;
}
async function goOnline(ph) {
  await ph.p.evaluate(() => document.getElementById('titleBanner')?.remove());
  await ph.p.click('#onlineBtn');
  return waitVis(ph.p, 'scrOnlineHome', 30000);
}

/** The PLAY button of the title: matchmaking for a party (bots fill the seats). */
async function play(ph) {
  if (await vis(ph.p, 'scrOnlineHome')) await ph.p.click('#onlineBack');
  await ph.p.evaluate(() => document.getElementById('titleBanner')?.remove());
  await ph.p.click('#playBtn');
}
/** Is the card on screen an OFFLINE party's (it has START NOW) or the server's? */
const offlineCard = (p) => p.evaluate(() => { const b = document.getElementById('serSkip'); return !!b && !b.classList.contains('hidden'); });

try {
  // === 1. PLAY, alone with bots ==================================================
  const a = await device(browser, 'Ana', 390, 780);
  await a.p.goto(proxy.url + '/', { waitUntil: 'load' });
  await sleep(600);
  await play(a);
  check('PLAY reaches a match', await waitVis(a.p, 'hudHeads', 40000));
  await sleep(2500);
  const seat0 = (await netDebug(a.p))?.youSlot;
  const tick0 = (await netDebug(a.p))?.newestTick ?? 0;
  log('in the match: seat', seat0, 'server tick', tick0);
  check('connection chip shows the ping', /ms|signal/.test((await a.p.textContent('#netChip').catch(() => '')) ?? ''), await a.p.textContent('#netChip').catch(() => 'none'));

  // --- 1a. the link drops for 3 s (tunnel, Wi-Fi hiccup) --------------------------
  proxy.cut();
  const sawOverlay = !!(await waitFor(a.p, () => !!document.getElementById('netLost'), 8000));
  check('drop: a "connection lost — reconnecting" overlay appears, the match stays on screen', sawOverlay && (await vis(a.p, 'hudHeads')), await a.p.textContent('#netLostSub').catch(() => ''));
  await shot(a.p, 'drop-overlay');
  await sleep(3000);
  proxy.open();
  let ms = await untilLive(a.p, 20000);
  timings.push(['3 s drop mid-match: link back -> playing again', ms]);
  let d = await netDebug(a.p);
  check('drop: back in the same seat of the same game, no tap needed', ms >= 0 && d?.youSlot === seat0 && (await vis(a.p, 'hudHeads')) && !(await overlay(a.p)), `${ms} ms after the link came back; seat ${d?.youSlot}`);
  check('drop: it is the same game, further on (server ticks carried on, nothing restarted)', (d?.newestTick ?? 0) > tick0 + 90, `tick ${tick0} before the drop, ${d?.newestTick} after`);
  await sleep(1200);
  d = await netDebug(a.p);
  check('drop: own hero is in step with the server again', !!d && d.unacked < 12, `unconfirmed inputs ${d?.unacked}, last correction ${d?.predError?.toFixed?.(2)}`);

  // --- 1b. the phone is "locked": the link carries nothing for 15 s ----------------
  // (longer than the server's 12 s timeout, so the server gives the seat to a bot)
  proxy.stall();
  await sleep(15000);
  proxy.open();
  await a.p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  ms = await untilLive(a.p, 25000);
  timings.push(['15 s lock (stalled link): unlock -> playing again', ms]);
  d = await netDebug(a.p);
  check('lock: back in the same seat after the server had already given it to a bot', ms >= 0 && d?.youSlot === seat0 && (await vis(a.p, 'hudHeads')), `${ms} ms after the unlock; seat ${d?.youSlot}`);
  await shot(a.p, 'after-lock');

  // --- 1c. the page is refreshed mid-match ----------------------------------------
  let t0 = Date.now();
  await a.p.reload({ waitUntil: 'load' });
  const backIn = await waitVis(a.p, 'hudHeads', 40000);
  ms = backIn ? Date.now() - t0 : -1;
  const live = backIn ? await untilLive(a.p, 15000) : -1;
  timings.push(['refresh mid-match: reload started -> match on screen (page load included)', ms]);
  d = await netDebug(a.p);
  check('refresh: the page comes straight back into the match, same seat, without a tap', backIn && live >= 0 && d?.youSlot === seat0, `${ms} ms from the reload; seat ${d?.youSlot}`);
  check('refresh: the title screen is not left open behind the match', !(await vis(a.p, 'scrTitle')) && !(await vis(a.p, 'scrOnlineHome')));
  await shot(a.p, 'after-refresh');

  // --- 1d. leaving on purpose gives the seat up: a refresh then stays on the title --
  // ✕ asks "LEAVE?" first: the second tap leaves. (Two real taps, not page.click: the armed button pulses,
  // and click() would wait for it to hold still — until the question has gone away again.)
  await a.p.evaluate(() => { for (let i = 0; i < 2; i++) document.getElementById('quit').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
  check('quit: back on the title', await waitVis(a.p, 'scrTitle', 10000));
  await a.p.reload({ waitUntil: 'load' });
  await sleep(2500);
  check('after a deliberate quit a refresh does NOT pull the player back in', (await vis(a.p, 'scrTitle')) && !(await vis(a.p, 'hudHeads')));

  // === 2. PLAY never hangs ========================================================
  await play(a);
  await sleep(300);
  proxy.cut(); // the drop hits while "finding players…" is on screen
  t0 = Date.now();
  const got = await waitVis(a.p, 'scrSeries', 10000);
  timings.push(['drop while finding players: drop -> the party against bots is on screen', got ? Date.now() - t0 : -1]);
  check('finding players: a drop starts the same party against bots at once (no endless waiting, no message)', got && (await offlineCard(a.p)) && !(await overlay(a.p)) && !(await a.p.$('#titleBanner')), `${Date.now() - t0} ms after the drop`);
  proxy.open();
  await a.p.evaluate(() => document.getElementById('serLeave')?.click());
  await sleep(400);

  // --- 2b. a drop during the countdown of an online party ----------------------------
  await play(a);
  const onlineAgain = (await waitVis(a.p, 'scrSeries', 25000)) && !(await offlineCard(a.p));
  check('link back: the next PLAY is an online party again', onlineAgain);
  if (onlineAgain) {
    proxy.cut();
    await sleep(1500);
    proxy.open();
    check('countdown: a drop during the countdown still leads into the game', await waitVis(a.p, 'hudHeads', 40000));
  }
  await sleep(1500);

  // --- 2c. the link stays dead: give up cleanly, and playing online works afterwards ---
  proxy.cut();
  t0 = Date.now();
  const title = await waitVis(a.p, 'scrTitle', 45000);
  timings.push(['link dead for good: drop -> give up, title screen + notice', title ? Date.now() - t0 : -1]);
  check('dead link: gives up after about 25 s with a clear message, match stopped', title && !(await vis(a.p, 'hudHeads')) && !(await overlay(a.p)), `${Date.now() - t0} ms`);
  await shot(a.p, 'gave-up');
  proxy.open();
  check('dead link: PLAY WITH FRIENDS works again afterwards', await goOnline(a));
  await play(a);
  check('dead link: and PLAY starts a new online party', ((await waitVis(a.p, 'scrSeries', 25000)) && !(await offlineCard(a.p))) || (await vis(a.p, 'hudHeads')));
  await a.p.evaluate(() => document.getElementById('serLeave')?.click());
  await a.c.close();

  // === 3. Party room: a friend drops and refreshes, the other plays on ===============
  const h = await device(browser, 'Host', 390, 780), f = await device(browser, 'Friend', 390, 780);
  await h.p.goto(base, { waitUntil: 'load' });
  await sleep(500);
  check('host signs in', await goOnline(h));
  await h.p.click('#btnCreateParty');
  check('host is in a party room', await waitVis(h.p, 'scrParty', 15000));
  const code = (await h.p.textContent('#partyCode')).trim();
  await f.p.goto(proxy.url + '/?room=' + code, { waitUntil: 'load' });
  await f.p.waitForSelector('#inviteJoin', { timeout: 20000 });
  await f.p.click('#inviteJoin', { force: true });
  check('friend joins by the invite link', await waitVis(f.p, 'scrParty', 20000));
  await h.p.click('#partyStart');
  check('party match starts on both phones', (await waitVis(h.p, 'hudHeads', 40000)) && (await waitVis(f.p, 'hudHeads', 20000)));
  await sleep(2000);
  const fSeat = (await netDebug(f.p))?.youSlot;
  proxy.cut();
  await sleep(2500);
  const botNow = (await heads(h.p))[fSeat] ?? '';
  proxy.open();
  ms = await untilLive(f.p, 20000);
  timings.push(['party: 2.5 s drop -> friend playing again', ms]);
  d = await netDebug(f.p);
  check('party: the friend is back in their own seat', ms >= 0 && d?.youSlot === fSeat, `${ms} ms; seat ${d?.youSlot} (was ${fSeat}); host saw "${botNow}" meanwhile`);
  t0 = Date.now();
  await f.p.reload({ waitUntil: 'load' });
  const fBack = await waitVis(f.p, 'hudHeads', 40000);
  timings.push(['party: friend refreshes -> match on screen (page load included)', fBack ? Date.now() - t0 : -1]);
  d = await netDebug(f.p);
  check('party: a refresh puts the friend back in the same seat of the same series', fBack && d?.youSlot === fSeat, `seat ${d?.youSlot}`);
  check('party: the host played on the whole time', (await vis(h.p, 'hudHeads')) && !(await overlay(h.p)));
  check('party: the room code is still known on the friend\'s phone after the refresh', !!(await waitFor(f.p, (c) => document.getElementById('partyCode')?.textContent === c, 5000, code)));

  check('no page errors', errors.length === 0, errors.join(' | '));
  log('--- recovery times ---');
  for (const [name, t] of timings) log(String(t).padStart(6), 'ms ', name);
} catch (e) {
  check('run completed', false, String(e?.stack ?? e).slice(0, 600));
} finally {
  await browser.close();
  proxy.close();
}
finish();
