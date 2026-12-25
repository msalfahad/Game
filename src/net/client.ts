import { io, type Socket } from 'socket.io-client';
import { preloadCharModel } from '../game/char3d';
import type {
  InputMsg, MatchEndMsg, MatchStartMsg, QueueUpdateMsg, ReactionShowMsg, RematchUpdateMsg,
  RoomUpdateMsg, SeriesEndMsg, SeriesNextMsg, StateMsg, TvClosedMsg, TvJoinAck, WelcomeMsg,
  AfkRemovedMsg, AfkWarnMsg, PartyResultMsg, SeatUpdateMsg,
} from './protocol';
import { store } from '../core/storage';
import {
  BLOCKED_AFTER_MS, CONNECT_DEADLINE_MS, ConnectError, blockedError, connectStatus, noAnswerError,
  probeUntilAwake, refusalError, type ConnectStatus,
} from './wake';

// Connection manager: resolves the server URL, signs in with the stored
// device token (creating the account on first run), and exposes the lobby +
// match events to the UI and the online match controller.

const TOKEN_KEY = 'ba-token';
const NAME_KEY = 'ba-name';
const SERVER_KEY = 'ba-server';
const LIVE_KEY = 'ba-live'; // "this device is in an online series" + when it was last seen there
const LIVE_TTL_MS = 10 * 60 * 1000; // a best-of-5 lasts about 8 minutes

/**
 * A random id for this browser TAB (sessionStorage: it survives a reload of the
 * tab and differs between tabs). The server uses it to tell "the same tab came
 * back" (replace the old connection) from "a second tab of the same account".
 */
let tabId = '';
function tabSid(): string {
  if (tabId) return tabId;
  try { tabId = sessionStorage.getItem('ba-sid') ?? ''; } catch { /* storage blocked */ }
  if (!tabId) {
    tabId = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
    try { sessionStorage.setItem('ba-sid', tabId); } catch { /* memory only */ }
  }
  return tabId;
}
/** This tab's connection was replaced by another one with the same id (a duplicated tab): take a new id. */
function newTabSid() {
  tabId = '';
  try { sessionStorage.removeItem('ba-sid'); } catch { /* memory only */ }
}

/** Remember (or forget) that this device is in a series, so a reload / re-open can ask for its seat back. */
export function markLive(on: boolean) {
  if (on) store.set(LIVE_KEY, String(Date.now()));
  else store.remove(LIVE_KEY);
}
export function isMarkedLive(): boolean {
  const at = Number(store.get(LIVE_KEY) ?? 0);
  return at > 0 && Date.now() - at < LIVE_TTL_MS;
}

const HOME_KEY = 'ba-home'; // origin of the server that issued TOKEN_KEY

const originOf = (u: string) => { try { return new URL(u).origin; } catch { return ''; } };
// The game server of the public site. A build may be given another one
// (VITE_SERVER_URL); when it is not, the site itself still knows where to go,
// so PLAY WITH FRIENDS works for everybody who opens the normal link. Only on
// the public site: a copy served by the Node server, a local build or
// somebody else's copy keep the usual rules below.
const SITE_HOST = 'msalfahad.github.io';
const SITE_SERVER = 'https://bash-arena.onrender.com';
const BAKED_URL = import.meta.env.VITE_SERVER_URL
  || (typeof location !== 'undefined' && location.hostname === SITE_HOST ? SITE_SERVER : '');
const BAKED = originOf(BAKED_URL);

/**
 * The "home" server: the one this device's account lives on. Fixed the first
 * time it can be known (baked into the build, else the server already in use,
 * else the page's own origin, else the first server ever given).
 */
function homeOrigin(first = ''): string {
  let home = store.get(HOME_KEY);
  if (!home) {
    const staticHost = location.protocol === 'file:' || location.hostname.endsWith('github.io');
    home = BAKED || originOf(store.get(SERVER_KEY) ?? '') || (staticHost ? originOf(first) : location.origin);
    if (home) store.set(HOME_KEY, home);
  }
  return home ?? '';
}
const isHome = (url: string) => { const o = originOf(url); return !!o && (o === BAKED || o === homeOrigin(url)); };
/**
 * The device token IS the account, so every server gets its own. A link with
 * `?server=` used to send the real token to whatever server it named, and then
 * overwrote it with that server's answer (account stolen and lost in one tap).
 */
