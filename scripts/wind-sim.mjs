// Wind Gauntlet (sky-3) ONLINE balance, against the server's own simulation
// (no sockets, no browser, no real time): the authoritative FreeSim is stepped
// directly, seat 0 is a scripted player, seats 1-3 are the server's bots.
//   (cd server && npm run build) && node scripts/wind-sim.mjs [matches=300]
// The same three kinds of player as scripts/qa/wind-balance.mjs (which plays
// the offline game in a browser): idle, naive (pushes against the gust but
// never walks to the upwind side) and smart (walks upwind in the calm).
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server/dist');
const imp = (f) => import(pathToFileURL(path.join(dist, f)).href);
const { FreeSim } = await imp('freesim.js');
const { onlineGame } = await imp('catalog.js');
const { TICK_RATE } = await imp('protocol.js');
const RUNS = Number(process.argv[2] ?? 300);
const HEROES = ['zip', 'rax', 'luna', 'ollie', 'slam', 'rolo', 'pix', 'brutus'];
let fails = 0;
const ok = (cond, label, detail) => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== undefined ? '  — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`); };

const HALF = 30;
const DRIVE = {
  bot: null,
  idle: () => {},
  naive: (w, me, inp) => { const k = w.phase === 2 ? 1 : 0.16; inp.ax = -Math.cos(w.angle) * k; inp.ay = -Math.sin(w.angle) * k; },
  smart: (w, me, inp) => {
    const ux = -Math.cos(w.angle), uz = -Math.sin(w.angle);
    if (w.phase === 2) { inp.ax = ux; inp.ay = uz; return; }
    const lim = HALF - 4, cl = (v) => Math.max(-lim, Math.min(lim, v));
    const dx = cl(-Math.cos(w.next) * HALF * 0.75) - me.x, dz = cl(-Math.sin(w.next) * HALF * 0.75) - me.z, L = Math.hypot(dx, dz);
    if (L > 1) { inp.ax = dx / L; inp.ay = dz / L; } else { inp.ax = ux * 0.16; inp.ay = uz * 0.16; }
  },
};

function play(kind, runs) {
  const drive = DRIVE[kind];
  const out = { wins: 0, last: 0, youFell: 0, anyFell: 0, allThree: 0, early: 0, secs: [], botLives: 0, youLives: 0, firstFall: [] };
  for (let run = 0; run < runs; run++) {
    const heroes = [...HEROES].sort(() => Math.random() - 0.5).slice(0, 4);
    const seats = heroes.map((h, i) => ({ socketId: i === 0 && drive ? 'human' : null, accountId: null, name: 'P' + i, heroKey: h, team: i }));
    let end = null;
    const sim = new FreeSim(seats, onlineGame('sky-3'), 'ffa', () => {}, (m) => { end = m; });
    const me = sim.players[0];
    let t = 0, seq = 0, first = null;
    while (!end && t < 200) {
      if (drive) {
        const inp = { seq: ++seq, ax: 0, ay: 0 };
        if (!me.dead) {
          drive(sim.wind, me, inp);
          const rim = HALF - 2.5; // nobody walks over the rim on purpose
          if ((me.x > rim && inp.ax > 0) || (me.x < -rim && inp.ax < 0)) inp.ax = 0;
          if ((me.z > rim && inp.ay > 0) || (me.z < -rim && inp.ay < 0)) inp.ay = 0;
        }
        sim.applyInput('human', inp);
      }
      sim.step(1 / TICK_RATE); t += 1 / TICK_RATE;
      if (first == null && sim.players.some((p) => p.lives < 3)) first = t;
    }
    const lives = sim.players.map((p) => Math.max(0, p.lives));
    if (end?.ranking[0]?.slot === 0) out.wins++;
    if (end?.ranking[3]?.slot === 0) out.last++;
    if (lives[0] < 3) out.youFell++;
    if (lives.some((l) => l < 3)) out.anyFell++; else out.allThree++;
    if (first != null && first < 6) out.early++;
    if (first != null) out.firstFall.push(first);
    out.secs.push(t);
    out.youLives += lives[0];
    out.botLives += (lives[1] + lives[2] + lives[3]) / 3;
  }
  const s = [...out.secs].sort((a, b) => a - b);
  return { ...out, median: +s[s.length >> 1].toFixed(1), secs: undefined, firstFall: +Math.min(...out.firstFall, 999).toFixed(1), youLives: +(out.youLives / runs).toFixed(2), botLives: +(out.botLives / runs).toFixed(2) };
}

const pct = (n) => Math.round((n / RUNS) * 100);
const R = {};
for (const kind of ['bot', 'idle', 'naive', 'smart']) {
  const r = R[kind] = play(kind, RUNS);
  console.log(`${kind.padEnd(5)} wins ${String(pct(r.wins)).padStart(3)}%  last ${String(pct(r.last)).padStart(3)}%  seat 0 lost a life ${String(pct(r.youFell)).padStart(3)}%  somebody lost a life ${String(pct(r.anyFell)).padStart(3)}%  lives left: seat 0 ${r.youLives}, bots ${r.botLives}  median ${r.median} s  earliest fall ${r.firstFall} s`);
}
ok(pct(R.bot.wins) >= 15 && pct(R.bot.wins) <= 35, `four bots: seat 0 wins about one in four (${RUNS} matches)`, `${pct(R.bot.wins)}%`);
ok(pct(R.idle.last) >= 90, 'idle: last in at least 9 of 10', `${pct(R.idle.last)}%`);
ok(pct(R.naive.youFell) >= 80 && pct(R.naive.wins) <= 30, 'naive: loses a life in at least 8 of 10, wins at most 3 of 10', `${pct(R.naive.youFell)}% / ${pct(R.naive.wins)}%`);
ok(pct(R.smart.wins) >= 40 && pct(R.smart.wins) <= 70 && R.smart.youFell > 0, 'smart: wins 4-7 of 10 and still falls sometimes', `${pct(R.smart.wins)}% wins, fell in ${pct(R.smart.youFell)}%`);
for (const k of ['bot', 'idle', 'naive', 'smart']) {
  ok(pct(R[k].anyFell) >= 80, `${k}: somebody loses a life in at least 8 of 10 matches`, `${pct(R[k].anyFell)}%`);
  ok(R[k].early <= RUNS * 0.01, `${k}: nobody is blown off by the wind in the first 6 s (a hero power can still knock someone off the rim: under 1 match in 100)`, `${R[k].early} of ${RUNS} matches, earliest ${R[k].firstFall} s`);
}
console.log(`\nwind-sim: ${fails ? fails + ' FAILED' : 'all passed'}`);
process.exit(fails ? 1 : 0);
