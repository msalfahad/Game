import { createReadStream, statSync, type Stats } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { createGzip } from 'node:zlib';
import type { Request, Response, NextFunction } from 'express';

// Static-file helpers for the built client (no extra dependencies):
//  - cacheControlFor: content-hashed files are cached "forever"; the entry
//    points (index.html, sw.js, manifest) are always revalidated; everything
//    else (models, art, voices — stable names, no hash) is cached for a day.
//  - compressedStatic: serves the `.br` / `.gz` twin that the client build
//    writes next to each compressible file (vite.config.ts), and gzips on the
//    fly when a build has no twins. Range requests and already-compressed
//    media fall through to express.static.

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
};

const HASHED = /[-.][A-Za-z0-9_-]{8,}\.(js|css|woff2?|png|webp|jpg|svg|glb|wav|mp3)$/;
const YEAR = 'public, max-age=31536000, immutable';
const DAY = 'public, max-age=86400, stale-while-revalidate=604800';
const REVALIDATE = 'no-cache';

/** Cache policy for a path relative to the client build root. */
export function cacheControlFor(relPath: string): string {
  const p = relPath.split(sep).join('/').replace(/^\/+/, '');
  if (p === '' || p === 'index.html' || p === 'sw.js' || p.endsWith('.html') || p.endsWith('.webmanifest')) return REVALIDATE;
  if (p.startsWith('assets/') && HASHED.test(p)) return YEAR;
  return DAY;
}

function stat(path: string): Stats | null {
  try {
    const st = statSync(path);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

const etagOf = (st: Stats, enc: string) => `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}${enc ? '-' + enc : ''}"`;

export function compressedStatic(root: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.headers.range) return next();
    let rel: string;
    try {
      rel = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    if (rel.includes('\0')) return next();
    if (rel.endsWith('/')) rel += 'index.html';
    const type = TYPES[extname(rel).toLowerCase()];
    if (!type) return next(); // images, audio, fonts: already compressed → express.static
    const file = normalize(join(root, rel));
    if (!file.startsWith(root + sep)) return next(); // path traversal
    const st = stat(file);
    if (!st) return next();

    const accept = String(req.headers['accept-encoding'] ?? '');
    const br = /\bbr\b/.test(accept) ? stat(file + '.br') : null;
    const gz = !br && /\bgzip\b/.test(accept) ? stat(file + '.gz') : null;
    const onTheFly = !br && !gz && /\bgzip\b/.test(accept) && st.size > 1024;
    const enc = br ? 'br' : gz || onTheFly ? 'gzip' : '';

    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', cacheControlFor(rel));
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Last-Modified', st.mtime.toUTCString());
    const etag = etagOf(st, enc);
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    if (enc) res.setHeader('Content-Encoding', enc);
    const pre = br ?? gz;
    if (pre) res.setHeader('Content-Length', pre.size);
    else if (!onTheFly) res.setHeader('Content-Length', st.size);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const src = createReadStream(pre ? file + (br ? '.br' : '.gz') : file);
    src.on('error', () => {
      if (res.headersSent) { res.destroy(); return; }
      for (const h of ['Content-Encoding', 'Content-Length', 'Content-Type', 'ETag', 'Last-Modified']) res.removeHeader(h);
      next();
    });
    if (onTheFly) src.pipe(createGzip({ level: 6 })).pipe(res);
    else src.pipe(res);
  };
}
