// JOIN PARTY with a typed code: a friend who takes a while to type the four
// letters must still get in. (The code was asked with the browser's own text
// box, which froze the page; the server dropped the silent phone after 15 s
// and the friend was told "Room not found".)
//   QA_BASE=http://localhost:3001/ node scripts/qa/flow-joincode.mjs
import { BASE, launch, newPage, checker } from './lib.mjs';

const c = checker('flow-joincode');
const browser = await launch();
const waitScr = (P, id, ms = 15000) => P.page.waitForFunction((i) => document.getElementById(i)?.classList.contains('hidden') === false, id, { timeout: ms }).then(() => true, () => false);
async function mk(name) {
  const P = await newPage(browser, { turbo: false });
  P.dialogs = [];
  P.page.on('dialog', async (d) => { P.dialogs.push(d.message().slice(0, 60)); await d.accept(/name/i.test(d.message()) ? name : ''); });
  await P.page.goto(BASE, { waitUntil: 'load' }); await P.page.waitForTimeout(800);
  await P.page.click('#onlineBtn'); await waitScr(P, 'scrOnlineHome');
  return P;
}
try {
  const A = await mk('Host');
  await A.page.click('#btnCreateParty');
  c.ok(await waitScr(A, 'scrParty', 5000), 'the host opens a party room');
  const code = (await A.page.textContent('#partyCode')).trim();

  // 1. A slow typist: the box is open for 25 s before the code goes in.
  const B = await mk('Slow');
  await B.page.click('#btnJoinParty');
  c.ok(await B.page.waitForSelector('#codeAskIn', { timeout: 3000 }).then(() => true, () => false), 'JOIN PARTY opens a code box in the page');
  c.ok(!B.dialogs.some((d) => /code/i.test(d)), 'not the browser\'s own text box', B.dialogs);
  c.ok(await B.page.evaluate(() => document.activeElement?.id === 'codeAskIn'), 'the code field has the cursor');
  await B.page.waitForTimeout(25000);
  await B.page.type('#codeAskIn', code.toLowerCase() + 'x1');
  c.ok((await B.page.inputValue('#codeAskIn')) === code, 'typing is upper-cased and cut to four letters', await B.page.inputValue('#codeAskIn'));
  await B.page.click('#codeAskOk');
  c.ok(await waitScr(B, 'scrParty', 8000), 'a friend who took 25 s to type the code joins the room', await B.page.evaluate(() => document.getElementById('onlineErr')?.textContent));
  c.ok(await A.page.waitForFunction(() => /Slow/i.test(document.getElementById('scrParty')?.innerText ?? ''), null, { timeout: 5000 }).then(() => true, () => false), 'the host sees the friend arrive');

  // 2. Too short: JOIN stays off. CANCEL closes the box and asks nothing.
  const C = await mk('Shy');
  await C.page.click('#btnJoinParty');
  await C.page.type('#codeAskIn', 'AB');
  c.ok(await C.page.evaluate(() => document.getElementById('codeAskOk').disabled), 'JOIN is off until four letters are in');
  await C.page.click('#codeAskNo');
  c.ok(!(await C.page.$('#codeAsk')) && await waitScr(C, 'scrOnlineHome', 2000), 'CANCEL closes the box and stays on the friends screen');

  // 3. A wrong code still says so.
  await C.page.click('#btnJoinParty');
  await C.page.type('#codeAskIn', code === 'QQQQ' ? 'ZZZZ' : 'QQQQ');
  await C.page.keyboard.press('Enter');
  c.ok(await C.page.waitForFunction(() => /not found/i.test(document.getElementById('onlineErr')?.textContent ?? ''), null, { timeout: 8000 }).then(() => true, () => false), 'a wrong code: "Room not found", sent with the Enter key');
} catch (e) {
  c.ok(false, 'run completed', String(e?.stack ?? e).slice(0, 500));
} finally {
  await browser.close();
}
c.done();
