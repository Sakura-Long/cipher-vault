/*
 * CipherVault minimal offline Service Worker.
 * Security boundary: only same-origin static assets / the app shell are cached.
 * Every /api/* request, every non-GET request and every cross-origin request is
 * passed straight through to the network (NetworkOnly) and never stored.
 */
const CACHE_NAME = "cipher-vault-static-v1";
const SHELL_URL = new URL("/", self.location.origin).href;
const PRECACHE_URLS = [SHELL_URL, new URL("/icon.png", self.location.origin).href];

function isStaticAssetPath(pathname) {
  return (
    pathname.startsWith("/_next/static/") ||
    pathname === "/icon.png" ||
    pathname === "/icon-maskable.png" ||
    pathname === "/favicon.ico" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/manifest.json"
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // NetworkOnly: never intercept API calls (no caching of encrypted envelopes),
  // non-GET requests or cross-origin traffic.
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) {
    return;
  }

  // Page navigations: network-first, falling back to the cached static app shell offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(SHELL_URL, copy))
              .catch(() => undefined);
          }
          return response;
        })
        .catch(async () => (await caches.match(SHELL_URL)) || Response.error()),
    );
    return;
  }

  // Same-origin static build assets only: cache-first with runtime caching.
  if (isStaticAssetPath(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok && response.type === "basic") {
            const copy = response.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(request, copy))
              .catch(() => undefined);
          }
          return response;
        });
      }),
    );
  }
  // Any other same-origin GET (e.g. RSC navigation payload) is left unhandled: network only.
});
