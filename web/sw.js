// Only static studio assets enter this cache. User recordings live in the open session.
const key = "voice-map-shell-0.4.0-r2";
const shell = [
  "./",
  "./index.html",
  "./studio.css",
  "./mark.svg",
  "./studio.js",
  "./process.js",
  "./media.js",
  "./project.js",
  "./transport.js",
  "./models.js",
  "./vendor/studio-dsp.wasm",
  "./vendor/stretch.mjs",
];
self.addEventListener("install", (e) =>
  e.waitUntil(
    caches
      .open(key)
      .then((c) => c.addAll(shell))
      .then(() => self.skipWaiting()),
  ),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("voice-map-shell-") && k !== key)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  ),
);
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url),
    scope = new URL(self.registration.scope);
  if (
    e.request.method !== "GET" ||
    url.origin !== scope.origin ||
    !url.href.startsWith(scope.href)
  )
    return;
  const rel = "./" + url.pathname.slice(scope.pathname.length);
  if (!shell.includes(rel) && !rel.startsWith("./vendor/")) return;
  e.respondWith(
    (async () => {
      const c = await caches.open(key),
        hit = await c.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) await c.put(e.request, res.clone());
      return res;
    })(),
  );
});
