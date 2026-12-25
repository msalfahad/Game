import type { Socket } from 'socket.io';
import { MatchSim, type GameSim, type MatchSeat } from './sim.js';
import { HockeySim } from './hockeysim.js';
import { FreeSim } from './freesim.js';
import { onlineGame, poolFor } from './catalog.js';
import { recordForfeit, recordGameXp, recordParty, type Account } from './accounts.js';
import { HEROES } from './heroes.js';
import { cleanInput, cleanRoomCode, cleanShortText, teamWinner, tieOrder } from './guard.js';
import {
  MAX_PLAYERS, PARTY_GAMES, PARTY_MAX_PER_WORLD, DANCE_IDS, AFK_IDLE_SEC, AFK_IDLE_SLOW_SEC, AFK_SLOW_MECHANICS, AFK_WARN_SEC, AFK_MIN_ACTIVE_SEC,
  partyPoints, pickPartyGames, rankParty,
  type MatchEndMsg, type MatchMode, type MatchPlayerInfo, type MatchStartMsg,
  type QueueUpdateMsg, type RematchUpdateMsg, type RoomUpdateMsg, type PartyResultMsg, type SeatUpdateMsg,
  type InputMsg, type SeriesEndMsg, type SeriesNextMsg, type StateMsg, type TvJoinAck,
} from './protocol.js';

// Party rooms (4-letter codes) + the PLAY queue. Both feed a PARTY: 5 different
// random games for 4 seats, ALL of them played, points by finishing place
// (PARTY_POINTS), a HOW TO PLAY card with a countdown before each game, a quick
// result after it and a podium at the end. Empty seats are bots. (The state and
// the wire events are still called "series" — see protocol.ts.)
//
// Round 4:
//  - POINTS, NOT "FIRST TO 3". Every game pays 10 / 6 / 3 / 1; the party never
//    stops early. Ties: more 1st places, then the last game's result.
//  - AFK. A connected player who gives no input for AFK_IDLE_SEC of live play
//    (hero alive, game running) — or who does not answer the "still there?"
//    prompt on the card after a fully idle game — loses the seat to a bot that
//    keeps the points; the player is told and is out of the party. A player
//    whose CONNECTION dropped is not idle: the seat is held as before.
//
// Round 2:
//  - SEAT RECLAIM. A player whose connection drops (phone locked, page reloaded,
//    Wi-Fi blip) keeps their seat: a bot plays it meanwhile, and the same account
//    token gets it back with hello{resume:true} — mid-game, in the countdown or
//    on the results screen. Leaving on purpose (LEAVE / FIND NEW GAME) frees it.
//  - ROOMS THAT LAST. A party room keeps its code for the whole evening: it stays
//    open while its series runs and returns to its lobby afterwards. Someone who
//    joins while a series is running takes over a bot seat at the next game.
//  - A TV can attach to (or come back to) a room whose series is already running.

const num = (v: string | undefined, d: number) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : d);
const QUEUE_BOT_FILL_SEC = 5; // a lone player is in a match within seconds — an empty-feeling lobby kills a party game
/** HOW TO PLAY card + countdown before each game (reading time for move / goal / win / tip). */
const CARD_SEC = num(process.env.BA_CARD_SEC, 8);
/** The quick result after each game (and before the podium). */
const GAME_RESULT_SEC = num(process.env.BA_GAME_RESULT_SEC, 5);
/** Idle limit in seconds (0 switches the AFK watch off — used by tests whose fake players never send input). */
const AFK_SEC = num(process.env.BA_AFK_SEC, AFK_IDLE_SEC);
/** The idle clock starts this long after a game began (the phones are still building the scene). */
const AFK_GRACE_MS = 3000;
/** PLAY AGAIN outside a room: once somebody voted, the others get this long; then the voters go on without them. */
const REMATCH_WAIT_SEC = num(process.env.BA_REMATCH_WAIT_SEC, 15);
// A player whose client goes silent (phone call, app switch, dead link) must
// not keep running on their last stick position: after this long without an
// input packet the held direction is released. Clients send at 30 Hz.
const STALE_INPUT_MS = 400;
// Watchdog for a game whose sim crashed or got stuck: no snapshot for
// SIM_STALL_MS, or still running GAME_OVERRUN_SEC after its planned duration,
// ends that one game so the series (and every other room) carries on.
const GAME_OVERRUN_SEC = 20;
const SIM_STALL_MS = 3000;
const MAX_SCREENS = 2; // TV-mode viewers per room (big screens, never seated)
// The three waits below can be shortened for tests through the environment.
/** With nobody connected, a series plays on (bots) this long for a dropped player to come back. */
const HOLD_EMPTY_SEC = num(process.env.BA_HOLD_SEC, 45);
/** A room emptied by dropped connections keeps its code this long (TV reload, router blip). */
const ROOM_GRACE_SEC = num(process.env.BA_ROOM_GRACE_SEC, 90);
/** A party room shows the series results this long, then returns to its lobby. */
const RESULTS_SEC = num(process.env.BA_RESULTS_SEC, 30);

interface SeriesState {
  seats: MatchSeat[];
  /** Account token that owns each seat — kept while its socket is away, so the seat can be reclaimed. Null = a plain bot seat. */
  owners: (string | null)[];
  mode: MatchMode;
  gameIds: string[];
  index: number;                // which game (0-based)
  score: number[];             // games won (1st places) per slot (FFA) or per team (2v2)
  points: number[];            // party points per slot (FFA) or per team (2v2)
  lastOrder: number[];         // slots (FFA) / teams (2v2) in the last game's finishing order: the final tie-break
  xp: number[];                // XP earned in this party, per slot
  /** The host of a room picked one specific game: a 1-game party that does not count for the leaderboard. */
  single: boolean;
  sim: GameSim | null;
  // countdown = the HOW TO PLAY card before a game; result = the quick result after one.
  phase: 'countdown' | 'playing' | 'result' | 'ended';
  timer: ReturnType<typeof setTimeout> | null;
  rematch: Set<number>;        // slots that voted to rematch
  watchdog?: ReturnType<typeof setInterval> | null; // ends a game whose sim stalled or overran
  /** The party room this series belongs to (null = quick play). Its TV screens watch the series. */
  room: Room | null;
  // What a returning player / re-attaching TV needs to be shown right now.
  deadline: number;                                   // when the running countdown ends (ms)
  next: SeriesNextMsg | null;                         // the countdown on screen (null in the gap before the results)
  game: { gameId: string; duration: number } | null;  // the game being played
  lastEnd: SeriesEndMsg | null;                       // the results on screen
  result: PartyResultMsg | null;                      // the per-game result on screen
  // --- AFK watch (per slot) ---
  startedAt: number;            // when the running game started (ms)
  idleMs: number[];             // live play since the last input
  gaveInput: boolean[];         // any input at all in this game
  warned: boolean[];            // the "still there?" warning is showing
  lastPos: number[];            // hockey: last paddle target, to tell a moved paddle from a resting one
  afkAsk: Set<number>;          // slots that must confirm on the current card
  afkName: (string | null)[];   // seat taken from an idle player: their name ("playing for …")
  rematchTimer: ReturnType<typeof setTimeout> | null; // PLAY AGAIN: go on without the players who did not answer
  emptyTimer: ReturnType<typeof setTimeout> | null;   // nobody connected: closes the series after HOLD_EMPTY_SEC
  lobbyTimer: ReturnType<typeof setTimeout> | null;   // room series: back to the lobby RESULTS_SEC after the results
}

interface Session {
  socket: Socket;
  account: Account;
  heroKey: string;
  dance: string; // the winner dance sent with the hero: one of DANCE_IDS, or '' for the hero's own
  team: number; // 0 | 1, used when the room is in 2v2 mode
  roomCode: string | null;
  inQueue: boolean;
  match: GameSim | null;
  series: SeriesState | null;
  spectator: boolean; // TV-mode screen: can watch rooms, can never be seated
  sid: string; // browser-tab id from hello (same tab re-connecting replaces its old session)
}

