// Wire protocol shared with the client.
// KEEP IN SYNC with src/net/protocol.ts in the client — same field names,
// same meanings. Kept as a copied file (not an import) so the server deploys
// standalone.

export const TICK_RATE = 30; // server simulation + broadcast Hz
export const INPUT_RATE = 30; // client input send Hz
export const MAX_PLAYERS = 4;

// Online game pools. 2v2 sticks to team-friendly pushout arenas; free-for-all
// mixes in the hockey rinks.
export const ONLINE_GAMES_2V2 = ['classic-1', 'wild-1'];
export const ONLINE_GAMES_FFA = ['classic-1', 'wild-1', 'frost-1', 'inferno-1'];

export interface HelloMsg {
  token?: string;
  name?: string;
  tv?: boolean; // TV mode: sign in as a big-screen viewer (no account, no seat)
  sid?: string; // random id of this browser tab (kept across a reload of the same tab)
  resume?: boolean; // this client was in a series: give it its seat back if it is still held
}
export interface WelcomeMsg {
  token: string;
  id: string;
  name: string;
  xp: number;
  games: number;
  wins: number;
  features?: string[]; // server capabilities, e.g. 'tv' (absent on old servers)
  lanUrl?: string; // TV on localhost only: the server's home-network address, for the QR
  resumed?: boolean; // the seat this player held before a drop / reload is theirs again (series messages follow)
}

export interface QueueUpdateMsg {
  count: number;
  needed: number;
  botFillInSec: number; // -1 = no timer running
}

export type MatchMode = 'ffa' | '2v2';

export interface RoomPlayerInfo {
  name: string;
  heroKey: string;
  host: boolean;
  bot: boolean;
  team: number; // 0 | 1 (used in 2v2)
  you?: boolean;
}
export interface RoomUpdateMsg {
  code: string;
  mode: MatchMode;
  gameId: string; // 'random' or a catalog id chosen by the host
  players: RoomPlayerInfo[];
  tv?: number; // big screens watching this room (TV mode)
  // 'lobby' = waiting for START; 'series' = a best-of-5 is running (a late joiner waits for the next game).
  phase?: 'lobby' | 'series';
}

export interface MatchPlayerInfo {
  slot: number;
  name: string;
  heroKey: string;
  bot: boolean;
  team: number;
  /** A bot is playing this seat for a human: the name of that player (AFK-removed, or away and held). */
  forName?: string;
  /** The seat is held for its owner, who dropped and may come back (a bot plays meanwhile). */
  away?: boolean;
  /** The winner dance this player wears, when it is not the hero's own: one of DANCE_IDS. Bots never have one. */
  dance?: string;
}

/**
 * The winner dances a player can earn and wear on any hero (the client's locker
 * decides who owns which: src/data/cosmetics.ts). Sent with the hero; anything
 * else is ignored and the seat shows the hero's own dance.
 */
export const DANCE_IDS = ['star', 'side', 'clap', 'crown'];
export interface MatchStartMsg {
  gameId: string;
  mode: MatchMode;
  players: MatchPlayerInfo[];
  youSlot: number; // -1 for a TV-mode viewer (no seat)
  duration: number;
  resume?: boolean; // joining a game that is already running (reconnect, or a TV re-attaching)
  tv?: number; // big screens watching (phones then leave the music to the TV)
  gameNum?: number; // 1..5 within the series: tells a returning player whether it is still the game they left
}

export interface InputMsg {
  seq: number;
  // Hockey paddles send an absolute target position (0..1) instead of axes.
  pos?: number;
  ax: number; // -1..1
  ay: number;
  jump?: boolean;
  ult?: boolean;
}

// Per-player state: [slot, x, z, vx, vz, y, lives, dead, freezeT, shieldT, cd, score, flags]
// `lives` doubles as HP in throw-fights and points in hockey; `score` carries
// gems/tiles/gates/survival-seconds; flags bit0 = holding a throwable.
export type PlayerState = [number, number, number, number, number, number, number, number, number, number, number, number, number];

export interface SimEvent {
  t: 'ult' | 'fall' | 'out' | 'goal' | 'power' | 'pick' | 'hit';
  slot: number;
  // Perk kind for 'power' events in Snowball Smash: 4=shoes, 5=zap, 6=shield.
  k?: number;
}

// Synced world entity: [id, type, x, z, y, extra]
export const ET = { LOOT: 0, TARGET: 1, ITEM: 2, MISSILE: 3, LOG: 4 } as const;
export type EntityState = [number, number, number, number, number, number];

