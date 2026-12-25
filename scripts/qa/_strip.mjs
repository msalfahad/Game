// Dance frame strips: node scripts/qa/_strip.mjs <dance,dance|all> <hero,hero> [frames] [turn]
import path from 'node:path';
import { launch, newPage, BASE, OUT } from './lib.mjs';
const dances = process.argv[2] ?? 'all';
const heroes = (process.argv[3] ?? 'zip,brutus,luna').split(',');
const n = Number(process.argv[4] ?? 12);
const browser = await launch();
const turn = Number(process.argv[5] ?? 0);
const BW = 110, GAP = 100, BH = 230, UPM = 100, PER = n / 2;
const W = 20 + PER * (BW + GAP), H = 2 * (BH + UPM + 16) + 10;
const { page, log } = await newPage(browser, { turbo: false, w: W, h: H, touch: false });
await page.goto(BASE + '?debug=1', { waitUntil: 'load' });
await page.waitForTimeout(600);
const ids = await page.evaluate(() => Object.keys(window.__dances));
const list = dances === 'all' ? ids : dances.split(',');
for (const id of list) {
  for (const hero of heroes) {
    await page.evaluate(([id, hero, n, BW, GAP, BH, UPM, PER, turn]) => {
      document.getElementById('lab')?.remove();
      const lab = document.createElement('div');
      lab.id = 'lab';
      lab.style.cssText = 'position:fixed;inset:0;z-index:20;background:#39405a;';
      const d = window.__dances[id];
      const loop = d.beats * 60 / d.bpm;
      const views = [];
      for (let i = 0; i < n; i++) {
        const row = Math.floor(i / PER), col = i % PER;
        const b = document.createElement('div');
        const top = UPM + row * (BH + UPM + 16);
        b.style.cssText = `position:absolute;left:${10 + GAP / 2 + col * (BW + GAP)}px;top:${top}px;width:${BW}px;height:${BH}px;border-bottom:2px solid #9fe;box-sizing:border-box;color:#fff;font:10px sans-serif;`;
        b.textContent = (i * d.beats / n).toFixed(2);
        lab.appendChild(b);
        views.push({ key: hero, el: b, pose: 'idle', pad: 1.0, dance: id, at: i * loop / n, turn });
      }
      document.body.appendChild(lab);
      window.__podium3d(views);
    }, [id, hero, n, BW, GAP, BH, UPM, PER, turn]);
    await page.waitForTimeout(hero === heroes[0] && id === list[0] ? 2500 : 1200);
    const f = path.join(OUT, `strip-${id}-${hero}${turn ? '-side' : ''}.png`);
    await page.screenshot({ path: f });
    console.log(f);
  }
}
if (log.pageerrors.length || log.console.length) console.log('ERRORS', log.pageerrors, log.console);
await browser.close();
