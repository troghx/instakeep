// La versión la escribe scripts/stamp-service-worker.mjs: cambia sólo cuando cambia algún archivo.
const VERSION = "83a5fbdf18af";
const ASSETS = ["./", "./app.js", "./extension-client.js", "./media-utils.js", "./mp4.js", "./styles.css", "./zip.js"];
const assetUrls = new Set(ASSETS.map((asset) => new URL(asset, self.location).href));

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(ASSETS.map((asset) => new Request(asset, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((versions) => Promise.all(versions.filter((version) => version !== VERSION).map((version) => caches.delete(version))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || !assetUrls.has(url.origin + url.pathname)) return;
  event.respondWith(caches.match(url.origin + url.pathname).then((cached) => cached || fetch(event.request)));
});
