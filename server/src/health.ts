import type { Express, Request } from 'express';
import type { Server } from 'socket.io';
import { clientIp, config } from './config.js';
import { backup, dataDirWritable } from './backup.js';
import { counters, log, snapshot } from './metrics.js';

// GET /healthz  tiny yes/no for the host's health check (503 while shutting down)
// GET /health   everything a person needs to see whether the server is well:
//               open it in a phone browser — "ok": true means the server is up.

export interface LobbyStats {
  players: number; // signed-in phones
  screens: number; // TV-mode viewers
  rooms: number; // party lobbies waiting to start
  queue: number; // players waiting in quick play
  series: number; // best-of-5 series in progress
  games: number; // mini-games being simulated right now
}

export const state = { draining: false, startedAt: Date.now() };

export function installHealth(app: Express, io: Server, lobbyStats: () => LobbyStats) {
  const writable = dataDirWritable();
  if (!writable) log.error('accounts.unwritable', { dataDir: config.dataDir, hint: 'scores cannot be saved: check the disk mount and its owner' });
  else if (!config.dataDirExplicit && !backup.enabled) {
    log.warn('accounts.ephemeral', { dataDir: config.dataDir, hint: 'on a host without a disk, scores reset on every restart: set DATA_DIR to a mounted disk or STORE_URL (docs/SERVER-SETUP.md)' });
  }

  app.get('/healthz', (_req, res) => {
    res.set('Access-Control-Allow-Origin', '*'); // the game asks this to see whether a sleeping server is up yet
    res.set('Cache-Control', 'no-store');
    res.status(state.draining ? 503 : 200).json({ ok: !state.draining });
  });

  app.get('/health', (req: Request, res) => {
    const m = snapshot();
    const mem = process.memoryUsage(); // live, so the value is right from the first second
    const mb = (bytes: number) => Math.round(bytes / 10485.76) / 100;
    const body: Record<string, unknown> = {
      ok: !state.draining,
      status: state.draining ? 'restarting' : 'ok',
      version: config.version,
      commit: config.commit,
      node: process.version,
      uptimeSec: Math.round(process.uptime()),
      startedAt: new Date(state.startedAt).toISOString(),
      sockets: io.engine.clientsCount,
      ...lobbyStats(),
      limits: { maxConnections: config.maxConnections, maxPerIp: config.maxConnPerIp },
      tick: m.last5s.tick,
      loopLag: m.last5s.loopLag,
      cpuPct: m.last5s.cpuPct,
      memory: { rssMb: mb(mem.rss), heapMb: mb(mem.heapUsed) },
      traffic: { outKbps: m.last5s.outKbps, outMsgsPerSec: m.last5s.outMsgsPerSec, inKbps: m.last5s.inKbps, inMsgsPerSec: m.last5s.inMsgsPerSec },
      worst60s: m.worst60s,
      tickOverrunsTotal: m.tickOverrunsTotal,
      errors: { ...counters },
      accounts: {
        // 'disk' survives restarts only if DATA_DIR is a mounted disk / Docker volume.
        saved: !writable ? 'nowhere (folder not writable)' : backup.enabled ? 'disk + online backup' : config.dataDirExplicit ? 'disk (DATA_DIR)' : 'temporary folder (lost on redeploy)',
        backup: backup.enabled
          ? { restored: backup.restored, lastOkSecAgo: backup.lastOkAt ? Math.round((Date.now() - backup.lastOkAt) / 1000) : null, failures: backup.failures, lastError: backup.lastError || undefined }
          : undefined,
      },
      ping: { intervalMs: config.pingIntervalMs, timeoutMs: config.pingTimeoutMs },
      origins: config.origins,
    };
    // /health?whoami=1 shows the address the server believes YOU have. It must
    // be your phone's public IP — if it is the proxy's, TRUST_PROXY is wrong.
    if (req.query.whoami !== undefined) body.yourIp = clientIp(req.headers, req.socket.remoteAddress);
    res.set('Access-Control-Allow-Origin', '*'); // the Pages client reads it to tell "asleep" from "awake"
    res.set('Cache-Control', 'no-store');
    res.status(state.draining ? 503 : 200).json(body);
  });

  // One line a minute while anyone is connected (and one every 15 min when idle),
  // so lag can be explained after the fact from the host's log.
  let idleTicks = 0;
  setInterval(() => {
    const sockets = io.engine.clientsCount;
    if (sockets === 0 && ++idleTicks % 15 !== 0) return;
    if (sockets > 0) idleTicks = 0;
    const m = snapshot();
    const s = lobbyStats();
    log.info('stats', {
      sockets, players: s.players, screens: s.screens, rooms: s.rooms, queue: s.queue, series: s.series, games: s.games,
      tick_p95_ms: m.worst60s.tickP95Ms, tick_max_ms: m.worst60s.tickMaxMs, lag_p95_ms: m.worst60s.loopLagP95Ms, lag_max_ms: m.worst60s.loopLagMaxMs,
      cpu_pct: m.last5s.cpuPct, rss_mb: m.last5s.rssMb, out_kbps: m.last5s.outKbps,
    });
  }, 60000).unref();
}