export interface StateMsg {
  tick: number;
  timeLeft: number;
  ring: number; // current ring radius
  ack: number; // last input seq the server has applied for YOU
  players: PlayerState[];
  events: SimEvent[];
  // Hockey-only channel: paddle positions (0..1 per slot), points per slot,
  // and pucks as [x, z, y, powered].
  hockey?: { pos: number[]; pts: number[]; balls: [number, number, number, number][] };
  // Free-roam channels: world entities, tile grid (paint owners / breaktile
  // states), laser beam angles, and a mechanic-specific scalar (wind angle,
  // conveyor direction).
  entities?: EntityState[];
  tiles?: number[];
  beams?: number[];
  aux?: number;
}

export interface MatchEndMsg {
  mode: MatchMode;
  winnerTeam: number; // -1 in FFA
  scoreLabel: string; // 'lives' | 'pts'
  ranking: { slot: number; name: string; heroKey: string; lives: number; dead: boolean; team: number }[];
}

// --- The PARTY (round 4; it replaces the best-of-5 series) -----------------------
// One party = PARTY_GAMES different mini-games for 4 seats. Every game is played
// (nothing stops early); each game pays points by finishing place and the party
// is decided on total points. The wire events keep their old names (series:next
// = the HOW TO PLAY card before a game, series:end = the final podium) so older
// clients still follow along; `party:result` is the quick result after a game.
//
// EVERYTHING below up to "end of party rules" is the single place for the party
// rules. KEEP IN SYNC between server/src/protocol.ts and src/net/protocol.ts.

/** Mini-games in one party. */
export const PARTY_GAMES = 5;
/** Points for finishing a mini-game 1st, 2nd, 3rd, 4th. */
export const PARTY_POINTS = [10, 6, 3, 1];
/** At most this many of a party's games come from the same world. */
export const PARTY_MAX_PER_WORLD = 2;
/** XP for finishing the whole party 1st, 2nd, 3rd, 4th (on top of 1 XP per point scored). */
export const PARTY_XP = [60, 40, 25, 15];
/** Seconds without any input, while the hero is alive and the game is live, before the seat goes to a bot. */
export const AFK_IDLE_SEC = 20;
/** Same, for games where standing still for a while is normal play (hiding, waiting for a cue). */
export const AFK_IDLE_SLOW_SEC = 40;
/** Mechanics that get the longer limit. */
export const AFK_SLOW_MECHANICS = ['breaktiles', 'chase', 'maze', 'hotpotato', 'musicalchairs'];
/** The "are you still there?" prompt appears this many seconds before the limit. */
export const AFK_WARN_SEC = 8;
/** A game shorter than this (seconds of live play) is never held against a player as "fully idle". */
export const AFK_MIN_ACTIVE_SEC = 3;

/** Old names, kept for code that still imports them. */
export const SERIES_GAMES = PARTY_GAMES;

/** World of a game id: "frost-3" → "frost". */
export function worldOf(gameId: string): string {
  const i = gameId.lastIndexOf('-');
  return i > 0 ? gameId.slice(0, i) : gameId;
}

/**
 * Draw the games of one party from `pool` (game ids): no repeats, at most
 * `maxPerWorld` from one world. If the pool cannot satisfy that (a tiny pool),
 * the world limit is relaxed first, and only then are games repeated.
 */
export function pickPartyGames(pool: string[], n = PARTY_GAMES, maxPerWorld = PARTY_MAX_PER_WORLD, rnd: () => number = Math.random): string[] {
  const bag = [...new Set(pool)];
  for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; }
  const picks: string[] = [];
  const perWorld = new Map<string, number>();
  const take = (limit: number) => {
    for (const id of bag) {
      if (picks.length >= n) return;
      if (picks.includes(id)) continue;
      const w = worldOf(id);
      if ((perWorld.get(w) ?? 0) >= limit) continue;
      picks.push(id);
      perWorld.set(w, (perWorld.get(w) ?? 0) + 1);
    }
  };
  take(maxPerWorld);
  take(Infinity);
  for (let i = 0; picks.length < n && bag.length > 0; i++) picks.push(bag[i % bag.length]);
  return picks;
}

/** Points for a finishing place (0 = first). */
export function partyPoints(place: number): number {
  return PARTY_POINTS[place] ?? 0;
}

/**
 * Final order of a party: most points, then most 1st places, then the better
 * finish in the last game. `lastOrder` = ids in the last game's finishing order.
 * Works on seat numbers (free-for-all) and on team numbers (2 v 2) alike.
 */
export function rankParty(points: number[], firsts: number[], lastOrder: number[]): number[] {
  const last = (i: number) => { const k = lastOrder.indexOf(i); return k < 0 ? 99 : k; };
  return points.map((_, i) => i).sort((a, b) =>
    (points[b] ?? 0) - (points[a] ?? 0) || (firsts[b] ?? 0) - (firsts[a] ?? 0) || last(a) - last(b) || a - b);
}
// --- end of party rules -----------------------------------------------------------

