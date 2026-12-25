// Winner dances and the locker (round 5).
//
//   node scripts/qa/dance.mjs                    the checks below (about 3 minutes; needs the server: QA_BASE)
//   node scripts/qa/dance.mjs strips [dances|all] [heroes] [frames] [turn]
//                                                only draws frame strips, one picture per dance and hero:
//                                                $QA_OUT/strip-<dance>-<hero>.png — 12 frozen moments of one
//                                                loop on a floor line, to LOOK at (feet on the line, no arm
//                                                through the body) on every body shape. `turn` (radians)
//                                                shows the hero from the side.
//
// Checks:
//   L  the locker save: damaged or made-up text on the device reads as "nothing yet"; a dance can only
//      be worn if it is owned; the choice is kept per hero.
//   P  the DANCE button and the picker fit phones, sideways phones and a tablet, in English and Arabic
//      (nothing off-screen, nothing scrolls, every button at least 44 px, Arabic text for every line).
//   W  a game: the winner — and only the winner — dances in the parade and on the podium, with the same
//      dance; a 3-day streak hands out a dance and says so; in a 2 v 2 game both winners dance.
//   R  "reduce motion" on the device: nobody dances (the old cheer pose), nothing breaks.
import path from 'node:path';
import { launch, newPage, gotoTitle, turbo, runFor, shot, screens, checker, BASE, OUT } from './lib.mjs';

const browser = await launch();

// ---------------------------------------------------------------- strips ----------
if (process.argv[2] === 'strips') {
  const dances = process.argv[3] ?? 'all';
  const heroes = (process.argv[4] ?? 'zip,brutus,rolo').split(',');
  const n = Number(process.argv[5] ?? 12);
  const turn = Number(process.argv[6] ?? 0);
  const BW = 110, GAP = 100, BH = 230, UPM = 100, PER = n / 2;
  const { page, log } = await newPage(browser, { turbo: false, w: 20 + PER * (BW + GAP), h: 2 * (BH + UPM + 16) + 10, touch: false });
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
          const b = document.createElement('div');
          b.style.cssText = `position:absolute;left:${10 + GAP / 2 + (i % PER) * (BW + GAP)}px;top:${UPM + Math.floor(i / PER) * (BH + UPM + 16)}px;width:${BW}px;height:${BH}px;border-bottom:2px solid #9fe;box-sizing:border-box;color:#fff;font:10px sans-serif;`;
          b.textContent = (i * d.beats / n).toFixed(2); // the beat this frame shows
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
  if (log.pageerrors.length || log.console.length) { console.log('ERRORS', log.pageerrors, log.console); process.exitCode = 1; }
  await browser.close();
  process.exit();
}

// ---------------------------------------------------------------- checks ----------
const c = checker('dance');
const errs = (log) => [...log.pageerrors, ...log.console, ...log.bad].slice(0, 2).join(' | ');
const today = new Date().toISOString().slice(0, 10);
/** A page whose device already holds `save` (text) under the locker's key, and optionally a daily streak. */
async function open(save, { w = 390, h = 780, lang = 'en', streak = 0, turboOn = false, still = false } = {}) {
  const P = await newPage(browser, { w, h, turbo: turboOn, prefs: { lang } });
  await P.page.addInitScript(([save, streak, today]) => {
    if (save !== null && localStorage.getItem('ba-locker') === null) localStorage.setItem('ba-locker', save);
    if (streak && !localStorage.getItem('ba-daily')) localStorage.setItem('ba-daily', JSON.stringify({ lastDone: today, streak }));
  }, [save, streak, today]);
  if (still) await P.page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoTitle(P.page, '?debug=1');
  return P;
}
const toHeroes = async (page) => { await page.click('#scrTitle button[data-go="scrChar"]'); await page.waitForTimeout(500); };
const rows = (page) => page.evaluate(() => [...document.querySelectorAll('.dsRow')].map((r) => ({ name: r.querySelector('b').textContent, sub: r.querySelector('small').textContent, on: r.classList.contains('on'), locked: r.classList.contains('locked'), show: r.classList.contains('show') })));
const saved = (page) => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('ba-locker')); } catch { return null; } });

