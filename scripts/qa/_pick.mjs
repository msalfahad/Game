// TEMP probe: the DANCE button + picker on hero select, sizes x languages.
import path from 'node:path';
import { launch, newPage, gotoTitle, OUT } from './lib.mjs';
const sizes = (process.argv[2] ?? '320x568,390x780,844x390,568x320,820x1180').split(',').map((s) => s.split('x').map(Number));
const langs = (process.argv[3] ?? 'en,ar').split(',');
const browser = await launch();
for (const [w, h] of sizes) for (const lang of langs) {
  const { page, log } = await newPage(browser, { w, h, turbo: false, prefs: { lang } });
  await gotoTitle(page, '?debug=1');
  await page.click('#scrTitle button[data-go="scrChar"]');
  await page.waitForTimeout(1500);
  const info = async () => page.evaluate(() => {
    const out = [];
    const vw = innerWidth, vh = innerHeight;
    for (const el of document.querySelectorAll('#scrChar button, #scrChar .cc, #danceSheet h3, .dsStage')) {
      const r = el.getBoundingClientRect();
      if (!r.width || getComputedStyle(el).visibility === 'hidden') continue;
      const sheet = !document.getElementById('danceSheet').classList.contains('hidden');
      if (sheet && !el.closest('#danceSheet')) continue;
      const off = r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5;
      const small = el.tagName === 'BUTTON' && (r.width < 43.5 || r.height < 43.5);
      const clip = el.scrollWidth > el.clientWidth + 1;
      if (off || small || clip) out.push(`${el.id || el.className} ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}${off ? ' OFF' : ''}${small ? ' SMALL' : ''}${clip ? ' CLIP' : ''}`);
    }
    const s = document.getElementById('scrChar');
    const b = document.getElementById('danceBtn').getBoundingClientRect();
    return { bad: out, scroll: s.scrollHeight - s.clientHeight, fit: s.style.getPropertyValue('--fit'), btn: `${Math.round(b.width)}x${Math.round(b.height)}`, btnText: document.getElementById('danceBtn').innerText };
  });
  const a = await info();
  await page.screenshot({ path: path.join(OUT, `pick-${w}x${h}-${lang}-0.png`) });
  await page.click('#danceBtn');
  await page.waitForTimeout(900);
  const b = await info();
  const rows = await page.evaluate(() => [...document.querySelectorAll('.dsRow')].map((r) => r.innerText.replace(/\n/g, ' | ')));
  await page.screenshot({ path: path.join(OUT, `pick-${w}x${h}-${lang}-1.png`) });
  // a locked row only previews; DONE closes
  await page.click('.dsRow:nth-child(3)');
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, `pick-${w}x${h}-${lang}-2.png`) });
  const worn = await page.evaluate(() => document.querySelector('.dsRow.on b').textContent);
  await page.click('#dsDone');
  const closed = await page.evaluate(() => document.getElementById('danceSheet').classList.contains('hidden'));
  console.log(`${w}x${h} ${lang}: select`, JSON.stringify(a), '\n   sheet', JSON.stringify(b.bad), 'rows', rows.length, rows.slice(0, 3).join(' / '), '| worn after tapping a locked row:', worn, '| closed', closed, '| errors', log.pageerrors.length + log.console.length, log.pageerrors[0] ?? log.console[0] ?? '');
  await page.context().close();
}
await browser.close();
