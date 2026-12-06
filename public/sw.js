/**
 * Krisha Service Worker — Offline UI Shell Cache
 *
 * Strategy:
 *  - API calls (/api/*) and Vite dev modules (/src/*, /@*, /node_modules/*, *.ts/*.tsx) → Network-only (never intercepted)
 *  - Navigation / HTML shell ('/', '/index.html') → Network-first with cache fallback
 *  - Static shell assets (/assets/, /fonts/, /globe/, /model/, /manifest.webmanifest) → Cache-first
 *
 * Cache is versioned: bump CACHE_VERSION when deploying new builds so stale
 * assets are cleared automatically on the next SW activation.
 */

const CACHE_VERSION = 'krisha-v4';
const SHELL_CACHE  = `${CACHE_VERSION}-shell`;
const FONT_CACHE   = `${CACHE_VERSION}-fonts`;

// Assets that must be pre-cached for the UI to render offline.
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/fonts/fonts.css',
  '/fonts/Manrope-latin.woff2',
  '/fonts/Manrope-latin-ext.woff2',
];

const DEV_BYPASS_PREFIXES = ['/api/', '/src/', '/node_modules/', '/@'];

function shouldBypassCache(url) {
  if (DEV_BYPASS_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    return true;
  }
  if (url.searchParams.has('t') || url.searchParams.has('v') || url.searchParams.has('import')) {
    return true;
  }
  if (/\.(ts|tsx|mts|jsx)$/.test(url.pathname)) {
    return true;
  }
  return false;
}

// ─── Install ──────────────────────────────────────────────────────────────────
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(PRECACHE_URLS))
  );
  // Take control immediately — don't wait for old SW to die.
  self.skipWaiting();
});

// ─── Activate ─────────────────────────────────────────────────────────────────
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('krisha-') && key !== SHELL_CACHE && key !== FONT_CACHE)
          .map((key) => caches.delete(key))
      )
    )
  );
  // Claim all existing clients so the new SW takes effect immediately.
  self.clients.claim();
});

// ─── Fetch ────────────────────────────────────────────────────────────────────
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // 1. Never intercept API calls or Vite dev/source module requests.
  if (url.origin === self.location.origin && shouldBypassCache(url)) {
    return;
  }

  // 2. HTML navigations stay network-first so new deployments/dev sessions never get stale entry HTML.
  if (request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(networkWithCacheFallback(request, SHELL_CACHE));
    return;
  }

  // 3. Same-origin static assets (hashed /assets/, /fonts/, /globe/, /model/, etc.) → cache-first.
  if (url.origin === self.location.origin) {
    event.respondWith(cacheFirst(request, SHELL_CACHE));
    return;
  }

  // 4. Everything else → network with cache fallback.
  event.respondWith(networkWithCacheFallback(request, SHELL_CACHE));
});

// ─── Strategies ───────────────────────────────────────────────────────────────

/**
 * Cache-first: return cached copy instantly; refresh cache in background.
 */
async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) {
    // Background refresh (don't await)
    fetchAndCache(request, cache).catch(() => {});
    return cached;
  }
  return fetchAndCache(request, cache);
}

/**
 * Network-first with cache fallback for offline.
 */
async function networkWithCacheFallback(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    if (request.mode === 'navigate') {
      const shell = await cache.match('/');
      if (shell) return shell;
    }
    return new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
  }
}

/**
 * Fetch a request and store it in the given cache; return the response.
 */
async function fetchAndCache(request, cache) {
  const response = await fetch(request);
  // Only cache successful, non-opaque responses.
  if (response.ok && response.type !== 'opaque') {
    cache.put(request, response.clone());
  }
  return response;
}