interface Room {
  code: string;
  hostId: string; // socket id
  hostToken: string; // the host's account: a host who drops and comes back is host again
  members: string[]; // socket ids, insertion order
  mode: MatchMode;
  gameId: string; // 'random' or a catalog id
  series: SeriesState | null; // the best-of-5 being played (null = in the lobby)
  spectators: string[]; // TV-mode screens attached to this room (not members)
  closeTimer: ReturnType<typeof setTimeout> | null; // an emptied room waiting out ROOM_GRACE_SEC
}

export class Lobby {
  private sessions = new Map<string, Session>();
  private rooms = new Map<string, Room>();
  private live = new Set<SeriesState>(); // every series that is not disposed
  private queue: string[] = [];
  private queueTimer: ReturnType<typeof setTimeout> | null = null;
  private queueDeadline = 0;
  /** Last accepted input per socket, to release a held stick when a client goes silent. */
  private lastInputs = new Map<string, { msg: InputMsg; at: number; stale: boolean }>();

  constructor() {
    setInterval(() => {
      try { this.releaseStaleInputs(); } catch (e) { console.error('[lobby] stale-input sweep failed', e); }
      try { this.afkSweep(); } catch (e) { console.error('[lobby] afk sweep failed', e); }
    }, 100).unref();
  }

  addSession(socket: Socket, account: Account, spectator = false, sid = '') {
    this.sessions.set(socket.id, {
      socket,
      account,
      heroKey: HEROES[0].key,
      dance: '',
      team: 0,
      roomCode: null,
      inQueue: false,
      match: null,
      series: null,
      spectator,
      sid,
    });
  }

  setHero(socketId: string, heroKey: unknown, dance?: unknown) {
    const s = this.sessions.get(socketId);
    if (!s || typeof heroKey !== 'string') return;
    if (s.series) return; // the hero is fixed for the length of a series
    if (HEROES.some((h) => h.key === heroKey)) s.heroKey = heroKey;
    // The dance comes from the player's device: only a known id is kept, anything else means the hero's own dance.
    s.dance = typeof dance === 'string' && DANCE_IDS.includes(dance) ? dance : '';
    if (s.roomCode) this.broadcastRoom(s.roomCode);
  }

  /** The connection is gone (not a deliberate leave): the player's seat is held for them. */
  disconnect(socketId: string) {
    const s = this.sessions.get(socketId);
    if (!s) return;
    this.leaveQueue(socketId);
    if (s.series) this.detachFromSeries(socketId, s.series, true);
    this.leaveRoom(socketId, true);
    this.sessions.delete(socketId);
    this.lastInputs.delete(socketId);
  }

  // --- seat reclaim -------------------------------------------------------------
  /**
   * The same browser tab signing in again (a reload, or a re-connect the server
   * has not noticed yet): its old connection is retired first, which leaves the
   * seat held for the new one. Returns the retired socket so the caller can close it.
   */
  retireSameTab(token: string, sid: string, exceptId: string): Socket | null {
    if (!sid) return null;
    for (const [id, s] of this.sessions) {
      if (id === exceptId || s.spectator || s.sid !== sid || s.account.token !== token) continue;
      const sock = s.socket;
      this.disconnect(id);
      return sock;
    }
    return null;
  }

  /**
   * Give this (freshly signed-in) session the seat its account was holding in a
   * running series. Bookkeeping only — call afterResume() once the welcome has
   * been sent, so the client learns `resumed` before the series messages arrive.
   */
  resume(socketId: string, only?: SeriesState): boolean {
    const s = this.sessions.get(socketId);
    if (!s || s.spectator || s.series || s.match) return false;
    const token = s.account.token;
    // Newest series first: an older one may still hold a seat this player gave up on.
    for (const state of only ? [only] : [...this.live].reverse()) {
      const slot = state.owners.findIndex((o, i) => o === token && !state.seats[i].socketId);
      if (slot < 0) continue;
      this.leaveQueue(socketId);
      this.leaveRoom(socketId);
      const seat = state.seats[slot];
      seat.socketId = socketId;
      s.series = state;
      s.heroKey = seat.heroKey;
      s.dance = seat.dance ?? '';
      s.team = seat.team;
      if (state.emptyTimer) { clearTimeout(state.emptyTimer); state.emptyTimer = null; }
      const room = state.room && this.rooms.get(state.room.code) === state.room ? state.room : null;
      if (room) {
        room.members.push(socketId);
        s.roomCode = room.code;
        if (token === room.hostToken || !room.members.includes(room.hostId)) room.hostId = socketId;
        if (room.closeTimer) { clearTimeout(room.closeTimer); room.closeTimer = null; }
      }
      if (state.phase === 'playing' && state.sim) {
        try { state.sim.takeSeat(slot, socketId); s.match = state.sim; } catch (e) { console.error('[lobby] takeSeat failed', e); }
      }
      // Back from a drop: a fresh idle clock, and no "still there?" question left over.
      this.resetIdle(state, slot);
      state.gaveInput[slot] = true; // coming back IS a sign of life: no question after this game
      state.afkAsk.delete(slot);
      this.seatChanged(state, slot, 'back', seat.name);
      return true;
    }
    return false;
  }

  /** Second half of resume(): show the returning player where the series is right now. */
  afterResume(socketId: string) {
    const s = this.sessions.get(socketId);
    const state = s?.series;
    if (!s || !state) return;
    if (s.roomCode) this.broadcastRoom(s.roomCode);
    this.sendPhase(s, state, this.slotOf(state, socketId));
    if (state.phase === 'ended') this.checkRematch(state);
  }

  /** Bring one socket up to date with a series that is already under way. */
  private sendPhase(sess: Session, state: SeriesState, slot: number) {
    const tv = this.screens(state).length;
    if (state.phase === 'playing' && state.sim && state.game) {
      const msg: MatchStartMsg = { gameId: state.game.gameId, mode: state.mode, youSlot: slot, duration: state.game.duration, players: this.playersInfo(state), resume: true, tv, gameNum: state.index + 1 };
      sess.socket.emit('match:start', msg);
    } else if (state.phase === 'countdown' && state.next) {
      sess.socket.emit('series:next', { ...this.nextNow(state), youSlot: slot });
    } else if (state.phase === 'result' && state.result) {
      sess.socket.emit('party:result', { ...state.result, players: this.playersInfo(state), youSlot: slot, inSec: Math.max(1, Math.round((state.deadline - Date.now()) / 1000)) });
    } else if (state.phase === 'ended' && state.lastEnd) {
      sess.socket.emit('series:end', { ...state.lastEnd, players: this.playersInfo(state), youSlot: slot });
      sess.socket.emit('rematch:update', { votedSlots: [...state.rematch], humanSlots: this.humanSlots(state) } as RematchUpdateMsg);
    }
    // Otherwise: a gap between two screens — the next message follows by itself.
  }

  /** The countdown message as it stands now (current seats, time left). */
  private nextNow(state: SeriesState): SeriesNextMsg {
    return {
      ...state.next!, players: this.playersInfo(state), tv: this.screens(state).length, afk: [...state.afkAsk],
      inSec: Math.max(1, Math.round((state.deadline - Date.now()) / 1000)),
    };
  }

