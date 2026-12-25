// Goal: ONE button — PLAY — always gives a party of 5 games for 4 players.
//   * no game server (not set up, not answering, or hanging): the same party
//     starts against 3 bots within a few seconds, with NO error message;
//   * a full offline party: card "GAME n OF 5" + standings → game → result with
//     +10 / +6 / +3 / +1 → … → podium (top 3 on the steps, 4th below) → PLAY AGAIN / HOME;
//   * the idle rule offline ("are you still there?" → "you were away");
//   * with a server: finding players → the server's party, the AFK prompt and
//     removal, a friends room (party or one picked game) and its podium;
//   * no server: PLAY WITH FRIENDS, LEADERBOARD and the TV say so in a friendly
//     way, in English and Arabic — never a blank QR, an empty code or a dead button.
//
//   npm run build && (cd server && npm run build)
//   node scripts/qa/flow-party.mjs            # everything (about 9 minutes)
//   node scripts/qa/flow-party.mjs offline    # only the parts without a game server (about 5 minutes)
//   node scripts/qa/flow-party.mjs online     # only the parts with a game server (about 4 minutes)
//
// It serves dist/ itself (a plain file server = "no game server") and spawns its
// own game servers on free ports; QA_BASE is not used. Screenshots: $QA_OUT/party-*.png
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launch, newPage, turbo, shot, screens, checker, OUT } from './lib.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = path.join(ROOT, 'dist');
const ONLY = process.argv[2] ?? 'all';
const c = checker('flow-party');
if (!fs.existsSync(path.join(DIST, 'index.html'))) { console.error('Build the client first: npm run build'); process.exit(2); }

