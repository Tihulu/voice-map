"""BROWSER=/path/to/opera python tests/aiff_browser.py target/web [signed24-48k.aiff].

For the packaged app, set VM_ELECTRON=1, use the bundled Electron executable
as BROWSER and omit target/web. Requires websockets>=15. CDP passes a real path
to the shipping file input so large files stay on disk.
"""

import itertools
import json
import os
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import ExitStack, suppress
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

from websockets.sync.client import connect


def fixture(path):
    # Sparse stereo signed 24-bit AIFF. The final frames lie beyond 2 GiB.
    frames = 7920 * 48000 + 181
    size = 6 * frames
    header = (
        b"FORM"
        + struct.pack(">I", size + 46)
        + b"AIFFCOMM"
        + struct.pack(">IHIH", 18, 2, frames, 24)
        + bytes.fromhex("400ebb80000000000000")  # 48 kHz, extended precision
        + b"SSND"
        + struct.pack(">III", size + 8, 0, 0)
    )
    with path.open("wb") as stream:
        stream.write(header)
        stream.write(bytes.fromhex("123456 987654 000001 ffffff"))
        stream.seek(len(header) + size - 12)
        stream.write(bytes.fromhex("7fffff 800000 af1234 134567"))
    return path


def expected(path):
    # This fixture has a 54-byte header and no SSND padding.
    with path.open("rb") as stream:
        header = stream.read(54)
        frames = int.from_bytes(header[22:26], "big")
        assert path.stat().st_size == 54 + frames * 6
        samples = []
        for where in (0, frames - 2):
            stream.seek(54 + where * 6)
            samples.extend(
                int.from_bytes(stream.read(3), "big", signed=True) for _ in range(4)
            )
        return [frames, 48000, 2, *samples]


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def target(browser, port, url):
    for _ in range(300):
        if browser.poll() is not None:
            raise RuntimeError(f"Browser exited ({browser.returncode})")
        time.sleep(0.1)
        with (
            suppress(URLError, ConnectionError),
            urlopen(f"http://127.0.0.1:{port}/json/list", timeout=5) as response,
        ):
            for tab in json.load(response):
                if tab.get("type") == "page" and tab["url"].startswith(url):
                    return tab["webSocketDebuggerUrl"]
    raise TimeoutError("No Studio tab at " + url)


