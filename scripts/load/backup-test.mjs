// Test of the optional online account backup (server/src/backup.ts) against a
// local stand-in for the Upstash Redis REST API. Proves the case the backup
// exists for: a host without a disk wakes up with an empty data folder and the
// players still have their XP and wins.
//
//   (cd server && npm run build) && node scripts/load/backup-test.mjs      # ~45 s
//
// The stand-in implements the two calls the server uses, as documented by
// Upstash:  POST /set/<key> (body = value) -> {"result":"OK"}
//           GET  /get/<key>                -> {"result":"<value>"} or {"result":null}
// both with "Authorization: Bearer <token>". The real service is not contacted.

import { createServer } from 'node:http';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bot, freePort, getJson, sleep, startServer } from './lib.mjs';

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

// --- the stand-in store ---------------------------------------------------------------
const TOKEN = 'test-token-123';
const kv = new Map();
const calls = { get: 0, set: 0, denied: 0 };
const storePort = await freePort();
const store = createServer((req, res) => {
  const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.headers.authorization !== `Bearer ${TOKEN}`) { calls.denied++; json(401, { error: 'Unauthorized' }); return; }
  const [, cmd, key] = new URL(req.url, 'http://x').pathname.split('/');
  if (req.method === 'GET' && cmd === 'get') { calls.get++; json(200, { result: kv.get(key) ?? null }); return; }
  if (req.method === 'POST' && cmd === 'set') {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => { calls.set++; kv.set(key, body); json(200, { result: 'OK' }); });
    return;
  }
  json(400, { error: 'unsupported' });
}).listen(storePort);
const STORE_URL = `http://localhost:${storePort}`;
const env = { STORE_URL, STORE_TOKEN: TOKEN, FORCE_GAME: 'pirate-2', SHUTDOWN_GRACE_MS: '200' };
const bots = [];
const servers = [];

try {
  // ===== 1. first life: play one game, stop ================================================
  const a = await startServer({ env }); servers.push(a);
  const h = (await getJson(`${a.url}/health`)).body;
  check('1.1 /health says accounts are saved on disk + online backup', h.accounts?.saved === 'disk + online backup', h.accounts?.saved);
  check('1.2 an empty store is not an error', calls.get === 1 && h.accounts.backup.failures === 0, `get calls ${calls.get}`);
  const p = new Bot(a.url, 'Saver'); bots.push(p);
  const w1 = await p.ready;
  const ended = p.waitFor('match:end', 130000);
  p.s.emit('queue:join');
  check('1.3 one full game finishes', !!(await ended));
  await sleep(2600); // accounts.ts writes the file 2 s after a result
  a.child.kill('SIGTERM');
  await a.exited;
  const stored = kv.get('bash-arena-accounts');
  const rows = stored ? JSON.parse(stored) : [];
  check('1.4 SIGTERM uploads the accounts before the process exits', calls.set >= 1 && rows.some((r) => r.token === w1.token && r.games === 1), `${calls.set} upload(s), ${rows.length} account(s), ${stored?.length ?? 0} bytes`);

  // ===== 2. second life on an EMPTY disk (what a free host does on every wake-up) ===========
  const emptyDir = mkdtempSync(join(tmpdir(), 'ba-empty-'));
  const b = await startServer({ env, dataDir: emptyDir }); servers.push(b);
  check('2.1 the server restores accounts.json from the store at start', existsSync(join(emptyDir, 'accounts.json')) && b.lines.some((l) => l.includes('backup.restore') && l.includes('result=ok')));
  const p2 = new Bot(b.url, 'Saver', { token: w1.token }); bots.push(p2);
  const w2 = await p2.ready;
  check('2.2 the phone gets the same account back: XP, games and wins kept', w2.id === w1.id && w2.games === 1 && w2.xp > 0, `games ${w2.games}, xp ${w2.xp}`);
  const lb = (await getJson(`${b.url}/leaderboard`)).body;
  check('2.3 the leaderboard is back too', lb.rows.some((r) => r.name === 'Saver'));
  const h2 = (await getJson(`${b.url}/health`)).body;
  check('2.4 /health reports the restore', h2.accounts.backup.restored === rows.length && h2.accounts.backup.failures === 0, JSON.stringify(h2.accounts.backup));
  b.child.kill('SIGTERM');
  await b.exited;

  // ===== 3. a broken store must never keep the game offline ===================================
  const t0 = Date.now();
  const c = await startServer({ env: { ...env, STORE_TOKEN: 'wrong' }, dataDir: mkdtempSync(join(tmpdir(), 'ba-empty-')) }); servers.push(c);
  const h3 = (await getJson(`${c.url}/health`)).body;
  check('3.1 wrong token: the server still starts, and /health shows the failure', h3.ok === true && h3.accounts.backup.failures >= 1 && /401/.test(h3.accounts.backup.lastError ?? ''), `${h3.accounts.backup.lastError} (started in ${Date.now() - t0} ms)`);
  c.child.kill('SIGTERM');
  await c.exited;
  const t1 = Date.now();
  const deadPort = await freePort();
  const d = await startServer({ env: { ...env, STORE_URL: `http://localhost:${deadPort}` }, dataDir: mkdtempSync(join(tmpdir(), 'ba-empty-')) }); servers.push(d);
  const h4 = (await getJson(`${d.url}/health`)).body;
  check('3.2 store unreachable: the server still starts within seconds', h4.ok === true && Date.now() - t1 < 12000 && h4.accounts.backup.failures >= 1, `${Date.now() - t1} ms`);
  d.child.kill('SIGTERM');
  await d.exited;
  const before = calls.get + calls.set + calls.denied;
  const e = await startServer({ env: { FORCE_GAME: 'pirate-2' } }); servers.push(e);
  const h5 = (await getJson(`${e.url}/health`)).body;
  e.child.kill('SIGTERM');
  await e.exited;
  check('3.3 without STORE_URL the backup is off and the store is never contacted', h5.accounts.backup === undefined && h5.accounts.saved === 'disk (DATA_DIR)' && calls.get + calls.set + calls.denied === before, h5.accounts.saved);
} catch (e) {
  check('backup test ran to the end', false, String(e?.stack ?? e));
} finally {
  for (const c of bots) c.close();
  for (const s of servers) if (!s.exit) s.child.kill('SIGKILL');
  store.close();
}
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
