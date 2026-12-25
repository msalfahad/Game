import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs';
import { writeFile, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PARTY_XP } from './protocol.js';

// Device-token accounts: sign in once with a username, get a private token
// the client stores; every later connection with that token is the same
// account. Email attach / recovery is a later upgrade — the token IS the
// credential for v1. Persisted to a JSON file (note: on free hosts with
// ephemeral disks this resets on redeploy — fine for playtesting).

export interface Account {
  id: string;
  token: string;
  name: string;
  xp: number;
  games: number;
  wins: number;
  /** Current consecutive party wins = first places (resets on any other place). Older saves lack it. */
  streak?: number;
  bestStreak?: number;
  createdAt: string;
}

const DATA_DIR = process.env.DATA_DIR ?? join(process.cwd(), 'server-data');
const FILE = join(DATA_DIR, 'accounts.json');

const TMP = FILE + '.tmp';
// Accounts that never finished a game are not worth disk space: they are kept
// in memory only (the client simply gets a fresh one after a restart) and
// dropped after a week, so a flood of hello packets cannot grow the file.
const UNPLAYED_TTL_MS = 7 * 24 * 3600 * 1000;
const MAX_UNPLAYED = 20000;

const byToken = new Map<string, Account>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let writing = false;
let dirty = false;

const isAccount = (a: unknown): a is Account =>
  !!a && typeof a === 'object' && typeof (a as Account).token === 'string' && typeof (a as Account).name === 'string';
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

export function loadAccounts() {
  try {
    if (existsSync(FILE)) {
      const arr: unknown = JSON.parse(readFileSync(FILE, 'utf8'));
      // Skip damaged rows instead of failing the whole load.
      for (const a of Array.isArray(arr) ? arr : []) {
        if (!isAccount(a)) continue;
        a.xp = num(a.xp); a.games = num(a.games); a.wins = num(a.wins);
        byToken.set(a.token, a);
      }
      console.log(`accounts: loaded ${byToken.size}`);
    }
  } catch (e) {
    console.error('accounts: load failed', e);
  }
}

const snapshot = () => JSON.stringify([...byToken.values()].filter((a) => a.games > 0));

/**
 * Persist soon. The write is asynchronous (it must not stall the 30 Hz game
 * loops of every running match) and atomic (temp file + rename), so a crash
 * mid-write cannot leave a truncated accounts file.
 */
function scheduleSave() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    if (writing) { scheduleSave(); return; }
    writing = true;
    dirty = false;
    try {
      await mkdir(DATA_DIR, { recursive: true });
      await writeFile(TMP, snapshot());
      await rename(TMP, FILE);
    } catch (e) {
      dirty = true;
      console.error('accounts: save failed', e);
    } finally {
      writing = false;
    }
  }, 2000);
}

/** Write pending changes right now (called on shutdown so a redeploy loses nothing). */
export function flushAccountsSync() {
  if (!dirty) return;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(TMP, snapshot());
    renameSync(TMP, FILE);
    dirty = false;
  } catch (e) {
    console.error('accounts: flush failed', e);
  }
}

/** Forget accounts that never finished a game: all past the TTL, or the oldest when over the cap. */
function pruneUnplayed() {
  const cutoff = Date.now() - UNPLAYED_TTL_MS;
  let unplayed = 0;
  for (const [token, a] of byToken) {
    if (a.games > 0) continue;
    if (Date.parse(a.createdAt) < cutoff) byToken.delete(token);
    else unplayed++;
  }
  if (unplayed <= MAX_UNPLAYED) return;
  // Map iteration is insertion order, so the first unplayed rows are the oldest.
  for (const [token, a] of byToken) {
    if (unplayed <= MAX_UNPLAYED) break;
    if (a.games === 0) { byToken.delete(token); unplayed--; }
  }
}
setInterval(pruneUnplayed, 10 * 60 * 1000).unref();

