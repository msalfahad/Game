import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { networkInterfaces } from 'node:os';
import express from 'express';
import { Server } from 'socket.io';
import { loadAccounts, hello, leaderboard, flushAccountsSync, type Account } from './accounts.js';
import { Lobby } from './rooms.js';
import { Bucket } from './guard.js';
import { cacheControlFor, compressedStatic } from './static.js';
import type { WelcomeMsg } from './protocol.js';
import { config } from './config.js';
import { log } from './metrics.js';
import { installHealth } from './health.js';
import { installGate, installLifecycle, socketOptions } from './lifecycle.js';
import { restoreAccounts, startBackup } from './backup.js';

// Bash Arena multiplayer server. Serves the built client from ../dist (when
// present, e.g. on Render) and runs accounts + rooms + quick-play + matches
// over Socket.IO. GitHub Pages clients connect cross-origin; which sites may do
// so, the crash policy and the graceful stop live in config.ts / lifecycle.ts.

const PORT = config.port;

const app = express();
app.disable('x-powered-by');
// Behind Render / Caddy the real client address is in X-Forwarded-For.
app.set('trust proxy', config.trustProxy === 'first' ? true : config.trustProxy);
// The client build lives at repo-root/dist. Depending on where the server is
// started from (repo root on Render, server/ in dev), probe for index.html.
const distDir = [resolve(process.cwd(), 'dist'), resolve(process.cwd(), '..', 'dist')]
  .find((d) => existsSync(join(d, 'index.html')));
if (distDir) {
  // Text assets go out brotli/gzip-compressed; hashed files are cached for a
  // year, index.html + sw.js are always revalidated (see static.ts).
  app.use(compressedStatic(distDir));
  app.use(express.static(distDir, {
    setHeaders: (res, filePath) => res.setHeader('Cache-Control', cacheControlFor(relative(distDir, filePath))),
  }));
  log.info('client.serving', { dir: distDir });
}
// The static client (GitHub Pages) fetches this cross-origin, so CORS is open.
app.get('/leaderboard', (_req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'public, max-age=20');
  res.json({ rows: leaderboard(10) });
});

const http = createServer(app);
const io = new Server(http, socketOptions());
installGate(io); // allowed sites, connection limits, traffic counters

await restoreAccounts(); // only does something when an online backup is configured
loadAccounts();
const lobby = new Lobby();
installHealth(app, io, () => lobby.stats()); // GET /health and /healthz

// Per-socket rate limits as [burst, refill per second]. A real client sends
// 30 inputs/s and a handful of lobby actions per minute; anything over the
// limit is dropped silently, and a socket that keeps flooding is closed.
const LIMITS = {
  input: [90, 60],
  lobby: [20, 4],
  join: [8, 0.5], // room-code guesses
  reaction: [6, 2],
  hello: [4, 0.2],
  ping: [10, 2], // round-trip probes for the connection-quality indicator
} as const;
// Over-limit packets are forgiven at 50/s (a burst after a network stall is
// normal); a socket that runs through this allowance is flooding and is closed.
const FLOOD_ALLOWANCE = [2000, 50] as const;

