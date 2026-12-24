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
const click=t=>{const b=[...d.querySelectorAll('#panel button')].find(x=>x.textContent.trim()===t);ok(b,"Button missing "+t);b.click()};
const tool=t=>d.querySelector('[data-tab='+t+']').click();
const idle=async()=>{await sleep(100);await until(()=>!w.studioBusy(),"render");ok(!get("activity").classList.contains('error'),get("activityText").textContent)};
const send=(input,file)=>{const dt=new w.DataTransfer();dt.items.add(file);input.files=dt.files;input.dispatchEvent(new w.Event('change'))};
const events=[];w.addEventListener("error",e=>events.push(e.message));
const saved=[];w.HTMLAnchorElement.prototype.click=function(){saved.push(this.href)};
send(get('audioFiles'),new w.File([wav],"Speech.wav"));await idle();
tool('speakers');
ok(d.querySelector('[data-mode=group]').getAttribute('aria-pressed')==='true',"Default group");
ok(d.querySelector('#panel select').value==="0","Auto detection");
tool('stems');click('Vocals');await sleep(25);click('Bass');await sleep(25);
ok(d.querySelectorAll('#panel .stemChoice[aria-pressed=true]').length===2,'custom stem selection');
d.querySelector('#panel .check input').click();await sleep(25);
ok(d.querySelector('.stemSummary').textContent.startsWith('1 track'),'combine');
tool('transcript');
const lang=d.querySelector('#panel select');lang.value="en";lang.dispatchEvent(new w.Event('change'));
click('Transcribe track');await idle();
const ww=d.querySelectorAll('.scriptWord');ok(ww.length>8,'no ASR words '+get('scriptDock').textContent);
ww[6].click();await sleep(350);ok(get("clock").textContent!=='0:00.0',"playhead not moved");
ok(d.querySelector('.scriptWord[aria-current]'),"highlight state");
get("play").click();await sleep(80);
const search=d.querySelector('.scriptSearch input');search.value=ww[2].textContent;search.dispatchEvent(new w.Event('input'));
ok(d.querySelector('.scriptWord.found'),"Search");
click("SRT");await idle();ok((await (await fetch(saved.pop())).text()).includes("-->"),"SRT");
get("saveProject").click();await idle();
const project=await(await fetch(saved.pop())).blob();
const {unpackProject}=await import("./project.js");
ok((await unpackProject(project)).tracks[0].transcript.words.length===ww.length,"project persistence");
send(d.querySelector('#panel input[type=file]'),new w.File([JSON.stringify({entries:[{start:3400,end:5800,text:"Merhaba dünya"}]})],"Hex.json"));await idle();
d.querySelector('#panel .check input').click();
d.querySelectorAll('.scriptWord')[1].click();await sleep(60);
ok(get("clock").textContent.startsWith("0:04.6"),"Hex caption position "+get("clock").textContent);
get('undo').click();await sleep(40);ok(d.querySelectorAll(".scriptWord").length===ww.length,"Undo transcript");
tool("studioVoice");click("Preview 6 s");await idle();
ok(d.querySelectorAll(".audition button").length===3,"speech comparison");
// Use real browser directory handles and workers. Only the picker is stubbed.
const root=await w.navigator.storage.getDirectory();
const portable=await root.getDirectoryHandle("Portable",{create:true});
w.showDirectoryPicker=async()=>portable;
get("engine").click();
const setting=label=>[...get("storageFolders").querySelectorAll('button')].find(x=>x.textContent===label);
const waitSetting=async label=>{
  await until(()=>setting(label)||get("storageMessage").textContent,label);
  ok(setting(label),label+" "+get("storageMessage").textContent);
};
await waitSetting("Choose folder");
get("storageFolders").querySelectorAll('section')[1].querySelector('button').click();
await waitSetting("Copy cached models");get("settingsDialog").close();
click("Enhance voice");await idle();
const modelDir=await portable.getDirectoryHandle("Voice Map Models");
const file=await modelDir.getFileHandle("e77603ac0c23dac3227dd2d7135b3a585cbee2679048aecfa886657d3ae1b534.bin");
ok((await file.getFile()).size>500000,"stored GTCRN");
ok(d.querySelectorAll(".lane").length===2 && d.querySelector(".lane").classList.contains("muted"),"speech original");
tool("channel");click("Export channel WAV");await idle();
const {inspectWave,readFrames}=await import("./media.js");
const enhanced=await(await fetch(saved.pop())).blob(), a=await inspectWave(wav), b=await inspectWave(enhanced);
ok(a.frames===b.frames && a.rate===b.rate && b.channels===a.channels,"speech duration or format");
const [before]=await readFrames(wav,a,0,a.frames), [after]=await readFrames(enhanced,b,0,b.frames);
ok(after.every(x=>Number.isFinite(x)&&Math.abs(x)<.997)&&after.some(x=>Math.abs(x)>.01)&&after.some((x,i)=>Math.abs(x-before[i])>.01),"speech output");
get("undo").click();await idle();ok(d.querySelectorAll(".lane").length===1,"speech undo");
get("engine").click();await waitSetting("Choose folder");setting("Choose folder").click();
await waitSetting("Use downloads");get("settingsDialog").close();
for(let i=0;i<2;i++){get("saveProject").click();await idle();}
const files=[];
for await(const [name,entry] of portable.entries()) if(name.endsWith(".vmap")) files.push(await entry.getFile());
ok(files.length===2 && files[0].size===files[1].size && !saved.length,"external project naming");
ok((await unpackProject(files[0])).tracks.length===1,"read portable project");
tool("studioVoice");click("Preview 6 s");await idle();
tool("repair");click("Remove background music");await idle();
ok(d.querySelectorAll(".lane").length===2,"one extra voice-only track");
// Real GTCRN workers share the selected model library but have separate audio.
const ids=[...d.querySelectorAll(".lane")].map(lane=>lane.dataset.id);
tool("studioVoice");
for(const id of ids){
  d.querySelector('.lane[data-id="'+id+'"] .laneTitle').click();
  await Promise.resolve();
  click("Enhance voice");
  await Promise.resolve();
}
tool("mixer");
await sleep(0);
const running=[...d.querySelectorAll('#jobList .jobRow[data-state="running"]')];
ok(ids.every(id=>running.some(row=>row.dataset.track===id)),"two real speech renders did not overlap");
ok(!get("console").hidden && !get("console").inert,"mixer unavailable during speech jobs");
await idle();
ok(d.querySelectorAll(".lane").length===4,"two independent speech outputs");
for(const id of ids) {
  const lane=d.querySelector('.lane[data-id="'+id+'"]');
  ok(lane.classList.contains("muted") && lane.nextElementSibling?.querySelector(".laneTitle")?.textContent ===
    lane.querySelector(".laneTitle").textContent+" · Studio","speech output routed to wrong track");
}
ok(!events.length,events.join(';'));
await fetch('./qa-result',{method:'POST',body:'PASS · two parallel GTCRN renders from real speech, real browser model folder, duplicate project names and reopen, Studio Voice speech preview, enhanced WAV format, level and undo, automatic count UI, multi-select, full word recognition, seek, highlight, search, SRT, project reopen, Hex import, undo, voice-only render'});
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