  // --- quick play -----------------------------------------------------------
  joinQueue(socketId: string) {
    const s = this.sessions.get(socketId);
    if (!s || s.inQueue || s.match || s.spectator) return;
    // Still seated in a series (intermission / results)? Leave it first — one
    // client must never be in two series at once.
    this.leaveRoom(socketId);
    if (s.series) this.detachFromSeries(socketId, s.series, false);
    s.inQueue = true;
    this.queue.push(socketId);
    if (this.queue.length >= MAX_PLAYERS) {
      const four = this.queue.splice(0, MAX_PLAYERS);
      this.startSeries(four);
      this.updateQueueTimer();
    } else if (!this.queueTimer) {
      this.queueDeadline = Date.now() + QUEUE_BOT_FILL_SEC * 1000;
      this.queueTimer = setTimeout(() => {
        this.queueTimer = null;
        if (this.queue.length > 0) this.startSeries(this.queue.splice(0, MAX_PLAYERS));
      }, QUEUE_BOT_FILL_SEC * 1000);
    }
    this.broadcastQueue();
  }

  leaveQueue(socketId: string) {
    const s = this.sessions.get(socketId);
    if (!s || !s.inQueue) return;
    s.inQueue = false;
    this.queue = this.queue.filter((id) => id !== socketId);
    this.updateQueueTimer();
    this.broadcastQueue();
  }

  private updateQueueTimer() {
    if (this.queue.length === 0 && this.queueTimer) {
      clearTimeout(this.queueTimer);
      this.queueTimer = null;
    }
  }

  private broadcastQueue() {
    const secLeft = this.queueTimer ? Math.max(0, Math.round((this.queueDeadline - Date.now()) / 1000)) : -1;
    const msg: QueueUpdateMsg = { count: this.queue.length, needed: MAX_PLAYERS, botFillInSec: secLeft };
    for (const id of this.queue) this.sessions.get(id)?.socket.emit('queue:update', msg);
  }

  // --- party rooms ----------------------------------------------------------
  private newRoom(hostId: string, hostToken: string, members: string[], spectators: string[]): Room {
    let code = '';
    do {
      code = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join('');
    } while (this.rooms.has(code));
    const room: Room = { code, hostId, hostToken, members, mode: 'ffa', gameId: 'random', series: null, spectators, closeTimer: null };
    this.rooms.set(code, room);
    return room;
  }

  createRoom(socketId: string): string | null {
    const s = this.sessions.get(socketId);
    if (!s || s.match || s.spectator) return null;
    this.leaveQueue(socketId);
    this.leaveRoom(socketId);
    if (s.series) this.detachFromSeries(socketId, s.series, false);
    const room = this.newRoom(socketId, s.account.token, [socketId], []);
    s.roomCode = room.code;
    s.team = 0;
    this.broadcastRoom(room.code);
    return room.code;
  }

  // --- TV mode (big-screen viewers) -------------------------------------------
  /** A TV opens an empty room and watches it. The first phone to join becomes the host. */
  createTvRoom(socketId: string): string | null {
    const s = this.sessions.get(socketId);
    if (!s || !s.spectator) return null;
    this.leaveRoom(socketId);
    const room = this.newRoom('', '', [], [socketId]);
    s.roomCode = room.code;
    this.broadcastRoom(room.code);
    return room.code;
  }

  /**
   * A TV attaches to a party room: phone-first, or a TV coming back after a
   * reload / lost connection. If the room's series is already running, the TV
   * is brought straight into it (countdown, match or results).
   */
  watchRoom(socketId: string, codeRaw: unknown): TvJoinAck {
    const s = this.sessions.get(socketId);
    const code = String(codeRaw ?? '').toUpperCase().trim().slice(0, 8);
    const room = this.rooms.get(code);
    if (!s || !s.spectator || !room) return { ok: false, reason: 'not_found' };
    if (room.spectators.includes(socketId)) return { ok: true, code, live: !!room.series };
    if (room.spectators.length >= MAX_SCREENS) return { ok: false, reason: 'full' };
    this.leaveRoom(socketId);
    room.spectators.push(socketId);
    s.roomCode = code;
    if (room.closeTimer) { clearTimeout(room.closeTimer); room.closeTimer = null; }
    this.broadcastRoom(code);
    if (room.series) this.sendPhase(s, room.series, -1);
    return { ok: true, code, live: !!room.series };
  }

  /** Seats in a room's series that are being held for players who dropped. */
  private heldSeats(room: Room): number {
    const st = room.series;
    return st ? st.owners.filter((o, i) => o && !st.seats[i].socketId).length : 0;
  }

  joinRoom(socketId: string, codeRaw: unknown): string | null {
    const s = this.sessions.get(socketId);
    const code = cleanRoomCode(codeRaw);
    const room = code ? this.rooms.get(code) : undefined;
    if (!s || !code || !room || s.spectator) return null;
    if (room.members.includes(socketId)) return code; // already in this room
    if (s.match) return null;
    // Their own held seat in this room's series (they dropped, gave up waiting
    // and now come back by the code): hand it back right away, like a resume.
    // The series messages go out after the join has been acknowledged.
    if (room.series && !s.series && this.resume(socketId, room.series)) {
      setTimeout(() => this.afterResume(socketId), 0);
      return code;
    }
    // A held seat belongs to someone who is coming back: it counts as taken.
    if (room.members.length + this.heldSeats(room) >= MAX_PLAYERS) return null;
    this.leaveQueue(socketId);
    this.leaveRoom(socketId);
    if (s.series) this.detachFromSeries(socketId, s.series, false);
    // Invite-link joiners never see the hero picker, so they all arrive as the
    // default hero. Give a joiner whose hero is already taken a free one.
    const taken = new Set(room.members.map((id) => this.sessions.get(id)?.heroKey));
    if (taken.has(s.heroKey)) s.heroKey = HEROES.find((h) => !taken.has(h.key))?.key ?? s.heroKey;
    room.members.push(socketId);
    // A TV-made room starts with no members: the first phone in is the host.
    // A host who dropped and comes back is the host again.
    if (!room.members.includes(room.hostId) || (room.hostToken && room.hostToken === s.account.token)) room.hostId = socketId;
    if (!room.hostToken) room.hostToken = s.account.token;
    if (room.closeTimer) { clearTimeout(room.closeTimer); room.closeTimer = null; }
    s.roomCode = code;
    // Alternate default teams so a fresh 2v2 lobby is already balanced.
    s.team = (room.members.length - 1) % 2;
    // LATE JOIN: a series is running. During a countdown the joiner takes a bot
    // seat right away; mid-game they wait in the room for the next countdown.
    const st = room.series;
    if (st && st.phase === 'countdown' && st.next && st.deadline - Date.now() > 1500 && this.seatWaiting(st)) {
      this.seriesEmit(st, 'series:next', this.nextNow(st));
    }
    this.broadcastRoom(code);
    return code;
  }

  /** Host switches the room between free-for-all and 2v2. */
  setRoomMode(socketId: string, mode: unknown) {
    const s = this.sessions.get(socketId);
    if (!s || !s.roomCode) return;
    const room = this.rooms.get(s.roomCode);
    if (!room || room.hostId !== socketId || room.series) return;
    if (mode !== 'ffa' && mode !== '2v2') return;
    room.mode = mode;
    // A game picked for the other mode may be invalid now.
    if (room.gameId !== 'random' && !poolFor(mode).some((g) => g.id === room.gameId)) room.gameId = 'random';
    this.broadcastRoom(room.code);
  }

  /** Host picks a specific map (or 'random') for the room. */
  setRoomGame(socketId: string, gameId: unknown) {
    const s = this.sessions.get(socketId);
    if (!s || !s.roomCode || typeof gameId !== 'string') return;
    const room = this.rooms.get(s.roomCode);
    if (!room || room.hostId !== socketId || room.series) return;
    if (gameId !== 'random' && !poolFor(room.mode).some((g) => g.id === gameId)) return;
    room.gameId = gameId;
    this.broadcastRoom(room.code);
  }