io.on('connection', (socket) => {
  let authed = false;
  let welcome: WelcomeMsg | null = null;
  const flood = new Bucket(...FLOOD_ALLOWANCE);
  const buckets = {
    input: new Bucket(...LIMITS.input),
    lobby: new Bucket(...LIMITS.lobby),
    join: new Bucket(...LIMITS.join),
    reaction: new Bucket(...LIMITS.reaction),
    hello: new Bucket(...LIMITS.hello),
    ping: new Bucket(...LIMITS.ping),
  };

  /**
   * Register a handler that is rate-limited, optionally auth-gated, and can
   * never throw into Socket.IO: a bad payload is logged and ignored.
   */
  const on = (event: string, limit: keyof typeof buckets, needAuth: boolean, fn: (...args: unknown[]) => void) => {
    socket.on(event, (...args: unknown[]) => {
      if (!buckets[limit].take()) {
        if (!flood.take()) {
          console.warn(`[socket ${socket.id}] closed for flooding ('${event}')`);
          socket.disconnect(true);
        }
        return;
      }
      if (needAuth && !authed) return;
      try {
        fn(...args);
      } catch (e) {
        console.error(`[socket ${socket.id}] handler '${event}' threw (ignored):`, e);
      }
    });
  };
  /** The last argument, when it is a Socket.IO acknowledgement callback. */
  const ack = (args: unknown[]): ((v: unknown) => void) | null => {
    const last = args[args.length - 1];
    return typeof last === 'function' ? (last as (v: unknown) => void) : null;
  };

  on('hello', 'hello', false, (...args) => {
    const cb = ack(args);
    let resumed = false;
    // One account per connection: a repeated hello just gets the same answer
    // (it must not replace a session that is seated in a room or a match).
    if (!authed || !welcome) {
      const msg = args[0] !== null && typeof args[0] === 'object' ? (args[0] as Record<string, unknown>) : {};
      // TV mode: a big screen is a viewer, not a player — it gets a throwaway
      // identity (never stored, never on the leaderboard, never renames an account).
      const tv = msg.tv === true;
      const acc = tv ? tvAccount() : hello(msg.token, msg.name);
      const sid = typeof msg.sid === 'string' ? msg.sid.slice(0, 40) : '';
      // The same browser tab signing in again (page reload, or a re-connect the
      // server has not noticed yet) replaces its old connection; the seat that
      // connection held is then free to be reclaimed just below.
      if (!tv && sid) lobby.retireSameTab(acc.token, sid, socket.id)?.disconnect(true);
      lobby.addSession(socket, acc, tv, sid);
      authed = true;
      welcome = { token: acc.token, id: acc.id, name: acc.name, xp: acc.xp, games: acc.games, wins: acc.wins, features: ['tv', 'resume', 'rooms2', 'ping', 'party'] };
      if (tv) { const lan = lanUrlFor(socket.handshake.headers.host); if (lan) welcome.lanUrl = lan; }
      // Seat reclaim: a player who dropped out of a running series gets the same seat back.
      if (!tv && msg.resume === true) resumed = lobby.resume(socket.id);
    }
    const reply = resumed ? { ...welcome, resumed: true } : welcome;
    if (cb) cb(reply);
    else socket.emit('welcome', reply);
    // After the welcome, so the client knows it was resumed before the series messages arrive.
    if (resumed) lobby.afterResume(socket.id);
  });

  // Connection-quality probe: answered at once through the acknowledgement.
  on('net:ping', 'ping', false, (...args) => ack(args)?.(Date.now()));

  on('hero', 'lobby', true, (heroKey, dance) => lobby.setHero(socket.id, heroKey, dance));
  on('queue:join', 'lobby', true, () => lobby.joinQueue(socket.id));
  on('queue:leave', 'lobby', true, () => lobby.leaveQueue(socket.id));
  on('room:create', 'lobby', true, (...args) => {
    const code = lobby.createRoom(socket.id);
    ack(args)?.(code);
  });
  on('room:join', 'join', true, (...args) => {
    const joined = lobby.joinRoom(socket.id, args[0]);
    ack(args)?.(joined);
  });
  on('room:leave', 'lobby', true, () => lobby.leaveRoom(socket.id));
  on('room:mode', 'lobby', true, (mode) => lobby.setRoomMode(socket.id, mode));
  on('room:game', 'lobby', true, (gameId) => lobby.setRoomGame(socket.id, gameId));
  on('room:team', 'lobby', true, () => lobby.toggleTeam(socket.id));
  on('room:start', 'lobby', true, () => lobby.startRoom(socket.id));
  on('room:lobby', 'lobby', true, () => lobby.backToLobby(socket.id));
  on('input', 'input', true, (msg) => lobby.handleInput(socket.id, msg));
  // Series: between-game reactions, the all-vote rematch, and leaving to find a new game.
  on('reaction', 'reaction', true, (emoji) => lobby.sendReaction(socket.id, emoji));
  on('rematch:vote', 'lobby', true, () => lobby.voteRematch(socket.id));
  on('series:leave', 'lobby', true, () => lobby.leaveSeries(socket.id));
  // Party: "I am still here" — answers the AFK warning in a game and the question on a card.
  on('afk:here', 'lobby', true, () => lobby.confirmHere(socket.id));

  // TV mode: a big screen opens (or attaches to) a room as a non-playing viewer.
  on('tv:create', 'join', true, (...args) => {
    const cb = ack(args);
    const code = lobby.createTvRoom(socket.id);
    if (cb) cb(code);
  });
  on('tv:join', 'join', true, (...args) => {
    const cb = ack(args);
    const res = lobby.watchRoom(socket.id, args[0]);
    if (cb) cb(res);
  });

  socket.on('disconnect', () => {
    try {
      lobby.disconnect(socket.id);
    } catch (e) {
      console.error(`[socket ${socket.id}] disconnect cleanup threw:`, e);
    }
  });
});

// Hosts stop the process with SIGTERM on every redeploy: tell the players,
// save results, close every socket (lifecycle.ts). Also the crash policy.
installLifecycle(http, io, flushAccountsSync);
startBackup();

// --- TV mode helpers -----------------------------------------------------------
let tvSeq = 0;
function tvAccount(): Account {
  tvSeq = (tvSeq + 1) % 1e6;
  return { id: 'tv' + tvSeq, token: 'tv-' + tvSeq + '-' + Date.now().toString(36), name: 'TV', xp: 0, games: 0, wins: 0, createdAt: new Date().toISOString() };
}
/**
 * When the TV page was opened as http://localhost:PORT (a laptop running the
 * server at home), a QR code saying "localhost" is useless to a phone. Report
 * this machine's home-network address instead. Only answered for localhost.
 */
function lanUrlFor(host: string | undefined): string | undefined {
  if (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return undefined;
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) return `http://${ni.address}:${PORT}`;
    }
  }
  return undefined;
}

http.on('error', (e) => { log.error('server.listen_failed', { port: PORT, err: e }); process.exit(1); });
http.listen(PORT, () => {
  log.info('server.start', {
    port: PORT, version: config.version, commit: config.commit, node: process.version,
    dataDir: config.dataDir, trustProxy: config.trustProxy, origins: config.origins.join(','),
  });
  // Kept word for word: scripts/tv-socket-test.mjs and the QA harness wait for this line.
  console.log(`bash-arena server on :${PORT}`);
});