/** The name filter alone: '' when nothing printable is left. */
function cleanName(raw: unknown): string {
  // Letters, combining marks and digits of ANY script (Arabic, Hindi, CJK …)
  // plus _ - and space. The old ASCII-only filter erased non-Latin names
  // ("محمد" became "Basher1234"). Markup characters (< > & " ') stay excluded
  // because the client shows names inside HTML. Cut by code point so a
  // surrogate pair is never split.
  // Loophole fixes: NFKC folds look-alike forms (full-width "Ａｄｍｉｎ" -> "Admin");
  // the Hangul fillers are "letters" that draw nothing (a blank leaderboard
  // name); and a pile of combining marks (zalgo) drew over the rows around it.
  const clean = (typeof raw === 'string' ? raw.slice(0, 64) : '').normalize('NFKC').replace(/[\u115F\u1160\u3164\uFFA0]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, '').replace(/(\p{M}{3})\p{M}+/gu, '$1').replace(/^\p{M}+/u, '').replace(/\s+/g, ' ').trim();
  return Array.from(clean).slice(0, 16).join('').trim();
}
function sanitizeName(raw: unknown): string {
  return cleanName(raw) || 'Basher' + Math.floor(Math.random() * 9000 + 1000);
}

/** Resolve or create the account for a hello message (both fields are untrusted). */
export function hello(tokenRaw: unknown, nameRaw: unknown): Account {
  const token = typeof tokenRaw === 'string' && tokenRaw.length <= 64 ? tokenRaw : undefined;
  const name = typeof nameRaw === 'string' ? nameRaw : undefined;
  if (token) {
    const existing = byToken.get(token);
    if (existing) {
      // Only a real, different name renames the account (an empty or
      // all-symbol name must not replace it with a random "Basher1234").
      // (Same filter as a new account: the old ASCII-only one here silently
      // ignored a rename to an Arabic name.)
      const clean = name ? cleanName(name) : '';
      if (clean && clean !== existing.name) {
        existing.name = clean;
        if (existing.games > 0) scheduleSave();
      }
      return existing;
    }
  }
  const acc: Account = {
    id: randomUUID().slice(0, 8),
    token: randomUUID(),
    name: sanitizeName(name),
    xp: 0,
    games: 0,
    wins: 0,
    createdAt: new Date().toISOString(),
  };
  byToken.set(acc.token, acc);
  if (byToken.size % 500 === 0) pruneUnplayed();
  return acc; // not written to disk until this account finishes a game
}

/**
 * XP for one mini-game of a party (1 XP per party point scored). Only XP: games,
 * wins and the streak are counted once per PARTY, in recordParty().
 */
/** Walked out of a party that was under way: a party played and lost, no XP. */
export function recordForfeit(token: string) {
  const acc = byToken.get(token);
  if (!acc) return;
  acc.games++;
  acc.streak = 0;
  scheduleSave();
}

export function recordGameXp(token: string, xp: number) {
  const acc = byToken.get(token);
  if (!acc || !(xp > 0)) return;
  acc.xp += Math.round(xp);
  if (acc.games > 0) scheduleSave();
}

/**
 * A party is over. `place` is the final place (0 = first). Everyone gets XP by
 * place; the leaderboard "win" and the streak are for FIRST place only.
 * `ranked` false (a single game picked by a room's host) pays XP but does not
 * touch games / wins / streak. Returns the XP this call added.
 */
export function recordParty(token: string, place: number, ranked = true): number {
  const acc = byToken.get(token);
  if (!acc) return 0;
  const xp = PARTY_XP[place] ?? PARTY_XP[PARTY_XP.length - 1];
  acc.xp += xp;
  if (ranked) {
    acc.games++;
    if (place === 0) {
      acc.wins++;
      acc.streak = (acc.streak ?? 0) + 1;
      acc.bestStreak = Math.max(acc.bestStreak ?? 0, acc.streak);
    } else {
      acc.streak = 0;
    }
  }
  if (acc.games > 0) scheduleSave();
  return xp;
}

export interface BoardRow {
  name: string;
  wins: number;
  games: number;
  bestStreak: number;
  streak: number;
}

/** Public leaderboard: top players by wins (names + stats only, never tokens). */
export function leaderboard(n = 10): BoardRow[] {
  return [...byToken.values()]
    .filter((a) => a.games > 0)
    .sort((a, b) => b.wins - a.wins || (b.bestStreak ?? 0) - (a.bestStreak ?? 0) || a.games - b.games)
    .slice(0, n)
    .map((a) => ({
      name: a.name,
      wins: a.wins,
      games: a.games,
      bestStreak: a.bestStreak ?? 0,
      streak: a.streak ?? 0,
    }));
}
