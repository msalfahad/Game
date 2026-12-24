// Goal: online edge cases — a lost connection stops the match and returns to
// the title with a clear message, the queue works again afterwards, invite
// links keep ?server=, the "link copied" notice is visible on the party
// screen, non-Latin names are accepted, the series countdown has an exit.
// Real time (no virtual clock): needs the game server at QA_BASE.
//   node scripts/qa/flow-online.mjs
import { launch, newPage, screens, topScreen, checker, BASE, OUT } from './lib.mjs';
const c = checker('flow-online');
const browser = await launch();
const origin = new URL(BASE).origin;
// The same server under a second name, so "server differs from the page origin" can be tested locally.
// (Against a remote QA_BASE there is no second name: the ?server= checks then use the page origin itself.)
const ALT = origin.includes('localhost') ? origin.replace('localhost', '127.0.0.1') : origin.replace('127.0.0.1', 'localhost');
const hasAlt = ALT !== origin;

async function mk(name, query = '') {
  const P = await newPage(browser, { turbo: false });
  P.name = name; P.dialogs = [];
  P.page.on('dialog', async (d) => { P.dialogs.push(d.message().slice(0, 60)); await d.accept(/name/i.test(d.message()) ? name : /code/i.test(d.message()) ? (P.code ?? 'ZZZZ') : ''); });
  // Network switch: when `down`, live sockets are cut and every new socket / poll is refused.
  P.net = { down: false, socks: [] };
  await P.page.routeWebSocket(/socket\.io/, (ws) => { if (P.net.down) { ws.close(); return; } const srv = ws.connectToServer(); P.net.socks.push(ws); ws.onMessage((m) => { if (!P.net.down) srv.send(m); }); srv.onMessage((m) => { if (!P.net.down) ws.send(m); }); });
  await P.page.route(/socket\.io/, (r) => (P.net.down ? r.abort() : r.continue()));
  P.drop = async () => { P.net.down = true; for (const s of P.net.socks) { try { await s.close(); } catch { /* gone */ } } P.net.socks = []; };
  P.restore = () => { P.net.down = false; };
  await P.page.goto(BASE + query, { waitUntil: 'load' }); await P.page.waitForTimeout(800);
  return P;
}
const waitScr = (P, id, ms = 15000) => P.page.waitForFunction((i) => document.getElementById(i)?.classList.contains('hidden') === false, id, { timeout: ms }).then(() => true, () => false);
const waitHud = (P, ms = 20000) => P.page.waitForFunction(() => !document.getElementById('clock').classList.contains('hidden'), null, { timeout: ms }).then(() => true, () => false);
const hudOn = (P) => P.page.evaluate(() => !document.getElementById('clock').classList.contains('hidden'));
const txt = (P, sel) => P.page.evaluate((s) => document.querySelector(s)?.innerText.replace(/\s+/g, ' ').slice(0, 200) ?? null, sel);
const noticeState = (P) => P.page.evaluate(() => { const b = document.getElementById('titleBanner'); if (!b) return null; const r = b.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { text: b.textContent, onTop: top === b, inView: r.width > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth }; });
const goOnline = async (P) => { await P.page.click('#onlineBtn'); return waitScr(P, 'scrOnlineHome'); };

// ---- 1. non-Latin names
{
  const P = await mk('محمد');
  c.ok(await goOnline(P), 'Arabic-named player signs in');
  const who = await txt(P, '#onlineWho');
  c.ok(/Signed in as محمد /.test(who ?? ''), 'the server keeps the Arabic name', who);
  await P.ctx.close();
  const Q = await mk('<b>x</b>&"quote');
  await goOnline(Q);
  const who2 = await txt(Q, '#onlineWho');
  c.ok(/Signed in as bxbquote /.test(who2 ?? ''), 'markup characters are still stripped from names', who2);
  await Q.ctx.close();
}

// ---- 2. party: invite notice + invite link keeps ?server=
const A = await mk('QA_Alpha', `?debug=1&server=${encodeURIComponent(ALT)}`);
c.ok(await goOnline(A), 'A reaches the online home through ?server=');
await A.page.click('#btnCreateParty'); c.ok(await waitScr(A, 'scrParty', 5000), 'A creates a party');
const code = (await A.page.textContent('#partyCode')).trim();
await A.ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
await A.page.evaluate(() => { try { Object.defineProperty(navigator, 'share', { configurable: true, value: undefined }); } catch { /* no share sheet here anyway */ } });
await A.page.click('#partyInvite'); await A.page.waitForTimeout(400);
const nt = await noticeState(A);
c.ok(!!nt && /copied/i.test(nt.text) && nt.onTop && nt.inView && (await screens(A.page)).join() === 'scrParty', '"Invite link copied" notice is visible on the party screen', nt);
await A.page.screenshot({ path: `${OUT}/online-invite-notice.png` });
const clip = await A.page.evaluate(() => navigator.clipboard.readText().catch((e) => 'ERR ' + e));
const link = (clip.match(/https?:\/\/\S+/) ?? [''])[0];
const lu = link ? new URL(link) : null;
c.ok(lu?.searchParams.get('room') === code && (lu?.searchParams.get('server') === ALT || !hasAlt), 'the invite link carries the room and the server', link);