// ---- L. the save
{
  const { page, log, ctx } = await open('{"own":["star"', {});
  await toHeroes(page);
  await page.click('#danceBtn');
  const r = await rows(page);
  c.ok(r.length === 5 && r[0].on && !r[0].locked && r.slice(1).every((x) => x.locked && !x.on), 'L1 a damaged save: the hero wears its own dance, the four others are locked', r.map((x) => `${x.name}${x.on ? '*' : ''}${x.locked ? ' (locked)' : ''}`).join(', '));
  c.ok(/\(0\/3\)/.test(r[1].sub) && /\(0\/7\)/.test(r[2].sub) && /\(0\/10\)/.test(r[3].sub) && /party/i.test(r[4].sub), 'L2 each locked dance says how it is earned, with the progress', r.slice(1).map((x) => x.sub).join(' | '));
  c.ok(log.pageerrors.length === 0, 'L3 … 0 errors', errs(log));
  await ctx.close();
}
{
  // Made up by hand: an unknown id, a number, a dance that is not owned put on, nonsense counters.
  const { page, log, ctx } = await open(JSON.stringify({ own: ['nope', 'star', 7], eq: { zip: 'crown', luna: 42, rax: 'star' }, wins: 9.9, party: -3 }), {});
  await toHeroes(page);
  await page.click('#danceBtn');
  let r = await rows(page);
  c.ok(r[0].on && !r[1].locked && !r[1].on && r[2].locked && r[4].locked, 'L4 a made-up save: only real dances count as owned, a dance that is not owned is not worn', r.map((x) => `${x.name}${x.on ? '*' : ''}${x.locked ? ' (locked)' : ''}`).join(', '));
  c.ok(/\(9\/10\)/.test(r[3].sub), 'L5 the games won so far are read from the save', r[3].sub);
  await page.click('.dsRow:nth-child(3)'); // locked: only shown, not chosen
  await page.waitForTimeout(200);
  r = await rows(page);
  c.ok(r[0].on && r[2].show && !r[2].on, 'L6 tapping a locked dance shows it on the hero but does not choose it');
  await page.click('.dsRow:nth-child(2)'); // Starburst is owned
  await page.waitForTimeout(200);
  r = await rows(page);
  const s1 = await saved(page);
  c.ok(r[1].on && !r[0].on && s1?.eq?.zip === 'star', 'L7 tapping an owned dance chooses it and saves the choice', JSON.stringify(s1));
  await page.click('#dsDone');
  c.ok(await page.evaluate(() => document.getElementById('danceSheet').classList.contains('hidden')), 'L8 DONE closes the picker');
  // Another hero keeps its own choice (Vex was saved with Starburst, Luna with nonsense).
  await page.evaluate(() => document.querySelectorAll('#charGrid .cc')[1].click());
  await page.click('#danceBtn');
  const vex = await rows(page);
  await page.click('#dsDone');
  await page.evaluate(() => document.querySelectorAll('#charGrid .cc')[2].click());
  await page.click('#danceBtn');
  const luna = await rows(page);
  c.ok(vex[1].on && luna[0].on && vex[0].name !== luna[0].name, 'L9 the choice is kept per hero; each hero lists its own dance first', `${vex[0].name} / ${luna[0].name}`);
  c.ok(log.pageerrors.length === 0, 'L10 … 0 errors', errs(log));
  await ctx.close();
}

