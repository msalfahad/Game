import type { Server as HttpServer } from 'node:http';
import type { Server, ServerOptions } from 'socket.io';
import { clientIp, config, originAllowed } from './config.js';
import { uploadAccounts } from './backup.js';
import { state } from './health.js';
import { counters, log, recordIn, recordOut, startMetrics } from './metrics.js';
import { Bucket } from './guard.js';

// Process-level behaviour: which connections are let in, what happens on a
// crash, and how the server stops without leaving phones hanging.

/** Options for `new Server(http, …)`. */
export function socketOptions(): Partial<ServerOptions> {
  return {
    // Polling requests are plain HTTP, so the browser enforces CORS on them:
    // an allowed site gets its own origin echoed back, any other site gets no
    // CORS header. WebSocket connections are not covered by CORS — the gate
    // below checks them. No cookies are used, so `credentials` stays off.
    cors: (req, cb) => cb(null, { origin: originAllowed(req.headers.origin, req.headers), methods: ['GET', 'POST'] }),
    // The largest legitimate packet is a ~100-byte input or hello message.
    maxHttpBufferSize: 16 * 1024,
    pingInterval: config.pingIntervalMs,
    pingTimeout: config.pingTimeoutMs,
    // Compressing 30 small snapshots a second per phone costs more CPU than
    // the bytes are worth on a small instance.
    perMessageDeflate: false,
    serveClient: false,
  };
}

/**
 * Connection gate, run once per new socket before any game code sees it:
 *  - the web site must be allowed (see config.originAllowed),
 *  - the instance must have room (MAX_CONNECTIONS),
 *  - one address may not hold or open an unreasonable number of sockets.
 * A refused client receives a `connect_error` whose message says why, so the
 * game can show something better than "could not connect".
 */
export function installGate(io: Server) {
  startMetrics();
  const perIp = new Map<string, { n: number; rate: Bucket; seen: number }>();
  let accepted = 0; // sockets currently let in
  // Whole mobile networks share one address (carrier NAT), so the per-address
  // limits are generous: they stop one machine from opening thousands of
  // sockets, not a family or a school.
  // New sockets per address: a burst of 1.5x the limit, refilled over 20 s (60 and 2/s by default).
  const NEW_PER_IP = [Math.ceil(config.maxConnPerIp * 1.5), config.maxConnPerIp / 20] as const;
  setInterval(() => {
    const cutoff = Date.now() - 120000;
    for (const [ip, e] of perIp) if (e.n <= 0 && e.seen < cutoff) perIp.delete(ip);
  }, 60000).unref();

  io.use((socket, next) => {
    const refuse = (code: string, counter: 'refusedOrigin' | 'refusedFull', fields: Record<string, unknown>) => {
      counters[counter]++;
      if (counters[counter] <= 20 || counters[counter] % 100 === 0) log.warn('conn.refused', { reason: code, ...fields });
      next(new Error(code));
    };
    const headers = socket.handshake.headers;
    if (state.draining) return refuse('server_restarting', 'refusedFull', {});
    if (!originAllowed(headers.origin, headers)) {
      return refuse('origin_not_allowed', 'refusedOrigin', { origin: headers.origin, hint: 'add this site to ALLOWED_ORIGINS' });
    }
    // Count sockets this gate let in — the engine's own count already includes
    // the ones still waiting here, so a burst of arrivals would refuse them all.
    if (accepted >= config.maxConnections) return refuse('server_full', 'refusedFull', { sockets: accepted });
    const ip = clientIp(headers, socket.handshake.address);
    let e = perIp.get(ip);
    if (!e) perIp.set(ip, (e = { n: 0, rate: new Bucket(...NEW_PER_IP), seen: 0 }));
    e.seen = Date.now();
    if (e.n >= config.maxConnPerIp || !e.rate.take()) return refuse('too_many_connections', 'refusedFull', { ip, open: e.n });
    e.n++;
    accepted++;
    counters.connections++;
    const entry = e;
    socket.on('disconnect', () => { accepted--; entry.n--; entry.seen = Date.now(); });
    next();
  });

  // Traffic accounting for /health and the load tests: socket payload only
  // (WebSocket framing and TCP/IP headers add roughly 50 bytes per message).
  io.engine.on('connection', (raw: { on: (ev: string, fn: (p: { data?: unknown }) => void) => void }) => {
    raw.on('packetCreate', (p) => recordOut(typeof p.data === 'string' ? p.data.length : 1));
    raw.on('packet', (p) => recordIn(typeof p.data === 'string' ? p.data.length : 1));
  });
}

/**
 * Crash policy and graceful stop.
 *
 * A thrown error in one handler or one game is caught where it happens (see
 * guard.ts) and never reaches this point. What does arrive here is a bug
 * outside any guard. The process keeps running — exiting would end every
 * family's match — unless errors keep coming (5 in a minute): then something
 * is really broken, scores are saved and the process exits so the host starts
 * a clean one.
 *
 * SIGTERM (every redeploy and every host restart): players are told the
 * server is restarting, scores are saved (and backed up), then all sockets
 * are closed. A socket closed by the server makes socket.io clients reconnect
 * by themselves, to the new instance.
 */
export function installLifecycle(http: HttpServer, io: Server, saveNow: () => void) {
  const recent: number[] = [];
  const onFatal = (kind: 'uncaught' | 'rejections', e: unknown) => {
    counters[kind]++;
    log.error(kind === 'uncaught' ? 'process.uncaught_exception' : 'process.unhandled_rejection', { err: e instanceof Error ? e : String(e), policy: 'kept-running' });
    const now = Date.now();
    recent.push(now);
    while (recent.length && recent[0] < now - 60000) recent.shift();
    if (recent.length >= 5 && !state.draining) {
      log.error('process.crash_loop', { errors_last_minute: recent.length, policy: 'saving-and-restarting' });
      shutdown('crash-loop', 1);
    }
  };
  process.on('uncaughtException', (e) => onFatal('uncaught', e));
  process.on('unhandledRejection', (e) => onFatal('rejections', e));

  let stopping = false;
  const shutdown = (why: string, code: number) => {
    if (stopping) { process.exit(code); return; } // a second signal: stop right now
    stopping = true;
    state.draining = true; // /healthz answers 503, new sockets are refused
    const sockets = io.engine.clientsCount;
    log.info('server.stopping', { why, sockets, graceMs: config.shutdownGraceMs });
    const hardStop = setTimeout(() => process.exit(code), config.shutdownGraceMs + 6000);
    hardStop.unref();
    try { io.emit('server:shutdown', { reason: 'restart', retryMs: 2000 }); } catch { /* nobody to tell */ }
    try { saveNow(); } catch (e) { log.error('accounts.flush_failed', { err: e as Error }); }
    const backedUp = uploadAccounts(3000).catch(() => undefined);
    const told = new Promise((r) => setTimeout(r, sockets > 0 ? config.shutdownGraceMs : 0));
    void Promise.all([backedUp, told]).then(() => {
      // Closing the engine drops every socket with "transport close", which is
      // the reason that makes clients reconnect on their own.
      void io.close(() => {
        log.info('server.stopped', { why });
        process.exit(code);
      });
      setTimeout(() => http.closeAllConnections?.(), 500).unref(); // a stuck request must not delay the stop
    });
  };
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => shutdown(sig, 0));

  // Reverse proxies reuse idle connections for about a minute. Node's default
  // of 5 s closes them first, which shows up as random 502 errors on the host.
  http.keepAliveTimeout = 65000;
  http.headersTimeout = 66000;
}