def verify(ws, path):
    ids = itertools.count(1)

    def send(method, **params):
        seq = next(ids)
        ws.send(json.dumps({"id": seq, "method": method, "params": params}))
        while True:
            result = json.loads(ws.recv(timeout=120))
            if result.get("id") == seq:
                if "error" in result:
                    raise RuntimeError(result["error"])
                return result["result"]

    def js(expression):
        out = send(
            "Runtime.evaluate",
            expression=expression,
            returnByValue=True,
            awaitPromise=True,
        )
        if "exceptionDetails" in out:
            raise RuntimeError(out["exceptionDetails"])
        return out["result"].get("value")

    print(js("navigator.userAgent"), flush=True)
    for _ in range(200):
        if js("window.studioReady"):
            break
        time.sleep(0.1)
    else:
        raise TimeoutError("Studio did not start")
    js("""document.querySelector("#audioFiles").addEventListener("change", e => {
        window.probeFile = e.target.files[0];
    },{capture:true,once:true});""")
    root = send("DOM.getDocument")["root"]["nodeId"]
    field = send("DOM.querySelector", nodeId=root, selector="#audioFiles")["nodeId"]
    start = time.monotonic()
    send("DOM.setFileInputFiles", nodeId=field, files=[str(path)])
    while time.monotonic() - start < 180:
        status = js("""({
            error: document.querySelector("#activity").classList.contains("error"),
            message: document.querySelector("#activityText").textContent,
            end: document.querySelector("#end").textContent,
            ready: document.querySelectorAll(".lane").length === 1 && !document.querySelector("#panel").inert
        })""")
        if status["error"]:
            raise RuntimeError(status["message"])
        if status["ready"]:
            break
        time.sleep(0.2)
    else:
        raise TimeoutError(status)
    result = js("""(async()=>{
        const {importAudio, readFrames, formatTime} = await import("./media.js");
        const {blob,meta} = await importAudio(window.probeFile);
        const {frames, rate, channels} = meta;
        if(document.querySelector("#end").textContent !== formatTime(frames / rate))
            throw Error("Timeline duration mismatch");
        const out = [frames,rate,channels];
        for (const first of [0, frames - 2]) {
            const planes = await readFrames(blob, meta, first, 2);
            for (let i=0;i<2;i++) for (const plane of planes) out.push(Math.round(plane[i]*8388608));
        }
        return out;
    })()""")
    assert result == expected(path), (result, expected(path))
    print(
        "PASS",
        path.name,
        path.stat().st_size,
        "bytes",
        status["end"],
        result[:3],
        "exact samples at both ends",
        round(time.monotonic() - start, 2),
        "s",
        flush=True,
    )
    if result[0] / result[1] > 7919:
        jumped = js("""(async()=>{
          const d=document, wait=ms=>new Promise(r=>setTimeout(r,ms));
          d.querySelector('[data-tab="transcript"]').click();
          const field=d.querySelector('#panel input[type=file]');
          const transfer=new DataTransfer();
          transfer.items.add(new File([JSON.stringify({entries:[
            {start:7916000,end:7919000,text:"Long conversation"}
          ]})],"hex.json",{type:"application/json"}));
          field.files=transfer.files;
          field.dispatchEvent(new Event('change'));
          for(let n=0;n<100 && !d.querySelector('.scriptWord');n++) await wait(20);
          d.querySelector('#panel .check input').click();
          d.querySelectorAll('.scriptWord')[1].click();
          await wait(80);
          return [d.querySelector('#clock').textContent,
                  d.querySelector('.scriptWord[aria-current]')?.textContent];
        })()""")
        assert jumped == ["131:57.5", "conversation"], jumped
        print("PASS · Hex Helper caption seek to", jumped[0], flush=True)


with tempfile.TemporaryDirectory() as work, ExitStack() as stack:
    args = sys.argv[1:]
    options = ["--mute-audio", "--user-data-dir=" + str(Path(work) / "profile")]
    if os.environ.get("VM_ELECTRON") == "1":
        # The packaged renderer loads its own privileged studio:// page.
        url = "studio://local/"
    else:
        root = Path(args.pop(0)).resolve()
        server = stack.enter_context(
            ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(root)))
        )
        threading.Thread(target=server.serve_forever, daemon=True).start()
        stack.callback(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}/"
        options.extend(
            [
                "--headless=new",
                "--ozone-platform=headless",
                "--no-sandbox",
                "--disable-gpu",
                "--disable-dev-shm-usage",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-background-networking",
                "--disable-component-update",
                url,
            ]
        )
    path = Path(args[0]).resolve() if args else fixture(Path(work) / "long.aiff")
    if not path.is_file():
        raise FileNotFoundError(path)
    # Electron does not consistently write Chromium's DevToolsActivePort.
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    browser = subprocess.Popen(
        [
            os.environ["BROWSER"],
            "--remote-debugging-address=127.0.0.1",
            f"--remote-debugging-port={port}",
            *options,
        ],
        env={**os.environ, "VM_DATA": str(Path(work) / "data")},
        start_new_session=True,
    )
    try:
        with connect(target(browser, port, url), proxy=None) as ws:
            verify(ws, path)
            # Let Opera shut its helpers down in order. Killing the renderer
            # and GPU along with the browser triggers profile crash recovery.
            if os.environ.get("VM_ELECTRON") != "1":
                ws.send(json.dumps({"id": 0, "method": "Browser.close"}))
                with suppress(subprocess.TimeoutExpired):
                    browser.wait(timeout=5)
    finally:
        # A desktop window with unsaved edits may still be awaiting a prompt.
        if browser.poll() is None:
            browser.terminate()
            try:
                browser.wait(timeout=5)
            except subprocess.TimeoutExpired:
                with suppress(ProcessLookupError):
                    os.killpg(browser.pid, signal.SIGKILL)
                browser.wait(timeout=5)
