// Phone behaviour that is easy to break without noticing:
//   1. Tab in the background: sound stops, nothing is scheduled while hidden,
//      the match does not run on or jump ahead, and it carries on afterwards.
//   2. Voice clips: all 48 MP3s load and decode in the browser, and a bark
//      really plays through WebAudio at match start.
//   3. Hero models: Low and Medium load the light models, High the full ones;
//      the hero-select preview always uses the light ones.
//   4. Automatic quality: steps down when the GPU is slow, leaves the tier
//      alone when the CPU is the limit, and takes back a step that bought no
//      frames.
//   node scripts/qa/flow-phone.mjs
import { launch, newPage, gotoTitle, startGame, pickGame, turbo, screens, checker } from './lib.mjs';
const c = checker('flow-phone');
const browser = await launch();
const HEROES = ['brutus', 'luna', 'ollie', 'pix', 'rax', 'rolo', 'slam', 'zip'];
const LINES = ['spawn', 'ability', 'dodge', 'victory', 'losing', 'trash'];

// Record what the game asks WebAudio to do.
const AUDIO_PROBE = () => {
  const A = (window.__audio = { ctxs: [], osc: 0, src: 0, started: 0, srcSeconds: [] });
  const Real = window.AudioContext;
  window.AudioContext = class extends Real {
    constructor(...a) { super(...a); A.ctxs.push(this); }
    createOscillator() { A.osc++; return super.createOscillator(); }
    createBufferSource() {
      A.src++;
      const s = super.createBufferSource();
      const start = s.start.bind(s);
      s.start = (...x) => { A.started++; A.srcSeconds.push(+(s.buffer?.duration ?? 0).toFixed(2)); return start(...x); };
      return s;
    }
  };
};
const setHidden = (page, hidden) => page.evaluate((h) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
  window.__rafPaused = h; // a hidden tab gets no animation frames
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

// ---- 1 + 2b. backgrounding, and a bark at match start
{
  const { ctx, page, log } = await newPage(browser, { clock: 'fast', probes: true, seed: 7, init: AUDIO_PROBE });
  await gotoTitle(page, '?debug=1');
  await page.evaluate(() => { window.__natural = false; });
  await startGame(page, 'classic-2');
  await turbo(page, 4000);
  for (let i = 0; i < 20 && !(await page.evaluate(() => window.__audio.srcSeconds.some((x) => x > 0.3))); i++) { await page.waitForTimeout(150); await turbo(page, 100, 100); }
  const a0 = await page.evaluate(() => ({ n: window.__audio.ctxs.length, state: window.__audio.ctxs[0]?.state, osc: window.__audio.osc, started: window.__audio.started, sec: window.__audio.srcSeconds }));
  c.ok(a0.n === 1, 'one AudioContext for the whole game', a0.n);
  c.ok(a0.state === 'running', 'sound is running during a match', a0.state);
  c.ok(a0.sec.some((x) => x > 0.3), 'the hero\'s spawn bark plays through WebAudio at match start', `${a0.sec.filter((x) => x > 0.3).join(', ')} s clip`);
  const before = await page.evaluate(() => ({ clock: document.getElementById('clock')?.textContent, elapsed: window.__ba.engine.elapsed, x: window.__ba.match.ctx.players.map((p) => +p.x.toFixed(2)) }));

  await setHidden(page, true);
  await page.waitForTimeout(150);
  const osc0 = await page.evaluate(() => window.__audio.osc);
  await turbo(page, 60000); // a minute in the background: timers fire, frames do not
  await page.waitForTimeout(100);
  const hid = await page.evaluate(() => ({ state: window.__audio.ctxs[0].state, osc: window.__audio.osc, clock: document.getElementById('clock')?.textContent, elapsed: window.__ba.engine.elapsed }));
  c.ok(hid.state === 'suspended', 'hidden tab: the AudioContext is suspended', hid.state);
  c.ok(hid.osc === osc0, 'hidden tab: no music or effect is scheduled for a minute', `${hid.osc - osc0} oscillators created`);
  c.ok(hid.clock === before.clock && hid.elapsed === before.elapsed, 'hidden tab: the match clock stands still', `${before.clock} -> ${hid.clock}`);

  await setHidden(page, false);
  await page.waitForTimeout(150);
  await turbo(page, 100, 100);
  const back = await page.evaluate(() => ({ state: window.__audio.ctxs[0].state, clock: document.getElementById('clock')?.textContent, elapsed: window.__ba.engine.elapsed, x: window.__ba.match.ctx.players.map((p) => +p.x.toFixed(2)) }));
  const moved = Math.max(...back.x.map((x, i) => Math.abs(x - before.x[i])));
  c.ok(back.state === 'running', 'back in front: sound resumes', back.state);
  c.ok(back.elapsed - before.elapsed < 0.3, 'back in front: the match did not jump ahead', `game time moved ${(back.elapsed - before.elapsed).toFixed(2)} s over a 60 s absence (clock ${before.clock} -> ${back.clock})`);
  c.ok(moved < 3, 'back in front: nobody teleported', `largest move ${moved.toFixed(2)} units`);
  const osc1 = await page.evaluate(() => window.__audio.osc);
  await turbo(page, 3000);
  const after = await page.evaluate(() => ({ osc: window.__audio.osc, elapsed: window.__ba.engine.elapsed, screens: [...document.querySelectorAll('#screens .screen')].filter((s) => !s.classList.contains('hidden')).length }));
  c.ok(after.elapsed - back.elapsed > 2.5, 'back in front: the match carries on', `${(after.elapsed - back.elapsed).toFixed(1)} s of play in 3 s`);
  c.ok(after.osc > osc1, 'back in front: music plays again', `${after.osc - osc1} notes in 3 s`);
  c.ok(log.pageerrors.length === 0 && log.console.length === 0, 'no errors around backgrounding', [...log.pageerrors, ...log.console].slice(0, 3).join(' | '));
  await ctx.close();
}

// ---- 2a. every voice clip decodes
{
  const { ctx, page, log } = await newPage(browser, { turbo: false });
  await gotoTitle(page);
  const res = await page.evaluate(async ({ HEROES, LINES }) => {
    const ac = new AudioContext();
    const out = [];
    for (const h of HEROES) for (const l of LINES) {
      const url = `audio/voices/${h}-${l}.mp3`;
      try {
        const r = await fetch(url);
        const type = r.headers.get('content-type');
        const data = await r.arrayBuffer();
        const bytes = data.byteLength; // decoding takes the buffer away
        const buf = await ac.decodeAudioData(data);
        out.push({ url, ok: r.ok, type, bytes, sec: +buf.duration.toFixed(2), ch: buf.numberOfChannels });
      } catch (e) { out.push({ url, ok: false, err: String(e) }); }
    }
    return out;
  }, { HEROES, LINES });
  const bad = res.filter((r) => !r.ok || !(r.sec > 0.2));
  c.ok(bad.length === 0, 'all 48 voice clips load and decode in the browser', bad.length ? bad.map((r) => `${r.url} ${r.err ?? r.sec}`).join(' | ') : `${res.length} clips, ${Math.round(res.reduce((a, r) => a + r.bytes, 0) / 1024)} kB, ${res.reduce((a, r) => a + r.sec, 0).toFixed(0)} s of speech`);
  const long = res.filter((r) => r.sec > 9);
  c.ok(long.length === 0, 'no voice clip is longer than 9 s', long.map((r) => `${r.url} ${r.sec}s`).join(' '));
  c.ok(res.every((r) => /audio\/mpeg/.test(r.type ?? '')), 'voice clips are served as audio/mpeg', [...new Set(res.map((r) => r.type))].join(' '));
  c.note('longest clips: ' + [...res].sort((a, b) => b.sec - a.sec).slice(0, 4).map((r) => `${r.url.split('/').pop()} ${r.sec}s`).join(', '));
  c.ok(log.bad.length === 0, 'no HTTP errors while loading voices', log.bad.slice(0, 3).join(' '));
  await ctx.close();
}

// ---- 3. which hero models each tier downloads
for (const [tier, wantLight] of [['low', true], ['medium', true], ['high', false]]) {
  const { ctx, page, log } = await newPage(browser, { clock: 'fast' });
  await page.addInitScript((t) => { try { localStorage.setItem('ba-quality', t); } catch { /* */ } }, tier);
  const models = [];
  page.on('request', (r) => { if (/\.glb/.test(r.url())) models.push(r.url().replace(/^.*\/models\//, '').replace(/\?.*$/, '')); });
  await gotoTitle(page, '?debug=1');
  await startGame(page, 'classic-1');
  await turbo(page, 4000);
  for (let i = 0; i < 40; i++) {
    if (await page.evaluate(() => { const ps = window.__ba.match?.ctx?.players ?? []; return ps.length > 0 && ps.every((p) => p.use3d); })) break;
    await page.waitForTimeout(150);
    await turbo(page, 100, 100);
  }
  const in3d = await page.evaluate(() => window.__ba.match.ctx.players.filter((p) => p.use3d).length);
  // The hero-select screen passed on the way starts loading its (always light) previews too.
  const full = models.filter((m) => !m.startsWith('lod/')), light = models.filter((m) => m.startsWith('lod/'));
  c.ok(in3d === 4 && (wantLight ? full.length === 0 && light.length >= 4 : full.length === 4), `${tier}: a match loads the ${wantLight ? 'light' : 'full'} hero models`, `${models.join(' ')} — ${in3d}/4 heroes in 3D`);
  c.ok(log.bad.length === 0 && log.pageerrors.length === 0, `${tier}: no errors loading heroes`, [...log.bad, ...log.pageerrors].slice(0, 3).join(' | '));
  if (tier === 'high') {
    // Hero select on a High device still shows the light models (eight at once on one small screen).
    // ✕ asks "LEAVE?" first: the second tap quits.
    for (let k = 0; k < 2; k++) {
      await page.evaluate(() => document.getElementById('quit').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
      await page.waitForTimeout(200);
      await turbo(page, 200);
    }
    await page.click('#scrTitle button[data-go="scrChar"]');
    const lodSeen = () => new Set(models.filter((m) => m.startsWith('lod/')));
    for (let i = 0; i < 50 && lodSeen().size < 8; i++) { await page.waitForTimeout(150); await turbo(page, 100, 100); }
    c.ok(lodSeen().size === 8 && models.filter((m) => !m.startsWith('lod/')).length === 4, 'hero select shows the light models on every tier', [...lodSeen()].join(' '));
  }
  await ctx.close();
}

// ---- 4. automatic quality
// The test clock decides how long a frame takes: `busy` ms inside the game's
// own code (CPU) and `idle` ms waiting for the next frame (GPU / vsync).
const governorRun = async (label, { busy, idle, seconds, lowIdle }) => {
  const { ctx, page, log } = await newPage(browser, { clock: 'fast', probes: true });
  await page.addInitScript(() => { try { localStorage.setItem('ba-quality', 'medium'); localStorage.removeItem('ba-quality-auto'); } catch { /* */ } });
  await gotoTitle(page, '?debug=1&autoq=1');
  await page.evaluate(({ busy, idle, lowIdle }) => {
    window.__natural = false;
    const e = window.__ba.engine;
    const render = e.post.render.bind(e.post);
    e.post.render = (dt) => {
      render(dt);
      window.__tick(busy);
      // A lower tier is faster only if the scenario says the GPU was the limit.
      window.__frameMs = e.quality === 'low' && lowIdle != null ? lowIdle : idle;
    };
    window.__frameMs = idle;
  }, { busy, idle, lowIdle });
  await pickGame(page, 'classic-2');
  await page.click('#startBtn', { force: true });
  await page.waitForTimeout(250);
  const tiers = [];
  for (let s = 0; s < seconds; s++) {
    await turbo(page, 1000);
    tiers.push(await page.evaluate(() => window.__ENGINE_DEBUG().tier));
    if ((await screens(page)).includes('scrOver')) break;
  }
  const d = await page.evaluate(() => ({ ...window.__ENGINE_DEBUG().governor, tier: window.__ENGINE_DEBUG().tier, saved: localStorage.getItem('ba-quality-auto') }));
  await ctx.close();
  return { ...d, tiers: tiers.join(' ').replace(/medium/g, 'M').replace(/low/g, 'L'), errors: log.pageerrors, label };
};
{
  // 30 FPS because the GPU is slow (2 ms of CPU per frame); Low reaches 55 FPS.
  const g = await governorRun('gpu', { busy: 2, idle: 31.3, lowIdle: 16.2, seconds: 16 });
  c.ok(g.tier === 'low' && g.drops === 1 && g.undos === 0, 'slow GPU (30 FPS, light CPU): steps Medium -> Low and stays there', `${g.tiers} | ${JSON.stringify({ drops: g.drops, undos: g.undos, fps: g.lastFps, cpu: g.lastCpuShare })}`);
  c.ok(/^low@/.test(g.saved ?? ''), 'slow GPU: the lower tier is remembered for the next visit', g.saved);
}
{
  // 30 FPS because our own code needs 28 ms per frame (a prop-heavy arena on a slow CPU).
  const g = await governorRun('cpu', { busy: 28, idle: 5.3, seconds: 14 });
  c.ok(g.tier === 'medium' && g.drops === 0 && g.cpuBoundWindows >= 5, 'slow CPU (30 FPS, 28 ms of game code per frame): the tier is left alone', `${g.tiers} | ${JSON.stringify({ drops: g.drops, cpuBoundWindows: g.cpuBoundWindows, fps: g.lastFps, cpu: g.lastCpuShare })}`);
  c.ok(g.saved === null, 'slow CPU: nothing is remembered', g.saved);
}
{
  // Capped at 30 FPS whatever the tier (battery saver): the step down buys nothing.
  const g = await governorRun('capped', { busy: 2, idle: 31.3, seconds: 16 });
  c.ok(g.tier === 'medium' && g.drops === 1 && g.undos === 1, 'capped at 30 FPS: tries Low once, sees no gain, returns to Medium', `${g.tiers} | ${JSON.stringify({ drops: g.drops, undos: g.undos, fps: g.lastFps })}`);
  c.ok(g.saved === null, 'capped: the useless lower tier is not remembered', g.saved);
}
{
  // A healthy phone: 58 FPS.
  const g = await governorRun('ok', { busy: 4, idle: 13.2, seconds: 10 });
  c.ok(g.tier === 'medium' && g.drops === 0, 'healthy frame rate (58 FPS): nothing changes', `${g.tiers} | fps ${g.lastFps}`);
}

await browser.close();
c.done();
