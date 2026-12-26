// Only static studio assets enter this cache. User recordings live in the open session.
// CacheStorage is shared by every project hosted on the same origin.
const prefix = "voice-map-shell:" + self.registration.scope + ":";
const key = prefix + "0.7.19";
const shell = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icon-180.png",
  "./icon-192.png",
  "./icon-512.png",
  "./studio.css",
  "./mark.svg",
  "./studio.js",
  "./song-voice.js",
  "./song-cover.js",
  "./reference-recorder.js",
  "./arranger.js",
  "./transfer.js",
  "./market.js",
  "./market.css",
  "./channel-stems.js",
  "./regions.js",
  "./region-panel.js",
  "./arranger-view.js",
  "./arrangement.js",
  "./arranger.css",
  "./jobs.js",
  "./job-tray.js",
  "./media-worker.js",
  "./group.js",
  "./stem-panel.js",
  "./stems.js",
  "./words.js",
  "./transcript.js",
  "./recognize.js",
  "./whisper-worker.js",
  "./process.js",
  "./media.js",
  "./aiff.js",
  "./project.js",
  "./transport.js",
  "./monitor-limiter.js",
  "./track-selection.js",
  "./models.js",
  "./browser-folders.js",
  "./storage.js",
  "./studio-voice.js",
  "./engine.js",
  "./bridge.js",
  "./recorder.js",
  "./visuals.js",
  "./repair.js",
  "./edits.js",
  "./timeline.js",
  "./timeline-zoom.js",
  "./tune.js",
  "./denoise.js",
  "./duet.js",
  "./speakers.js",
  "./notes.js",
  "./narration.js",
  "./narrator-tools.js",
  "./turkish.js",
  "./vendor/inter.woff2",
  "./vendor/icons.js",
  "./vendor/studio-dsp.wasm",
  "./vendor/stretch.mjs",
];
self.addEventListener("install", (e) =>
  e.waitUntil(
    caches
      .open(key)
      .then((c) => c.addAll(shell.map((path) => new Request(path, { cache: "reload" }))))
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
            .filter((k) => k.startsWith(prefix) && k !== key)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  ),
);
async function saveAsset(cache, request, response) {
  // Decoded bytes also work with compressed release assets and streamed WASM.
  // Cache writes run alongside playback and never hold up the response to the worker.
  const bytes = await response.arrayBuffer();
  const headers = {
    "Content-Type":
      response.headers.get("Content-Type") || "application/octet-stream",
  };
  return cache.put(request, new Response(bytes, { headers }));
}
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
  // Home screen shortcuts and shared links can add query parameters.
  // Cache only the canonical editor document, never a user's launch URL.
  const asset = e.request.mode === "navigate" && (rel === "./" || rel === "./index.html")
    ? new URL(rel, scope).href
    : e.request;
  // A full cache or an unsupported partial response must not block a live render.
  const response = (async () => {
    let cache;
    try {
      cache = await caches.open(key);
      const hit = await cache.match(asset);
      if (hit) return { response: hit };
    } catch {}
    const fetched = await fetch(e.request);
    const save =
      cache && fetched.status === 200 && !e.request.headers.has("Range")
        ? saveAsset(cache, asset, fetched.clone()).catch(() => {})
        : undefined;
    return { response: fetched, save };
  })();
  e.respondWith(response.then((value) => value.response));
  e.waitUntil(response.then((value) => value.save).catch(() => {}));
});
