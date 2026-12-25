// What the server does when things go wrong: too many connections, a phone
// that goes silent, a bug that throws, a bug that keeps throwing.
// Starts its own servers on free ports; about 30 s.
//
//   node scripts/load/ops-test.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bot, getJson, sleep, startServer } from './lib.mjs';

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed++; else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const tmp = mkdtempSync(join(tmpdir(), 'ba-ops-'));
const LIB = fileURLToPath(new URL('./lib.mjs', import.meta.url));
const result = (bot) => bot.ready.then(() => 'ok', (e) => e.message);
const stop = async (s) => { s.child.kill('SIGTERM'); await s.exited; };

// ===== 1. connection limits ===================================================
{
  const s = await startServer({ env: { MAX_CONNECTIONS: '3', MAX_CONN_PER_IP: '100' } });
  const bots = [1, 2, 3, 4].map((i) => new Bot(s.url, 'B' + i));
  const res = await Promise.all(bots.map(result));
  check('1.1 MAX_CONNECTIONS=3, four phones arrive together: three get in, one is told "server_full"',
    res.filter((r) => r === 'ok').length === 3 && res.filter((r) => r === 'server_full').length === 1, res.join(','));
  bots[res.indexOf('ok')].close();
  await sleep(300);
  const late = new Bot(s.url, 'B5');
  check('1.2 a place freed by a leaver goes to the next arrival', (await result(late)) === 'ok');
  for (const b of [...bots, late]) b.close();
  await stop(s);

  const s2 = await startServer({ env: { MAX_CONN_PER_IP: '2' } });
  const b1 = new Bot(s2.url, 'P1'), b2 = new Bot(s2.url, 'P2');
  await b1.ready; await b2.ready;
  const b3 = new Bot(s2.url, 'P3');
  const r3 = await result(b3);
  check('1.3 MAX_CONN_PER_IP=2: the third socket from one address is refused', r3 === 'too_many_connections', r3);
  b1.close();
  await sleep(300);
  const b4 = new Bot(s2.url, 'P4');
  check('1.4 after one leaves, a new socket from that address is accepted', (await result(b4)) === 'ok');
  const h = (await getJson(`${s2.url}/health`)).body;
  check('1.5 /health counts the refusal', h.errors.refusedFull === 1, JSON.stringify(h.errors));
  for (const b of [b2, b3, b4]) b.close();
  await stop(s2);
}

// ===== 2. a phone that goes silent (frozen tab, dead link) ======================
{
  const s = await startServer({ env: { PING_INTERVAL_MS: '2000', PING_TIMEOUT_MS: '3000' } });
  const script = join(tmp, 'frozen-client.mjs');
  writeFileSync(script, `import { Bot } from ${JSON.stringify(LIB)}; const b = new Bot(process.argv[2], 'Frozen'); await b.ready; console.log('ready'); setInterval(() => {}, 1000);`);
  const child = spawn(process.execPath, [script, s.url], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => child.stdout.once('data', r));
  const before = (await getJson(`${s.url}/health`)).body.players;
  child.kill('SIGSTOP'); // stops answering; its TCP connection stays open
  const t0 = Date.now();
  let gone = -1;
  while (Date.now() - t0 < 12000) {
    await sleep(250);
    if ((await getJson(`${s.url}/health`)).body.players === 0) { gone = Date.now() - t0; break; }
  }
  check('2.1 a silent client is dropped after ping interval + timeout (2 s + 3 s here; 10 s + 20 s by default)',
    before === 1 && gone > 2500 && gone < 7000, `players ${before} -> 0 after ${gone} ms`);
  child.kill('SIGKILL');
  await stop(s);
}

// ===== 3. crash policy ========================================================
{
  const once = join(tmp, 'throw-once.mjs');
  writeFileSync(once, `setTimeout(() => { throw new Error('injected bug'); }, 1500); setTimeout(() => { Promise.reject(new Error('injected rejection')); }, 1800);`);
  const s = await startServer({ nodeArgs: ['--import', once] });
  const b = new Bot(s.url, 'Survivor');
  await b.ready;
  await sleep(2500);
  const h = (await getJson(`${s.url}/health`)).body;
  check('3.1 one uncaught exception and one unhandled rejection: the server keeps running, the player stays connected, /health counts both',
    h.ok && h.errors.uncaught === 1 && h.errors.rejections === 1 && b.s.connected, JSON.stringify(h.errors));
  check('3.2 the error is one log line that names it', s.lines.some((l) => l.includes('process.uncaught_exception') && l.includes('injected bug')));
  b.close();
  await stop(s);

  const loop = join(tmp, 'throw-loop.mjs');
  writeFileSync(loop, `setTimeout(() => setInterval(() => { throw new Error('crash loop'); }, 200), 1500);`);
  const s2 = await startServer({ nodeArgs: ['--import', loop], env: { SHUTDOWN_GRACE_MS: '300' } });
  const b2 = new Bot(s2.url, 'Witness');
  await b2.ready;
  const told = b2.waitFor('server:shutdown', 6000);
  const ex = await Promise.race([s2.exited, sleep(8000).then(() => null)]);
  check('3.3 five uncaught exceptions inside a minute: the process saves and exits with code 1, so the host restarts it', !!ex && ex.code === 1, ex ? `code ${ex.code}` : 'still running');
  check('3.4 players were told before it went down', !!(await told));
  check('3.5 the log says why', s2.lines.some((l) => l.includes('process.crash_loop')));
  b2.close();
  if (!ex) s2.child.kill('SIGKILL');
}

console.log(`\n${failed ? 'FAIL' : 'PASS'}  ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
