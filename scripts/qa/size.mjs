// Download-size guard: what is in dist/, and how many bytes a phone really
// transfers on a first visit (compressed, measured from Chrome's network events).
//
// Fails when
//   - a published source map, a WAV, or a PNG over 100 kB is in dist/,
//   - dist/ or the main script grows past its budget,
//   - a first-visit stage (title -> hero select -> world select -> first match)
//     transfers more than its budget.
// Budgets are the numbers measured on the round-2 build plus ~20 %; raise them
// in BUDGET below only for an intended change.
//
//   node scripts/qa/size.mjs            (needs dist/ and the running server)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, newPage, gotoTitle, checker, BASE } from './lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dist = path.join(root, 'dist');
const BUDGET = {
  distMB: 19, // 38.3 MB before round 2
  scriptBrKB: 310, // main script, brotli
  titleKB: 740, // before the title screen is usable (was 1,162 kB)
  heroSelectKB: 2050, // eight light hero models (was 3,850 kB of full models)
  worldSelectKB: 620, // eight world cards (was 1,313 kB)
  firstMatchKB: 820, // arena art + voices for a first match (was ~850 kB + up to 1 MB of WAV per bark)
};

const c = checker('size');
const kb = (n) => Math.round(n / 1024);
if (!fs.existsSync(dist)) {
  c.ok(false, 'dist/ exists (run `npm run build`)');
} else {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const files = walk(dist).map((f) => ({ f: path.relative(dist, f), n: fs.statSync(f).size }));
  const total = files.reduce((a, x) => a + x.n, 0);
  const by = {};
  for (const x of files) { const k = x.f.includes('/') ? x.f.split('/').slice(0, x.f.startsWith('chars/') || x.f.startsWith('audio/') ? 2 : 1).join('/') : '(root)'; by[k] = (by[k] ?? 0) + x.n; }
  c.note('dist/ by folder: ' + Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${kb(n)} kB`).join(', '));
  c.ok(total / 1048576 <= BUDGET.distMB, `dist/ is at most ${BUDGET.distMB} MB`, `${(total / 1048576).toFixed(1)} MB in ${files.length} files`);
  const maps = files.filter((x) => x.f.endsWith('.map'));
  c.ok(maps.length === 0, 'no source map is published', maps.map((x) => `${x.f} ${kb(x.n)} kB`).join(', '));
  const wav = files.filter((x) => /\.(wav|aiff?|flac)$/i.test(x.f));
  c.ok(wav.length === 0, 'no uncompressed audio is published', `${wav.length} files, ${kb(wav.reduce((a, x) => a + x.n, 0))} kB`);
  const png = files.filter((x) => /\.(png|jpe?g|bmp)$/i.test(x.f) && x.n > 100 * 1024);
  c.ok(png.length === 0, 'no PNG / JPEG over 100 kB (use WebP)', png.map((x) => `${x.f} ${kb(x.n)} kB`).join(', '));
  const big = files.filter((x) => /\.webp$/i.test(x.f) && x.n > 600 * 1024);
  c.ok(big.length === 0, 'no single picture over 600 kB', big.map((x) => `${x.f} ${kb(x.n)} kB`).join(', '));
  const br = files.filter((x) => /^assets\/.*\.js\.br$/.test(x.f));
  const brTotal = br.reduce((a, x) => a + x.n, 0);
  c.ok(br.length > 0 && brTotal / 1024 <= BUDGET.scriptBrKB, `the game script is at most ${BUDGET.scriptBrKB} kB (brotli)`, `${kb(brTotal)} kB`);
  const voices = files.filter((x) => x.f.startsWith('audio/voices/'));
  c.ok(voices.length === 48 && voices.every((x) => x.f.endsWith('.mp3')), 'all 48 voice clips ship as MP3', `${voices.length} files, ${kb(voices.reduce((a, x) => a + x.n, 0))} kB`);
  const lod = files.filter((x) => x.f.startsWith('models/lod/'));
  c.ok(lod.length === 8, 'all 8 light hero models ship', `${lod.length} files, ${kb(lod.reduce((a, x) => a + x.n, 0))} kB (full models: ${kb(files.filter((x) => /^models\/[a-z]+\.glb$/.test(x.f)).reduce((a, x) => a + x.n, 0))} kB)`);
}

// ---- what a first visit transfers, stage by stage
const browser = await launch();
try {
  const { page, log } = await newPage(browser, { turbo: false, dpr: 3 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  const urls = new Map();
  let stage = [];
  cdp.on('Network.requestWillBeSent', (e) => urls.set(e.requestId, e.request.url));
  cdp.on('Network.loadingFinished', (e) => stage.push({ url: urls.get(e.requestId) ?? '', bytes: e.encodedDataLength }));
  const settle = async (ms = 1500) => { let n = -1; for (let i = 0; i < 30 && n !== stage.length; i++) { n = stage.length; await page.waitForTimeout(ms); } };
  const take = () => {
    const s = stage; stage = [];
    const kind = (u) => (/\.glb/.test(u) ? 'models' : /\.(mp3|wav)/.test(u) ? 'voices' : /\.(webp|png|jpe?g)/.test(u) ? 'images' : /\.js/.test(u) ? 'script' : /\.woff2/.test(u) ? 'fonts' : 'other');
    const by = {};
    for (const r of s) by[kind(r.url)] = (by[kind(r.url)] ?? 0) + r.bytes;
    return { n: s.length, total: s.reduce((a, r) => a + r.bytes, 0), detail: Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${kb(v)}`).join(', ') };
  };
  const report = (label, budget, t) => c.ok(t.total / 1024 <= budget, `first visit, ${label}: at most ${budget} kB`, `${kb(t.total)} kB in ${t.n} requests (${t.detail})`);

  await gotoTitle(page);
  await settle();
  report('until the title screen is usable', BUDGET.titleKB, take());

  await page.click('#scrTitle button[data-go="scrChar"]');
  for (let i = 0; i < 60; i++) {
    if (await page.evaluate(() => [...document.querySelectorAll('#charGrid img')].filter((im) => im.style.visibility === 'hidden').length >= 8)) break;
    await page.waitForTimeout(250);
  }
  await settle(600);
  report('hero select opened (all eight heroes in 3D)', BUDGET.heroSelectKB, take());

  await page.click('#charNext', { force: true });
  await settle(800);
  report('world select', BUDGET.worldSelectKB, take());

  await page.evaluate(() => document.querySelectorAll('.famCard')[7].click());
  await page.waitForTimeout(150);
  await page.evaluate(() => document.querySelectorAll('#gameRow > *')[1].click()); // Gem Grab
  await page.waitForTimeout(150);
  await page.click('#startBtn', { force: true });
  await settle(1500);
  report('first match (Gem Grab)', BUDGET.firstMatchKB, take());
  c.ok(log.bad.length === 0 && log.failed.length === 0 && log.pageerrors.length === 0, 'no failed request or error on the way', [...log.bad, ...log.failed, ...log.pageerrors].slice(0, 4).join(' | '));
  c.note(`measured against ${BASE} with brotli/gzip as a phone browser asks for it`);
} catch (e) {
  c.ok(false, 'first-visit measurement ran', String(e.stack || e).slice(0, 300));
}
await browser.close();
c.done();