const tokenKey = (url: string) => (isHome(url) ? TOKEN_KEY : `${TOKEN_KEY}@${originOf(url)}`);

/** Host of the server in use when it is NOT the home server (for a warning), else null. */
export function foreignServer(): string | null {
  const url = resolveServerUrl();
  return url && originOf(url) && !isHome(url) ? new URL(url).host : null;
}
/** Go back to the home server (undo a `?server=` link). */
export function useHomeServer() {
  const home = homeOrigin();
  if (home && home !== location.origin) store.set(SERVER_KEY, home); else store.remove(SERVER_KEY);
}

export function savedName(): string | null {
  return store.get(NAME_KEY);
}

/**
 * Where's the server? Same origin when the Node server serves the client;
 * `?server=` URL param or a remembered value otherwise (needed when the
 * client is on GitHub Pages and the server is on Render/Fly/Railway).
 */
export function resolveServerUrl(): string | null {
  // Only a plain http(s) address counts; junk used to be remembered for good.
  const raw = new URLSearchParams(location.search).get('server')?.trim() ?? '';
  const qs = /^https?:\/\//i.test(raw) && originOf(raw) ? raw : '';
  if (qs) {
    homeOrigin(qs); // pin the home server BEFORE the link's server is remembered
    store.set(SERVER_KEY, qs);
    return qs;
  }
  // A server baked into the build wins over a remembered one, so players with
  // a stale saved URL (e.g. a retired host) move over automatically.
  if (BAKED_URL) return BAKED_URL.replace(/\/$/, '');
  const saved = store.get(SERVER_KEY);
  if (saved) return saved;
  if (location.protocol === 'file:' || location.hostname.endsWith('github.io')) return null;
  return location.origin;
}

export function rememberServerUrl(url: string) {
  homeOrigin(url);
  store.set(SERVER_KEY, url.trim().replace(/\/$/, ''));
}

export interface NetCallbacks {
  onQueue?: (m: QueueUpdateMsg) => void;
  onRoom?: (m: RoomUpdateMsg) => void;
  onMatchStart?: (m: MatchStartMsg) => void;
  onState?: (m: StateMsg) => void;
  onMatchEnd?: (m: MatchEndMsg) => void;
  /** The connection dropped. socket.io keeps re-connecting by itself; onReady(…, true) follows when it is back. */
  onDisconnect?: (reason: string) => void;
  /** A running game continues after a re-connect: the controller clears its buffers and prediction. */
  onResync?: () => void;
  // Best-of-5 series (owned by the online UI, not the per-game controller).
  onSeriesNext?: (m: SeriesNextMsg) => void;
  onSeriesEnd?: (m: SeriesEndMsg) => void;
  onReaction?: (m: ReactionShowMsg) => void;
  onRematch?: (m: RematchUpdateMsg) => void;
  // PARTY (round 4): the quick result after each game, seats changing hands, the AFK rule.
  onPartyResult?: (m: PartyResultMsg) => void;
  onSeat?: (m: SeatUpdateMsg) => void;
  onAfkWarn?: (m: AfkWarnMsg) => void;
  onAfkRemoved?: (m: AfkRemovedMsg) => void;
  /** The others started a new party without this device (it did not tap PLAY AGAIN in time). */
  onSeriesClosed?: () => void;
  // TV mode (src/ui/tv.ts): fired after every sign-in, including automatic
  // re-connects, and when the watched series closed because every player left.
  // `again` = this is a re-connect of a session that was signed in before.
  onReady?: (w: WelcomeMsg, again: boolean) => void;
  onTvClosed?: (m: TvClosedMsg) => void;
}

export class Net {
  socket: Socket | null = null;
  me: WelcomeMsg | null = null;
  /** Set while a connect attempt is pending; call to abandon it. */
  cancelConnect: (() => void) | null = null;
  /** When the server last announced a restart (0 = never): a drop right after it is an update, not a bad link. */
  serverRestartAt = 0;
  private keepAwake: ReturnType<typeof setInterval> | null = null;
  cb: NetCallbacks = {};
  /** False between a drop and the next completed sign-in. */
  private signedIn = false;
  /** Smoothed round-trip time in ms (0 = not measured yet / old server). */
  pingMs = 0;
  /** Probes in a row that got no answer: the link is stalling. */
  pingMissed = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  get connected(): boolean {
    return !!this.socket?.connected && !!this.me && this.signedIn;
  }

