// Service worker: lets phones install the app and opens a saved copy when there is no signal.
// Network first: every load asks GitHub Pages for the newest files, so updates show up right away.
// The saved copy is only used when the phone is offline. Database calls (Supabase) are never cached.
const CACHE = "cd-scanner-v1";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", e => {
  const req = e.request;
  const url = new URL(req.url);
  // Only this site's own files (HTML, JS, CSS, icons). Everything else goes straight to the network.
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req, { cache: "no-cache" });
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: req.mode === "navigate" });
      if (hit) return hit;
      throw err;
    }
  })());
});
