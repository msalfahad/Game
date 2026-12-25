// Network-first service worker: players always get the newest game when
// online (no stale-version-on-phone problem); the cache is only a fallback so
// the game still opens and plays offline after the first visit.
//
// Bump CACHE when this file's behaviour changes, or when asset files were
// renamed / replaced by another format: the old cache is deleted on activate.
// v3: voices became MP3 (the old cache held up to 13 MB of WAV), the 2D hero
// strips became WebP, and light hero models were added.
const CACHE = 'ba-v3';
// Where the game page itself is kept, whatever query it was opened with
// (an invite link is "…/?room=ABCD" — it must still start offline later).
const SHELL = './';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// After a new page is stored, drop the hashed bundles (assets/index-*.js|css)
// it no longer references, so the cache does not grow by ~1 MB per release.
async function pruneOldBundles(cache, html) {
  const keys = await cache.keys();
  await Promise.all(keys.map((req) => {
    const path = new URL(req.url).pathname;
    const i = path.lastIndexOf('/assets/');
    if (i < 0) return null;
    const name = path.slice(i + 1); // "assets/index-abc123.js"
    return html.includes(name) ? null : cache.delete(req);
  }));
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/socket.io/')) return;
  if (req.headers.has('range')) return; // audio/video range requests can't be cached
  // Live server data must never be answered from the cache.
  if (/\/(leaderboard|healthz)$/.test(url.pathname)) return;
  const isPage = req.mode === 'navigate';
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          const html = isPage ? res.clone().text() : null;
          caches.open(CACHE)
            .then(async (c) => {
              await c.put(isPage ? SHELL : req, copy);
              if (html) await pruneOldBundles(c, await html);
            })
            .catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        // Offline: the page comes from the stored shell; any other file only
        // from its own cached copy. (A missing picture or sound must fail as
        // a missing file — it used to be answered with the HTML page.)
        const hit = await caches.match(isPage ? SHELL : req);
        return hit || Response.error();
      }),
  );
});
