"""Drive the shipping mixer in Chromium with local calibration data and no model downloads."""

import functools
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import wave
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path

root = Path(sys.argv[1]).resolve()
chrome = (
    os.environ.get("CHROME")
    or shutil.which("google-chrome")
    or shutil.which("chromium")
)
if not chrome:
    raise SystemExit("Install Chromium or set CHROME to run the browser checks.")
done = threading.Event()
result = []
cal=BytesIO(Path(sys.argv[2]).read_bytes())
page = r"""<!doctype html><meta charset=utf-8><iframe src="./index.html" style="width:1250px;height:820px"></iframe><script type="module">
const w=document.querySelector('iframe').contentWindow, sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(f,label){for(let i=0;i<12000;i++){if(await f())return;await sleep(20);}throw Error('Timed out: '+label);}
const ok=(v,s)=>{if(!v)throw Error(s);};
try{await until(()=>w.studioReady,'startup');const d=w.document,get=id=>d.getElementById(id);
const wav=await(await fetch('./qa.wav')).blob();
const a=await new AudioContext({sampleRate:16000}).decodeAudioData(await wav.arrayBuffer());
const worker=new Worker('./whisper-worker.js',{type:'module'});
let result, err, last;worker.onmessage=e=>{if(e.data.type==='progress')last=e.data.message;else result=e.data};worker.onerror=e=>err=e.message+' '+e.filename;
worker.postMessage({language:'en',pcm:a.getChannelData(0)});
await until(()=>result||err,'ASR');
if(err || !result.words)throw Error((err || JSON.stringify(result))+' last '+last);
ok(result.words.length>5,'Missing word times '+JSON.stringify(result));
await fetch('./qa-result',{method:'POST',body:'PASS '+JSON.stringify(result).slice(0,800)})
}catch(e){await fetch('./qa-result',{method:'POST',body:'FAIL '+e.message+' '+e.stack})}
</script>"""
class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path not in ("/qa", "/qa.wav"):
            return super().do_GET()
        blob = page.encode() if self.path == "/qa" else cal.getvalue()
        self.send_response(200)
        self.send_header(
            "Content-Type", "text/html" if self.path == "/qa" else "audio/wav"
        )
        self.send_header("Content-Length", str(len(blob)))
        self.end_headers()
        self.wfile.write(blob)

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
            "--autoplay-policy=no-user-gesture-required",
            "--user-data-dir=" + profile,
            "http://127.0.0.1:" + str(server.server_port) + "/qa",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        done.wait(275)
    finally:
        browser.terminate()
        browser.wait(timeout=15)
        server.shutdown()
if not result or not result[0].startswith("PASS"):
    raise SystemExit(
        result[0] if result else "Chromium did not complete the mixer test."
    )
print(result[0])
