const CACHE = 'nova-play-autostream-v274-coming-soon';
const OFFLINE_ASSETS = ['./offline.html', './assets/icon-192.png'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(OFFLINE_ASSETS)).catch(() => {})
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.pathname.startsWith('/api/') || e.request.method !== 'GET' || e.request.headers.has('range')) {
    return;
  }
  if (u.origin !== location.origin) return;

  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request).catch(() => caches.match('./offline.html'))
    );
    return;
  }

  // Versioned static assets (/assets/*.js?v=..., images) -> Cache-First for instant 10ms reloads on Bot-Keep
  if (u.pathname.startsWith('/assets/') && (u.searchParams.has('v') || /\.(png|jpg|jpeg|webp|svg|woff2?)$/i.test(u.pathname))) {
    e.respondWith(
      caches.open(CACHE).then((cache) =>
        cache.match(e.request).then((cached) => {
          if (cached) return cached;
          return fetch(e.request).then((res) => {
            if (res && res.ok && res.status === 200) {
              cache.put(e.request, res.clone()).catch(() => {});
            }
            return res;
          });
        })
      )
    );
    return;
  }

  e.respondWith(
    fetch(e.request).catch(() => caches.match(e.request))
  );
});
