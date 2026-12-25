import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingHttpHeaders } from 'node:http';

// Everything about how the server runs in production is read here, once, from
// environment variables. Every setting has a default that works on Render and
// in the Docker image, so the owner never has to set any of them.
//
//   PORT                 port to listen on (Render sets it)              3001
//   DATA_DIR             where accounts.json lives                       ./server-data
//   ALLOWED_ORIGINS      extra web sites allowed to connect, comma-separated
//                        ("https://play.example.com,https://*.example.org");
//                        "*" allows every site
//   TRUST_PROXY          how to read the player's real IP behind a proxy:
//                        0 = no proxy, 1 = one proxy (Caddy), 2 = two, …,
//                        "first" = left-most X-Forwarded-For entry (Render)
//   PING_INTERVAL_MS     socket keep-alive interval                      10000
//   PING_TIMEOUT_MS      silence after a ping before the link is dead    20000
//   MAX_CONNECTIONS      sockets the instance accepts in total           400
//   MAX_CONN_PER_IP      sockets one IP address may hold                 40
//   SHUTDOWN_GRACE_MS    time clients get to hear "server restarting"    1500
//   STORE_URL/STORE_TOKEN optional free account backup, see backup.ts

const int = (raw: string | undefined, def: number, min: number, max: number): number => {
  const n = Number(raw);
  return raw !== undefined && raw !== '' && Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : def;
};

function readVersion(): string {
  // server/package.json sits next to dist/ in every layout (repo, Render, Docker image).
  for (const p of [join(process.cwd(), 'server', 'package.json'), join(process.cwd(), 'package.json')]) {
    try {
      const pkg = JSON.parse(readFileSync(p, 'utf8')) as { name?: string; version?: string };
      if (pkg.name === 'bash-arena-server' && pkg.version) return pkg.version;
    } catch { /* try the next place */ }
  }
  return '0.0.0';
}

/** The Pages site that belongs to the repo this server was deployed from. */
function pagesOriginOfRepo(): string[] {
  const slug = process.env.RENDER_GIT_REPO_SLUG ?? process.env.GITHUB_REPOSITORY ?? '';
  const owner = slug.split('/')[0]?.toLowerCase();
  return owner && /^[a-z0-9-]+$/.test(owner) ? [`https://${owner}.github.io`] : [];
}

const normOrigin = (o: string) => o.trim().toLowerCase().replace(/\/+$/, '');

function parseTrustProxy(raw: string | undefined): number | 'first' {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === 'first' || v === 'true') return 'first';
  return int(v, 0, 0, 10);
}

export const config = {
  port: int(process.env.PORT, 3001, 0, 65535),
  version: readVersion(),
  /** Git commit of this build: Render sets RENDER_GIT_COMMIT, the Docker image GIT_SHA. */
  commit: (process.env.GIT_SHA || process.env.RENDER_GIT_COMMIT || process.env.SOURCE_COMMIT || 'unknown').slice(0, 12),
  dataDir: process.env.DATA_DIR ?? join(process.cwd(), 'server-data'),
  /** False when DATA_DIR was not set: the default folder is erased on every redeploy on free hosts. */
  dataDirExplicit: !!process.env.DATA_DIR,
  // The live GitHub Pages site is always allowed, plus the Pages site of the
  // repo owner this instance was deployed from (forks), plus ALLOWED_ORIGINS.
  origins: [...new Set([
    'https://msalfahad.github.io',
    ...pagesOriginOfRepo(),
    ...(process.env.ALLOWED_ORIGINS ?? '').split(',').map(normOrigin).filter(Boolean),
  ])],
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  // Phones on mobile data: a ping every 10 s keeps carrier NAT mappings and
  // proxy idle timers alive (the default is 25 s); 20 s of silence is allowed
  // before the link counts as dead, so a tunnel or a cell hand-over survives.
  // Notice a dead connection (locked phone, lost Wi-Fi) within ~15 s, so the seat
  // is handed to a bot, and can be reclaimed, soon.
  pingIntervalMs: int(process.env.PING_INTERVAL_MS, 5000, 2000, 60000),
  pingTimeoutMs: int(process.env.PING_TIMEOUT_MS, 10000, 3000, 120000),
  maxConnections: int(process.env.MAX_CONNECTIONS, 400, 1, 100000),
  maxConnPerIp: int(process.env.MAX_CONN_PER_IP, 40, 1, 100000),
  shutdownGraceMs: int(process.env.SHUTDOWN_GRACE_MS, 1500, 0, 30000),
} as const;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const hostnameOf = (hostHeader: string) => hostHeader.trim().toLowerCase().replace(/:\d+$/, '');

/**
 * May a page from `origin` talk to this server?
 *  - no Origin header: not a browser page (health checks, native tools) → yes;
 *  - the game served by this very server (same host name, any port) → yes;
 *  - a page on this computer (localhost) → yes, that is a developer;
 *  - otherwise only the sites in the allow-list ("*" = everyone, and
 *    "https://*.example.com" matches every sub-domain).
 * Accounts are a token inside the hello message, never a cookie, so a foreign
 * site could not steal anything — the list only stops other sites from using
 * this server as their own.
 */
export function originAllowed(origin: string | undefined, headers: IncomingHttpHeaders): boolean {
  if (!origin) return true;
  const o = normOrigin(origin);
  if (config.origins.includes('*') || config.origins.includes(o)) return true;
  let host: string;
  try {
    host = new URL(o).hostname;
  } catch {
    return false; // "null" (a file:// page or a sandboxed frame) or garbage
  }
  if (LOOPBACK.has(host) || LOOPBACK.has(`[${host}]`)) return true;
  for (const h of [headers.host, headers['x-forwarded-host']]) {
    const first = (Array.isArray(h) ? h[0] : h)?.split(',')[0];
    if (first && hostnameOf(first) === host) return true;
  }
  return config.origins.some((rule) => {
    const star = rule.indexOf('*.');
    if (star < 0) return false;
    const scheme = rule.slice(0, star); // "https://"
    const suffix = rule.slice(star + 1); // ".example.com"
    return o.startsWith(scheme) && o.endsWith(suffix) && o.length > scheme.length + suffix.length;
  });
}

/**
 * The player's real address. Behind Render or Caddy the TCP peer is the
 * proxy, and the real address is in X-Forwarded-For. Only as many entries as
 * there are trusted proxies are believed (counted from the right, like
 * Express), so a client cannot pick its own address by sending the header.
 */
export function clientIp(headers: IncomingHttpHeaders, remote: string | undefined): string {
  const peer = (remote ?? '').replace(/^::ffff:/, '') || 'unknown';
  if (config.trustProxy === 0) return peer;
  const raw = headers['x-forwarded-for'];
  const list = (Array.isArray(raw) ? raw.join(',') : raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length === 0) return peer;
  const ip = config.trustProxy === 'first' ? list[0] : list[Math.max(0, list.length - config.trustProxy)];
  return ip.replace(/^::ffff:/, '').slice(0, 64);
}