  /** Does the server know this feature ('tv', 'resume', 'rooms2', 'ping')? */
  has(feature: string): boolean {
    return !!this.me?.features?.includes(feature);
  }

  /** Close the connection for good (no automatic re-connect). */
  close() {
    this.cancelConnect = null;
    const s = this.socket;
    this.socket = null;
    this.me = null;
    this.signedIn = false;
    this.pingMs = 0;
    this.pingMissed = 0;
    try { s?.close(); } catch { /* already closed */ }
  }

  /** Try to re-connect right now (the page became visible again, the network came back). */
  kick() {
    const s = this.socket;
    if (!s || s.connected || Date.now() - this.kickedAt < 1500) return;
    this.kickedAt = Date.now();
    // disconnect() first: it abandons an attempt that may be hanging on the old,
    // dead network (it would otherwise sit there for its full 10 s timeout) and
    // the wait before the next retry; connect() then starts a fresh one now.
    try { s.disconnect(); s.connect(); } catch { /* socket.io retries by itself */ }
  }
  private kickedAt = 0;

  /** Measure the round trip every 2 s while connected (connection-quality chip). */
  private startPing() {
    if (this.pingTimer) return;
    this.pingTimer = setInterval(() => {
      const s = this.socket;
      if (!s || !s.connected || !this.signedIn || !this.has('ping')) return;
      const t0 = performance.now();
      s.timeout(1800).emit('net:ping', 0, (err: unknown) => {
        if (s !== this.socket) return;
        if (err) {
          // Three probes (about 6 s) without an answer on a link that still
          // looks open: it is dead in all but name (Wi-Fi gone, phone woke up
          // on another network). Drop it now — socket.io re-connects at once —
          // instead of waiting for the transport's own 12 s timeout.
          if (++this.pingMissed >= 3 && s.connected) {
            this.pingMissed = 0;
            try { s.io.engine.close(); } catch { /* already closing */ }
          }
          return;
        }
        const rtt = performance.now() - t0;
        this.pingMissed = 0;
        this.pingMs = this.pingMs ? this.pingMs * 0.6 + rtt * 0.4 : rtt;
      });
    }, 2000);
  }

