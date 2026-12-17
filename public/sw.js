/* Open Study Deck service worker.
   - Hashed Vite bundles under /assets/: cache first.
   - Pages and other files: network first, cached copy when offline.
   - Never touches /api/* or other origins (Gemini, Turnstile, Razorpay, GA). */
const VERSION = 'osd-v1';
const SHELL = ['/', '/icons.svg', '/site.webmanifest', '/favicon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  const cacheCopy = (response) => {
    if (response.ok) {
      const copy = response.clone();
      caches.open(VERSION).then((cache) => cache.put(request, copy));
    }
    return response;
  };

  // Vite's hashed bundles never change: cache first.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(request).then((hit) => hit || fetch(request).then(cacheCopy)));
    return;
  }

  // Pages and unhashed files: network first, cached copy when offline.
  event.respondWith(
    fetch(request)
      .then(cacheCopy)
      .catch(() => caches.match(request).then((hit) => hit || (request.mode === 'navigate' ? caches.match('/') : Response.error())))
  );
});