const B = await mk('QA_Beta', `?room=${code}&server=${encodeURIComponent(ALT)}`);
const saved = await B.page.evaluate(() => localStorage.getItem('ba-server'));
c.ok(saved === ALT, 'opening an invite link remembers its ?server=', `ba-server=${saved}`);
c.ok(!B.page.url().includes('room='), 'the invite query is removed from the address bar', B.page.url());
await B.page.click('#inviteJoin', { force: true }); // (the button pulses, so skip the "stable" wait)
c.ok(await waitScr(B, 'scrParty'), 'the invited friend lands in the party room');
c.ok(!B.dialogs.some((d) => /server url/i.test(d)), 'the friend is not asked to type a server URL', B.dialogs);
await A.page.waitForTimeout(400);
c.ok(/QA_Alpha/.test(await txt(A, '#partyList') ?? '') && /QA_Beta/.test(await txt(A, '#partyList') ?? ''), 'both players are listed in the room', await txt(A, '#partyList'));

// ---- 3. connection lost in the middle of a match
await A.page.click('#partyStart');
c.ok((await waitHud(A)) && (await waitHud(B)), 'the party match starts for both');
await A.page.waitForTimeout(2500);
await A.drop();
const back = await A.page.waitForFunction(() => document.getElementById('scrTitle')?.classList.contains('hidden') === false, null, { timeout: 60000 }).then(() => true, () => false);
c.ok(back, 'A: a lost connection brings the title screen back');
await A.page.waitForTimeout(300);
c.ok((await screens(A.page)).join() === 'scrTitle' && (await topScreen(A.page)) === 'scrTitle', 'A: the title is the only screen and takes input', await screens(A.page));
c.ok(!(await hudOn(A)), 'A: the match HUD is gone');
c.ok(await A.page.evaluate(() => window.__ba.engine.update === null), 'A: the 3D match loop is stopped (no zombie match)');
const n2 = await noticeState(A);
c.ok(!!n2 && /connection lost/i.test(n2.text) && n2.onTop && n2.inView, 'A: a clear "connection lost" message is shown', n2);
await A.page.screenshot({ path: `${OUT}/online-connection-lost.png` });
c.ok(await hudOn(B), 'B: the other player keeps playing');

// ---- 4. ... and the queue is not dead afterwards
A.restore();
c.ok(await goOnline(A), 'A: PLAY ONLINE reconnects after the network is back');
c.ok(/QA_Alpha/.test(await txt(A, '#onlineWho') ?? ''), 'A: signed in again as the same player', await txt(A, '#onlineWho'));
await A.page.click('#btnQuickPlay');
const q = await A.page.waitForFunction(() => /\d\/\d players in queue/.test(document.getElementById('queueStatus')?.textContent ?? '') || document.getElementById('scrQueue')?.classList.contains('hidden'), null, { timeout: 8000 }).then(() => true, () => false);
c.ok(q, 'A: QUICK PLAY is acknowledged by the server', await txt(A, '#queueStatus'));
c.ok(await waitScr(A, 'scrSeries', 15000), 'A: the queue leads to a new series (bots fill)');

// ---- 5. the series countdown has an exit
await A.page.click('#serLeave'); await A.page.waitForTimeout(400);
c.ok((await screens(A.page)).join() === 'scrOnlineHome', 'LEAVE SERIES during the countdown returns to the online home', await screens(A.page));
await A.page.waitForTimeout(7000);
c.ok((await screens(A.page)).join() === 'scrOnlineHome' && !(await hudOn(A)), '… and no match starts afterwards');

// ---- 6. a drop while waiting in the queue also returns to the title
await A.page.click('#btnQuickPlay'); await A.page.waitForTimeout(600);
await A.drop();
const back2 = await A.page.waitForFunction(() => document.getElementById('scrTitle')?.classList.contains('hidden') === false, null, { timeout: 60000 }).then(() => true, () => false);
c.ok(back2 && (await screens(A.page)).join() === 'scrTitle', 'a drop in the queue returns to the title (no endless "Waiting…")', await screens(A.page));
A.restore();

// ---- 7. a drop while the player is NOT online (playing offline) must not interrupt
c.ok(await goOnline(A), 'A reconnects once more');
await A.page.click('#onlineBack');
await A.page.evaluate(() => document.getElementById('titleBanner')?.remove());
await A.page.click('#scrTitle button[data-go="scrChar"]');
await A.drop(); await A.page.waitForTimeout(4000);
c.ok((await screens(A.page)).join() === 'scrChar' && (await noticeState(A)) === null, 'a drop while in the offline menus changes nothing on screen', await screens(A.page));
A.restore();

c.ok(A.log.pageerrors.length === 0 && B.log.pageerrors.length === 0, 'no page errors', [...A.log.pageerrors, ...B.log.pageerrors]);
await browser.close();
c.done();
