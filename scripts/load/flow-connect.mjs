// Browser test of the "PLAY ONLINE" connection path against a server that is
// asleep, wakes up late, never answers, or refuses the site. Proves the player
// always sees what is happening and is never left on a silent hang.
//
//   npm run build && (cd server && npm run build)
//   node scripts/load/flow-connect.mjs
//
// It serves dist/ itself (so the page exists while the game server is down)
// and starts / stops its own game servers. Needs playwright-core + Chromium,
// found the same way as the QA harness (scripts/qa/README.md).
// Screenshots go to $QA_OUT (default <tmp>/bash-arena-qa).

import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { launch, newPage, checker, OUT } from '../qa/lib.mjs';
import { ROOT, freePort, sleep, startServer } from './lib.mjs';

const c = checker('flow-connect');
const DIST = join(ROOT, 'dist');
if (!existsSync(join(DIST, 'index.html'))) { console.error('Build the client first: npm run build'); process.exit(2); }

// --- a plain static host for the client, like GitHub Pages ---------------------------
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg' };
const pagesPort = await freePort();
const pages = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = normalize(join(DIST, p));
  if (!file.startsWith(DIST) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
  createReadStream(file).pipe(res);
}).listen(pagesPort);
const PAGE = `http://localhost:${pagesPort}/`;

const browser = await launch();
const gamePort = await freePort();
const GAME = `http://localhost:${gamePort}`;

async function open(name, server = GAME, base = PAGE) {
  // Virtual clock: the 90 s deadline is reached in a few real seconds.
  const P = await newPage(browser, { turbo: true });
  P.page.on('dialog', (d) => d.accept(/name/i.test(d.message()) ? name : ''));
  await P.page.goto(`${base}?server=${encodeURIComponent(server)}`, { waitUntil: 'load' });
  await P.page.clock.runFor(1000);
  return P;
}
const ui = (P) => P.page.evaluate(() => {
  const t = (id) => document.getElementById(id)?.textContent ?? null;
  const bar = document.querySelector('#connBar > div');
  const fail = document.getElementById('connFail');
  const vis = (el) => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
  return {
    overlay: vis(document.getElementById('connMsg')),
    msg: t('connMsg'), sub: t('connSub'), bar: bar ? parseFloat(bar.style.width) : null,
    cancel: vis(document.getElementById('connCancel')),
    fail: fail ? fail.innerText.replace(/\s+/g, ' ') : null, retry: vis(document.getElementById('connRetry')),
    home: document.getElementById('scrOnlineHome')?.classList.contains('hidden') === false,
    title: document.getElementById('scrTitle')?.classList.contains('hidden') === false,
    // the friendly "online play is not switched on" screen (nothing answered at all)
    off: document.getElementById('scrNoServer')?.classList.contains('hidden') === false,
    offWhy: t('noSrvWhy'), offRetry: vis(document.getElementById('noSrvRetry')),
  };
});
/** Advance the page's clock by `sec`, one second at a time, letting real network I/O land in between. */
async function run(P, sec, until) {
  for (let i = 0; i < sec; i++) {
    await P.page.clock.runFor(1000);
    await sleep(60);
    if (until && (await until())) return true;
  }
  return false;
}

// ===== 1. the server is asleep, then wakes up after ~20 s =============================
{
  const P = await open('Waker');
  await P.page.click('#onlineBtn');
  await run(P, 1);
  let s = await ui(P);
  c.ok(s.overlay && /CONNECTING/.test(s.msg ?? '') && s.cancel, 'tap PLAY ONLINE: "CONNECTING…" with a CANCEL button at once', `${s.msg} / ${s.sub}`);
  await run(P, 9);
  s = await ui(P);
  c.ok(/WAKING THE SERVER/.test(s.msg ?? '') && /\b\d+ s so far/.test(s.sub ?? ''), 'after a few seconds: "WAKING THE SERVER…" with the seconds so far', `${s.msg} / ${s.sub}`);
  c.ok(s.bar !== null && s.bar > 5 && s.bar < 50, 'a progress bar is moving', `${s.bar}%`);
  await P.page.screenshot({ path: `${OUT}/connect-waking.png` });
  const bar10 = s.bar;
  await run(P, 10);
  s = await ui(P);
  c.ok(s.bar > bar10 && s.overlay && !s.fail, 'still waking at 20 s: bar further along, no error yet', `${bar10}% -> ${s.bar}% / ${s.sub}`);
  // The server "wakes up" now.
  const srv = await startServer({ port: gamePort });
  const t0 = Date.now();
  const joined = await run(P, 12, async () => (await ui(P)).home);
  s = await ui(P);
  c.ok(joined && s.home && !s.overlay, 'once the server is up the player lands on the online screen by itself', `${Date.now() - t0} ms after the server started`);
  c.ok(P.log.pageerrors.length === 0, 'no uncaught error in the page', P.log.pageerrors.join(' | '));
  await P.page.screenshot({ path: `${OUT}/connect-joined.png` });

  // ===== 2. the server restarts under a signed-in player ================================
  srv.child.kill('SIGTERM');
  await srv.exited;
  await run(P, 3);
  s = await ui(P);
  const banner = await P.page.evaluate(() => document.getElementById('titleBanner')?.textContent ?? null);
  // The player is not in a match, so nothing is interrupted and no banner is needed —
  // but the next PLAY ONLINE must work without a reload.
  c.note('after a server restart in the lobby:', JSON.stringify({ title: s.title, home: s.home, banner }));
  const srv2 = await startServer({ port: gamePort });
  if (!s.title) { await P.page.evaluate(() => document.querySelector('#scrOnlineHome [data-go="scrTitle"], #scrOnlineHome .back')?.click()); await run(P, 1); }
  await P.page.click('#onlineBtn').catch(() => {});
  const back = await run(P, 15, async () => (await ui(P)).home);
  c.ok(back, 'after the server restarted, PLAY ONLINE signs in again without reloading the page');
  srv2.child.kill('SIGTERM');
  await srv2.exited;
  await P.ctx.close();
}

