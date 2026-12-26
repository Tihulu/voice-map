"""Install the service worker at a nested site path and cold-start without a server."""
import functools
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

chrome = os.environ.get("CHROME") or shutil.which("google-chrome") or shutil.which("chromium")
if not chrome:
    raise SystemExit("Install Chromium or set CHROME to run the PWA checks.")
root = Path(sys.argv[1]).resolve()
offline = threading.Event()
done = threading.Event()
results = []
page = b"""<!doctype html><meta charset=utf-8><body><script type=module>
const base = new URL("/preview/voice-map/", location);
const check = (v, msg) => { if (!v) throw Error(msg); };
async function openStudio(path) {
  const frame = document.createElement('iframe');
  frame.width = 390;
  frame.height = 844;
  const loaded = new Promise(resolve => frame.onload = resolve);
  frame.src = new URL(path, base);
  document.body.append(frame);
  await loaded;
  check(frame.contentWindow.studioReady, 'startup failed at ' + path);
  return frame;
}
try {
  const online = await openStudio('./');
  const sw = await online.contentWindow.navigator.serviceWorker.ready;
  check(sw.scope === base.href, 'wrong worker scope');
  const project = new URL('private.vmap', base);
  const service = online.contentWindow.navigator.serviceWorker;
  if (!service.controller)
    await new Promise(resolve => service.addEventListener('controllerchange', resolve, {once:true}));
  check((await online.contentWindow.fetch(project)).ok, 'missing project fixture');
  online.remove();
  await fetch('/offline', {method:'POST'});
  const app = await openStudio('./?source=home');
  const w = app.contentWindow;
  check(w.navigator.serviceWorker.controller, 'worker not controlling the editor');
  const link = w.document.querySelector('link[rel=manifest]');
  const manifest = await (await w.fetch(link.href)).json();
  for (const key of ['start_url','scope','id'])
    check(new URL(manifest[key], link.href).href === base.href, key + ' escaped the subpath');
  check(manifest.display === 'standalone', 'standalone mode missing');
  for (const size of [180,192,512]) {
    const icon = size === 180
      ? w.document.querySelector('link[rel=apple-touch-icon]').href
      : new URL(manifest.icons.find(i => i.sizes === size+'x'+size).src, link.href);
    const image = new w.Image();
    image.src = icon;
    await image.decode();
    check(image.naturalWidth === size && image.naturalHeight === size, 'wrong icon size');
  }
  check(!(await w.fetch(project)).ok, 'project was cached');
  check((await w.fetch(new URL('vendor/studio-dsp.wasm', base))).ok, 'DSP unavailable offline');
  await fetch('/result', {method:'POST', body:'PASS - installed shell, offline launch, manifest, icons, DSP and project exclusion'});
} catch(e) {
  await fetch('/result', {method:'POST', body:'FAIL ' + e + ' ' + e.stack});
}
</script>"""


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        # A normal HTTP cache hit must not mask a missing service-worker entry.
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if self.path == "/":
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(page)
        elif offline.is_set():
            self.send_error(503)
        elif self.path == "/preview/voice-map/private.vmap":
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"test project")
        elif self.path.startswith("/preview/voice-map/"):
            self.path = self.path.removeprefix("/preview/voice-map")
            super().do_GET()
        else:
            self.send_error(404)

    def do_POST(self):
        if self.path == "/offline":
            offline.set()
        elif self.path == "/result":
            results.append(self.rfile.read(int(self.headers["Content-Length"])).decode())
            done.set()
        else:
            return self.send_error(404)
        self.send_response(204)
        self.end_headers()

    def log_message(self, *args):
        pass


with (
    ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=root)) as server,
    tempfile.TemporaryDirectory() as profile,
):
    threading.Thread(target=server.serve_forever, daemon=True).start()
    browser = subprocess.Popen(
        [chrome, "--headless", "--no-sandbox", "--disable-dev-shm-usage",
         "--user-data-dir=" + profile, f"http://127.0.0.1:{server.server_port}/"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(80):
            if done.wait(0.5):
                break
            if browser.poll() is not None:
                raise SystemExit("Chromium exited before testing. Check CHROME.")
    finally:
        browser.terminate()
        browser.wait(timeout=15)
        server.shutdown()
if not results or not results[0].startswith("PASS"):
    raise SystemExit(results[0] if results else "Timed out waiting for the offline launch.")
print(results[0])
