// POWCHEE OS (new app): offline worker.
//
// 1. Replaces the old app's worker at the same address. The old worker served its own
//    saved copy of the old app; on first open, this worker deletes that copy and reloads
//    any open window, so the phone switches to the new app on its own.
// 2. Always asks the network first for the app's own files, so a new publish shows up
//    right away. A saved copy is used only when there is no internet; the app then shows
//    "Offline" and catches up when the connection is back.
// Supabase requests (another address) are never touched.
const SHELL = 'powchee-os2-shell';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const old = keys.filter((k) => k !== SHELL);
    await Promise.all(old.map((k) => caches.delete(k)));
    await self.clients.claim();
    if (old.length) {   // coming from the old app: reload what is on screen
      const wins = await self.clients.matchAll({ type: 'window' });
      wins.forEach((w) => w.navigate(w.url).catch(() => {}));
    }
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(SHELL);
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch (e) {
      return (await cache.match(req, { ignoreSearch: true })) ||
             (req.mode === 'navigate' && await cache.match('./index.html')) ||
             (req.mode === 'navigate' && await cache.match('./')) ||
             Response.error();
    }
  })());
});