  /**
   * Connect + sign in. Resolves once the account handshake completes.
   *
   * Free-tier hosts (Render) sleep when idle and take up to ~1 min to wake, so
   * this keeps trying until CONNECT_DEADLINE_MS and reports what is going on
   * through `onStatus` twice a second ("connecting" → "waking the server, 23 s
   * so far" → "signing in"). It never hangs silently: it ends with the welcome
   * message or with a ConnectError that says why (see wake.ts).
   */
  connect(serverUrl: string, name: string, opts: { tv?: boolean; onStatus?: (s: ConnectStatus) => void } = {}): Promise<WelcomeMsg> {
    return new Promise((resolve, reject) => {
      const tv = !!opts.tv;
      if (this.socket) this.close(); // never leave an older connection half-alive behind this one
      const socket = io(serverUrl, {
        transports: ['websocket', 'polling'],
        // A network that blocks WebSockets falls back to plain HTTP polling.
        tryAllTransports: true,
        timeout: 10000,
        // While the first connection is being made socket.io must not give up
        // by itself (8 quick failures used to end the retries after ~35 s while
        // the screen kept counting to 75): the deadline below decides.
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
      });
      this.socket = socket;
      let first = true;
      if (this.keepAwake) clearInterval(this.keepAwake);
      // A free host puts the server to sleep after 15 minutes without a web
      // request, and messages on an open socket may not count as one. While
      // this phone is signed in, ask /healthz every 4 minutes so a party is
      // never switched off in the middle of a series.
      const stayAwake = setInterval(() => {
        if (this.socket !== socket) { clearInterval(stayAwake); return; } // this connection was dropped
        if (socket.connected) fetch(`${serverUrl.replace(/\/$/, '')}/healthz`, { cache: 'no-store' }).catch(() => { /* next time */ });
      }, 4 * 60 * 1000);
      this.keepAwake = stayAwake;
      const t0 = Date.now();
      const probe = new AbortController();
      let settled = false; // the first attempt has ended (signed in or failed)
      let awake = false, awakeAt = 0, signingIn = false;
      const settle = () => {
        settled = true;
        clearInterval(ticker);
        probe.abort();
        this.cancelConnect = null;
      };
      const fail = (err: ConnectError) => {
        if (settled) return;
        settle();
        clearInterval(stayAwake);
        socket.close();
        if (this.socket === socket) this.socket = null;
        reject(err);
      };
      // Lets the UI abandon a connect attempt (dead/sleeping server) without
      // waiting out the full deadline.
      this.cancelConnect = () => fail(new ConnectError('cancelled', 'cancelled'));
      const ticker = setInterval(() => {
        const elapsed = Date.now() - t0;
        if (elapsed > CONNECT_DEADLINE_MS) { fail(awake ? blockedError() : noAnswerError()); return; }
        if (awake && !signingIn && Date.now() - awakeAt > BLOCKED_AFTER_MS) { fail(blockedError()); return; }
        opts.onStatus?.(connectStatus(elapsed, awake, signingIn));
      }, 500);
      opts.onStatus?.(connectStatus(0, false, false));
      // Ask "are you up?" alongside the socket: it tells waking from connecting,
      // and the moment it answers the socket retries at once instead of
      // sitting out its back-off delay.
      void probeUntilAwake(serverUrl, probe.signal).then((up) => {
        if (!up || settled) return;
        awake = true;
        awakeAt = Date.now();
        if (!socket.connected) { socket.disconnect(); socket.connect(); }
      });
      socket.on('connect_error', (e: Error) => {
        // `active` = socket.io is retrying by itself (the server was not reached).
        if (settled || socket.active) return;
        // Otherwise the server answered and said no (server/src/lifecycle.ts).
        if (e.message === 'server_restarting') { setTimeout(() => { if (!settled) socket.connect(); }, 2000); return; }
        fail(refusalError(e.message));
      });
      socket.on('connect', () => {
        signingIn = true;
        // A TV signs in as a viewer: no stored token is sent and nothing is saved,
        // so a laptop used both to play and as the TV keeps its player account.
        // A player who was in a series asks for the same seat back (see markLive).
        const key = tokenKey(serverUrl);
        const hello = tv
          ? { name, tv: true }
          : { token: store.get(key) ?? undefined, name, sid: tabSid(), resume: isMarkedLive() || undefined };
        socket.emit('hello', hello, (w: WelcomeMsg) => {
          if (socket !== this.socket) return;
          if (!settled) {
            settle();
            // From here on a lost connection is retried quickly and for as long
            // as it takes: a phone that was locked for a few seconds should be
            // back in its seat within a second or two. The online UI decides
            // when to give up; a TV never does.
            socket.io.reconnectionDelay(400);
            socket.io.reconnectionDelayMax(1500);
          }
          this.me = w;
          this.signedIn = true;
          if (!tv) {
            store.set(key, w.token);
            if (key === TOKEN_KEY) store.set(NAME_KEY, w.name); // another server never renames you at home
          }
          const again = !first;
          first = false;
          this.startPing();
          resolve(w);
          this.cb.onReady?.(w, again);
        });
      });
      // The server is about to restart (an update): the drop that follows is not a bad link.
      socket.on('server:shutdown', () => { this.serverRestartAt = Date.now(); });
      socket.on('queue:update', (m: QueueUpdateMsg) => this.cb.onQueue?.(m));
      socket.on('room:update', (m: RoomUpdateMsg) => this.cb.onRoom?.(m));
      socket.on('match:start', (m: MatchStartMsg) => this.cb.onMatchStart?.(m));
      socket.on('state', (m: StateMsg) => this.cb.onState?.(m));
      socket.on('match:end', (m: MatchEndMsg) => this.cb.onMatchEnd?.(m));
      socket.on('series:next', (m: SeriesNextMsg) => {
        // The countdown before each game is free loading time: fetch the four
        // heroes' models now instead of when the match is already running.
        for (const p of m.players ?? []) preloadCharModel(p.heroKey);
        this.cb.onSeriesNext?.(m);
      });
      socket.on('series:end', (m: SeriesEndMsg) => this.cb.onSeriesEnd?.(m));
      socket.on('reaction:show', (m: ReactionShowMsg) => this.cb.onReaction?.(m));
      socket.on('rematch:update', (m: RematchUpdateMsg) => this.cb.onRematch?.(m));
      socket.on('party:result', (m: PartyResultMsg) => this.cb.onPartyResult?.(m));
      socket.on('seat:update', (m: SeatUpdateMsg) => this.cb.onSeat?.(m));
      socket.on('afk:warn', (m: AfkWarnMsg) => this.cb.onAfkWarn?.(m));
      socket.on('afk:removed', (m: AfkRemovedMsg) => this.cb.onAfkRemoved?.(m));
      socket.on('series:closed', () => this.cb.onSeriesClosed?.());
      socket.on('tv:closed', (m: TvClosedMsg) => this.cb.onTvClosed?.(m));
      socket.on('disconnect', (reason: string) => {
        if (socket !== this.socket) return;
        this.signedIn = false;
        this.pingMs = 0;
        // socket.io does not re-connect by itself when the SERVER closed the link
        // (e.g. this tab's older connection was replaced): do it by hand.
        // If it was replaced by a duplicate of this tab, coming back under the same
        // tab id would throw THAT one out in turn, for ever: take a new id first.
        if (reason === 'io server disconnect') {
          newTabSid();
          setTimeout(() => { if (socket === this.socket) socket.connect(); }, 300);
        }
        this.cb.onDisconnect?.(reason);
      });
    });
  }