  /** A member hops to the other team (if it has space). */
  toggleTeam(socketId: string) {
    const s = this.sessions.get(socketId);
    if (!s || !s.roomCode) return;
    const room = this.rooms.get(s.roomCode);
    if (!room || room.series || s.spectator) return;
    const target = s.team === 0 ? 1 : 0;
    const onTarget = room.members.filter((id) => this.sessions.get(id)?.team === target).length;
    if (onTarget >= 2) return; // team is full
    s.team = target;
    this.broadcastRoom(room.code);
  }

  /**
   * Leave the room — and with it the seat in the room's series. `dropped` = the
   * connection went away rather than the player choosing to leave: the seat is
   * then held for them and an emptied room keeps its code for a while.
   */
  leaveRoom(socketId: string, dropped = false) {
    const s = this.sessions.get(socketId);
    if (!s || !s.roomCode) return;
    const room = this.rooms.get(s.roomCode);
    s.roomCode = null;
    if (!room) return;
    room.members = room.members.filter((id) => id !== socketId);
    // A TV leaving changes nothing for the players: the room simply carries on
    // as a normal party room.
    room.spectators = room.spectators.filter((id) => id !== socketId);
    if (room.hostId === socketId) {
      room.hostId = room.members[0] ?? '';
      // A host who leaves on purpose hands the room over for good.
      if (!dropped) room.hostToken = this.sessions.get(room.hostId)?.account.token ?? '';
    }
    if (s.series && s.series === room.series) this.detachFromSeries(socketId, s.series, dropped);
    this.settleRoom(room, dropped);
  }

  /** After someone left: tell the others, or close a room nobody is in. */
  private settleRoom(room: Room, grace: boolean) {
    if (this.rooms.get(room.code) !== room) return;
    if (room.members.length > 0 || room.spectators.length > 0) { this.broadcastRoom(room.code); return; }
    if (room.series) return; // seats are still held: the series closes the room when it gives up waiting
    if (!grace) { this.deleteRoom(room); return; }
    // Everyone dropped at once (router blip, the TV reloading): keep the code for a while.
    if (!room.closeTimer) {
      room.closeTimer = setTimeout(() => {
        room.closeTimer = null;
        if (room.members.length === 0 && room.spectators.length === 0 && !room.series) this.deleteRoom(room);
      }, ROOM_GRACE_SEC * 1000);
      room.closeTimer.unref?.();
    }
  }

  private deleteRoom(room: Room) {
    if (room.closeTimer) { clearTimeout(room.closeTimer); room.closeTimer = null; }
    if (this.rooms.get(room.code) === room) this.rooms.delete(room.code);
  }

  startRoom(socketId: string) {
    const s = this.sessions.get(socketId);
    if (!s || !s.roomCode) return;
    const room = this.rooms.get(s.roomCode);
    // The host starts — or a TV watching the room (Enter on its keyboard), once
    // at least one player is seated.
    const byScreen = !!room && s.spectator && room.spectators.includes(socketId) && room.members.length >= 1;
    if (!room || (room.hostId !== socketId && !byScreen) || room.series) return;
    // The room stays open under the same code while its series runs.
    this.startSeries([...room.members], room.mode, room.gameId, room);
  }

  /** Results screen → "back to the party room": the whole room returns to its lobby. */
  backToLobby(socketId: string) {
    const s = this.sessions.get(socketId);
    const state = s?.series;
    if (!state || !state.room || state.phase !== 'ended' || this.slotOf(state, socketId) < 0) return;
    this.closeSeries(state);
  }

  private broadcastRoom(code: string) {
    const room = this.rooms.get(code);
    if (!room) return;
    for (const viewerId of [...room.members, ...room.spectators]) {
      const msg: RoomUpdateMsg = {
        code,
        mode: room.mode,
        gameId: room.gameId,
        tv: room.spectators.length,
        phase: room.series ? 'series' : 'lobby',
        players: room.members.map((id) => {
          const m = this.sessions.get(id)!;
          return {
            name: m.account.name,
            heroKey: m.heroKey,
            host: id === room.hostId,
            bot: false,
            team: m.team,
            you: id === viewerId,
          };
        }),
      };
      this.sessions.get(viewerId)?.socket.emit('room:update', msg);
    }
  }

  // --- series lifecycle -------------------------------------------------------
  private startSeries(socketIds: string[], mode: MatchMode = 'ffa', gameChoice = 'random', room: Room | null = null) {
    const humans = socketIds
      .map((id) => this.sessions.get(id))
      .filter((s): s is Session => !!s);
    if (humans.length === 0) return;
    for (const s of humans) { s.inQueue = false; if (!room) s.roomCode = null; }

    const seats = this.buildSeats(humans, mode);
    const gameIds = this.pickSeriesGames(mode, gameChoice);
    const zeros = () => seats.map(() => 0);
    const state: SeriesState = {
      seats, mode, gameIds, index: 0,
      owners: seats.map((seat) => (seat.socketId ? this.sessions.get(seat.socketId)?.account.token ?? null : null)),
      score: mode === '2v2' ? [0, 0] : [0, 0, 0, 0],
      points: mode === '2v2' ? [0, 0] : [0, 0, 0, 0],
      lastOrder: [], xp: zeros(), single: gameIds.length === 1,
      sim: null, phase: 'countdown', timer: null, rematch: new Set(),
      room, deadline: 0, next: null, game: null, lastEnd: null, emptyTimer: null, lobbyTimer: null,
      result: null, startedAt: 0, idleMs: zeros(), gaveInput: seats.map(() => false),
      warned: seats.map(() => false), lastPos: seats.map(() => -1), afkAsk: new Set(), afkName: seats.map(() => null),
      rematchTimer: null,
    };
    for (const s of humans) this.releaseHolds(s.account.token, null);
    this.live.add(state);
    if (room) room.series = state;
    for (const seat of seats) {
      if (!seat.socketId) continue;
      const sess = this.sessions.get(seat.socketId);
      if (sess) { sess.series = state; sess.match = null; }
    }
    if (room) this.broadcastRoom(room.code); // phase is now 'series'
    this.beginIntermission(state, CARD_SEC, null);
  }

  /** Humans first (keeping teams), bots fill the rest; 2v2 balanced to 2 each. */
  private buildSeats(humans: Session[], mode: MatchMode): MatchSeat[] {
    const seats: MatchSeat[] = humans.map((s) => ({
      socketId: s.socket.id, name: s.account.name, heroKey: s.heroKey,
      team: mode === '2v2' ? s.team : 0, dance: s.dance || undefined,
    }));
    const usedHeroes = new Set(seats.map((s) => s.heroKey));
    const botPool = HEROES.filter((h) => !usedHeroes.has(h.key));
    for (let i = botPool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [botPool[i], botPool[j]] = [botPool[j], botPool[i]]; }
    while (seats.length < MAX_PLAYERS) {
      const h = botPool.pop() ?? HEROES[Math.floor(Math.random() * HEROES.length)];
      const team0 = seats.filter((s) => s.team === 0).length;
      seats.push({ socketId: null, name: h.name + ' (bot)', heroKey: h.key, team: mode === '2v2' ? (team0 <= seats.length - team0 ? 0 : 1) : 0 });
    }
    if (mode === '2v2') {
      let t0 = seats.filter((s) => s.team === 0).length;
      for (const seat of [...seats].reverse()) { if (t0 <= 2) break; if (seat.team === 0 && seat.socketId === null) { seat.team = 1; t0--; } }
      let t1 = seats.filter((s) => s.team === 1).length;
      for (const seat of [...seats].reverse()) { if (t1 <= 2) break; if (seat.team === 1 && seat.socketId === null) { seat.team = 0; t1--; } }
    }
    return seats;
  }