// ---- P. the button and the picker fit
for (const [w, h] of [[320, 568], [390, 780], [568, 320], [844, 390], [820, 1180]]) for (const lang of ['en', 'ar']) {
  const { page, log, ctx } = await open(null, { w, h, lang });
  await toHeroes(page);
  await page.waitForTimeout(900);
  const probe = () => page.evaluate(() => {
    const sheet = !document.getElementById('danceSheet').classList.contains('hidden');
    const bad = [];
    for (const el of document.querySelectorAll('#scrChar button, #scrChar .cc, #danceSheet h3, .dsStage')) {
      const r = el.getBoundingClientRect();
      if (!r.width || (sheet && !el.closest('#danceSheet'))) continue;
      const off = r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5;
      const small = el.tagName === 'BUTTON' && (r.width < 43.5 || r.height < 43.5);
      const clip = el.scrollWidth > el.clientWidth + 1;
      if (off || small || clip) bad.push(`${el.id || el.className} ${Math.round(r.width)}x${Math.round(r.height)}${off ? ' off-screen' : ''}${small ? ' under 44 px' : ''}${clip ? ' text clipped' : ''}`);
    }
    const s = document.getElementById('scrChar'), d = document.getElementById('danceSheet');
    const latin = sheet ? [...d.querySelectorAll('h3, .dsRow b, .dsRow small, #dsDone')].map((e) => e.textContent).filter((t) => /[A-Za-z]/.test(t)) : [document.querySelector('#danceBtn span').textContent].filter((t) => /[A-Za-z]/.test(t));
    return { bad, scroll: Math.max(s.scrollHeight - s.clientHeight, sheet ? d.scrollHeight - d.clientHeight : 0, document.documentElement.scrollWidth - innerWidth), latin };
  });
  const a = await probe();
  await page.click('#danceBtn');
  await page.waitForTimeout(600);
  const b = await probe();
  const stage = await page.evaluate(() => { const r = document.getElementById('dsHero').getBoundingClientRect(); return Math.round(r.height); });
  await page.screenshot({ path: path.join(OUT, `dance-picker-${w}x${h}-${lang}.png`) });
  c.ok(a.bad.length === 0 && a.scroll <= 0 && b.bad.length === 0 && b.scroll <= 0 && stage >= 60, `P ${w}x${h} ${lang}: the DANCE button and the picker fit (button and rows at least 44 px, nothing off-screen, no scrolling)`, [...a.bad, ...b.bad, `scroll ${a.scroll}/${b.scroll}`, `hero box ${stage} px`].join(' ; '));
  if (lang === 'ar') c.ok(a.latin.length === 0 && b.latin.length === 0, `P ${w}x${h} ar: every line is Arabic`, [...a.latin, ...b.latin].join(' | '));
  c.ok(log.pageerrors.length === 0, `P ${w}x${h} ${lang}: 0 errors`, errs(log));
  await ctx.close();
}

