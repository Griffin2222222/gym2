// GYM Tracker Service Worker
// Stale-while-revalidate for static assets, network-first for API/HTML.

const CACHE_NAME = 'gym-v1';

const PRECACHE_URLS = [
  '/',
  '/styles.css',
  '/app.js',
  '/icon.png',
  '/manifest.json',
];

// ── Install: precache shell assets ──────────────────────────────────────────
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

// ── Activate: purge old caches ──────────────────────────────────────────────
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n))
      ))
      .then(() => self.clients.claim())
  );
});

// ── Fetch strategy ──────────────────────────────────────────────────────────
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Only handle same-origin GET requests.
  if (url.origin !== self.location.origin) return;
  if (req.method !== 'GET') return;

  // API calls → network-only with offline fallback.
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(networkOnlyWithFallback(req, true));
    return;
  }

  // HTML navigations → network-first with cache fallback.
  if (req.mode === 'navigate') {
    event.respondWith(networkFirst(req));
    return;
  }

  // Static assets (CSS, JS, images) → stale-while-revalidate.
  event.respondWith(staleWhileRevalidate(req));
});

// ── Strategies ──────────────────────────────────────────────────────────────

/** Return cached copy immediately; update cache in background. */
async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);

  const fetchPromise = fetch(request).then((response) => {
    if (response.ok) cache.put(request, response.clone());
    return response;
  }).catch(() => null);

  // Return cached immediately if available, otherwise wait for network.
  return cached || (await fetchPromise) || offlineResponse(false);
}

/** Try network first; fall back to cache; then offline response. */
async function networkFirst(request) {
  try {
    const response = await fetch(request, { cache: 'reload' });
    const cache = await caches.open(CACHE_NAME);
    cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await caches.open(CACHE_NAME).then((c) => c.match(request));
    return cached || offlineResponse(false);
  }
}

/** Network-only; return structured offline error on failure. */
async function networkOnlyWithFallback(request, isJson) {
  try {
    return await fetch(request);
  } catch {
    return offlineResponse(isJson);
  }
}

/** Build a 503 offline response. */
function offlineResponse(json) {
  const body = json
    ? JSON.stringify({ error: 'Offline — server unreachable' })
    : 'Offline — server unreachable';
  return new Response(body, {
    status: 503,
    headers: {
      'Content-Type': json
        ? 'application/json; charset=utf-8'
        : 'text/plain; charset=utf-8',
    },
  });
}