// ===== 3. the server never answers ======================================================
{
  const P = await open('Nobody');
  await P.page.click('#onlineBtn');
  await run(P, 62);
  let s = await ui(P);
  c.ok(s.overlay && /Still starting/.test(s.sub ?? '') && s.bar <= 95, 'past one minute: still says it is trying, bar never claims 100%', `${s.sub} / ${s.bar}%`);
  const failed = await run(P, 35, async () => (await ui(P)).off);
  s = await ui(P);
  c.ok(failed && /did not answer/.test(s.offWhy ?? '') && s.offRetry && !s.overlay && !s.fail, 'at the 90 s deadline: the friendly "not switched on" screen says the server did not answer, with TRY AGAIN', s.offWhy);
  await P.page.screenshot({ path: `${OUT}/connect-failed.png` });
  await P.page.click('#noSrvRetry');
  await run(P, 2);
  s = await ui(P);
  c.ok(s.overlay && /CONNECTING|WAKING/.test(s.msg ?? ''), 'TRY AGAIN starts a new attempt (same server, no address prompt)', s.msg);
  await P.page.click('#connCancel');
  await run(P, 1);
  s = await ui(P);
  c.ok(!s.overlay && s.title && !s.fail && !s.off, 'CANCEL returns to the title at once, without an error');
  // The screen must never trap the player.
  await P.page.click('#onlineBtn');
  await run(P, 95, async () => (await ui(P)).off);
  await P.page.click('#noSrvBack');
  await run(P, 1);
  s = await ui(P);
  c.ok(s.title && !s.off, 'BACK on that screen returns to the title');
  c.ok(P.log.pageerrors.length === 0, 'no uncaught error in the page', P.log.pageerrors.join(' | '));
  await P.ctx.close();
}

// ===== 4. the server refuses this web site ================================================
{
  // The same page under a host name the server does not know. Browsers send
  // every *.localhost name to this machine, so no DNS set-up is needed.
  const srv = await startServer({ port: gamePort });
  const P = await open('Stranger', GAME, `http://game.localhost:${pagesPort}/`);
  await P.page.click('#onlineBtn');
  const refused = await run(P, 10, async () => !!(await ui(P)).fail);
  const s = await ui(P);
  c.ok(refused && /not allowed to use that game server/.test(s.fail ?? '') && s.retry, 'a site that is not on the server\'s list is told so within seconds (not after 90 s)', s.fail);
  c.ok(srv.lines.some((l) => l.includes('conn.refused') && l.includes('origin_not_allowed') && l.includes('game.localhost')), 'the server log names the refused site and the setting to change', srv.lines.find((l) => l.includes('conn.refused')));
  await P.page.screenshot({ path: `${OUT}/connect-refused.png` });
  srv.child.kill('SIGTERM');
  await srv.exited;
  await P.ctx.close();
}

// ===== 5. while signed in, the phone keeps a sleeping-prone host awake ====================
{
  const srv = await startServer({ port: gamePort });
  // Real clock, but long timers run 100x faster: the 4-minute interval becomes 2.4 s.
  const P = await newPage(browser, { turbo: false, init: () => { const si = window.setInterval; window.setInterval = (fn, ms, ...a) => si(fn, ms >= 60000 ? ms / 100 : ms, ...a); } });
  P.page.on('dialog', (d) => d.accept(/name/i.test(d.message()) ? 'Awake' : ''));
  let pings = 0;
  P.page.on('request', (r) => { if (r.url() === `${GAME}/healthz`) pings++; });
  await P.page.goto(`${PAGE}?server=${encodeURIComponent(GAME)}`, { waitUntil: 'load' });
  await P.page.waitForTimeout(800);
  await P.page.click('#onlineBtn');
  await P.page.waitForFunction(() => document.getElementById('scrOnlineHome')?.classList.contains('hidden') === false, null, { timeout: 15000 }).catch(() => {});
  const atSignIn = pings;
  await P.page.waitForTimeout(6000);
  c.ok(pings - atSignIn >= 2, 'signed in: a /healthz request every 4 minutes keeps a free host from sleeping mid-party', `${pings - atSignIn} requests in what the page saw as ~10 minutes`);
  // Back on the title after a lost connection, the pings stop.
  srv.child.kill('SIGTERM');
  await srv.exited;
  await P.page.waitForTimeout(1500);
  const afterDrop = pings;
  await P.page.waitForTimeout(5500);
  c.ok(pings === afterDrop, 'after the connection is gone the pings stop', `${pings - afterDrop} more`);
  await P.ctx.close();
}

await browser.close();
pages.close();
c.done();
