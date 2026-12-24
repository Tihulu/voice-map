"""Run with python tests/tune_smoke.py PATH_TO_BUILT_WEB_STUDIO."""

import functools
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

root = Path(sys.argv[1]).resolve()
chrome = (
    os.environ.get("CHROME")
    or shutil.which("google-chrome")
    or shutil.which("chromium")
)
if not chrome:
    raise SystemExit("Install Chromium or set CHROME to run the tuning checks.")
done = threading.Event()
result = []
page = b"""<!doctype html><script>
const worker = new Worker("./tune_probe.js", {type:"module"});
const report = body => fetch("./qa-result",{method:"POST",body});
worker.onmessage = event => report(event.data);
worker.onerror = event => report("FAIL " + event.message + " " + event.filename + ":" + event.lineno);
</script>"""


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/qa":
            data, kind = page, "text/html"
        elif self.path == "/tune_probe.js":
            data = Path(__file__).with_name("tune_probe.js").read_bytes()
            kind = "text/javascript"
        else:
            return super().do_GET()
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.path != "/qa-result":
            return self.send_error(404)
        result.append(self.rfile.read(int(self.headers["Content-Length"])).decode())
        self.send_response(204)
        self.end_headers()
        done.set()

    def log_message(self, *args):
        pass


with (
    ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(Handler, directory=str(root))
    ) as server,
    tempfile.TemporaryDirectory() as profile,
):
    threading.Thread(target=server.serve_forever, daemon=True).start()
    browser = subprocess.Popen(
        [
            chrome,
            "--headless",
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
            "--user-data-dir=" + profile,
            "http://127.0.0.1:" + str(server.server_port) + "/qa",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        done.wait(90)
    finally:
        browser.terminate()
        browser.wait(timeout=15)
        server.shutdown()
if not result or not result[0].startswith("PASS"):
    raise SystemExit(
        result[0] if result else "Chromium did not complete the tuning test."
    )
print(result[0])
