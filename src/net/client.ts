import { io, type Socket } from 'socket.io-client';
import { preloadCharModel } from '../game/char3d';
import type {
  InputMsg, MatchEndMsg, MatchStartMsg, QueueUpdateMsg, ReactionShowMsg, RematchUpdateMsg,
  RoomUpdateMsg, SeriesEndMsg, SeriesNextMsg, StateMsg, TvClosedMsg, TvJoinAck, WelcomeMsg,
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

export function savedName(): string | null {
  return store.get(NAME_KEY);
}

/**
 * Where's the server? Same origin when the Node server serves the client;
 * `?server=` URL param or a remembered value otherwise (needed when the
 * client is on GitHub Pages and the server is on Render/Fly/Railway).
 */
export function resolveServerUrl(): string | null {
  const qs = new URLSearchParams(location.search).get('server');
  if (qs) {
    store.set(SERVER_KEY, qs);
    return qs;
  }
  // A server baked into the build wins over a remembered one, so players with
  // a stale saved URL (e.g. a retired host) move over automatically.
  const baked = import.meta.env.VITE_SERVER_URL;
  if (baked) return baked.replace(/\/$/, '');
  const saved = store.get(SERVER_KEY);
  if (saved) return saved;
  if (location.protocol === 'file:' || location.hostname.endsWith('github.io')) return null;
  return location.origin;
}

export function rememberServerUrl(url: string) {
  store.set(SERVER_KEY, url.trim().replace(/\/$/, ''));
}

export interface NetCallbacks {
  onQueue?: (m: QueueUpdateMsg) => void;
  onRoom?: (m: RoomUpdateMsg) => void;
  onMatchStart?: (m: MatchStartMsg) => void;
  onState?: (m: StateMsg) => void;
  onMatchEnd?: (m: MatchEndMsg) => void;
  onDisconnect?: () => void;
  // Best-of-5 series (owned by the online UI, not the per-game controller).
  onSeriesNext?: (m: SeriesNextMsg) => void;
  onSeriesEnd?: (m: SeriesEndMsg) => void;
  onReaction?: (m: ReactionShowMsg) => void;
  onRematch?: (m: RematchUpdateMsg) => void;
  // TV mode (src/ui/tv.ts): fired after every sign-in, including automatic
  // re-connects, and when the watched series closed because every player left.
  onReady?: (w: WelcomeMsg) => void;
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

  get connected(): boolean {
    return !!this.socket?.connected && !!this.me;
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
        const hello = tv ? { name, tv: true } : { token: store.get(TOKEN_KEY) ?? undefined, name };
        socket.emit('hello', hello, (w: WelcomeMsg) => {
          if (!settled) {
            settle();
            // From here on a lost connection is retried as before: a player's
            // phone 8 times; a TV sits in the living room all evening and never gives up.
            socket.io.reconnectionAttempts(tv ? Infinity : 8);
            socket.io.reconnectionDelay(2000);
          }
          this.me = w;
          if (!tv) {
            store.set(TOKEN_KEY, w.token);
            store.set(NAME_KEY, w.name);
          }
          resolve(w);
          this.cb.onReady?.(w);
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
      socket.on('tv:closed', (m: TvClosedMsg) => this.cb.onTvClosed?.(m));
      socket.on('disconnect', () => this.cb.onDisconnect?.());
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
    return new Promise((res) => this.socket?.emit('room:create', (code: string | null) => res(code)));
  }
  joinRoom(code: string): Promise<string | null> {
    return new Promise((res) => this.socket?.emit('room:join', code, (ok: string | null) => res(ok)));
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
  sendInput(msg: InputMsg) {
    this.socket?.emit('input', msg);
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

  // --- TV mode: a big screen that watches a room without taking a seat ---------
  /** Ask the server for an ack; resolves `fallback` if it never answers (old server). */
  private ask<T>(event: string, args: unknown[], fallback: T, ms = 5000): Promise<T> {
    return new Promise((res) => {
      if (!this.socket) { res(fallback); return; }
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
