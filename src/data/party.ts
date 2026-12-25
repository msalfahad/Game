import { GAMES } from './maps';
import { HEROES, type Hero } from './characters';
import { store } from '../core/storage';
import {
  PARTY_GAMES, PARTY_MAX_PER_WORLD, AFK_IDLE_SEC, AFK_IDLE_SLOW_SEC, AFK_SLOW_MECHANICS, pickPartyGames,
} from '../net/protocol';

// The PARTY: 5 different mini-games for 4 players, points by finishing place,
// top 3 on the podium. The rules themselves (points, how games are drawn, the
// final order, the AFK limits) live in ONE place that the client and the server
// share: src/net/protocol.ts (copied to server/src/protocol.ts). This file is
// the client's side of it: which games an OFFLINE party may draw, the timings
// of its screens, and the hero the player last chose.

export {
  PARTY_GAMES, PARTY_POINTS, PARTY_MAX_PER_WORLD, PARTY_XP, AFK_IDLE_SEC, AFK_IDLE_SLOW_SEC, AFK_WARN_SEC, AFK_MIN_ACTIVE_SEC,
  partyPoints, pickPartyGames, rankParty, worldOf,
} from '../net/protocol';

/** Seconds the HOW TO PLAY card stays up before each game of an offline party (the server uses the same 8 s). */
export const CARD_SEC = 8;
/** Seconds the quick result stays up after each game of an offline party: the length of the victory parade it is drawn over (the server uses 5 s). */
export const RESULT_SEC = 6;
/** How long PLAY waits for the online server before it starts the same party against bots. */
export const ONLINE_TRY_MS = 2200;

/** Easy games (one stick, at most one button): a first-time player's party opens with one of these. */
export const STARTER_GAMES = ['classic-2', 'classic-3', 'classic-5', 'frost-1', 'classic-1', 'pirate-3'];

/**
 * The 5 games of an offline party: any of the 33, no repeats, at most 2 from
 * the same world. `starter` = the player has never played: the first game is an
 * easy one.
 */
export function pickOfflineGames(starter = false): string[] {
  const games = pickPartyGames(GAMES.map((g) => g.id), PARTY_GAMES, PARTY_MAX_PER_WORLD);
  if (starter && !STARTER_GAMES.includes(games[0])) {
    // Swap an easy game in at the front; keep the rest of the draw valid.
    const rest = games.slice(1);
    const easy = pickPartyGames(STARTER_GAMES.filter((id) => !rest.includes(id)), 1, 1)[0];
    if (easy) return pickPartyGames([easy, ...rest, ...GAMES.map((g) => g.id)], PARTY_GAMES, PARTY_MAX_PER_WORLD, () => 0.999999);
  }
  return games;
}

/** Idle limit (seconds) for a game: longer where standing still for a while is normal play. */
export function afkLimitFor(mechanic: string): number {
  return AFK_SLOW_MECHANICS.includes(mechanic) ? AFK_IDLE_SLOW_SEC : AFK_IDLE_SEC;
}

// --- the hero the player last chose (PLAY uses it without asking again) ----------
const HERO_KEY = 'ba-hero';
export function lastHero(): Hero {
  const key = store.get(HERO_KEY);
  return HEROES.find((h) => h.key === key) ?? HEROES[0];
}
export function rememberHero(h: Hero) {
  store.set(HERO_KEY, h.key);
}

/** Three different rivals for an offline party, in random order. */
export function pickRivals(hero: Hero): Hero[] {
  const rivals = HEROES.filter((h) => h.key !== hero.key);
  for (let i = rivals.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rivals[i], rivals[j]] = [rivals[j], rivals[i]];
  }
  return rivals.slice(0, 3);
}