// ---- W / R. a game to its parade and results
const FAMS = ['frost', 'inferno', 'dune', 'wild', 'sky', 'mech', 'pirate', 'classic'];
async function play(tag, game, opt) {
  const { page, log, ctx } = await open(null, { turboOn: true, ...opt });
  await page.click('#scrTitle button[data-go="scrChar"]');
  await page.click('#charNext', { force: true });
  await page.evaluate((i) => document.querySelectorAll('.famCard')[i].click(), FAMS.indexOf(game.slice(0, game.lastIndexOf('-'))));
  await page.waitForTimeout(100);
  await page.evaluate((i) => document.querySelectorAll('#gameRow > *')[i].click(), Number(game.slice(game.lastIndexOf('-') + 1)) - 1);
  await page.waitForTimeout(100);
  await page.click('#startBtn', { force: true });
  await page.waitForTimeout(300);
  let walk = null;
  for (let t = 0; t < 400000 && !walk; t += 500) { await turbo(page, 500, 250); walk = await page.evaluate(() => window.__walk ?? null); }
  await turbo(page, 2500, 100);
  await shot(page, path.join(OUT, `dance-walk-${tag}.png`));
  // What the heroes really do in the parade: a dancer's body is driven by the dance (it leaves the ground / turns), nobody else's is.
  const live = await page.evaluate(() => window.__ba.match.ctx.players.map((p) => ({ i: p.index, dance: p.dance, celebrate: p.celebrate, podium: p.podium })));
  let over = false;
  for (let t = 0; t < 40 && !over; t++) { await turbo(page, 500, 100); over = (await screens(page)).includes('scrOver'); }
  await runFor(page, 1500);
  await shot(page, path.join(OUT, `dance-results-${tag}.png`));
  const res = await page.evaluate(() => ({
    pod: [...document.querySelectorAll('#overPodium .podCol')].map((col) => [col.className.match(/pod\d/)[0], col.querySelector('.podHero img')?.dataset.dance ?? '']),
    toast: document.getElementById('unlockToast').classList.contains('on') ? document.getElementById('unlockToast').innerText.replace(/\s+/g, ' ') : '',
    names: [...document.querySelectorAll('#overPodium .podStep span')].map((e) => e.textContent),
  }));
  const save = await saved(page);
  await ctx.close();
  return { walk, live, over, res, save, log };
}
const known = new Set(['zip', 'rax', 'luna', 'ollie', 'slam', 'rolo', 'pix', 'brutus', 'star', 'side', 'clap', 'crown']);
{
  const g = await play('ffa', 'classic-1', { streak: 3 });
  const dancers = (g.walk ?? []).filter((r) => r[3]);
  const pod = Object.fromEntries(g.res.pod);
  c.ok(dancers.length === 1 && dancers[0] === g.walk[0] && known.has(dancers[0][2]), 'W1 the parade: the winner dances, with a real dance', JSON.stringify(g.walk));
  c.ok(g.live.filter((p) => p.celebrate).length === 1 && g.live.find((p) => p.celebrate).i === dancers[0]?.[0] && g.live.filter((p) => !p.celebrate).every((p) => p.podium === 'clap' || p.podium === 'lose'), 'W2 … the others clap, the last one slumps', JSON.stringify(g.live));
  c.ok(g.over && pod.pod1 === dancers[0]?.[2] && !pod.pod2 && !pod.pod3, 'W3 the podium: 1st place dances the same dance, 2nd and 3rd do not dance', JSON.stringify(g.res.pod));
  c.ok(/NEW DANCE UNLOCKED/.test(g.res.toast) && /Starburst/.test(g.res.toast) && g.save?.own?.includes('star'), 'W4 a 3-day streak: "NEW DANCE UNLOCKED — Starburst" on the results, and it is saved as owned', `${g.res.toast} | ${JSON.stringify(g.save)}`);
  c.ok(g.log.pageerrors.length === 0, 'W5 … 0 errors', errs(g.log));
}
{
  const g = await play('2v2', 'sky-2', {});
  const dancers = (g.walk ?? []).filter((r) => r[3]);
  const pod = Object.fromEntries(g.res.pod);
  c.ok(dancers.length === 2 && g.walk[0][3] && g.walk[1][3], 'W6 a 2 v 2 game: both winners dance in the parade', JSON.stringify(g.walk));
  c.ok(g.over && pod.pod1 === g.walk[0][2] && pod.pod2 === g.walk[1][2] && !pod.pod3, 'W7 … and on the podium (steps 1 and 2)', JSON.stringify(g.res.pod));
  c.ok(g.res.toast === '' && g.log.pageerrors.length === 0, 'W8 no streak, nothing new: no banner; 0 errors', g.res.toast + errs(g.log));
}
{
  const g = await play('still', 'classic-1', { still: true, streak: 3 });
  c.ok(!!g.walk && g.walk.every((r) => r[2] === '') && g.live.filter((p) => p.celebrate).length === 1, 'R1 reduce motion: nobody is given a dance in the parade (the winner strikes the cheer pose)', JSON.stringify(g.walk));
  c.ok(g.over && g.res.pod.every((p) => p[1] === ''), 'R2 … nor on the podium', JSON.stringify(g.res.pod));
  c.ok(g.log.pageerrors.length === 0, 'R3 … 0 errors', errs(g.log));
}

await browser.close();
c.done();