  setHero(heroKey: string) {
    this.socket?.emit('hero', heroKey);
  }
  joinQueue() {
    this.socket?.emit('queue:join');
  }
  leaveQueue() {
    this.socket?.emit('queue:leave');
  }
  createRoom(): Promise<string | null> {
    return this.ask<string | null>('room:create', [], null);
  }
  joinRoom(code: string): Promise<string | null> {
    return this.ask<string | null>('room:join', [code], null);
  }
  leaveRoom() {
    this.socket?.emit('room:leave');
  }
  setRoomMode(mode: 'ffa' | '2v2') {
    this.socket?.emit('room:mode', mode);
  }
  setRoomGame(gameId: string) {
    this.socket?.emit('room:game', gameId);
  }
  toggleTeam() {
    this.socket?.emit('room:team');
  }
  startRoom() {
    this.socket?.emit('room:start');
  }
  /** Results screen of a party-room series: take the whole room back to its lobby now. */
  backToLobby() {
    this.socket?.emit('room:lobby');
  }
  sendInput(msg: InputMsg) {
    // Never queue inputs while the link is down: socket.io would replay them all on re-connect.
    if (this.socket?.connected) this.socket.emit('input', msg);
  }
  sendReaction(emoji: string) {
    this.socket?.emit('reaction', emoji);
  }
  voteRematch() {
    this.socket?.emit('rematch:vote');
  }
  leaveSeries() {
    this.socket?.emit('series:leave');
  }
  /** "I am still here": answers the AFK question of a card or a game. */
  afkHere() {
    this.socket?.emit('afk:here');
  }

  // --- TV mode: a big screen that watches a room without taking a seat ---------
  /** Ask the server for an ack; resolves `fallback` if it never answers (old server). */
  private ask<T>(event: string, args: unknown[], fallback: T, ms = 5000): Promise<T> {
    return new Promise((res) => {
      if (!this.socket || !this.socket.connected) { res(fallback); return; }
      const t = setTimeout(() => res(fallback), ms);
      this.socket.emit(event, ...args, (v: T) => { clearTimeout(t); res(v); });
    });
  }
  /** Open a room owned by this screen. Null = refused / the server has no TV mode. */
  createTvRoom(): Promise<string | null> {
    return this.ask<string | null>('tv:create', [], null);
  }
  /** Attach this screen to a party room that is still in its lobby. */
  watchRoom(code: string): Promise<TvJoinAck> {
    return this.ask<TvJoinAck>('tv:join', [code], { ok: false, reason: 'not_found' });
  }
}

export const net = new Net();