export interface SeriesNextMsg {
  gameNum: number; // 1-based index of the upcoming game
  ofN: number;
  nextGameId: string;
  mode: MatchMode;
  score: number[]; // games WON (1st places) per slot (free-for-all) or per team (2 v 2)
  players: MatchPlayerInfo[];
  inSec: number; // countdown before the game starts
  lastRanking?: MatchEndMsg['ranking']; // omitted before game 1
  lastWinnerTeam?: number;
  tv?: number; // big screens watching this series
  room?: string; // party-room code this series belongs to (absent in quick play / on old servers)
  youSlot?: number; // only when sent to ONE returning player / screen: their seat (-1 = viewer)
  // --- party ---
  points?: number[]; // party points so far, per slot (free-for-all) or per team (2 v 2)
  afk?: number[]; // slots that were fully idle in the last game: they must confirm "still there" before this countdown ends
}

/** `party:result` — the quick result after each mini-game: who finished where and the points it paid. */
export interface PartyResultMsg {
  gameNum: number;
  ofN: number;
  gameId: string;
  mode: MatchMode;
  /** Finishing order. `pts` = points this game paid that seat (2 v 2: its team); `label` = the game's own score text. */
  ranking: { slot: number; name: string; heroKey: string; team: number; pts: number; label: string }[];
  winnerTeam: number; // -1 in free-for-all
  points: number[]; // party totals after this game (per slot, or per team in 2 v 2)
  players: MatchPlayerInfo[];
  inSec: number; // seconds until the next card (or the podium after the last game)
  last: boolean; // this was the final game: the podium follows
  youSlot?: number; // only when sent to ONE returning player / screen
}

export interface SeriesEndMsg {
  mode: MatchMode;
  score: number[]; // games won, per slot / team
  winnerTeam: number; // FFA: -1, 2v2: 0 | 1
  /** Final order (best first). `wins` = games won; `points` = party points; `xp` = XP earned in this party. */
  standings: { slot: number; name: string; heroKey: string; team: number; wins: number; points?: number; xp?: number }[];
  players: MatchPlayerInfo[];
  room?: string; // party-room code: the room returns to its lobby after the results
  lobbyInSec?: number; // seconds until that happens (unless everyone votes rematch first)
  youSlot?: number; // only when sent to ONE returning player / screen: their seat (-1 = viewer)
  points?: number[]; // party totals, per slot / team
  games?: number; // how many games this party had (1 = the host picked a single game)
}

export interface ReactionShowMsg { slot: number; emoji: string; }
export interface RematchUpdateMsg { votedSlots: number[]; humanSlots: number[]; }

// --- TV mode (KEEP IN SYNC, both protocol files) -------------------------------
// A big screen signs in with hello{tv:true}, then `tv:create` (ack: room code) or
// `tv:join` (ack: TvJoinAck). It receives room:update, series:*, match:start with
// youSlot -1, state and match:end like a player, but never holds a seat.
export interface TvJoinAck { ok: boolean; code?: string; reason?: 'not_found' | 'full'; live?: boolean; /* a series is running: its messages follow */ }
/** Sent to a screen when the series it was watching closed because every player left. */
export interface TvClosedMsg { reason: 'empty'; }

// --- Round 2: seats that survive a drop, rooms that last all evening -------------
// Server features announced in welcome.features:
//  'resume' — a dropped / reloaded player gets the same seat back: hello{resume:true}
//             → welcome.resumed, then series:next / match:start{resume:true} / series:end.
//  'rooms2' — a party room keeps its code for the whole evening: it returns to its
//             lobby after a series, late joiners take a bot seat at the next game,
//             and a TV can re-attach to a running series with tv:join.
//  'ping'   — `net:ping` is answered through its acknowledgement (round-trip time).
// New client → server events: `room:lobby` (results screen → back to the party
// room for everyone), `net:ping`.

// --- Round 4: the party, AFK seats (KEEP IN SYNC, both protocol files) ------------
// welcome.features gains 'party'. New server → client events:
//  `party:result` (PartyResultMsg) after every mini-game;
//  `seat:update`  (SeatUpdateMsg) when a bot takes a seat over or its owner returns;
//  `afk:warn`     (AfkWarnMsg) "are you still there?" — any input, or `afk:here`, answers it;
//  `afk:removed`  (AfkRemovedMsg) this player was idle: a bot has the seat, they are out of the party;
//  `series:closed` the party this socket sat in went on without it (it did not tap PLAY AGAIN in time).
// New client → server event: `afk:here` (the player tapped "I am here").
export interface SeatUpdateMsg {
  players: MatchPlayerInfo[];
  slot: number;
  kind: 'afk' | 'away' | 'back' | 'left';
  name: string; // the human this is about
}
export interface AfkWarnMsg { sec: number; /* seconds left to react */ }
export interface AfkRemovedMsg { reason: 'idle' | 'noconfirm'; }
