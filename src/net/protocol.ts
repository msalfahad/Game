// Wire protocol shared with the server.
// KEEP IN SYNC with server/src/protocol.ts — same field names, same meanings.

export const TICK_RATE = 30;
export const INPUT_RATE = 30;
export const MAX_PLAYERS = 4;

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
  botFillInSec: number;
}

export type MatchMode = 'ffa' | '2v2';

export interface RoomPlayerInfo {
  name: string;
  heroKey: string;
  host: boolean;
  bot: boolean;
  team: number;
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
}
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
  ax: number;
  ay: number;
  jump?: boolean;
  ult?: boolean;
}

// [slot, x, z, vx, vz, y, lives, dead, freezeT, shieldT, cd, score, flags]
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
  ring: number;
  ack: number;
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

// --- Best-of-5 series (KEEP IN SYNC with server/src/protocol.ts) --------------
export const SERIES_GAMES = 5;
export const SERIES_WIN = 3;

export interface SeriesNextMsg {
  gameNum: number;
  ofN: number;
  nextGameId: string;
  mode: MatchMode;
  score: number[];
  players: MatchPlayerInfo[];
  inSec: number;
  lastRanking?: MatchEndMsg['ranking'];
  lastWinnerTeam?: number;
  tv?: number; // big screens watching this series
  room?: string; // party-room code this series belongs to (absent in quick play / on old servers)
  youSlot?: number; // only when sent to ONE returning player / screen: their seat (-1 = viewer)
}

export interface SeriesEndMsg {
  mode: MatchMode;
  score: number[];
  winnerTeam: number;
  standings: { slot: number; name: string; heroKey: string; team: number; wins: number }[];
  players: MatchPlayerInfo[];
  room?: string; // party-room code: the room returns to its lobby after the results
  lobbyInSec?: number; // seconds until that happens (unless everyone votes rematch first)
  youSlot?: number; // only when sent to ONE returning player / screen: their seat (-1 = viewer)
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