  /**
   * LATE JOIN: room members without a seat (they joined while a game was
   * running) take over bot seats between games. A seat held for a dropped
   * player is never given away. The joiner inherits the seat's series wins.
   */
  private seatWaiting(state: SeriesState): boolean {
    const room = state.room;
    if (!room) return false;
    let changed = false;
    for (const id of room.members) {
      if (this.slotOf(state, id) >= 0) continue;
      const sess = this.sessions.get(id);
      if (!sess) continue;
      const free = state.seats.map((_, i) => i).filter((i) => !state.seats[i].socketId && !state.owners[i]);
      if (free.length === 0) break;
      const slot = (state.mode === '2v2' ? free.find((i) => state.seats[i].team === sess.team) : undefined) ?? free[0];
      const seat = state.seats[slot];
      // Keep the joiner's own hero when it is free, or only worn by another bot (which swaps).
      const clashAt = state.seats.findIndex((x, i) => i !== slot && x.heroKey === sess.heroKey);
      if (clashAt < 0) seat.heroKey = sess.heroKey;
      else if (!state.seats[clashAt].socketId && !state.owners[clashAt]) {
        const other = state.seats[clashAt];
        other.heroKey = seat.heroKey;
        other.name = (HEROES.find((h) => h.key === other.heroKey)?.name ?? 'Bot') + ' (bot)';
        seat.heroKey = sess.heroKey;
      } else sess.heroKey = seat.heroKey; // a player already wears it: play the seat's hero
      seat.socketId = id;
      seat.name = sess.account.name;
      seat.dance = sess.dance || undefined;
      state.afkName[slot] = null;
      this.resetIdle(state, slot);
      this.releaseHolds(sess.account.token, state);
      state.owners[slot] = sess.account.token;
      sess.series = state;
      sess.match = null;
      sess.team = seat.team;
      changed = true;
    }
    return changed;
  }

  /** A player who starts playing somewhere else no longer wants the seats still held for them. */
  private releaseHolds(token: string, keep: SeriesState | null) {
    for (const st of this.live) {
      if (st === keep) continue;
      st.owners.forEach((o, i) => {
        if (o !== token || st.seats[i].socketId) return;
        if (st.phase === 'playing' && !st.single) recordForfeit(token); // abandoned mid-game for another one
        st.owners[i] = null;
      });
    }
  }

  /**
   * The games of one party: PARTY_GAMES different ones from the mode's pool, at
   * most PARTY_MAX_PER_WORLD from the same world. A room's host may instead pick
   * ONE specific game: that is then the whole (1-game) party.
   */
  private pickSeriesGames(mode: MatchMode, pick = 'random'): string[] {
    const poolIds = poolFor(mode).map((g) => g.id);
    if (pick !== 'random' && poolIds.includes(pick)) return [pick];
    return pickPartyGames(poolIds, PARTY_GAMES, PARTY_MAX_PER_WORLD);
  }

  private playersInfo(state: SeriesState): MatchPlayerInfo[] {
    return state.seats.map((s, i) => {
      const info: MatchPlayerInfo = { slot: i, name: s.name, heroKey: s.heroKey, bot: s.socketId === null, team: state.mode === '2v2' ? s.team : i };
      // A bot that plays for a human: an idle player's seat ("playing for Sara"),
      // or the held seat of someone who dropped and may come back.
      if (s.socketId === null && state.afkName[i]) info.forName = state.afkName[i]!;
      else if (s.socketId === null && state.owners[i]) { info.forName = s.name; info.away = true; }
      if (s.dance) info.dance = s.dance;
      return info;
    });
  }
  /** Tell everyone in the party that a seat changed hands (bot took over / owner is back). */
  private seatChanged(state: SeriesState, slot: number, kind: SeatUpdateMsg['kind'], name: string) {
    if (!this.live.has(state)) return;
    const msg: SeatUpdateMsg = { players: this.playersInfo(state), slot, kind, name };
    this.seriesEmit(state, 'seat:update', msg);
  }
  /** TV screens watching this series: the screens of its room. */
  private screens(state: SeriesState): string[] {
    return state.room ? state.room.spectators : [];
  }
  private seriesEmit(state: SeriesState, event: string, msg: unknown) {
    for (const seat of state.seats) if (seat.socketId) this.sessions.get(seat.socketId)?.socket.emit(event, msg);
    for (const id of this.screens(state)) this.sessions.get(id)?.socket.emit(event, msg);
  }
  private humanSlots(state: SeriesState): number[] {
    return state.seats.map((s, i) => (s.socketId ? i : -1)).filter((i) => i >= 0);
  }
  private slotOf(state: SeriesState, socketId: string): number {
    return state.seats.findIndex((s) => s.socketId === socketId);
  }

