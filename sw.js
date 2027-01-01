const CACHE_NAME = "macrotrack-v6";

const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.json",
  "./assets/icon.svg",
  "./css/styles.css",
  "./js/icons.js",
  "./js/utils.js",
  "./js/storage.js",
  "./js/sync.js",
  "./js/scanner.js",
  "./js/app.js",
  "https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js"
];

async function precacheShell(cacheName, forceExternal = false) {
  const cache = await caches.open(cacheName);
  await Promise.all(
    APP_SHELL.map(async (url) => {
      const isExternal = url.startsWith("http");

      // La libreria scanner CDN versionata viene riutilizzata se già in cache
      if (isExternal && !forceExternal) {
        const cached = await caches.match(url);
        if (cached) {
          await cache.put(url, cached.clone());
          return;
        }
      }

      const res = await fetch(url, {
        cache: isExternal ? "default" : "reload",
        credentials: isExternal ? "omit" : "same-origin"
      });

      if (res && res.ok) {
        await cache.put(url, res);
      } else if (!isExternal) {
        throw new Error(`Cache fallita per ${url}: ${res.status}`);
      }
    })
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(precacheShell(CACHE_NAME, false));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || !data.type) return;

  if (data.type === "GET_VERSION") {
    event.source?.postMessage({ type: "VERSION", version: CACHE_NAME });
    return;
  }

  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }

  if (data.type === "FORCE_UPDATE") {
    event.waitUntil(
      precacheShell(CACHE_NAME, false)
        .then(() =>
          caches.keys().then((keys) =>
            Promise.all(
              keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
            )
          )
        )
        .then(() => {
          event.source?.postMessage({
            type: "FORCE_UPDATE_DONE",
            ok: true,
            version: CACHE_NAME
          });
        })
        .catch(() => {
          event.source?.postMessage({
            type: "FORCE_UPDATE_DONE",
            ok: false,
            version: CACHE_NAME
          });
        })
    );
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  if (
    url.hostname.includes("openfoodfacts.org") ||
    url.pathname.endsWith("/data/db.json")
  ) {
    return;
  }

  // File dell'app (same-origin): Network-First bypassando la cache HTTP stantia
  // di GitHub Pages, con fallback immediato alla cache locale se offline.
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req.url, { cache: "no-cache", credentials: "same-origin" })
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() =>
          caches.match(req).then((cached) => {
            if (cached) return cached;
            if (req.mode === "navigate") return caches.match("./index.html");
            return new Response("", { status: 503, statusText: "Offline" });
          })
        )
    );
    return;
  }

  // Risorse CDN versionate: Cache-First
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => new Response("", { status: 503, statusText: "Offline" }));
    })
  );
});
