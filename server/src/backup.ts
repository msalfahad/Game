import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, renameSync, accessSync, constants } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.js';
import { log } from './metrics.js';

// Keeping player accounts (name, XP, wins, streaks, leaderboard) alive.
//
// accounts.ts writes DATA_DIR/accounts.json. Where that folder lives decides
// what survives a restart:
//   - Docker volume or a Render disk (DATA_DIR on the mount): everything stays.
//   - Free hosts without a disk (Render free): the folder is erased on every
//     redeploy AND every time the sleeping instance wakes up, so everyone is
//     back to 0 XP and the leaderboard is empty.
//
// For the second case this module can copy the file to a free key-value store
// that speaks the Upstash Redis REST API (no extra dependency, plain fetch):
//   STORE_URL    https://<name>.upstash.io
//   STORE_TOKEN  the store's REST token
//   STORE_KEY    optional key name (default bash-arena-accounts)
// On start the file is restored from the store when it is missing on disk;
// afterwards every change is uploaded (at most once per 20 s) and once more on
// shutdown. Without STORE_URL nothing here runs.

const FILE = join(config.dataDir, 'accounts.json');
const URL_ = (process.env.STORE_URL ?? '').trim().replace(/\/+$/, '');
const TOKEN = (process.env.STORE_TOKEN ?? '').trim();
const KEY = encodeURIComponent((process.env.STORE_KEY ?? 'bash-arena-accounts').trim());
const UPLOAD_EVERY_MS = 20000;

export const backup = {
  enabled: URL_ !== '' && TOKEN !== '',
  restored: 0, // accounts brought back from the store at start
  lastOkAt: 0, // ms timestamp of the last successful upload
  failures: 0,
  lastError: '',
};

let uploadedTag = ''; // size-mtime of the file version that is already in the store

async function call(path: string, body?: string, timeoutMs = 8000): Promise<unknown> {
  const res = await fetch(`${URL_}/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`store answered ${res.status}`);
  return ((await res.json()) as { result?: unknown }).result;
}

const fileTag = (): string => {
  try { const st = statSync(FILE); return `${st.size}-${st.mtimeMs}`; } catch { return ''; }
};

/** Can accounts be written at all? (A wrongly mounted disk fails here, loudly, at start.) */
export function dataDirWritable(): boolean {
  try {
    mkdirSync(config.dataDir, { recursive: true });
    accessSync(config.dataDir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Bring accounts.json back from the store when this instance started with an
 * empty disk. Must finish before accounts are loaded. Never throws and never
 * waits longer than 8 s: a store that is down must not keep the game offline.
 */
export async function restoreAccounts(): Promise<void> {
  if (!backup.enabled) return;
  if (existsSync(FILE)) { uploadedTag = ''; return; } // the disk survived: it is the truth
  try {
    const raw = await call(`get/${KEY}`);
    if (typeof raw !== 'string' || raw === '') { log.info('backup.restore', { result: 'store-empty' }); return; }
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows)) throw new Error('stored value is not an account list');
    mkdirSync(config.dataDir, { recursive: true });
    writeFileSync(FILE + '.restore', raw);
    renameSync(FILE + '.restore', FILE);
    uploadedTag = fileTag();
    backup.restored = rows.length;
    backup.lastOkAt = Date.now();
    log.info('backup.restore', { result: 'ok', accounts: rows.length });
  } catch (e) {
    backup.failures++;
    backup.lastError = String((e as Error).message ?? e);
    log.error('backup.restore', { result: 'failed', err: e });
  }
}

let busy = false;
/** Upload accounts.json if it changed since the last upload. */
export async function uploadAccounts(timeoutMs = 8000): Promise<void> {
  if (!backup.enabled || busy) return;
  const tag = fileTag();
  if (tag === '' || tag === uploadedTag) return;
  busy = true;
  try {
    await call(`set/${KEY}`, readFileSync(FILE, 'utf8'), timeoutMs);
    uploadedTag = tag;
    backup.lastOkAt = Date.now();
    backup.lastError = '';
  } catch (e) {
    backup.failures++;
    backup.lastError = String((e as Error).message ?? e);
    log.warn('backup.upload', { result: 'failed', err: backup.lastError, failures: backup.failures });
  } finally {
    busy = false;
  }
}

export function startBackup() {
  if (!backup.enabled) return;
  setInterval(() => { void uploadAccounts(); }, UPLOAD_EVERY_MS).unref();
  log.info('backup.on', { store: new URL(URL_).host });
}
