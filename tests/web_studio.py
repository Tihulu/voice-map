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
cal = BytesIO()
with wave.open(cal, "wb") as file:
    file.setparams((1, 2, 44100, 0, "NONE", "NONE"))
    file.writeframes(
        b"".join(
            struct.pack("<h", round(8000 * math.sin(2 * math.pi * 220 * i / 44100)))
            for i in range(88200)
        )
    )
page = r"""<!doctype html><meta charset=utf-8><iframe src="./index.html" style="width:1250px;height:820px"></iframe><script type="module">
import {inspectWave, readFrames, WaveWriter} from './media.js';
const w=document.querySelector('iframe').contentWindow, sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(f,label){for(let i=0;i<1200;i++){if(await f())return;await sleep(20);}throw Error('Timed out: '+label);}
const ok=(v,s)=>{if(!v)throw Error(s);};
try{await until(()=>w.studioReady,'startup');const d=w.document,get=id=>d.getElementById(id);
const errors=[];w.addEventListener('error',e=>errors.push(e.message));const interact=async()=>{await sleep(0);await until(()=>!w.studioBusy(),'render');if(get('activity').classList.contains('error'))throw Error(get('activityText').textContent);};
const wav=await(await fetch('./qa.wav')).blob();
function fileInput(id,file){const dt=new w.DataTransfer();dt.items.add(file);get(id).files=dt.files;get(id).dispatchEvent(new w.Event('change'));}
fileInput('audioFiles',new w.File([wav],'Calibration.wav',{type:'audio/wav'}));await interact();
ok(d.querySelectorAll('.lane').length===1&&d.querySelector('canvas').width>0,'waveform missing');
d.querySelector('[data-view="music"]').click();
await until(()=>d.querySelector('#musicDesk[open] [data-copy]'),'browser DAW');
const desk = sel => d.querySelector('#musicDesk '+sel);
desk('[data-copy]').click();
await until(()=>desk('.daw-clip canvas')?.width>0,'copied editor track');
const wavClip = desk('.daw-clip').dataset.clip;
desk('[data-fill]').click();
ok(desk('[data-mode-loop]').getAttribute('aria-pressed')==='true' && !desk('[data-mode-ai]'),'local browser region mode');
desk('[data-apply]').click();
ok(desk('.daw-clip').dataset.clip!==wavClip,'loop fill not applied');
desk('[data-undo]').click();
ok(desk('.daw-clip').dataset.clip===wavClip,'loop undo');
desk('[data-fill]').click();
desk('[data-mode-file]').click();
const dt=new w.DataTransfer();dt.items.add(new w.File([wav],'Alternate.wav',{type:'audio/wav'}));
desk('[data-region-file]').files=dt.files;
desk('[data-region-file]').dispatchEvent(new w.Event('change'));
await until(()=>!desk('[data-apply]').disabled,'imported alternate');
desk('[data-apply]').click();
ok(desk('.daw-clip span').textContent==='Alternate.wav','replacement label');
desk('[data-undo]').click();
ok(desk('.daw-clip').dataset.clip===wavClip,'take undo');
desk('[data-mute]').click();
desk('[data-close]').click();
ok(!get('musicDesk').open && !d.querySelector('.lane').classList.contains('muted'),'independent production mix');
d.querySelector('[data-view="music"]').click();
await until(()=>get('musicDesk').open,'reopen browser DAW');
ok(desk('[data-mute]').getAttribute('aria-pressed')==='true','browser DAW lost arrangement');
desk('[data-close]').click();
get('play').click();await until(()=>get('play').getAttribute('aria-label')==='Pause','transport');get('rewind').click();await sleep(100);if(get('play').getAttribute('aria-label')==='Pause')get('play').click();
const control=t=>{const l=[...d.querySelectorAll('#panel label')].find(l=>l.firstChild?.textContent===t);if(!l)throw Error('Missing control '+t);return d.getElementById(l.htmlFor);};
const press=t=>{const b=[...d.querySelectorAll('#panel button')].find(b=>b.textContent===t);if(!b)throw Error('Missing action '+t);b.click();};
const captures=[];w.HTMLAnchorElement.prototype.click=function(){captures.push([this.download,this.href]);};
const adjust=(l,type,v)=>{const a=control(l);a.value=v;a.dispatchEvent(new w.Event(type));};
const tool=name=>d.querySelector('[data-tab='+name+']').click(),lanes=()=>d.querySelectorAll('.lane').length;
tool('mixer');ok(d.querySelectorAll('#console .strip').length===1&&!get('console').hidden,'mixer');
tool('channel');const ruler=get('ruler'),box=ruler.getBoundingClientRect();ruler.dispatchEvent(new w.MouseEvent('click',{clientX:box.left+box.width/2}));await sleep(50);
press('Split at playhead');await sleep(50);await interact();ok(lanes()===2,'split');get('undo').click();ok(lanes()===1,'undo');get('redo').click();ok(lanes()===2,'redo');get('undo').click();
tool('repair');adjust('Cleaning method','change','spectral');press('Render cleaned track');await sleep(50);await interact();ok(lanes()===2,'repair');get('undo').click();ok(lanes()===1,'repair undo');
tool('midi');press('Transcribe track');await sleep(50);await interact();press('Save MID');await until(()=>captures.length===1,'MIDI');ok((await (await fetch(captures.pop()[1])).text()).startsWith('MThd'),'MIDI header');
tool('studioVoice');const mic=d.querySelectorAll('.micProfiles button');
ok(mic.length===4,'studio mic profiles');mic[1].click();await sleep(25);
ok(d.querySelector('.micProfiles button[aria-pressed=true] strong').textContent==='Bright','mic tone');
adjust("Noise reduction","input","0");press("Preview 6 s");await sleep(50);await interact();
ok([...d.querySelectorAll('.audition button')].slice(1).map(b=>b.textContent).join()==='Original,Studio Voice','studio comparison');
press('Enhance voice');await sleep(50);await interact();
ok(lanes()===2 && d.querySelector('.lane').classList.contains('muted'),'studio kept and muted original');
get('undo').click();await sleep(30);ok(lanes()===1,'studio undo');
tool('speakers');ok(d.querySelector('[data-mode=group]').getAttribute('aria-pressed')==='true','automatic group is default');
const mode=async name=>{d.querySelector('[data-mode='+name+']').click();await sleep(20);};
await mode('overlap');
const picked=()=>d.querySelector('.voiceCount [aria-pressed=true]').textContent;
ok(picked()==='2 voices','overlap default');
// Test the UI-to-worker contract separately from the real ONNX fixture.
const Worker=w.Worker, requested=[];
w.Worker=class {
  postMessage(data){
    requested.push([data.op,data.count]);
    const tracks=Array.from({length:data.count},()=>({blob:wav}));
    queueMicrotask(()=>this.onmessage({data:{type:'done',tracks}}));
  }
  terminate(){}
};
try {
  for(const n of [2,3,4]){
    press(n+' voices');await sleep(20);
    ok(picked()===n+' voices','overlap choice');
    press('Preview 6 s');await sleep(40);await interact();
    const names=[...d.querySelectorAll('.audition button')].slice(2).map(b=>b.textContent);
    ok(names.join()===['Speaker A','Speaker B','Speaker C','Speaker D'].slice(0,n).join(),'overlap names');
  }
  press('Separate 4 voices');await sleep(40);await interact();
  ok(lanes()===5&&d.querySelectorAll('.batchNames button').length===4,'four voice review');
  ok(requested.map(r=>r.join()).join('|')==='overlap,2|overlap,3|overlap,4|overlap,4','overlap worker count');
  w.Worker=Worker;
  tool('studioVoice');ok(control("Noise reduction").value==="0","speaker studio settings");press("Enhance all 4 voices");
  await sleep(50);await interact();ok(lanes()===5,'whole group enhancement');
  get('undo').click();await sleep(30);ok(lanes()===5,'undo enhancement');
  get('undo').click();await sleep(20);ok(lanes()===1,'undo all four voices');tool('speakers');
} finally {w.Worker=Worker;}
await mode('speakers');ok(control('Number of speakers').value==='0','detect speaker count');
await mode('overlap');ok(picked()==='4 voices','remember overlap choice');
await mode('group');ok(control('Number of speakers').value==='0','preserve auto count');
tool('voice');adjust('Voice engine','change','rvc');adjust('Pitch tracker','change','pm');adjust('Fine tuning','input',23);press('Save preset');await sleep(40);press('Reset');await sleep(40);press('Recall preset');await sleep(40);ok(control('Fine tuning').value==='23'&&control('Pitch tracker').value==='pm','RVC recall');adjust('Voice engine','change','ref');
tool('channel');
adjust('Pitch shift','input',12);press('Apply transposition');await sleep(50);await interact();
press('Export channel WAV');await until(()=>captures.length===1,'track download');const pitched=await(await fetch(captures.pop()[1])).blob(),m=await inspectWave(pitched);ok(m.frames===88200,'transpose changed duration');
const samples=(await readFrames(pitched,m,22050,44100))[0];let crossings=0;for(let i=1;i<samples.length;i++)if(samples[i-1]<0&&samples[i]>=0)crossings++;ok(Math.abs(crossings-440)<=5,'incorrect pitch '+crossings);
d.querySelector('[data-tab=stems]').click();ok(d.querySelector('.stemlist').children.length===4,'stem groups');
d.querySelector('[data-tab=voice]').click();fileInput('referenceFile',new w.File([wav],'Target reference.wav'));await interact();const character=control('Voice character');character.value=0;character.dispatchEvent(new w.Event('input'));press('Preview 6 s');await sleep(50);await interact();press('Update preview');await sleep(50);await interact();press('Render mapped track');await sleep(50);await interact();ok(d.querySelectorAll('.lane').length===2,'mapped channel missing');ok(d.querySelector('.lane').classList.contains('muted'),'original plays twice');
d.querySelector('[data-tab=channel]').click();adjust('Start on timeline (seconds)','change',.5);adjust('Pan','input',1);get('title').value='Stereo test';
get('exportMix').click();await sleep(50);await interact();const mix=await(await fetch(captures.pop()[1])).blob(),mm=await inspectWave(mix);ok(mm.channels===2&&mm.bits===24&&mm.frames===110250,'mix layout or alignment');const [left,right]=await readFrames(mix,mm,35000,4096);ok(left.every(x=>Math.abs(x)<1e-6)&&right.some(x=>Math.abs(x)>.02),'pan or mute ignored');
get('saveProject').click();await until(()=>captures.length===1,'project export');await interact();const [name,url]=captures.pop();ok(name==='Stereo test.vmap','project title');const project=await(await fetch(url)).blob();w.confirm=()=>true;
fileInput('projectFile',new w.File([project],name));await interact();ok(d.querySelectorAll('.lane').length===2&&get('title').value==='Stereo test','project reopen');
d.querySelector('[data-tab=voice]').click();ok(get('panel').textContent.includes('Target reference.wav'),'reference missing after reopening');const solo=d.querySelectorAll('.ms')[3];solo.click();await until(()=>d.querySelectorAll('.ms')[3].getAttribute('aria-pressed')==='true','solo');
const sw=new WaveWriter(44100,2),dry=(await readFrames(wav,await inspectWave(wav),0,88200))[0];
sw.write([dry,Float32Array.from(dry,x=>-.6*x)]);
fileInput('audioFiles',new w.File([sw.finish()],'Interview.wav',{type:'audio/wav'}));
await interact();tool('speakers');
d.querySelector('[data-mode=stereoMics]').click();await sleep(20);press('Create two tracks');await sleep(50);await interact();
ok(lanes()===5&&get('panel').textContent.includes('Review both voices'),'dual microphones');
tool('channel');
const setTime=(id,x)=>{get(id).value=x;get(id).dispatchEvent(new w.Event('change'));};
setTime('inTime',.4);setTime('outTime',1.2);
ok(get('swapTarget').selectedOptions[0].textContent.includes('Speaker B'),'linked pair');
const channelSamples=async()=>{press('Export channel WAV');await until(()=>captures.length===1,'export');
 const clip=await(await fetch(captures.pop()[1])).blob(),m=await inspectWave(clip);
 ok(m.frames===88200&&m.channels===1,'channel alignment'); return (await readFrames(clip,m,0,m.frames))[0];};
const passage=async action=>{d.querySelector('[data-edit='+action+']').click();await sleep(40);await interact();};
const checkOutside=(ref,data)=>ok(data.every((x,i)=>i>=17640&&i<52920||x===ref[i]),'unexpected edit outside selection');
const origA=await channelSamples();
await passage('swap');const swappedA=await channelSamples();
checkOutside(origA,swappedA);ok(Math.abs(swappedA[20000]+.6*dry[20000])<1e-5,'A swap');
d.querySelectorAll('.laneTitle')[4].click();await sleep(30);const swappedB=await channelSamples();
ok(Math.abs(swappedB[20000]-dry[20000])<1e-5,'B swap');
get('undo').click();ok((await channelSamples()).every((x,i)=>x===origA[i]),'atomic undo');
get('redo').click();d.querySelectorAll('.laneTitle')[3].click();await sleep(30);
ok((await channelSamples()).every((x,i)=>x===swappedA[i]),'atomic redo');
await passage('silence');const muted=await channelSamples();checkOutside(origA,muted);
ok(muted.slice(18000,52000).every(x=>x===0),'silence selection');get('undo').click();
tool('tune');press('Hard tune');await sleep(30);adjust('Concert A','input',456);
press('Apply to selection');await sleep(60);await interact();tool('channel');const tuned=await channelSamples();
checkOutside(origA,tuned);ok(tuned.some((x,i)=>Math.abs(x-swappedA[i])>.015),'pitch edit did nothing');
tool('repair');adjust('Cleaning method','change','spectral');press('Clean both channels');await sleep(60);await interact();
tool('channel');checkOutside(origA,await channelSamples());
get('clearRange').click();ok(get('editActions').hidden,'selection not cleared');
const {checkMultitasking}=await import('./multitask_probe.js');
await checkMultitasking({w,d,get,ok,until,interact,fileInput,tool,press,setTime,captures,dry});
ok(!errors.length,'browser errors '+errors.join(';'));await fetch('./qa-result',{method:'POST',body:'PASS · parallel jobs, queue, pause, cancellation, independent ranges, playback and edits, mixer, split, undo/redo, repair, MIDI, RVC presets, preview, WAV import, waveform, transport, 220→440 Hz, original length, voice bypass, mute/solo, pan, aligned 24-bit mix, portable project, stereo mics, selection swap and undo, silence, Auto tune, paired cleaning and intact surrounding samples'});
}catch(e){await fetch('./qa-result',{method:'POST',body:'FAIL '+e.stack});}</script>"""


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/multitask_probe.js":
            blob = Path(__file__).with_name("multitask_probe.js").read_bytes()
            kind = "text/javascript"
        elif self.path == "/qa":
            blob, kind = page.encode(), "text/html"
        elif self.path == "/qa.wav":
            blob, kind = cal.getvalue(), "audio/wav"
        else:
            return super().do_GET()
        self.send_response(200)
        self.send_header("Content-Type", kind)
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
        done.wait(90)
    finally:
        browser.terminate()
        browser.wait(timeout=15)
        server.shutdown()
if not result or not result[0].startswith("PASS"):
    raise SystemExit(
        result[0] if result else "Chromium did not complete the mixer test."
    )
print(result[0])