// ---------------------------------------------------------------- helpers ----------
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function distFile(urlPath) {
  let p = decodeURIComponent(urlPath);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(DIST, p);
  return f.startsWith(DIST) && fs.existsSync(f) && fs.statSync(f).isFile() ? f : null;
}
/** dist/ on a plain file server: the page loads, but there is no game server behind it. */
async function serveStatic() {
  const srv = http.createServer((req, res) => {
    // Also answers as a plain HTTP proxy ("GET http://host/path"): the path is all that matters.
    const f = req.method === 'GET' ? distFile(new URL(req.url, 'http://x').pathname) : null;
    if (!f) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  srv.on('connect', (req, sock) => sock.end('HTTP/1.1 403 Forbidden\r\n\r\n')); // no tunnels: nothing may go out through this "proxy"
  await new Promise((r) => srv.listen(0, r));
  return { base: `http://localhost:${srv.address().port}/`, close: () => srv.close() };
}
/** A "server" that accepts connections and never says a word (a sleeping / hanging host). */
async function serveSilence() {
  const socks = new Set();
  const srv = net.createServer((s) => { socks.add(s); s.on('close', () => socks.delete(s)); s.on('error', () => {}); });
  await new Promise((r) => srv.listen(0, r));
  return { url: `http://localhost:${srv.address().port}`, close: () => { for (const s of socks) s.destroy(); srv.close(); } };
}
const children = [];
async function spawnGame(env) {
  const entry = path.join(ROOT, 'server', 'dist', 'index.js');
  if (!fs.existsSync(entry)) throw new Error('Build the server first: (cd server && npm run build)');
  const port = await new Promise((res) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
  const ch = spawn(process.execPath, [entry], { cwd: ROOT, env: { ...process.env, PORT: String(port), DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'partyqa-')), ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(ch);
  await new Promise((res, rej) => {
    ch.stdout.on('data', (d) => { if (String(d).includes('bash-arena server')) res(); });
    ch.on('exit', (code) => rej(new Error('server exited ' + code)));
    setTimeout(() => rej(new Error('server did not start')), 15000);
  });
  return `http://localhost:${port}/`;
}
// "No server set up": the build decides that from its own address (a github.io host). The test opens the
// build under such a name through a per-page proxy that IS the local file server above, so every request of
// those pages — the browser's own favicon / manifest fetches too — is answered here and nothing leaves this machine.
const PAGES_HOST = 'http://bash-arena-qa.github.io/';
const vis = (page, id) => page.evaluate((i) => { const e = document.getElementById(i); return !!e && !e.classList.contains('hidden') && e.getClientRects().length > 0; }, id);
const waitScr = (page, id, ms = 15000) => page.waitForFunction((i) => document.getElementById(i)?.classList.contains('hidden') === false, id, { timeout: ms }).then(() => true, () => false);
const txt = (page, sel) => page.evaluate((s) => (document.querySelector(s)?.textContent ?? '').replace(/\s+/g, ' ').trim(), sel);
const party = (page) => page.evaluate(() => window.__ba.party.debugState());
const key = (page, k = 'ArrowLeft') => page.evaluate((kk) => {
  // What a player at the controls does: a key goes down and up again.
  window.dispatchEvent(new KeyboardEvent('keydown', { key: kk, code: kk, bubbles: true }));
  window.dispatchEvent(new KeyboardEvent('keyup', { key: kk, code: kk, bubbles: true }));
}, k);
/** Let the CSS entrance animations finish (they run on the real clock), then take an honest screenshot. */
async function settleShot(page, file) {
  await page.evaluate(() => { window.__naturalDraw = true; });
  await page.waitForTimeout(1300);
  await page.evaluate(() => { window.__naturalDraw = false; });
  await shot(page, file);
}
const worldOf = (id) => id.slice(0, id.lastIndexOf('-'));
/** Words left in English on a translated screen (hero names, XP and the logo are meant to stay). */
const KEEP = /^(zap|rax|luna|ollie|brutus|rolo|pix|slam|vex|zip|tusk|bolt|nova|xp|bash|arena|tv|qr|wasd|ok|basher\d*)$/i;
const latinWords = (page, sel) => page.evaluate(([s, keep]) => {
  const re = new RegExp(keep.source, keep.flags);
  const out = [];
  document.querySelectorAll(s).forEach((root) => {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const el = n.parentElement;
      if (!el || el.closest('[data-noi18n], .hidden, script, style') || !el.getClientRects().length) continue;
      for (const word of n.nodeValue.match(/[A-Za-z]{2,}/g) ?? []) if (!re.test(word)) out.push(word);
    }
  });
  return out;
}, [sel, { source: KEEP.source, flags: KEEP.flags }]);

/** Drive the running offline party forward by `sec` virtual seconds, "playing" (one key press a second) unless idle. */
async function playFor(page, sec, { idle = false, until } = {}) {
  for (let i = 0; i < sec; i++) {
    await turbo(page, 1000);
    if (!idle) await key(page, i % 2 ? 'ArrowLeft' : 'ArrowRight');
    if (until && await until()) return true;
  }
  return false;
}

const browser = await launch();
const stat = await serveStatic();
const silent = await serveSilence();
const proxy = { server: stat.base.replace(/\/$/, '') };

try {
  // =================================================================================
  // 1. NO SERVER, real clock: how long until the party starts, and is anything said?
  // =================================================================================
  if (ONLY !== 'online') {
    // --- 1a. a server address that accepts the connection and never answers ---------
    {
      const { ctx, page, log } = await newPage(browser, { turbo: false });
      let dialogs = 0;
      page.on('dialog', (d) => { dialogs++; d.dismiss(); });
      await page.goto(`${stat.base}?debug=1&server=${encodeURIComponent(silent.url)}`, { waitUntil: 'load' });
      await page.waitForTimeout(800);
      const title = await page.evaluate(() => [...document.querySelectorAll('#scrTitle > button, #scrTitle #titleChips button')].filter((b) => b.getClientRects().length && b.id !== 'serverWarn').map((b) => b.id || b.dataset.go)); // (this page was opened with ?server=, so the "another game server" warning is up)
      c.ok(title.join() === 'playBtn,scrChar,onlineBtn,dailyBtn,boardBtn,tvBtn,tuneBtn,settingsBtn,langBtn', 'title: PLAY, PICK A GAME, PLAY WITH FRIENDS, daily, leaderboard, CONNECT TO TV, (debug: tuning,) settings, language — in that order', title.join());
      c.ok(await page.evaluate(() => !document.getElementById('quickBtn') && !document.getElementById('btnQuickPlay') && /CONNECT TO TV/.test(document.querySelector('#scrTitle #tvBtn')?.textContent ?? '')), 'the separate QUICK PLAY / PLAY ONLINE buttons are gone from the title; the one TV entry says CONNECT TO TV');
      c.ok(/PLAY$/.test(await txt(page, '#playBtn')) && /PLAY WITH FRIENDS/.test(await txt(page, '#onlineBtn')), 'the two play buttons say PLAY and PLAY WITH FRIENDS', `${await txt(page, '#playBtn')} | ${await txt(page, '#onlineBtn')}`);
      const t0 = Date.now();
      await page.click('#playBtn');
      await page.waitForTimeout(250);
      c.ok((await screens(page)).join() === 'scrQueue' && /FINDING PLAYERS/.test(await txt(page, '#scrQueue h2')), 'PLAY: one tap opens "finding players"', (await screens(page)).join());
      const seats0 = await page.evaluate(() => ({ all: document.querySelectorAll('#findSeats .findSeat').length, empty: document.querySelectorAll('#findSeats .findSeat.empty').length, you: document.querySelectorAll('#findSeats .findSeat.you').length }));
      c.ok(seats0.all === 4 && seats0.you === 1 && seats0.empty === 3, 'four seats: you + three still searching', JSON.stringify(seats0));
      c.ok(await vis(page, 'findHero') && await vis(page, 'queueCancel'), 'the screen offers CHANGE HERO and CANCEL');
      await page.screenshot({ path: `${OUT}/party-en-1-finding.png` });
      const filled = await page.waitForFunction(() => document.querySelectorAll('#findSeats .findSeat:not(.empty)').length === 4, null, { timeout: 8000 }).then(() => Date.now() - t0, () => -1);
      const got = await waitScr(page, 'scrSeries', 8000);
      const ms = Date.now() - t0;
      c.ok(got && ms < 4200, `a silent server: the offline party starts by itself after about 3 s`, `seats full after ${filled} ms, first card after ${ms} ms`);
      c.ok(dialogs === 0 && !(await page.$('#titleBanner')) && !(await vis(page, 'scrNoServer')), 'no error message, no question, no dialog on the way', `${dialogs} dialogs`);
      c.ok(/GAME 1 OF 5/.test(await txt(page, '#serTitle')), 'the first card says GAME 1 OF 5', await txt(page, '#serTitle'));
      c.ok(await vis(page, 'serSkip') && await vis(page, 'serLeave'), 'offline card: START NOW and LEAVE PARTY');
      await page.click('#serLeave'); await page.waitForTimeout(300);
      c.ok((await screens(page)).join() === 'scrTitle' && !(await party(page)).running, 'LEAVE PARTY on the card returns to the title and stops the party');
      // The next PLAY does not wait again (the server was just found silent).
      const t1 = Date.now();
      await page.click('#playBtn');
      const again = await waitScr(page, 'scrSeries', 6000);
      c.ok(again && Date.now() - t1 < 2600, 'PLAY again within a minute skips the wait', `${Date.now() - t1} ms`);
      await page.click('#serLeave'); await page.waitForTimeout(200);

      // --- PLAY WITH FRIENDS / LEADERBOARD against the silent server ------------------
      const t2 = Date.now();
      await page.click('#onlineBtn');
      await page.waitForTimeout(600);
      c.ok(await page.evaluate(() => getComputedStyle(document.getElementById('loading')).display !== 'none' && !!document.getElementById('connCancel')), 'PLAY WITH FRIENDS: "connecting" with a CANCEL button while it tries');
      // (a sleeping free server gets a minute and a half to wake before the game says so)
      const off = await waitScr(page, 'scrNoServer', 100000);
      c.ok(off && (await screens(page)).join() === 'scrNoServer', 'a silent server: the friendly "not switched on yet" screen instead of an endless spinner', `${Date.now() - t2} ms`);
      c.ok(/ONLINE PLAY IS NOT SWITCHED ON YET/.test(await txt(page, '#scrNoServer h2')) && /still play/.test(await txt(page, '#scrNoServer')), 'it says so and points to PLAY against bots', await txt(page, '#scrNoServer h2'));
      c.ok(await vis(page, 'noSrvBack') && await vis(page, 'noSrvPlay') && await vis(page, 'noSrvRetry'), 'with BACK, PLAY and TRY AGAIN');
      c.ok(await page.evaluate(() => getComputedStyle(document.getElementById('loading')).display === 'none'), 'the connecting overlay is gone');
      await page.click('#noSrvBack'); await page.waitForTimeout(200);
      c.ok((await screens(page)).join() === 'scrTitle', 'BACK returns to the title');
      await page.click('#boardBtn');
      const boardOff = await page.waitForFunction(() => /not answering|not switched on/i.test(document.getElementById('boardList')?.textContent ?? ''), null, { timeout: 9000 }).then(() => true, () => false);
      c.ok(boardOff && await vis(page, 'boardBack') && await vis(page, 'boardPlay'), 'LEADERBOARD with a silent server: a friendly line, BACK and PLAY (no endless "Loading…")', await txt(page, '#boardList'));
      await page.click('#boardBack'); await page.waitForTimeout(200);
      c.ok((await screens(page)).join() === 'scrTitle', 'leaderboard BACK returns to the title');
      c.ok(log.pageerrors.length === 0, 'no page errors without a server', log.pageerrors.join(' | '));
      await ctx.close();
    }

    // --- 1b. no server set up at all (a github.io address), English and Arabic --------
    for (const lang of ['en', 'ar']) {
      const { ctx, page, log } = await newPage(browser, { turbo: false, proxy, prefs: lang === 'ar' ? { lang: 'ar' } : null });
      let dialogs = 0;
      page.on('dialog', (d) => { dialogs++; d.dismiss(); });
      await page.goto(PAGES_HOST + '?debug=1', { waitUntil: 'load' });
      await page.waitForTimeout(800);
      const rtl = await page.evaluate(() => document.documentElement.dir === 'rtl');
      c.ok(rtl === (lang === 'ar'), `[${lang}] page direction is ${lang === 'ar' ? 'right-to-left' : 'left-to-right'}`);
      await page.click('#onlineBtn'); await page.waitForTimeout(400);
      c.ok((await screens(page)).join() === 'scrNoServer' && dialogs === 0, `[${lang}] PLAY WITH FRIENDS without a server: the friendly screen at once, no name prompt`, (await screens(page)).join());
      c.ok(!(await vis(page, 'noSrvRetry')) && await vis(page, 'noSrvBack') && await vis(page, 'noSrvPlay'), `[${lang}] BACK and PLAY (no TRY AGAIN: there is nothing to retry)`);
      if (lang === 'ar') {
        const left = await latinWords(page, '#scrNoServer');
        c.ok(left.length === 0 && /[\u0600-\u06FF]/.test(await txt(page, '#scrNoServer h2')), '[ar] the no-server screen is fully in Arabic', left.join(' '));
      } else c.ok(/ONLINE PLAY IS NOT SWITCHED ON YET/.test(await txt(page, '#scrNoServer h2')), '[en] "ONLINE PLAY IS NOT SWITCHED ON YET"');
      const fits = await page.evaluate(() => { const s = document.getElementById('scrNoServer'); return s.scrollHeight <= s.clientHeight + 1 && s.scrollWidth <= s.clientWidth + 1; });
      c.ok(fits, `[${lang}] the screen fits a 390x780 phone without scrolling`);
      await page.screenshot({ path: `${OUT}/party-${lang}-6-noserver.png` });
      await page.click('#noSrvBack'); await page.waitForTimeout(200);
      c.ok((await screens(page)).join() === 'scrTitle', `[${lang}] BACK returns to the title`);
      await page.click('#boardBtn'); await page.waitForTimeout(400);
      const board = await txt(page, '#boardList');
      c.ok((lang === 'ar' ? /[\u0600-\u06FF]/ : /not switched on yet/i).test(board) && await vis(page, 'boardBack'), `[${lang}] LEADERBOARD without a server: a clear line and BACK`, board.slice(0, 90));
      if (lang === 'ar') { const left = await latinWords(page, '#scrBoard'); c.ok(left.length === 0, '[ar] the leaderboard message is fully in Arabic', left.join(' ')); }
      await page.click('#boardBack'); await page.waitForTimeout(200);
      // PLAY from the no-server screen starts the party; no socket is even tried.
      await page.click('#onlineBtn'); await page.waitForTimeout(300);
      const t0 = Date.now();
      await page.click('#noSrvPlay');
      const got = await waitScr(page, 'scrSeries', 6000);
      c.ok(got && Date.now() - t0 < 2500, `[${lang}] PLAY on that screen starts the party against bots`, `${Date.now() - t0} ms`);
      c.ok(log.pageerrors.length === 0 && log.console.length === 0 && log.failed.length === 0, `[${lang}] not one error, warning or failed request without a server`, JSON.stringify(log).slice(0, 300));
      await ctx.close();

      // --- the TV screen without a server ---------------------------------------------
      const tv = await newPage(browser, { turbo: false, proxy, w: 1280, h: 720, touch: false, prefs: lang === 'ar' ? { lang: 'ar' } : null });
      await tv.page.goto(PAGES_HOST + '?tv=1', { waitUntil: 'load' });
      await tv.page.waitForTimeout(900);
      const t = await tv.page.evaluate(() => {
        const shown = (sel) => { const e = document.querySelector(sel); return !!e && e.getClientRects().length > 0; };
        return { off: shown('#tvOff'), qr: shown('.tvQrBox'), code: shown('#tvCode'), seats: shown('#tvPlayers'), back: shown('#tvOffBack'), title: document.getElementById('tvOffTitle')?.textContent ?? '' };
      });
      c.ok(t.off && t.back && !t.qr && !t.code && !t.seats, `[${lang}] TV without a server: a message and BACK — no blank QR square, no empty code, no empty seats`, JSON.stringify(t));
      c.ok((lang === 'ar' ? /[\u0600-\u06FF]/ : /ONLINE PLAY IS NOT SWITCHED ON YET/).test(t.title), `[${lang}] it says online play is not switched on yet`, t.title);
      if (lang === 'ar') { const left = await latinWords(tv.page, '#tvOff'); c.ok(left.length === 0, '[ar] the TV message is fully in Arabic', left.join(' ')); }
      await tv.page.screenshot({ path: `${OUT}/party-${lang}-tv-noserver.png` });
      await tv.page.click('#tvOffBack');
      const home = await tv.page.waitForFunction(() => !new URLSearchParams(location.search).has('tv') && document.getElementById('scrTitle')?.classList.contains('hidden') === false, null, { timeout: 8000 }).then(() => true, () => false);
      c.ok(home, `[${lang}] BACK on the TV leaves TV mode: the normal title`);
      await tv.ctx.close();
    }
    // The TV against a silent server: the message comes up while it keeps trying.
    {
      const tv = await newPage(browser, { turbo: false, w: 1280, h: 720, touch: false });
      await tv.page.goto(`${stat.base}?tv=1&server=${encodeURIComponent(silent.url)}`, { waitUntil: 'load' });
      await tv.page.waitForTimeout(700);
      const early = await tv.page.evaluate(() => ({ qr: !!document.querySelector('.tvQrBox')?.getClientRects().length, status: document.getElementById('tvStatus')?.textContent ?? '' }));
      c.ok(!early.qr && /CONNECTING/.test(early.status), 'TV, silent server: "connecting" without a blank QR square', JSON.stringify(early));
      const off = await tv.page.waitForFunction(() => document.querySelector('#tvOff')?.getClientRects().length > 0, null, { timeout: 12000 }).then(() => true, () => false);
      c.ok(off && /NOT ANSWERING/.test(await txt(tv.page, '#tvOffTitle')) && await vis(tv.page, 'tvOffBack'), 'TV, silent server: after a few seconds a clear message with BACK (it keeps trying behind it)', await txt(tv.page, '#tvOffTitle'));
      await tv.ctx.close();
    }
  }

  // =================================================================================
  // 2. A FULL OFFLINE PARTY (virtual clock), English; a short one in Arabic.
  // =================================================================================
  if (ONLY !== 'online') {
    for (const lang of ['en', 'ar']) {
      const { ctx, page, log } = await newPage(browser, { clock: 'fast', proxy, prefs: lang === 'ar' ? { lang: 'ar' } : null });
      await page.goto(PAGES_HOST + '?debug=1', { waitUntil: 'load' });
      await page.waitForTimeout(800);
      const T = (s) => `[${lang}] ${s}`;
      // Change hero on the finding screen: the party is played with that hero, and it is remembered.
      await page.click('#playBtn'); await page.waitForTimeout(150);
      await page.click('#findHero'); await page.waitForTimeout(150);
      c.ok(await vis(page, 'findHeroGrid') && (await screens(page)).join() === 'scrQueue', T('CHANGE HERO opens the hero strip on the finding screen'));
      await turbo(page, 3000);
      c.ok((await screens(page)).join() === 'scrQueue' && !(await party(page)).running, T('the search waits while a hero is being chosen'));
      if (lang === 'ar') await page.screenshot({ path: `${OUT}/party-ar-changehero.png` });
      await page.click('#findHeroGrid .cc[data-hero="luna"]'); await page.waitForTimeout(200);
      if (lang === 'ar') { await page.evaluate(() => { window.__skipDraw = false; }); await page.screenshot({ path: `${OUT}/party-ar-1-finding.png` }); }
      await turbo(page, 2500);
      c.ok((await screens(page)).join() === 'scrSeries', T('picking a hero starts the search again and the party begins'), (await screens(page)).join());
      c.ok(await page.evaluate(() => localStorage.getItem('ba-hero') === 'luna' && !!document.querySelector('#serScore .pSeat.you [data-face="luna"]')), T('the party is played with the chosen hero, and it is remembered'));
      const st0 = await party(page);
      const worlds = {};
      for (const g of st0.games) worlds[worldOf(g)] = (worlds[worldOf(g)] ?? 0) + 1;
      c.ok(st0.games.length === 5 && new Set(st0.games).size === 5 && Math.max(...Object.values(worlds)) <= 2, T('5 different games, at most 2 from one world'), st0.games.join(' '));
      if (lang === 'en') c.ok(['classic-2', 'classic-3', 'classic-5', 'frost-1', 'classic-1', 'pirate-3'].includes(st0.games[0]), T('a first-time player opens with an easy game'), st0.games[0]);

      const total = [0, 0, 0, 0];
      const nGames = lang === 'en' ? 5 : 2;
      let ok = true;
      for (let g = 0; g < 5 && ok; g++) {
        // --- the card ---
        const card = await page.evaluate(() => ({
          title: document.getElementById('serTitle').textContent, seats: [...document.querySelectorAll('#serScore .pSeat')].map((e) => ({ pts: Number(e.querySelector('em').textContent), you: e.classList.contains('you'), bot: /🤖/.test(e.textContent) })),
          how: !!document.querySelector('#serGame .htCard .htGoal') && !!document.querySelector('#serGame .htCard .htWin') && !!document.querySelector('#serGame .htCard .htTip'),
          count: document.getElementById('serCount').textContent,
          // (the how-to card itself is 6 px wider than a 390 px phone since before this round: only the new strip is judged here)
          fits: [...document.querySelectorAll('#serTitle, #serScore, #serScore .pSeat, #serSkip, #serLeave')].every((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }),
        }));
        const want = lang === 'ar' ? new RegExp(`${g + 1}.*5`) : new RegExp(`^GAME ${g + 1} OF 5$`);
        c.ok(want.test(card.title) && card.how && /^\d+$/.test(card.count), T(`card ${g + 1}: "GAME ${g + 1} OF 5", the how-to-play card (goal, win, tip) and a countdown`), `${card.title} | count ${card.count}`);
        const pts = card.seats.map((s) => s.pts);
        c.ok(card.seats.length === 4 && card.seats.filter((s) => s.you).length === 1 && card.seats.filter((s) => s.bot).length === 3 && pts.reduce((a, b) => a + b, 0) === 20 * g && pts.every((p, i) => i === 0 || p <= pts[i - 1]),
          T(`card ${g + 1}: standings of the 4 seats (you + 3 bots marked 🤖), best first, ${20 * g} points given so far`), pts.join(' '));
        if (g === 1) {
          await shot(page, `${OUT}/party-${lang}-2-card.png`);
          if (lang === 'ar') { const left = await latinWords(page, '#scrSeries'); c.ok(left.length === 0, '[ar] the card is fully in Arabic', left.join(' ')); }
          c.ok(card.fits, T('card 2: the title, the standings strip and the buttons fit a 390 px phone'));
        }
        if (lang === 'ar' && g === 1) await page.evaluate(() => { window.__ba.party.idx = 4; }); // the Arabic run is a short one: this game is its last
        // --- the game: the countdown of the card starts it (cards / countdowns are never "idle") ---
        if (g === 0) await playFor(page, 12, { idle: true, until: async () => (await party(page)).inGame });
        else { await page.click('#serSkip'); await turbo(page, 300); }
        c.ok((await party(page)).inGame && (await screens(page)).length === 0, T(`game ${g + 1} starts ${g === 0 ? 'by itself when the countdown ends' : 'at once with START NOW'}`));
        // --- play until the result is up ---
        const done = await playFor(page, 240, { until: async () => (await screens(page)).join() === 'scrResult' });
        if (!done) { ok = false; c.ok(false, T(`game ${g + 1} reaches its result`), JSON.stringify(await party(page))); break; }
        const res = await page.evaluate(() => ({
          num: document.getElementById('resGameNum').textContent, rows: [...document.querySelectorAll('#resRows .resRow')].map((r) => ({ pts: r.querySelector('.rs').textContent, rk: r.querySelector('.rk').textContent, you: r.classList.contains('you'), face: r.querySelector('[data-face]')?.dataset.face })),
        }));
        const st = await party(page);
        res.rows.forEach((r, place) => { total[st.lastOrder[place]] += Number(r.pts); });
        c.ok(res.rows.map((r) => r.pts).join() === '+10,+6,+3,+1' && res.rows.map((r) => r.rk).join() === '1,2,3,4' && res.rows.filter((r) => r.you).length === 1, T(`result ${g + 1}: four rows in finishing order paying +10 / +6 / +3 / +1`), res.rows.map((r) => `${r.face}${r.pts}`).join(' '));
        c.ok(st.points.join() === total.join(), T(`result ${g + 1}: the party's totals add up`), `${st.points.join()} vs ${total.join()}`);
        if (g === 1 || (g === 0 && lang === 'ar')) {
          await settleShot(page, `${OUT}/party-${lang}-3-result${g === 1 ? '' : '-g1'}.png`);
          if (lang === 'ar') { const left = await latinWords(page, '#scrResult .pResTop, #resNextLine, #resNext'); c.ok(left.length === 0, '[ar] the result screen is in Arabic', left.join(' ')); }
        }
        if (g + 1 >= nGames) break;
        // --- on to the next card: by itself after the parade (game 1), with NEXT otherwise ---
        if (g === 0) await playFor(page, 9, { until: async () => (await screens(page)).join() === 'scrSeries' });
        else { await page.click('#resNext'); await turbo(page, 200); }
        c.ok((await screens(page)).join() === 'scrSeries', T(`after result ${g + 1} the next card comes ${g === 0 ? 'by itself' : 'with NEXT'}`), (await screens(page)).join());
      }
      if (ok) {
        // --- the podium ---
        await playFor(page, 9, { until: async () => (await screens(page)).join() === 'scrOnlineOver' });
        const st = await party(page);
        const pod = await page.evaluate(() => ({
          scr: [...document.querySelectorAll('#screens .screen')].filter((s) => !s.classList.contains('hidden')).map((s) => s.id).join(),
          cols: ['pod1', 'pod2', 'pod3'].map((k) => { const e = document.querySelector('#partyPodium .' + k); return e ? { name: e.querySelector('.podStep span').textContent, pts: e.querySelector('.podPts').textContent, you: e.classList.contains('you') } : null; }),
          below: [...document.querySelectorAll('#onlineResList .resRow')].map((r) => ({ rk: r.querySelector('.rk').textContent, face: r.querySelector('[data-face]').dataset.face, pts: r.querySelector('.rs').textContent, you: r.classList.contains('you') })),
          title: document.getElementById('onlineOverTitle').textContent, again: !document.getElementById('onlineRematch').classList.contains('hidden'), home: document.getElementById('onlineFindNew').textContent,
          fits: document.getElementById('scrOnlineOver').scrollHeight <= innerHeight + 1 && ['hidden', 'clip'].includes(getComputedStyle(document.getElementById('scrOnlineOver')).overflowX),
        }));
        c.ok(pod.scr === 'scrOnlineOver' && !st.running, T(`the podium comes after game ${nGames}`), pod.scr);
        // The order the rules give: points, then 1st places, then the last game.
        const order = [0, 1, 2, 3].sort((a, b) => st.points[b] - st.points[a] || st.firsts[b] - st.firsts[a] || st.lastOrder.indexOf(a) - st.lastOrder.indexOf(b));
        const sorted = pod.cols.every((col, i) => col && parseInt(col.pts, 10) === st.points[order[i]]) && parseInt(pod.below[0]?.pts, 10) === st.points[order[3]];
        c.ok(pod.cols.every(Boolean) && pod.below.length === 1 && pod.below[0].rk === '4' && sorted, T('top 3 on the steps (gold in the middle), 4th shown below, in the order of the rules'), `${pod.cols.map((x) => x && `${x.name} ${x.pts}`).join(' | ')} | 4th: ${pod.below[0]?.face} ${pod.below[0]?.pts}`);
        if (lang === 'en') c.ok(st.points.reduce((a, b) => a + b, 0) === 100 && st.idx === 4, T('all 5 games were played: 100 points given in all'), st.points.join(' '));
        c.ok(pod.cols.filter((x) => x?.you).length + pod.below.filter((x) => x.you).length === 1, T('your own place is marked'));
        c.ok(pod.again && pod.fits, T('PLAY AGAIN and HOME are there and the podium fits the phone without scrolling'), pod.home);
        await settleShot(page, `${OUT}/party-${lang}-4-podium.png`);
        if (lang === 'ar') { const left = await latinWords(page, '#scrOnlineOver'); c.ok(left.length === 0, '[ar] the podium screen is in Arabic', left.join(' ')); }
        if (lang === 'en') {
          await page.click('#onlineRematch'); await page.waitForTimeout(150);
          c.ok((await screens(page)).join() === 'scrQueue', T('PLAY AGAIN goes looking for players again'));
          await turbo(page, 2500);
          const st2 = await party(page);
          c.ok((await screens(page)).join() === 'scrSeries' && st2.running && st2.idx === 0 && st2.points.join() === '0,0,0,0' && st2.games.join() !== st.games.join(), T('a NEW party: game 1, 0 points, a new draw of games'), st2.games.join(' '));
          await page.evaluate(() => history.back()); await page.waitForTimeout(300);
          c.ok((await screens(page)).join() === 'scrTitle' && !(await party(page)).running, T('the phone BACK button on a card leaves the party for the title'));
        } else {
          await page.click('#onlineFindNew'); await page.waitForTimeout(200);
          c.ok((await screens(page)).join() === 'scrTitle', T('HOME returns to the title'));
        }
      }
      c.ok(log.pageerrors.length === 0 && log.console.length === 0, T('no errors or warnings during the party'), JSON.stringify(log).slice(0, 400));

      // --- the idle rule, offline ----------------------------------------------------
      // Gem Grab: nobody is ever knocked out, so only the idle clock decides.
      await page.click('#playBtn'); await turbo(page, 2500);
      await page.evaluate(() => { const p = window.__ba.party; p.games[0] = 'classic-2'; p.card(); });
      await playFor(page, 8, { idle: true });
      c.ok((await party(page)).inGame, T('sitting through a card and its countdown is never "idle": the game starts'));
      // Active play: no prompt, however long.
      const early = await playFor(page, 26, { until: async () => !!(await page.$('#afkAsk')) });
      c.ok(!early && (await party(page)).inGame, T('26 s of play with input: no prompt'));
      // Hands off: the prompt comes 8 s before the 20 s limit.
      let sec = 0;
      const asked = await playFor(page, 20, { idle: true, until: async () => { sec++; return !!(await page.$('#afkAsk')); } });
      c.ok(asked && sec >= 11 && sec <= 14, T('no input for 12 s in a live game: "ARE YOU STILL THERE?"'), `${sec} s`);
      await settleShot(page, `${OUT}/party-${lang}-5-afk.png`);
      if (lang === 'ar') { const left = await latinWords(page, '#afkAsk'); c.ok(left.length === 0, '[ar] the prompt is in Arabic', left.join(' ')); }
      await page.click('#afkStay', { force: true }); await turbo(page, 600);
      c.ok(!(await page.$('#afkAsk')) && (await party(page)).inGame, T('one tap answers it and the game goes on'));
      sec = 0;
      const again = await playFor(page, 20, { idle: true, until: async () => { sec++; return !!(await page.$('#afkAsk')); } });
      c.ok(again && sec >= 11, T('the idle clock started again from zero after the tap'), `${sec} s`);
      sec = 0;
      const away = await playFor(page, 14, { idle: true, until: async () => { sec++; return (await screens(page)).join() === 'scrAway'; } });
      const stA = await party(page);
      c.ok(away && sec >= 7 && sec <= 10 && !stA.running && !stA.inGame, T('no answer for 8 s more (20 s idle): the party ends with "YOU WERE AWAY"'), `${sec} s after the prompt`);
      c.ok(!(await page.$('#afkAsk')) && await vis(page, 'awayPlay') && await vis(page, 'awayHome') && (lang === 'ar' ? /[\u0600-\u06FF]/ : /YOU WERE AWAY/).test(await txt(page, '#scrAway h2')), T('a clear, friendly screen with PLAY and HOME'), await txt(page, '#scrAway h2'));
      if (lang === 'ar') { const left = await latinWords(page, '#scrAway'); c.ok(left.length === 0, '[ar] the away screen is in Arabic', left.join(' ')); }
      await page.screenshot({ path: `${OUT}/party-${lang}-away.png` });
      c.ok(await page.evaluate(() => window.__ba.match.running === false && !document.getElementById('quit')?.getClientRects().length), T('the game behind it is stopped and its HUD is gone'));
      await page.click('#awayPlay'); await turbo(page, 2500);
      c.ok((await screens(page)).join() === 'scrSeries' && (await party(page)).running, T('PLAY on that screen starts a new party'));

      if (lang === 'en') {
        // A whole game without a single input → the question on the next card (flag set by hand: see party.md).
        await page.evaluate(() => { const p = window.__ba.party; p.askStay = true; p.card(); });
        await page.waitForTimeout(100);
        c.ok(!!(await page.$('#afkAsk')) && (await screens(page)).join() === 'scrSeries', T('after a fully idle game the next card asks "are you still there?"'));
        c.ok(await page.evaluate(() => { const b = document.getElementById('serLeave').getBoundingClientRect(); return !!document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest('#afkAsk'); }), T('the question covers the card: no button under it can be hit by mistake'));
        // A tap right where LEAVE PARTY is: it answers the question and does NOT leave the party.
        { const b = await page.locator('#serLeave').boundingBox(); await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); }
        await page.waitForTimeout(100); await turbo(page, 600);
        c.ok(!(await page.$('#afkAsk')) && (await screens(page)).join() === 'scrSeries' && (await party(page)).running && !(await party(page)).inGame, T('a tap anywhere answers it and does not fall through to the button underneath'), (await screens(page)).join());
        await playFor(page, 9, { idle: true });
        c.ok((await party(page)).inGame, T('answered: the party goes on with the next game'));
        await page.evaluate(() => history.back()); await page.waitForTimeout(300);
        await page.click('#playBtn'); await turbo(page, 2500);
        await page.evaluate(() => { const p = window.__ba.party; p.askStay = true; p.card(); });
        await playFor(page, 9, { idle: true });
        c.ok((await screens(page)).join() === 'scrAway' && !(await party(page)).running, T('not tapped before the countdown ends: "YOU WERE AWAY"'), (await screens(page)).join());
        await page.click('#awayHome'); await page.waitForTimeout(200);
        c.ok((await screens(page)).join() === 'scrTitle', T('HOME returns to the title'));
        // PICK A GAME (practice) is unchanged and has no idle rule.
        await page.click('#scrTitle button[data-go="scrChar"]'); await page.click('#charNext', { force: true });
        await page.evaluate(() => document.querySelectorAll('.famCard')[7].click()); await page.waitForTimeout(100);
        await page.evaluate(() => document.querySelectorAll('#gameRow > *')[1].click()); await page.waitForTimeout(100);
        await page.click('#startBtn', { force: true });
        await playFor(page, 34, { idle: true });
        c.ok(!(await page.$('#afkAsk')) && (await screens(page)).length === 0, T('PICK A GAME: a single practice game never asks and never ends for idling'), (await screens(page)).join());
      }
      c.ok(log.pageerrors.length === 0, T('no page errors in the idle checks'), log.pageerrors.join(' | '));
      await ctx.close();
    }
  }

  // =================================================================================
  // 3. WITH A GAME SERVER (real clock): PLAY, the AFK rule, a friends room, the podium.
  // =================================================================================
  if (ONLY !== 'offline') {
    // Gem Grab (60 s, nobody is knocked out); short cards; idle limit 8 s (warning 4 s before).
    const base = await spawnGame({ FORCE_GAME: 'classic-2', BA_CARD_SEC: '4', BA_GAME_RESULT_SEC: '4', BA_AFK_SEC: '8', BA_RESULTS_SEC: '20' });
    const { ctx, page, log } = await newPage(browser, { turbo: false });
    let dialogs = 0;
    page.on('dialog', (d) => { dialogs++; d.accept(/name/i.test(d.message()) ? 'QA Party' : ''); });
    await page.goto(base + '?debug=1', { waitUntil: 'load' });
    await page.waitForTimeout(800);
    // "Play" in real time: a key press every 400 ms until `until` is true.
    const playUntil = async (until, ms) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        await page.keyboard.press(Math.random() < 0.5 ? 'ArrowLeft' : 'ArrowUp', { delay: 120 });
        if (await until()) return true;
        await page.waitForTimeout(280);
      }
      return false;
    };
    const t0 = Date.now();
    await page.click('#playBtn');
    await page.waitForTimeout(400);
    c.ok((await screens(page)).join() === 'scrQueue' && dialogs === 0, 'online: PLAY opens "finding players" without asking for a name');
    const full = await page.waitForFunction(() => document.querySelectorAll('#findSeats .findSeat:not(.empty)').length === 4, null, { timeout: 12000 }).then(() => true, () => false);
    const seats = await page.evaluate(() => [...document.querySelectorAll('#findSeats .findSeat .n')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
    c.ok(full && seats.filter((s) => /🤖/.test(s)).length === 3, 'online: the server fills the empty seats with bots after its short wait', `${Date.now() - t0} ms: ${seats.join(' | ')}`);
    c.ok(await waitScr(page, 'scrSeries', 4000) && /GAME 1 OF 5/.test(await txt(page, '#serTitle')), 'online: the first card says GAME 1 OF 5', await txt(page, '#serTitle'));
    c.ok(!(await vis(page, 'serSkip')) && await vis(page, 'serReact') && await vis(page, 'serLeave'), 'online card: the server counts down (no START NOW), reactions and LEAVE PARTY are there');
    c.ok(await page.evaluate(() => window.__ba.party.debugState().running === false), 'online: the offline party is not running beside it');
    const started = await page.waitForFunction(() => document.querySelectorAll('#screens .screen:not(.hidden)').length === 0, null, { timeout: 9000 }).then(() => true, () => false);
    c.ok(started, 'online: game 1 starts when the countdown ends');
    const res1 = await playUntil(() => vis(page, 'scrResult'), 95000);
    const rows = await page.evaluate(() => [...document.querySelectorAll('#resRows .resRow')].map((r) => r.querySelector('.rs').textContent));
    c.ok(res1 && rows.join() === '+10,+6,+3,+1' && !(await vis(page, 'resNext')), 'online: the quick result pays +10 / +6 / +3 / +1 (the server moves on, no NEXT button)', rows.join());
    c.ok(!(await page.$('#afkAsk')), 'online: a player who plays is never asked');
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${OUT}/party-en-online-result.png` });
    const card2 = await waitScr(page, 'scrSeries', 9000);
    const pts = await page.evaluate(() => [...document.querySelectorAll('#serScore .pSeat em')].map((e) => Number(e.textContent)));
    c.ok(card2 && /GAME 2 OF 5/.test(await txt(page, '#serTitle')) && pts.reduce((a, b) => a + b, 0) === 20 && pts.join() === '10,6,3,1', 'online: card 2 says GAME 2 OF 5 with the standings 10 / 6 / 3 / 1', pts.join(' '));
    await page.screenshot({ path: `${OUT}/party-en-online-card2.png` });
    // --- AFK online: hands off in game 2 ---
    await page.waitForFunction(() => document.querySelectorAll('#screens .screen:not(.hidden)').length === 0, null, { timeout: 9000 }).catch(() => {});
    const tA = Date.now();
    const asked = await page.waitForSelector('#afkAsk', { timeout: 15000 }).then(() => true, () => false);
    c.ok(asked, 'online: hands off the controls → "ARE YOU STILL THERE?" (limit 8 s on this test server)', `${Date.now() - tA} ms into the game`);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${OUT}/party-en-online-afk.png` });
    await page.click('#afkStay'); await page.waitForTimeout(600);
    c.ok(!(await page.$('#afkAsk')) && (await screens(page)).length === 0, 'online: a tap answers it — still in the game');
    const tB = Date.now();
    const asked2 = await page.waitForSelector('#afkAsk', { timeout: 15000 }).then(() => true, () => false);
    const gone = await page.waitForFunction(() => document.getElementById('scrTitle')?.classList.contains('hidden') === false, null, { timeout: 12000 }).then(() => true, () => false);
    const banner = await txt(page, '#titleBanner');
    c.ok(asked2 && gone && /bot took your seat/.test(banner), 'online: asked again, no answer → back on the title with a clear message that stays', `${Date.now() - tB} ms: ${banner}`);
    c.ok(!(await page.$('#afkAsk')) && !(await page.$('#netLost')) && await page.evaluate(() => !document.getElementById('quit')?.getClientRects().length), 'online: nothing of the game is left on screen');
    await page.screenshot({ path: `${OUT}/party-en-online-removed.png` });
    await page.waitForTimeout(6000);
    c.ok(/bot took your seat/.test(await txt(page, '#titleBanner')), 'the message is still there 6 s later (it waits for a tap)');
    await page.click('#titleBanner'); await page.waitForTimeout(200);
    c.ok(!(await page.$('#titleBanner')), 'a tap dismisses it');

    // --- PLAY WITH FRIENDS: a room plays the same party, or one picked game ---
    await page.click('#onlineBtn');
    c.ok(await waitScr(page, 'scrOnlineHome', 12000) && dialogs === 1, 'PLAY WITH FRIENDS asks for a name once (PLAY had signed in without one)', `${dialogs} dialogs`);
    c.ok(/QA Party/.test(await txt(page, '#onlineWho')), 'and signs in under it', await txt(page, '#onlineWho'));
    c.ok(await vis(page, 'btnCreateParty') && await vis(page, 'btnJoinParty') && await vis(page, 'btnTv') && !(await page.$('#btnQuickPlay')), 'friends screen: CREATE PARTY, JOIN PARTY, WATCH ON TV');
    await page.click('#btnCreateParty');
    c.ok(await waitScr(page, 'scrParty', 6000), 'CREATE PARTY opens the room');
    const room = await page.evaluate(() => ({ sel: document.getElementById('partyGameSel').value, opt: document.getElementById('partyGameSel').selectedOptions[0]?.textContent, start: document.getElementById('partyStart').textContent }));
    c.ok(room.sel === 'random' && /PARTY · 5 GAMES/.test(room.opt) && /START PARTY/.test(room.start), 'a room plays the PARTY of 5 games unless the host picks one game', JSON.stringify(room));
    await page.click('#partyStart');
    c.ok(await waitScr(page, 'scrSeries', 6000) && /GAME 1 OF 5/.test(await txt(page, '#serTitle')), 'START PARTY: the same card, GAME 1 OF 5');
    await page.click('#serLeave'); await page.waitForTimeout(500);
    c.ok((await screens(page)).join() === 'scrOnlineHome', 'LEAVE PARTY from a friends room returns to PLAY WITH FRIENDS', (await screens(page)).join());
    // One picked game → a 1-game party with the podium.
    await page.click('#btnCreateParty'); await waitScr(page, 'scrParty', 6000);
    await page.selectOption('#partyGameSel', 'classic-2'); await page.waitForTimeout(400);
    c.ok(/START GAME/.test(await txt(page, '#partyStart')), 'the host picked one game: the button says START GAME');
    await page.click('#partyStart');
    await waitScr(page, 'scrSeries', 6000);
    c.ok(!(await vis(page, 'serTitle')), 'a single picked game has no "GAME n OF 5" line');
    await page.waitForFunction(() => document.querySelectorAll('#screens .screen:not(.hidden)').length === 0, null, { timeout: 9000 }).catch(() => {});
    const over = await playUntil(() => vis(page, 'scrOnlineOver'), 110000);
    await page.waitForTimeout(1500);
    const pod = await page.evaluate(() => ({
      cols: document.querySelectorAll('#partyPodium .podCol').length, below: document.querySelectorAll('#onlineResList .resRow').length,
      pts: ['pod1', 'pod2', 'pod3'].map((k) => parseInt(document.querySelector(`#partyPodium .${k} .podPts`)?.textContent ?? '', 10)).concat(parseInt(document.querySelector('#onlineResList .rs')?.textContent ?? '', 10)),
      sub: document.getElementById('onlineOverSub').textContent, again: document.getElementById('onlineRematch').textContent, room: !document.getElementById('onlineToParty').classList.contains('hidden'),
      // (the winner's turning rays are decoration wider than the phone: the screen must simply not scroll sideways)
      fits: ['hidden', 'clip'].includes(getComputedStyle(document.getElementById('scrOnlineOver')).overflowX) && document.getElementById('scrOnlineOver').scrollHeight <= innerHeight + 1,
      wide: [...document.querySelectorAll('#scrOnlineOver *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && !e.closest('.confetti, .podRays') && (r.right > innerWidth + 0.5 || r.left < -0.5); }).map((e) => `${e.tagName}#${e.id}.${String(e.className).slice(0, 16)} ${Math.round(e.getBoundingClientRect().left)}..${Math.round(e.getBoundingClientRect().right)}`).slice(0, 6),
    }));
    c.ok(over && pod.cols === 3 && pod.below === 1 && pod.pts.join() === '10,6,3,1', 'online podium: top 3 on the steps, 4th below, with their points', JSON.stringify(pod));
    c.ok(/XP/.test(pod.sub) && /PLAY AGAIN/.test(pod.again) && pod.room && pod.fits && pod.wide.length === 0, 'online podium: XP earned, PLAY AGAIN, BACK TO PARTY ROOM', `${pod.sub} | ${pod.again} | room ${pod.room} fits ${pod.fits} ${pod.wide.join(' ; ')}`);
    await page.screenshot({ path: `${OUT}/party-en-online-podium.png` });
    await page.click('#onlineRematch');
    c.ok(await waitScr(page, 'scrSeries', 8000), 'PLAY AGAIN (everyone tapped): a new party starts');
    await page.evaluate(() => history.back()); await page.waitForTimeout(500);
    c.ok((await screens(page)).join() === 'scrTitle', 'the phone BACK button leaves it for the title');
    c.ok(log.pageerrors.length === 0, 'online: no page errors', log.pageerrors.join(' | '));
    await ctx.close();
  }
} catch (e) {
  c.ok(false, 'the test itself threw', String(e?.stack ?? e).slice(0, 600));
} finally {
  await browser.close();
  stat.close();
  silent.close();
  for (const ch of children) ch.kill();
}
process.exit(c.done());