  /** Show the HOW TO PLAY card of the next game with the standings + a countdown; kick the game off when the timer fires. */
  private beginIntermission(state: SeriesState, inSec: number, last: MatchEndMsg | null) {
    state.phase = 'countdown';
    state.sim = null;
    state.game = null;
    state.result = null;
    for (const seat of state.seats) if (seat.socketId) { const sess = this.sessions.get(seat.socketId); if (sess) sess.match = null; }
    if (this.seatWaiting(state) && state.room) this.broadcastRoom(state.room.code);
    // Only connected players can be asked whether they are still there.
    for (const slot of [...state.afkAsk]) if (!state.seats[slot]?.socketId) state.afkAsk.delete(slot);
    state.deadline = Date.now() + inSec * 1000;
    state.next = {
      gameNum: state.index + 1, ofN: state.gameIds.length, nextGameId: state.gameIds[state.index],
      mode: state.mode, score: [...state.score], points: [...state.points], players: this.playersInfo(state), inSec,
      lastRanking: last?.ranking, lastWinnerTeam: last?.winnerTeam,
      tv: this.screens(state).length, room: state.room?.code, afk: [...state.afkAsk],
    };
    this.seriesEmit(state, 'series:next', state.next);
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => { state.timer = null; this.runGame(state); }, inSec * 1000);
  }

  private runGame(state: SeriesState) {
    if (state.phase === 'ended') return;
    // The card's countdown is over: whoever was asked "still there?" and did not answer is out.
    for (const slot of [...state.afkAsk]) this.removeAfk(state, slot, 'noconfirm');
    state.afkAsk.clear();
    if (!this.live.has(state)) return; // the last player was removed: the party is closed
    const pool = poolFor(state.mode);
    const gameId = process.env.FORCE_GAME ?? state.gameIds[state.index];
    const def = onlineGame(gameId) ?? pool[0];
    const seats = state.seats, mode = state.mode;
    // Each sim calls this once per connected player per tick, and once with ''
    // for the screen feed (ack 0: a viewer has no input to reconcile). The
    // screen feed arrives every tick even when no player is connected, so a TV
    // keeps its picture (and the watchdog its heartbeat) while phones are away.
    let beat = Date.now(); // last time the sim produced a snapshot
    const sendState = (socketId: string, m: StateMsg) => {
      beat = Date.now();
      if (socketId) { this.sessions.get(socketId)?.socket.emit('state', m); return; }
      for (const id of this.screens(state)) this.sessions.get(id)?.socket.emit('state', m);
    };
    const endMatch = (endMsg: MatchEndMsg) => this.onGameEnd(state, endMsg);
    state.next = null;
    let sim: GameSim;
    try {
      sim = def.mechanic === 'goal' ? new HockeySim(seats, mode, sendState, endMatch)
        : def.mechanic === 'pushout' ? new MatchSim(seats, mode, sendState, endMatch)
        : new FreeSim(seats, def, mode, sendState, endMatch);
    } catch (e) {
      console.error(`[lobby] could not build game ${gameId} — skipping it`, e);
      state.phase = 'playing';
      this.abortGame(state);
      return;
    }
    state.sim = sim; state.phase = 'playing';
    state.game = { gameId, duration: def.duration };
    state.startedAt = Date.now();
    state.seats.forEach((_, slot) => { this.resetIdle(state, slot); state.gaveInput[slot] = false; });
    // Safety net: a sim that crashed or got stuck must not hang the series.
    if (state.watchdog) clearInterval(state.watchdog);
    const startedAt = Date.now();
    let strikes = 0;
    state.watchdog = setInterval(() => {
      if (state.sim !== sim || state.phase !== 'playing') return;
      const now = Date.now();
      const stalled = now - beat > SIM_STALL_MS;
      const overran = now - startedAt > (def.duration + GAME_OVERRUN_SEC) * 1000;
      // Two checks in a row, so one long pause of the whole process is not mistaken for a dead sim.
      strikes = stalled || overran ? strikes + 1 : 0;
      if (strikes < 2) return;
      console.error(`[lobby] game ${gameId} ${overran ? 'overran its ' + def.duration + ' s' : 'stopped ticking'} — ending that game only`);
      try { this.abortGame(state); } catch (e) { console.error('[lobby] abortGame failed', e); }
    }, 1000);
    for (const seat of seats) if (seat.socketId) { const sess = this.sessions.get(seat.socketId); if (sess) sess.match = sim; }
    const tv = this.screens(state).length;
    seats.forEach((seat, slot) => {
      if (!seat.socketId) return;
      const msg: MatchStartMsg = { gameId, mode, youSlot: slot, duration: def.duration, players: this.playersInfo(state), tv, gameNum: state.index + 1 };
      this.sessions.get(seat.socketId)?.socket.emit('match:start', msg);
    });
    if (tv > 0) {
      const msg: MatchStartMsg = { gameId, mode, youSlot: -1, duration: def.duration, players: this.playersInfo(state), tv, gameNum: state.index + 1 };
      for (const id of this.screens(state)) this.sessions.get(id)?.socket.emit('match:start', msg);
    }
    sim.start();
  }

  /**
   * End a game that cannot finish by itself (sim failed to build, crashed, or
   * overran). Nobody is credited with a win; the series simply moves on.
   */
  private abortGame(state: SeriesState) {
    if (state.phase !== 'playing') return;
    if (state.watchdog) { clearInterval(state.watchdog); state.watchdog = null; }
    try { state.sim?.stop(); } catch { /* already broken */ }
    state.sim = null;
    state.game = null;
    const order = tieOrder(state.seats.length);
    const endMsg: MatchEndMsg = {
      mode: state.mode, winnerTeam: -1, scoreLabel: '',
      ranking: order.map((slot) => {
        const seat = state.seats[slot];
        return { slot, name: seat.name, heroKey: seat.heroKey, lives: 0, dead: false, team: state.mode === '2v2' ? seat.team : slot };
      }),
    };
    for (const seat of state.seats) {
      if (!seat.socketId) continue;
      const sess = this.sessions.get(seat.socketId);
      if (!sess) continue;
      sess.match = null;
      sess.socket.emit('match:end', endMsg);
    }
    for (const id of this.screens(state)) this.sessions.get(id)?.socket.emit('match:end', endMsg);
    // No winner, no points: straight to the next card (or to the podium).
    state.phase = 'countdown';
    state.afkAsk.clear();
    if (state.index + 1 >= state.gameIds.length) {
      if (state.timer) clearTimeout(state.timer);
      state.timer = setTimeout(() => { state.timer = null; this.endSeries(state); }, GAME_RESULT_SEC * 1000);
    } else {
      state.index++;
      this.beginIntermission(state, CARD_SEC, null);
    }
  }

  private onGameEnd(state: SeriesState, endMsg: MatchEndMsg) {
    if (state.phase !== 'playing') return;
    state.game = null;
    if (state.watchdog) { clearInterval(state.watchdog); state.watchdog = null; }
    const gameId = process.env.FORCE_GAME ?? state.gameIds[state.index];
    // Names as they are NOW (a seat may have gone to a bot during the game).
    for (const r of endMsg.ranking) { const seat = state.seats[r.slot]; if (seat) r.name = seat.name; }

    // --- points by finishing place ---
    const paid = state.seats.map(() => 0); // per slot, what this game paid
    if (state.mode === '2v2') {
      const w = endMsg.winnerTeam;
      if (w === 0 || w === 1) {
        state.score[w]++;
        state.points[w] += partyPoints(0);
        state.points[1 - w] += partyPoints(1);
        state.lastOrder = [w, 1 - w];
        state.seats.forEach((seat, slot) => { paid[slot] = partyPoints(seat.team === w ? 0 : 1); });
      }
    } else {
      endMsg.ranking.forEach((r, place) => {
        paid[r.slot] = partyPoints(place);
        state.points[r.slot] = (state.points[r.slot] ?? 0) + paid[r.slot];
        if (place === 0) state.score[r.slot] = (state.score[r.slot] ?? 0) + 1;
      });
      state.lastOrder = endMsg.ranking.map((r) => r.slot);
    }
    // 1 XP per point, to whoever owns the seat (also while they are away and it is held).
    state.seats.forEach((_, slot) => {
      const token = state.owners[slot];
      if (!token || paid[slot] <= 0) return;
      state.xp[slot] += paid[slot];
      recordGameXp(token, paid[slot]);
    });

    // --- AFK: a connected player who gave no input in a whole game is asked on the next card ---
    // (Being knocked out early does not excuse it: someone at the controls touches them in the first seconds.)
    state.afkAsk.clear();
    if (AFK_SEC > 0 && Date.now() - state.startedAt >= AFK_MIN_ACTIVE_SEC * 1000) {
      state.seats.forEach((seat, slot) => { if (seat.socketId && !state.gaveInput[slot]) state.afkAsk.add(slot); });
    }

    for (const seat of state.seats) {
      if (!seat.socketId) continue;
      const sess = this.sessions.get(seat.socketId);
      if (!sess) continue;
      sess.match = null;
      sess.socket.emit('match:end', endMsg);
    }
    for (const id of this.screens(state)) this.sessions.get(id)?.socket.emit('match:end', endMsg);
    state.sim = null;

    // --- the quick result, then the next card or the podium ---
    const last = state.index + 1 >= state.gameIds.length;
    state.phase = 'result';
    state.deadline = Date.now() + GAME_RESULT_SEC * 1000;
    state.result = {
      gameNum: state.index + 1, ofN: state.gameIds.length, gameId, mode: state.mode,
      ranking: endMsg.ranking.map((r) => ({
        slot: r.slot, name: r.name, heroKey: r.heroKey, team: r.team, pts: paid[r.slot] ?? 0,
        label: endMsg.scoreLabel ? `${r.lives} ${endMsg.scoreLabel}` : '',
      })),
      winnerTeam: endMsg.winnerTeam, points: [...state.points], players: this.playersInfo(state),
      inSec: GAME_RESULT_SEC, last,
    };
    this.seriesEmit(state, 'party:result', state.result);
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = null;
      if (last) { this.endSeries(state); return; }
      state.index++;
      this.beginIntermission(state, CARD_SEC, endMsg);
    }, GAME_RESULT_SEC * 1000);
  }

  /** The podium: final order by points (ties: more 1st places, then the last game), XP by place. */
  private endSeries(state: SeriesState) {
    state.phase = 'ended';
    state.result = null;
    state.next = null;
    state.afkAsk.clear();
    state.rematch.clear();
    const teams = state.mode === '2v2';
    const order = rankParty(state.points, state.score, state.lastOrder); // slots (FFA) or teams (2v2), best first
    // 2v2: the better team wins; a dead-level party (no game had a winner) is a coin flip, not "blue".
    const level = teams && state.points[0] === state.points[1] && state.score[0] === state.score[1] && state.lastOrder.length === 0;
    const winnerTeam = teams ? (level ? teamWinner(0, 0) : order[0]) : -1;
    const placeOf = (slot: number) => (teams ? (state.seats[slot].team === winnerTeam ? 0 : 1) : order.indexOf(slot));
    // XP by place for everyone who owns a seat; the leaderboard win is 1st place only.
    // Loophole fix: one result per ACCOUNT per party. The same account in two
    // seats (two tabs) was paid twice, and could feed itself the win: it now
    // gets one result, for its worse seat, and never first place.
    const seatsOf = new Map<string, number[]>();
    state.owners.forEach((token, slot) => { if (token) seatsOf.set(token, [...(seatsOf.get(token) ?? []), slot]); });
    for (const [token, slots] of seatsOf) {
      const place = slots.length === 1 ? placeOf(slots[0]) : Math.max(1, ...slots.map(placeOf));
      state.xp[slots[0]] += recordParty(token, place, !state.single);
    }
    const standings = state.seats.map((s, i) => ({
      slot: i, name: s.name, heroKey: s.heroKey, team: teams ? s.team : i,
      wins: teams ? state.score[s.team] : (state.score[i] ?? 0),
      points: teams ? state.points[s.team] : (state.points[i] ?? 0),
      xp: state.owners[i] ? state.xp[i] : undefined,
    })).sort((a, b) => placeOf(a.slot) - placeOf(b.slot) || a.slot - b.slot);
    const msg: SeriesEndMsg = {
      mode: state.mode, score: [...state.score], points: [...state.points], winnerTeam, standings,
      players: this.playersInfo(state), games: state.gameIds.length,
    };
    if (state.room) {
      // A party room does not die with its party: after the podium it is a
      // lobby again, same code, same players (unless everyone votes PLAY AGAIN first).
      msg.room = state.room.code;
      msg.lobbyInSec = RESULTS_SEC;
      state.lobbyTimer = setTimeout(() => { state.lobbyTimer = null; this.closeSeries(state); }, RESULTS_SEC * 1000);
    }
    state.lastEnd = msg;
    this.seriesEmit(state, 'series:end', msg);
  }

  // --- AFK: an idle player's seat goes to a bot --------------------------------
  private resetIdle(state: SeriesState, slot: number) {
    state.idleMs[slot] = 0;
    state.warned[slot] = false;
    state.lastPos[slot] = -1;
  }

  /** The idle limit of the game being played (longer where standing still is normal play). */
  private afkLimitMs(state: SeriesState): number {
    const def = state.game ? onlineGame(state.game.gameId) : undefined;
    const slow = !!def && AFK_SLOW_MECHANICS.includes(def.mechanic);
    return (slow ? Math.max(AFK_SEC, AFK_SEC * (AFK_IDLE_SLOW_SEC / AFK_IDLE_SEC)) : AFK_SEC) * 1000;
  }

  private quietDetach = false;
  private lastAfkSweep = Date.now();
  /**
   * Runs every 100 ms. The idle clock of a seat advances only while its player
   * is connected, the game is running (not a card, a result or the first
   * seconds of scene loading) and the hero is still in the game. Any real input
   * resets it (see handleInput).
   */
  private afkSweep() {
    const now = Date.now();
    const dt = Math.min(now - this.lastAfkSweep, 250); // a stalled process must not count as idle time
    this.lastAfkSweep = now;
    if (AFK_SEC <= 0) return;
    for (const state of this.live) {
      const sim = state.sim;
      if (state.phase !== 'playing' || !sim || now - state.startedAt < AFK_GRACE_MS) continue;
      const limit = this.afkLimitMs(state);
      for (let slot = 0; slot < state.seats.length; slot++) {
        const id = state.seats[slot].socketId;
        if (!id) continue; // a bot, or a dropped player whose seat is held
        let out = false;
        try { out = sim.isOut(slot); } catch { out = true; }
        if (out) { if (state.warned[slot]) { state.warned[slot] = false; this.sessions.get(id)?.socket.emit('afk:warn', { sec: 0 }); } continue; } // knocked out: watching is not idling
        state.idleMs[slot] += dt;
        // The warning comes AFK_WARN_SEC before the limit (a little later when the limit itself is short).
        if (!state.warned[slot] && state.idleMs[slot] >= limit - Math.min(AFK_WARN_SEC * 1000, limit * 0.5)) {
          state.warned[slot] = true;
          this.sessions.get(id)?.socket.emit('afk:warn', { sec: Math.max(1, Math.round((limit - state.idleMs[slot]) / 1000)) });
        }
        if (state.idleMs[slot] >= limit) this.removeAfk(state, slot, 'idle');
        if (!this.live.has(state)) break; // that was the last player: the party closed
      }
    }
  }

  /** "I am here" — the answer to the warning in a game and to the question on a card. */
  confirmHere(socketId: string) {
    const s = this.sessions.get(socketId);
    const state = s?.series;
    if (!state) return;
    const slot = this.slotOf(state, socketId);
    if (slot < 0) return;
    this.resetIdle(state, slot);
    state.gaveInput[slot] = true;
    state.afkAsk.delete(slot);
  }

  /**
   * Take an idle player out of the party. A bot keeps the seat and its points
   * ("playing for <name>"); the seat is NOT held — the player lands on the title
   * and can simply start a new party.
   */
  private removeAfk(state: SeriesState, slot: number, reason: 'idle' | 'noconfirm') {
    const seat = state.seats[slot];
    const id = seat?.socketId;
    if (!id) return;
    const sess = this.sessions.get(id);
    const name = seat.name;
    state.afkAsk.delete(slot);
    sess?.socket.emit('afk:removed', { reason });
    // The bot's own name on the cards; who it plays for travels as forName.
    state.afkName[slot] = name;
    seat.name = (HEROES.find((h) => h.key === seat.heroKey)?.name ?? 'Bot') + ' (bot)';
    seat.dance = undefined; // a bot dances the hero's own dance
    this.quietDetach = true; // one 'afk' seat update below, not a 'left' one as well
    try {
      if (sess?.roomCode && state.room?.code === sess.roomCode) this.leaveRoom(id); // out of the party room as well
      else this.detachFromSeries(id, state, false);
    } finally { this.quietDetach = false; }
    this.seatChanged(state, slot, 'afk', name);
  }

  // --- reactions + rematch ----------------------------------------------------
  sendReaction(socketId: string, emojiRaw: unknown) {
    const s = this.sessions.get(socketId);
    if (!s?.series) return;
    const emoji = cleanShortText(emojiRaw, 12);
    const slot = this.slotOf(s.series, socketId);
    if (!emoji || slot < 0) return;
    this.seriesEmit(s.series, 'reaction:show', { slot, emoji });
  }

  voteRematch(socketId: string) {
    const s = this.sessions.get(socketId);
    const state = s?.series;
    if (!state || state.phase !== 'ended') return;
    const slot = this.slotOf(state, socketId);
    if (slot < 0) return;
    state.rematch.add(slot);
    this.checkRematch(state);
  }

  /**
   * Tell everyone the vote count. Everyone still here voted → a fresh party with
   * the same crew. Outside a room, once somebody voted the others get
   * REMATCH_WAIT_SEC: then the voters start without them (bots fill the seats),
   * so one player who walked away cannot hold the rest on the podium.
   */
  private checkRematch(state: SeriesState) {
    if (state.phase !== 'ended') return;
    const humans = this.humanSlots(state);
    this.seriesEmit(state, 'rematch:update', { votedSlots: [...state.rematch], humanSlots: humans } as RematchUpdateMsg);
    if (humans.length === 0) return;
    if (!humans.every((sl) => state.rematch.has(sl))) {
      if (!state.room && state.rematch.size > 0 && !state.rematchTimer) {
        state.rematchTimer = setTimeout(() => { state.rematchTimer = null; this.startRematch(state, true); }, REMATCH_WAIT_SEC * 1000);
      }
      return;
    }
    this.startRematch(state, false);
  }

  private startRematch(state: SeriesState, votersOnly: boolean) {
    if (state.phase !== 'ended' || !this.live.has(state)) return;
    const room = state.room;
    const voters = state.seats.filter((seat, slot) => seat.socketId && state.rematch.has(slot)).map((seat) => seat.socketId!);
    if (votersOnly && voters.length === 0) return;
    const left = votersOnly ? state.seats.filter((seat, slot) => seat.socketId && !state.rematch.has(slot)).map((seat) => seat.socketId!) : [];
    // In a party room everyone in the room plays, including someone who joined during the last game.
    const ids = room ? [...room.members] : voters;
    const mode = state.mode;
    this.disposeSeries(state);
    for (const id of left) this.sessions.get(id)?.socket.emit('series:closed', { reason: 'moved_on' });
    this.startSeries(ids, mode, room ? room.gameId : 'random', room);
  }

  /** "Find New Game" / LEAVE: give up the seat for good (a bot plays on) and leave the series' room. */
  leaveSeries(socketId: string) {
    const s = this.sessions.get(socketId);
    if (!s?.series) return;
    const state = s.series;
    if (s.roomCode && state.room?.code === s.roomCode) this.leaveRoom(socketId);
    else this.detachFromSeries(socketId, state, false);
  }

  /**
   * Take a socket out of its seat; a bot plays on. `hold` = the connection
   * dropped: the seat stays reserved for that account (see resume()).
   */
  private detachFromSeries(socketId: string, state: SeriesState, hold: boolean) {
    const slot = this.slotOf(state, socketId);
    const sess = this.sessions.get(socketId);
    if (sess && sess.series === state) { sess.series = null; sess.match = null; }
    if (slot < 0) return;
    state.seats[slot].socketId = null;
    // Loophole fix: walking out of a party that is under way (or being removed
    // for standing idle) used to cost nothing, so a losing party was simply
    // never recorded. Leaving for good now counts as a party played and lost;
    // the countdown before the first game is still free. A dropped connection
    // keeps its seat instead (a bot plays it) and gets its real place at the podium.
    if (!hold) {
      const underway = state.phase === 'playing' || state.phase === 'result' || (state.phase === 'countdown' && state.index > 0);
      if (sess && underway && !state.single) recordForfeit(sess.account.token);
      state.owners[slot] = null;
    }
    // Mid-game: hand the hero to the bot AI and stop sending this socket state.
    try { state.sim?.dropPlayer(socketId); } catch (e) { console.error('[lobby] dropPlayer failed', e); }
    state.rematch.delete(slot);
    state.afkAsk.delete(slot);
    const leftName = state.seats[slot].name;
    if (!hold && !state.afkName[slot]) {
      // Left on purpose: an ordinary bot plays on under the hero's name.
      state.afkName[slot] = leftName;
      state.seats[slot].name = (HEROES.find((h) => h.key === state.seats[slot].heroKey)?.name ?? 'Bot') + ' (bot)';
      state.seats[slot].dance = undefined; // a bot dances the hero's own dance
    }
    if (!state.seats.some((x) => x.socketId)) {
      // Nobody is connected. While a seat is held the series plays on for a
      // while so its owner can come back; otherwise it is over.
      if (state.owners.some((o) => o)) {
        if (!state.emptyTimer) state.emptyTimer = setTimeout(() => { state.emptyTimer = null; this.closeSeries(state); }, HOLD_EMPTY_SEC * 1000);
      } else this.closeSeries(state);
      return;
    }
    if (state.phase !== 'ended' && !this.quietDetach) this.seatChanged(state, slot, hold ? 'away' : 'left', leftName);
    this.checkRematch(state);
  }

  /** Stop a series and forget it. Its room (if any) is left alone — see closeSeries(). */
  private disposeSeries(state: SeriesState) {
    for (const k of ['timer', 'emptyTimer', 'lobbyTimer', 'rematchTimer'] as const) { if (state[k]) { clearTimeout(state[k]!); state[k] = null; } }
    if (state.watchdog) { clearInterval(state.watchdog); state.watchdog = null; }
    if (state.sim) { try { state.sim.stop(); } catch { /* already broken */ } state.sim = null; }
    state.phase = 'ended';
    state.next = null; state.game = null; state.lastEnd = null; state.result = null;
    state.afkAsk.clear();
    for (const seat of state.seats) if (seat.socketId) { const sess = this.sessions.get(seat.socketId); if (sess && sess.series === state) { sess.series = null; sess.match = null; } }
    state.owners.fill(null);
    this.live.delete(state);
    if (state.room && state.room.series === state) state.room.series = null;
  }

  /** The series is over for good: its party room becomes a lobby again (same code). */
  private closeSeries(state: SeriesState) {
    const room = state.room;
    // Closed in the middle of a game (everyone gone, the held seats timed out):
    // whoever still owned a seat walked out on that game.
    if (state.phase === 'playing' && !state.single) {
      for (const owner of new Set(state.owners)) if (owner) recordForfeit(owner);
    }
    this.disposeSeries(state);
    if (!room || this.rooms.get(room.code) !== room) return;
    // Every player has left. Older TV pages wait for this to open a new lobby;
    // current ones simply show the lobby of the same room again.
    if (room.members.length === 0) for (const id of room.spectators) this.sessions.get(id)?.socket.emit('tv:closed', { reason: 'empty' });
    this.settleRoom(room, true);
  }

  /** Untrusted client input: validated + clamped here, before any sim sees it. */
  handleInput(socketId: string, raw: unknown) {
    const s = this.sessions.get(socketId);
    if (!s?.match) return;
    const msg = cleanInput(raw);
    if (!msg) return;
    this.lastInputs.set(socketId, { msg, at: Date.now(), stale: false });
    this.noteActivity(s, msg);
    s.match.applyInput(socketId, msg);
  }

  /**
   * AFK watch: does this packet show a player at the controls? A pushed stick, a
   * button, or (hockey) a paddle target that moved. Clients send 30 packets a
   * second with a centred stick too — those are not activity.
   */
  private noteActivity(s: Session, msg: InputMsg) {
    const state = s.series;
    if (!state || state.phase !== 'playing') return;
    const slot = this.slotOf(state, s.socket.id);
    if (slot < 0) return;
    let active = msg.ax !== 0 || msg.ay !== 0 || !!msg.jump || !!msg.ult;
    if (typeof msg.pos === 'number') {
      const before = state.lastPos[slot];
      if (before >= 0 && Math.abs(msg.pos - before) > 0.004) active = true;
      state.lastPos[slot] = msg.pos;
    }
    if (!active) return;
    state.idleMs[slot] = 0;
    state.gaveInput[slot] = true;
    state.warned[slot] = false;
  }

  /** Release the held direction of every player whose client has gone silent. */
  private releaseStaleInputs() {
    const now = Date.now();
    for (const [id, rec] of this.lastInputs) {
      if (rec.stale || now - rec.at < STALE_INPUT_MS) continue;
      rec.stale = true;
      const s = this.sessions.get(id);
      if (!s) { this.lastInputs.delete(id); continue; }
      if (s.match && (rec.msg.ax !== 0 || rec.msg.ay !== 0)) {
        s.match.applyInput(id, { ...rec.msg, ax: 0, ay: 0, jump: false, ult: false });
      }
    }
  }

  /** Head-counts for /health and the periodic log line (server/src/health.ts). */
  stats() {
    let players = 0, screens = 0;
    const series = new Set<SeriesState>();
    for (const s of this.sessions.values()) {
      if (s.spectator) screens++; else players++;
      if (s.series && s.series.phase !== 'ended') series.add(s.series);
    }
    let games = 0;
    for (const st of series) if (st.sim) games++;
    return { players, screens, rooms: this.rooms.size, queue: this.queue.length, series: series.size, games };
  }
}
