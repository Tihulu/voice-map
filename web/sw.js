// Only static studio assets enter this cache. User recordings live in the open session.
const key = "voice-map-shell-0.7.15-b";
const shell = [
  "./",
  "./index.html",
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
  // A full cache or an unsupported partial response must not block a live render.
  const response = (async () => {
    let cache;
    try {
      cache = await caches.open(key);
      const hit = await cache.match(e.request);
      if (hit) return { response: hit };
    } catch {}
    const fetched = await fetch(e.request);
    const save =
      cache && fetched.status === 200 && !e.request.headers.has("Range")
        ? saveAsset(cache, e.request, fetched.clone()).catch(() => {})
        : undefined;
    return { response: fetched, save };
  })();
  e.respondWith(response.then((value) => value.response));
  e.waitUntil(response.then((value) => value.save).catch(() => {}));
});
