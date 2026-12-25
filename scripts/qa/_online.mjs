// TEMP probe: a TV and two phones in one party, played to the final podium: the same winner dance everywhere.
//   server: FORCE_GAME=pirate-2 BA_CARD_SEC=3 BA_GAME_RESULT_SEC=9 BA_RESULTS_SEC=40 BA_AFK_SEC=0
import path from 'node:path';
import { launch, device, waitVis, waitFor, check, log, sleep, errors, finish } from '../online-browser-lib.mjs';
const [base = 'http://localhost:3065/', out = '/tmp'] = process.argv.slice(2);
const shot = (d, name) => d.p.screenshot({ path: path.join(out, `online-${name}.png`) });
const browser = await launch();
try {
  const tv = await device(browser, 'TV', 1280, 720);
  await tv.p.goto(base + '?tv=1&debug=1', { waitUntil: 'load' });
  await tv.p.waitForFunction(() => !!window.__TV_INVITE, null, { timeout: 30000 });
  await sleep(400);
  const code = (await tv.p.textContent('#tvCode')).replace(/\s/g, '');
  const a = await device(browser, 'Ann', 390, 780), b = await device(browser, 'Ben', 844, 390);
  const locker = (hero, dance) => `localStorage.setItem('ba-hero', '${hero}'); localStorage.setItem('ba-locker', JSON.stringify({ own: ['star', 'crown'], eq: { ${hero}: '${dance}' }, wins: 0, party: 0 }));`;
  await a.c.addInitScript(locker('zip', 'star'));
  await b.c.addInitScript(locker('luna', 'crown'));
  for (const ph of [a, b]) {
    await ph.p.goto(base + '?debug=1&room=' + code, { waitUntil: 'load' });
    await ph.p.waitForSelector('#inviteJoin', { timeout: 20000 });
    await ph.p.click('#inviteJoin', { force: true });
    check(`${ph.tag} lands in the party room`, await waitVis(ph.p, 'scrParty', 20000));
  }
  await tv.p.mouse.click(640, 30);
  await a.p.click('#partyStart');
  const all = [tv, a, b];
  const walks = [];
  for (let g = 1; g <= 5; g++) {
    const seen = await Promise.all(all.map((d) => waitFor(d.p, () => (window.__walk ? JSON.stringify(window.__walk) : null), 150000)));
    walks.push(seen[1]);
    check(`game ${g}: TV and both phones run the parade with the same dancers and dances`, !!seen[0] && seen[0] === seen[1] && seen[1] === seen[2], seen.join('  |  '));
    if (g === 1 || g === 5) { await sleep(2600); for (const d of all) await shot(d, `walk${g}-${d.tag}`); }
    await Promise.all(all.map((d) => d.p.evaluate(() => { delete window.__walk; })));
  }
  const w = JSON.parse(walks[0]);
  const seatOf = (hero) => w.find((r) => r[1] === hero);
  check('Ann\'s seat carries the dance she wears (star) on every screen', seatOf('zip')?.[2] === 'star', JSON.stringify(w));
  check('Ben\'s seat carries his (crown); bots have their hero\'s own', seatOf('luna')?.[2] === 'crown' && w.filter((r) => r[1] !== 'zip' && r[1] !== 'luna').every((r) => r[2] === r[1]), JSON.stringify(w));
  check('TV reaches the final podium', await waitVis(tv.p, 'scrTvOver', 60000));
  check('phones reach the final podium', (await waitVis(a.p, 'scrOnlineOver', 15000)) && (await waitVis(b.p, 'scrOnlineOver', 15000)));
  await sleep(2500);
  const pod = async (d, sel) => d.p.evaluate((s) => [...document.querySelectorAll(s)].map((e) => e.dataset.dance ?? '').filter(Boolean).join(','), sel);
  const dTv = await pod(tv, '#tvPodium img'), dA = await pod(a, '#partyPodium .podHero img'), dB = await pod(b, '#partyPodium .podHero img');
  check('the final podium shows ONE dancer and the same dance on the TV and on both phones', !!dTv && !dTv.includes(',') && dTv === dA && dA === dB, `TV ${dTv} | Ann ${dA} | Ben ${dB}`);
  const names = await tv.p.evaluate(() => [...document.querySelectorAll('#tvPodium .tvPodCol')].map((c) => c.className.replace('tvPodCol ', '') + ':' + c.innerText.replace(/\s+/g, ' ')));
  log('TV podium:', JSON.stringify(names));
  for (const d of all) await shot(d, `podium-${d.tag}`);
  await sleep(700);
  for (const d of all) await shot(d, `podium2-${d.tag}`);
  check('no page errors', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
}
finish();
