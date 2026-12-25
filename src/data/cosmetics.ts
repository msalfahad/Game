import { store } from '../core/storage';
import { HEROES } from './characters';
import { dailyChallenge } from './daily';
import { DANCE_IDS } from '../net/protocol';

// The LOCKER: what a player owns and wears. For now it holds winner dances;
// caps, glasses and outfits are reserved kinds for the next round.
//
// Nothing here is bought. Every hero has its own dance from the start; the
// other dances are earned by playing (a daily streak, wins, a party win).
// What is owned and what each hero wears is saved on this device.

export type CosmeticKind = 'dance' | 'cap' | 'glasses' | 'outfit';
/** How an item is earned: from the start, an N-day daily streak, N games won, or a party won. */
export type Earn = ['free'] | ['streak', number] | ['wins', number] | ['party'];

export interface Cosmetic {
  /** For a dance: its id in src/data/dances.ts (a hero's own dance has the hero's key). */
  id: string;
  kind: CosmeticKind;
  name: string;
  /** The hero it fits, or 'all'. */
  hero: string;
  earn: Earn;
}

const SIGNATURE: Record<string, string> = {
  zip: 'Quick Sparks', rax: 'Shadow Twirl', luna: 'Moon Tide', ollie: 'Gear Shift',
  slam: 'Quake Stomp', rolo: 'Reboot Bounce', pix: 'Jester Hop', brutus: 'Iron Flex',
};
const dance = (id: string, name: string, earn: Earn): Cosmetic => ({ id, kind: 'dance', name, hero: 'all', earn });

export const COSMETICS: Cosmetic[] = [
  ...HEROES.map((h): Cosmetic => ({ id: h.key, kind: 'dance', name: SIGNATURE[h.key], hero: h.key, earn: ['free'] })),
  // The ids of these four are the ones the server accepts (DANCE_IDS).
  dance(DANCE_IDS[0], 'Starburst', ['streak', 3]),
  dance(DANCE_IDS[1], 'Sidewinder', ['streak', 7]),
  dance(DANCE_IDS[2], 'Thunder Clap', ['wins', 10]),
  dance(DANCE_IDS[3], 'Crown Spin', ['party']),
];

// --- what is saved ---------------------------------------------------------------
interface Locker {
  /** Ids of earned items (free ones are never stored). */
  own: string[];
  /** Hero key -> the dance it wears. */
  eq: Record<string, string>;
  /** Mini-games won and parties won on this device. */
  wins: number;
  party: number;
}
const KEY = 'ba-locker';
const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1e6, Math.max(0, Math.floor(v))) : 0);

/** The save is plain text on the device: anything missing, damaged or made up reads as "nothing yet". */
function load(): Locker {
  const l: Locker = { own: [], eq: {}, wins: 0, party: 0 };
  try {
    const j = JSON.parse(store.get(KEY) ?? '') as Partial<Locker> | null;
    if (j && typeof j === 'object') {
      if (Array.isArray(j.own)) l.own = COSMETICS.filter((c) => c.earn[0] !== 'free' && j.own!.includes(c.id)).map((c) => c.id);
      if (j.eq && typeof j.eq === 'object') for (const h of HEROES) if (typeof j.eq[h.key] === 'string') l.eq[h.key] = j.eq[h.key];
      l.wins = count(j.wins);
      l.party = count(j.party);
    }
  } catch { /* first run, or not ours */ }
  return l;
}
let locker = load();
const save = () => store.set(KEY, JSON.stringify(locker));

/** Read the save again (tests change it under the running game). */
export function reloadLocker() {
  locker = load();
}

export function owns(c: Cosmetic): boolean {
  return c.earn[0] === 'free' || locker.own.includes(c.id);
}

/** The dances a hero can wear: its own first, then the ones anybody can earn. */
export function dancesFor(heroKey: string): Cosmetic[] {
  return COSMETICS.filter((c) => c.kind === 'dance' && (c.hero === heroKey || c.hero === 'all'));
}

/** The dance this hero wears here: the chosen one while it is owned, else the hero's own. */
export function equippedDance(heroKey: string): string {
  const id = locker.eq[heroKey];
  return dancesFor(heroKey).some((c) => c.id === id && owns(c)) ? id : heroKey;
}

export function equipDance(heroKey: string, id: string) {
  const c = dancesFor(heroKey).find((x) => x.id === id);
  if (!c || !owns(c)) return;
  locker.eq[heroKey] = id;
  save();
}

/** What is sent to the server with the hero: an earned dance, or nothing for the hero's own. */
export function wireDance(heroKey: string): string {
  const id = equippedDance(heroKey);
  return id === heroKey ? '' : id;
}

/** The dance a seat shows: what the server passed on if it is a known one, else the hero's own. */
export function danceOf(heroKey: string, wire?: string): string {
  return wire && DANCE_IDS.includes(wire) ? wire : heroKey;
}

/** "3-day daily streak (1/3)" — how a locked item is earned, with how far the player is. */
export function earnText(c: Cosmetic): string {
  const [by, n = 1] = c.earn;
  const streak = dailyChallenge().streak;
  if (by === 'streak') return `Win the daily game ${n} days in a row (${Math.min(streak, n)}/${n})`;
  if (by === 'wins') return `Win ${n} games (${Math.min(locker.wins, n)}/${n})`;
  if (by === 'party') return 'Win a party';
  return '';
}

/**
 * Call when a result is shown to the player. Counts it, then hands out
 * whatever the numbers now earn. Returns the items that are new.
 */
export function recordResult(r: { win?: boolean; partyWin?: boolean } = {}): Cosmetic[] {
  if (r.win) locker.wins++;
  if (r.partyWin) locker.party++;
  const streak = dailyChallenge().streak;
  const got: Cosmetic[] = [];
  for (const c of COSMETICS) {
    if (owns(c)) continue;
    const [by, n = 1] = c.earn;
    if ((by === 'streak' && streak >= n) || (by === 'wins' && locker.wins >= n) || (by === 'party' && locker.party >= n)) {
      locker.own.push(c.id);
      got.push(c);
    }
  }
  if (r.win || r.partyWin || got.length) save();
  return got;
}
