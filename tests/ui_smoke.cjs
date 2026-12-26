/* Run on the Linux build host with its installed Google Chrome and Node 22+. */
const { spawn } = require("node:child_process");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const assert = require("node:assert/strict");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "voice-map-ui-"));
// Deterministic native worker. The UI, native HTTP job lifecycle and browser
// are real. No model or internet connection is needed for the queue check.
const dataDir = path.join(work, "studio");
fs.writeFileSync(path.join(work, "runtime.sh"), 'exec python3 "$VM_ENGINE/fixture.py"\n');
fs.writeFileSync(path.join(work, "fixture.py"), `
import json, os, sys, time
from pathlib import Path
item = json.load(sys.stdin)
root = Path(os.environ["VM_DATA"])
with open(root / "starts.jsonl", "a") as out:
    print(json.dumps(item), file=out)
for _ in range(600):
    if (root / ("finish-" + item["action"])).exists():
        break
    time.sleep(0.05)
if item["action"] == "lyrics":
    assert item["topic"]=="İzmir" and item["language"]=="tr"
    assert "lyrics" not in item and "source" not in item
    result = dict(lyrics="Taslak", language="tr")
elif item["action"] == "recipe":
    # Echo the editor's silent context. No model or generated audio is involved.
    source = item["source"]
    folder = Path(source).parent
    if item.get("goal") == "vocals":
        result = dict(goal="vocals", files=[source,source], folder=str(folder))
    elif item.get("mode") == "compose":
        # Simulate the completion payload with two copies of existing silence.
        paths = [source,str(folder / "alternate.wav")]
        Path(paths[1]).write_bytes(Path(source).read_bytes())
        takes = [dict(number=i+1,seed=42+i,audio=f,files=[f]) for i,f in enumerate(paths)]
        result = dict(goal="music",recipe=dict(mode="compose"),takes=takes,files=paths,folder=str(folder))
    else:
        take = dict(number=1, seed=42, audio=source, files=[source])
        result = dict(goal="music", takes=[take], files=[source], folder=str(folder))
else:
    result = dict(tracks=["/out/new.wav"], folder="/out", mix="/out/mix.wav")
print("VM_RESULT " + json.dumps(result))
`);
const app = spawn(process.argv[2], ["--headless"], {
  env: { ...process.env, VM_DATA: dataDir, VM_ENGINE: work },
  stdio: ["ignore", "pipe", "inherit"],
});
let browser;
function firstLine(stream) {
  return new Promise((ok, fail) => {
    let buf = "";
    stream.on("data", (b) => {
      buf += b;
      if (buf.includes("\n")) ok(buf.split("\n")[0]);
    });
    stream.on("error", fail);
  });
}
function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function exerciseArranger(cmd, evaluate, waitFor) {
  const q = (selector) => `document.querySelector('.vm-daw ${selector}')`;
  const control = (key) => q("[data-" + key + "]");
  const click = (key) => evaluate(`${control(key)}.click()`, true);
  const count = (n) => waitFor(`document.querySelectorAll('.vm-daw .daw-clip').length === ${n}`);
  const shot = async (label) => {
    await evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))");
    if (!process.env.VM_DAW_SCREENSHOT) return;
    const result = await cmd("Page.captureScreenshot", {format: "jpeg", quality: 75});
    fs.writeFileSync(process.env.VM_DAW_SCREENSHOT + "-" + label + ".jpg", Buffer.from(result.data, "base64"));
  };
  const layout = async () => {
    assert(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"),
      "Production studio exceeds viewport width");
    for (const selector of [".daw-scroll", "[data-play]", "[data-zoom]", "[data-tools]"]) {
      const {left, right, width} = await evaluate(`${q(selector)}.getBoundingClientRect().toJSON()`);
      assert(width > 0 && left >= -1 && right <= (await evaluate("innerWidth")) + 1,
        `Clipped ${selector} (${left}–${right})`);
    }
  };
  await evaluate("window.navigateProduction('home')");
  await shot("home");
  await evaluate("document.querySelector('nav [data-goal=music]').click()");
  await waitFor("document.querySelector('#production.music-open .vm-daw [data-files]') !== null");
  const hidden = "document.getElementById('prodForm').hidden";
  if (!(await evaluate(hidden))) await click("tools");
  await waitFor(hidden);
  await shot("empty");

  // Seven seconds of silent PCM crosses the media-worker threshold. Keep
  // fixture data in the browser so the test also covers FileList import.
  const {pcmHeader, inspectWave} = await import("../web/media.js");
  const frames = 7 * 44100;
  const header = [...new Uint8Array(pcmHeader(44100, 1, frames, 16))];
  await evaluate(`(() => {
    const data = new DataTransfer(), input = ${q("input[data-files]")};
    for (const name of ["Room tone.wav", "Second take.wav"]) {
      data.items.add(new File([new Uint8Array([${header}]), new Int16Array(${frames})],
        name, {type:"audio/wav"}));
    }
    input.files = data.files;
    input.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await waitFor("document.querySelectorAll('.vm-daw .daw-track').length === 2");
  await count(2);
  await waitFor("document.querySelectorAll('.vm-daw .daw-clip canvas').length === 2");
  await shot("tracks");
  await click("track-menu");
  await waitFor("document.querySelector('.daw-track-menu:not([hidden])')");
  await shot("channels");
  await click("track-menu");
  await layout();
  for (const key of ["mute", "solo", "loop", "play"]) {
    const state = `${control(key)}.getAttribute('aria-pressed')`;
    await click(key);
    await waitFor(`${state} === 'true'`);
    await click(key);
    await waitFor(`${state} === 'false'`);
  }
  await evaluate(`(() => {
    const [gain, pan] = ${q(".daw-track")}.querySelectorAll('input[type=range]');
    for (const [slider, value] of [[gain, -3], [pan, .25]]) {
      slider.value = value;
      slider.dispatchEvent(new Event('input'));
      slider.dispatchEvent(new Event('change'));
    }
  })()`);

  // Drive the browser's input path. Zoom must change only the timeline and
  // keep the same point of the recording underneath the pointer.
  const rect = (selector) => evaluate(`${q(selector)}.getBoundingClientRect().toJSON()`);
  const zoom = `+${q("[data-zoom]")}.value`;
  const scroll = `${q(".daw-scroll")}.scrollLeft`;
  await evaluate(`${q(".daw-scroll")}.scrollIntoView({block:'center', behavior:'instant'})`);
  const wave = await rect(".daw-clip"), ruler = await rect(".daw-ruler");
  const x = Math.round(wave.x + wave.width * 0.4), y = Math.round(wave.y + wave.height / 2);
  const fraction = (x - ruler.x) / ruler.width;
  const scale = await evaluate("visualViewport.scale");
  const clock = await evaluate(`${control("clock")}.textContent`);
  const wheel = (deltaY) => cmd("Input.dispatchMouseEvent", {
    type:"mouseWheel", x, y, modifiers:2, deltaX:0, deltaY,
  });
  await cmd("Input.dispatchMouseEvent", {type:"mouseMoved", x, y});
  await wheel(-70);
  await waitFor(`${zoom} > 1 && ${scroll} > 0`);
  const expanded = await rect(".daw-ruler");
  assert(expanded.width > ruler.width && Math.abs(expanded.x + expanded.width * fraction - x) <= 2,
    "Production timeline zoom lost the pointer anchor");
  await wheel(150);
  await waitFor(`${zoom} === 1 && ${scroll} === 0`);
  await cmd("Emulation.setTouchEmulationEnabled", {enabled:true, maxTouchPoints:2});
  const touch = (type, gap) => cmd("Input.dispatchTouchEvent", {type,
    touchPoints:gap ? [{id:1, x:x-gap, y}, {id:2, x:x+gap, y}] : []});
  await touch("touchStart", 25);
  await touch("touchMove", 40);
  await touch("touchMove", 55);
  await touch("touchEnd", 0);
  await waitFor(`${zoom} > 1.5`);
  await cmd("Emulation.setTouchEmulationEnabled", {enabled:false});
  assert.equal(await evaluate("visualViewport.scale"), scale, "Pinch zoomed the page");
  await wheel(200);
  await waitFor(`${zoom} === 1 && ${scroll} === 0`);
  assert(Math.abs((await rect(".daw-clip")).x - wave.x) <= 1, "Pinch moved the clip");
  assert.equal(await evaluate(`${control("clock")}.textContent`), clock, "Pinch moved the playhead");

  const drag = async (x,y,by) => {
    const event = {x,y,button:"left",clickCount:1};
    await cmd("Input.dispatchMouseEvent",{...event,type:"mousePressed",buttons:1});
    await cmd("Input.dispatchMouseEvent",{...event,type:"mouseMoved",buttons:1,x:x+by});
    await cmd("Input.dispatchMouseEvent",{...event,type:"mouseReleased",buttons:0,x:x+by});
  };
  await drag(x,y,32);
  assert(Math.abs((await rect(".daw-clip")).x - wave.x - 32)<1,"Clip drag");
  await click("undo");
  await drag(Math.floor(wave.right)-3,y,-45);
  assert(Math.abs((await rect(".daw-clip")).width - wave.width + 45)<1,"Right trim");
  await click("undo");
  await drag(Math.ceil(wave.left)+3,y,50);
  assert(Math.abs((await rect(".daw-clip")).width - wave.width + 50)<1,"Left trim");
  await click("undo");
  await drag(x,Math.round(ruler.y + 10),90);
  assert(Math.abs((await rect(".daw-range")).width-90)<1,"Loop range");
  await click("clear");
  const point = {x, y:Math.round(ruler.y + ruler.height / 2), button:"left", clickCount:1};
  await cmd("Input.dispatchMouseEvent", {...point, type:"mousePressed", buttons:1});
  await cmd("Input.dispatchMouseEvent", {...point, type:"mouseReleased", buttons:0});
  await waitFor(`!${q("[data-split]")}.disabled`);
  await click("split");
  await count(3);
  await click("undo");
  await count(2);
  await click("redo");
  await count(3);
  await click("duplicate");
  await count(4);
  await click("delete");
  await count(3);
  await evaluate("window.navigateProduction('models'); window.navigateProduction('music')");
  await count(3);
  if (await evaluate(hidden)) await click("tools");
  await waitFor("!" + hidden);
  await shot("tools");
  await click("tools");
  await waitFor(hidden);
  await cmd("Emulation.setDeviceMetricsOverride", {width:720, height:640, deviceScaleFactor:1, mobile:false});
  await shot("narrow");
  await layout();
  await cmd("Emulation.clearDeviceMetricsOverride");

  const projectDir = await evaluate("project");
  assert.equal(path.resolve(projectDir), path.join(dataDir, "Projects", "VoiceMap"));
  for (const [action, ext] of [["save", ".vmap"], ["export", ".wav"]]) {
    await click(action);
    let file;
    for (let i = 0; i < 150 && !file; i++) {
      if (fs.existsSync(projectDir))
        file = fs.readdirSync(projectDir, {recursive:true}).find(f => f.endsWith(ext));
      if (!file) await delay(50);
    }
    const status = await evaluate(`${q(".daw-status")}.textContent`);
    assert(file, `Missing ${ext} in project folder (${status})`);
    await waitFor(`${q(".daw-status")}.textContent.includes("Saved")`);
    const saved = new Blob([fs.readFileSync(path.join(projectDir, file))]);
    if (ext === ".wav") {
      const meta = await inspectWave(saved);
      assert.deepEqual([meta.rate, meta.channels, meta.bits, meta.frames], [44100, 2, 24, frames]);
    } else {
      const {unpackArrangement} = await import("../web/arrangement.js");
      const {tracks} = await unpackArrangement(saved);
      assert.deepEqual(tracks.map(t => t.clips.length).sort(), [1, 2], "Saved clip grouping");
      assert.deepEqual([tracks[0].gain, tracks[0].pan], [-3, .25], "Saved mixer state");
      for (const t of tracks) {
        assert.equal(t.clips[0].start, 0, "Pinch moved the track");
        assert.equal(t.clips.reduce((n, c) => n + c.last - c.first, 0), frames);
      }
    }
  }
  console.log("PASS · Production DAW import, mixer, playback, wheel and touch zoom, split history, narrow layout, project and WAV export.");

  // Select an interval inside the right-hand region of the split channel.
  // The other channel is a full seven seconds and gives a pixel-to-time scale.
  const second = ".daw-track:first-child .daw-clip:nth-child(2)";
  const panel = `${q(".daw-fill-panel")}?.getClientRects().length`;
  const regions = () => evaluate(`Array.from(document.querySelectorAll('.vm-daw .daw-track'),
    row => Array.from(row.querySelectorAll('.daw-clip'), c => [c.dataset.clip, c.style.left, c.style.width]))`);
  const before = await regions();
  const finish = path.join(dataDir, "finish-recipe");
  for (const stale of [false, true]) {
    if (await evaluate(panel)) await click("close-fill");
    await evaluate(`${q(".daw-scroll")}.scrollIntoView({block:'center', behavior:'instant'})`);
    const region = await rect(second), axis = await rect(".daw-ruler");
    const pxPerSecond = (await rect(".daw-track:last-child .daw-clip")).width / 7;
    const firstX = Math.round(region.x + 45), width = Math.round(1.2 * pxPerSecond);
    await drag(firstX, Math.round(region.y + region.height / 2), 0);
    await drag(firstX, Math.round(axis.y + 10), width);
    assert(Math.abs((await rect(".daw-range")).width - width) < 1, "Fill range");
    await click("fill");
    await waitFor(panel);
    await evaluate(`(() => {
      const field = ${control("prompt")};
      field.value = "Keep the existing silence.";
      field.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    await waitFor(`!${control("create")}.disabled`);
    await click("create");
    await waitFor("current?.request.action === 'recipe' && current.id");
    const request = await evaluate("current.request");
    assert.equal(request.goal, "music");
    assert.equal(request.mode, "rework");
    assert.match(request.prompt, /Keep the existing silence/);
    assert.equal(Number(request.bpm), 120);
    assert.equal(parseInt(request.meter, 10), 4);
    assert(request.source.startsWith(projectDir + path.sep) && request.source.endsWith(".wav"));
    const context = await inspectWave(new Blob([fs.readFileSync(request.source)]));
    assert(request.start >= 0 && request.end <= context.frames / context.rate + .01);
    // This short recording fits entirely in the context, so it starts at zero.
    assert(Math.abs(request.start - (firstX - axis.x) / pxPerSecond) < .02, "Fill start");
    assert(Math.abs(request.end - request.start - width / pxPerSecond) < .02, "Fill duration");

    // Keep the worker waiting until the source has moved. Completion must
    // never silently replace the user's newer edit with an older take.
    if (stale) {
      const clip = await rect(second);
      await drag(Math.round(clip.x + 45), Math.round(clip.y + clip.height / 2), 25);
      assert(Math.abs((await rect(second)).x - clip.x - 25) < 1, "Moved fill source");
    }
    const pending = await regions();
    fs.writeFileSync(finish, "");
    await waitFor("!current && !waiting.length");
    fs.unlinkSync(finish);
    // Completing a native job is followed by local loading and peak analysis.
    await waitFor(`!${control("prompt")}.disabled`);
    if (stale) {
      await waitFor(`${control("apply")}.disabled && /changed/i.test(${control("fill-status")}.textContent)`);
      await click("apply");
      assert.deepEqual(await regions(), pending, "Stale take changed the arrangement");
    } else {
      await waitFor(`!${control("apply")}.disabled && !${control("preview")}.disabled`);
      assert.ok(await evaluate(`${control("apply")}.getBoundingClientRect().bottom <= ${control("apply")}.closest('.daw-fill-panel').getBoundingClientRect().bottom`), "Apply must be visible when the take arrives");
      await shot("fill");
      await click("original");
      await waitFor(`${control("original")}.getAttribute('aria-pressed') === 'true'`);
      await click("preview");
      await waitFor(`${control("preview")}.getAttribute('aria-pressed') === 'true'`);
      assert.equal(await evaluate(`${control("original")}.getAttribute('aria-pressed')`), "false");
      await click("preview");
      await waitFor(`${control("preview")}.getAttribute('aria-pressed') === 'false'`);
      await click("apply");
      await count(5);
      const adjusted = await regions();
      assert.equal(adjusted[0].length, 4, "Expected left edge, fill and right edge after the first clip");
      assert.deepEqual(adjusted[0][0], before[0][0], "Fill changed a different region");
      assert.deepEqual(adjusted[1], before[1], "Fill changed a different track");
      const [, left, size] = adjusted[0][2];
      assert(Math.abs(parseFloat(left) * axis.width / 100 - (firstX - axis.x)) < 1, "Take start");
      assert(Math.abs(parseFloat(size) * axis.width / 100 - width) < 1, "Take duration");
    }
    await click("undo");
    await count(3);
    assert.deepEqual(await regions(), before, "Undo did not restore the original split");
  }
  console.log("PASS · Region fill selection, silent context, take preview, replacement, undo and stale take guard.");
  if (await evaluate(panel)) await click("close-fill");
  const input = fs.readdirSync(projectDir,{recursive:true}).find(f=>f.endsWith(".wav"));
  const file = JSON.stringify(path.join(projectDir,input));
  await click("clear");
  await click("home");
  await click("play");
  await waitFor(`${control("play")}.getAttribute('aria-pressed')==='true'`);
  fs.writeFileSync(finish,"");
  await evaluate(`launch("recipe",{goal:"music",mode:"compose",takes:2,source:${file}})`);
  await count(5);
  assert.equal(await evaluate(`${control("play")}.getAttribute('aria-pressed')`),"true","Render interrupted playback");
  await click("stop");
  const channelStates = () => evaluate(`Array.from(document.querySelectorAll(".vm-daw .daw-track"),r=>
    [r.querySelector(".daw-name").value,r.querySelector("[data-mute]").getAttribute("aria-pressed")])`);
  assert.deepEqual((await channelStates()).slice(2),[["Song · Take 1","false"],["Song · Take 2","true"]]);
  await evaluate('productionDone(productionResults.music,{request:{project},musicSession:musicDesk.sessionId()})');
  await evaluate('productionDone(productionResults.music,{request:{project},musicSession:musicDesk.sessionId()+1})');
  await count(5);
  await click("undo");
  assert.deepEqual(await regions(),before,"Undo must remove the entire batch");
  await evaluate('productionDone(productionResults.music,{request:{project},musicSession:musicDesk.sessionId()+1})');
  assert.deepEqual(await regions(),before,"A different session must not receive music");
  await click("redo");
  await count(5);
  await click("undo");
  console.log("PASS · Automatic take insertion, alternatives muted, replay guard, stale session, atomic undo and redo.");
  // The files below contain only the existing silent test fixture.
  const partPaths=["voice","guitar","keys"].map(k=>path.join(projectDir,k+".wav"));
  for (const f of partPaths) fs.copyFileSync(JSON.parse(file),f);
  await evaluate(`(async()=>{
    const audio=${file}, parts=${JSON.stringify(partPaths)};
    const layers=["vocals","guitar","keyboard"].map((instrument,i)=>({instrument,path:parts[i]}));
    await productionDone({goal:"music",recipe:{mode:"compose",outputMode:"layers"},files:[audio,...parts],
      takes:[{number:1,seed:42,audio,files:[audio,...parts],layers}]},
      {request:{project,goal:"music",mode:"compose",outputMode:"layers"},musicSession:musicDesk.sessionId()});
  })()`);
  await count(7);
  assert.deepEqual((await channelStates()).slice(2),[["Song · Take 1","true"],["Vocals · Take 1","false"],
    ["Guitar · Take 1","false"],["Keyboard · Take 1","false"]]);
  assert.equal(await evaluate('document.querySelectorAll("#prodOutput [data-take-path]").length'),4);
  const bassPath=path.join(projectDir,"bass.wav");
  fs.copyFileSync(JSON.parse(file),bassPath);
  await evaluate(`(async()=>{
    const r=structuredClone(productionResults.music), path=${JSON.stringify(bassPath)};
    r.takes[0].layers.push({instrument:"bass",path});
    r.takes[0].files.push(path);
    await productionDone(r,{request:{project,goal:"music",mode:"compose",outputMode:"layers"},musicSession:musicDesk.sessionId()});
  })()`);
  await count(8);
  assert.deepEqual((await channelStates()).at(-1),["Bass · Take 1","false"]);
  await click("undo");
  await count(7);
  await click("undo");
  await count(3);
  assert.deepEqual(await regions(),before,"Undo must remove the guide and all parts");
  console.log("PASS · Separate vocal, guitar and keyboard files, muted guide and atomic undo.");
  await evaluate(`${q(".daw-name")}.click()`);
  await click('track-action="stems"');
  await waitFor('document.querySelector(".daw-stems[open]")');
  await shot("stems");
  await click("stem-run");
  await waitFor("document.querySelectorAll('.vm-daw .daw-track').length === 4");
  const layers = await channelStates();
  assert.equal(layers[0][1],"true");
  assert.deepEqual(layers.slice(1,3),[["Room tone · Vocals","false"],["Room tone · Instrumental","false"]]);
  assert.deepEqual((await regions()).at(-1),before.at(-1));
  assert.deepEqual(await evaluate(`[...document.querySelectorAll(".vm-daw .daw-track")].slice(1,3)
    .map(r=>[...r.querySelectorAll('input[type=range]')].map(e=>Number(e.value)))`),[[-3,.25],[-3,.25]]);
  await click("undo");
  assert.deepEqual(await regions(),before,"Split undo must restore the exact source arrangement");
  fs.unlinkSync(finish);
  console.log("PASS · Native channel picker, isolated multi-region source, faders, timing and one-step undo.");
}

async function run() {
  const appURL = await firstLine(app.stdout);
  browser = spawn(
    process.env.CHROME_BIN || "google-chrome",
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
      "--disable-gpu",
      "--no-first-run",
      "--window-size=1280,950",
      "--user-data-dir=" + path.join(work, "chrome"),
      appURL,
    ],
    { stdio: ["ignore","ignore","pipe"] },
  );
  let diagnostic = "", port;
  browser.stderr.on("data", chunk => {
    diagnostic = (diagnostic + chunk).slice(-4096);
    port ||= diagnostic.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1];
  });
  const portFile = path.join(work, "chrome", "DevToolsActivePort");
  for (let i=0; i<250 && !port && browser.exitCode===null; i++) {
    await delay(100);
    if (!port && fs.existsSync(portFile)) port = fs.readFileSync(portFile,"utf8").split("\n")[0];
  }
  if (!port) throw Error("Chrome failed to start: " + diagnostic.replace(/#[a-f0-9]{48}/g,"#…"));
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    const pages = await (
      await fetch("http://127.0.0.1:" + port + "/json/list")
    ).json();
    page = pages.find(
      (x) => x.type === "page" && x.url.startsWith("http://127.0.0.1:"),
    );
    if (!page) await delay(100);
  }
  assert(page, "Studio tab missing");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = fail;
  });
  let seq = 0;
  const waiting = new Map(),
    errors = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    } else if (m.method === "Runtime.exceptionThrown")
      errors.push(m.params.exceptionDetails.text);
  };
  function cmd(method, params = {}) {
    return new Promise((ok, fail) => {
      const id = ++seq;
      waiting.set(id, (r) =>
        r.error ? fail(Error(JSON.stringify(r.error))) : ok(r.result),
      );
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression, userGesture = false) {
    const r = await cmd("Runtime.evaluate", {
      expression,
      userGesture,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
    return r.result.value;
  }
  await cmd("Runtime.enable");
  for (let i = 0; i < 80; i++) {
    if (
      await evaluate(
        "document.getElementById('platform')?.textContent.includes(' · ')",
      )
    )
      break;
    await delay(100);
  }
  assert(
    await evaluate(
      "document.getElementById('platform').textContent.includes(' · ')",
    ),
  );
  await evaluate("document.querySelector('[data-page=models]').click()");
  assert(await evaluate("!document.getElementById('models').hidden"));
  await evaluate(
    "document.querySelector('[data-page=training]').click(); document.getElementById('trainDo').click()",
  );
  await delay(120);
  assert(
    await evaluate(
      "document.getElementById('msg').textContent.includes('name')",
    ),
  );
  await evaluate("document.getElementById('recordMic').click()");
  for (let i = 0; i < 80; i++) {
    if (
      await evaluate(
        "document.getElementById('recordMic').textContent.includes('Finish')",
      )
    )
      break;
    await delay(100);
  }
  assert(
    await evaluate(
      "document.getElementById('recordMic').textContent.includes('Finish')",
    ),
  );
  await delay(1100);
  await evaluate("document.getElementById('recordMic').click()");
  for (let i = 0; i < 80; i++) {
    if (
      await evaluate(
        "document.getElementById('samples').value.includes('mic-')",
      )
    )
      break;
    await delay(100);
  }
  assert(
    await evaluate("document.getElementById('samples').value.includes('mic-')"),
  );
  await evaluate(
    "document.querySelector('[data-page=studio]').click(); const m=document.getElementById('mode');m.value='pixit';m.dispatchEvent(new Event('change'))",
  );
  assert(await evaluate("!document.getElementById('privateModel').hidden"));
  await evaluate(
    "channels=[{path:document.getElementById('samples').value,model:'',pitch:0}];report={anchors:[[0,0.5]],review:[{start:0.5,end:1,people:[1]}]};drawChannels()",
  );
  assert.equal(
    await evaluate("document.getElementById('reviewRange').options.length"),
    2,
  );
  await evaluate(
    "document.querySelector('#review details').open=true;document.getElementById('reviewRange').value='1';[...document.querySelectorAll('#review button')].find(b=>b.textContent==='Play passage').click()",
  );
  assert(
    await evaluate(
      "document.querySelector('#review audio').src.endsWith('#t=0.5,1')",
    ),
  );
  await evaluate("document.querySelector('nav [data-goal=music]').click()");
  assert(await evaluate("document.getElementById('p_prompt') !== null"));
  await evaluate(
    "const mode=document.getElementById('p_mode');mode.value='layer';mode.dispatchEvent(new Event('change'))",
  );
  assert(
    await evaluate(
      "document.getElementById('p_instrument') !== null && document.getElementById('p_source') !== null",
    ),
  );
  await evaluate("document.querySelector('nav [data-goal=narrate]').click()");
  assert(await evaluate("document.getElementById('p_text') !== null"));
  const setField = (id, value) =>
    evaluate(
      `(() => {const e=document.getElementById(${JSON.stringify(id)}); e.value=${JSON.stringify(value)}; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change'));})()`,
    );
  await setField("p_language", "tr-cem");
  await setField("p_pronunciations", "DAW = dav");
  assert.equal(await evaluate("currentRecipe().pronunciations"),"DAW = dav");
  assert(await evaluate("document.querySelector('.narratorCheck button') !== null"));
  await evaluate("document.querySelector('[data-delivery=steady]').click()");
  await waitFor("document.querySelector('#p_speed').value==='0.95'");
  assert.equal(await evaluate("currentRecipe().timbreVariation"),0.5);
  assert.equal(await evaluate("currentRecipe().rhythmVariation"),0.25);
  await evaluate("document.querySelector('[data-delivery=standard]').click()");
  await waitFor("document.querySelector('#p_speed').value==='1'");
  assert.equal(await evaluate("currentRecipe().pronunciations"),"DAW = dav");
  await setField("p_language", "en");
  assert.equal(await evaluate("document.querySelector('#p_pronunciations')"),null);
  await setField("p_mode", "dialogue");
  assert.equal(
    await evaluate("document.querySelectorAll('.castMember').length"),
    2,
  );
  await setField("p_script", "Alex: First line.\nSam: Second line.");
  assert.equal(await evaluate("currentRecipe().cast[1].language"), "en-amy");
  await evaluate("document.querySelector('.castHeading button').click()");
  assert.equal(await evaluate("currentRecipe().cast.length"), 3);
  await evaluate("document.querySelectorAll('.castTop button')[2].click()");
  await evaluate(
    "library=[{id:'0000000000000001',name:'Indexed voice',index:true},{id:'0000000000000002',name:'Plain weight',index:false}];document.querySelector('nav [data-goal=voice]').click()",
  );
  await setField("p_source", "/take.wav");
  await setField("p_target", "0000000000000001");
  assert.equal(await evaluate("currentRecipe().method"), "rmvpe");
  assert.equal(
    await evaluate(
      "document.querySelectorAll('#prodControls [data-setting]').length",
    ),
    8,
  );
  await evaluate(
    "const f=document.querySelector('[data-setting=blend]');f.value='0.42';f.dispatchEvent(new Event('input'))",
  );
  assert.equal(await evaluate("currentRecipe().blend"), 0.42);
  await evaluate(
    "[...document.querySelectorAll('#prodControls button')].find(b=>b.textContent==='Save model preset').click()",
  );
  await evaluate(
    "[...document.querySelectorAll('#prodControls button')].find(b=>b.textContent==='Reset controls').click()",
  );
  assert.equal(await evaluate("currentRecipe().blend"), 1);
  await evaluate(
    "[...document.querySelectorAll('#prodControls button')].find(b=>b.textContent==='Use model preset').click()",
  );
  assert.equal(await evaluate("currentRecipe().blend"), 0.42);
  await setField("p_target", "0000000000000002");
  assert(
    await evaluate(
      "document.querySelector('#prodControls [data-setting=indexRate]').disabled",
    ),
  );
  await evaluate(
    `const previewAudio = document.getElementById('samples').value; showVoicePreview({slot:'direct',signature:'test',original:previewAudio,mapped:previewAudio,start:1,duration:1});`,
  );
  await evaluate(
    "document.querySelectorAll('#prodControls .abButtons button')[1].click()",
  );
  assert.equal(
    await evaluate(
      "document.querySelectorAll('#prodControls .abButtons button')[1].getAttribute('aria-pressed')",
    ),
    "true",
  );
  await evaluate("window.navigateProduction('vocals')");
  await setField("p_mode", "replace");
  await setField("p_target", "0000000000000001");
  const tuning = () => evaluate(
    "['method','indexRate','protection','dynamics','filterRadius','speakerId'].map(key=>currentRecipe()[key])",
  );
  assert.deepEqual(await tuning(), ["singing", 0.45, 0.4, 1, 0, 0]);
  const preset = label => evaluate(
    `[...document.querySelectorAll('#prodControls button')].find(b=>b.textContent===${JSON.stringify(label)}).click()`,
  );
  const setSpeaker = async id => setField(await evaluate(
    "[...document.querySelectorAll('#prodControls label')].find(l=>l.textContent==='Weight speaker ID').htmlFor",
  ), id);
  await setSpeaker(3);
  await preset("Speech preset");
  assert.deepEqual(await tuning(), ["rmvpe", 0.55, 0.65, 0.85, 0, 3]);
  await preset("Save model preset");
  await preset("Reset controls");
  assert.deepEqual(await tuning(), ["rmvpe", 0.65, 0.34, 0.75, 0, 3]);
  await setSpeaker(1);
  await preset("Use model preset");
  assert.deepEqual(await tuning(), ["rmvpe", 0.55, 0.65, 0.85, 0, 3]);
  await setField("p_target", "0000000000000002");
  assert.equal(await evaluate("currentRecipe().method"), "rmvpe");
  await setSpeaker(3);
  await preset("Singing preset");
  assert.deepEqual(await tuning(), ["singing", 0.45, 0.4, 1, 0, 3]);
  assert.equal(await evaluate("currentRecipe().target"), "0000000000000002");
  await setField(await evaluate("document.querySelector('#prodControls [data-setting=dynamics]').id"), "0");
  await setField(await evaluate("document.querySelector('#prodControls .voiceTune select').id"), "fcpe");
  await setField("p_mode","stems");
  await setField("p_mode","replace");
  assert.deepEqual(await tuning(), ["fcpe", 0.45, 0.4, 0, 0, 3]);
  console.log("PASS · Singing tracker follows the workflow, keeps speaker identity and respects manual overrides.");
  await evaluate("document.querySelector('nav [data-goal=music]').click()");
  await setField("p_mode", "extend");
  await setField("p_takes", "3");
  await setField("p_continueAt", "12.5");
  assert.deepEqual(
    await evaluate(
      "[currentRecipe().takes,currentRecipe().continueAt,currentRecipe().mode]",
    ),
    [3, 12.5, "extend"],
  );
  await evaluate(
    `productionDone({goal:'music',files:['/one.wav'],recipe:{mode:'compose',prompt:'Test directions',steps:9},takes:[{number:1,seed:1234,files:['/one.wav'],audio:'/one.wav'}]}); [...document.querySelectorAll('.takeActions button')].find(b=>b.textContent==='Reuse settings and seed').click()`,
  );
  assert.deepEqual(
    await evaluate(
      "[currentRecipe().mode,currentRecipe().seed,currentRecipe().steps]",
    ),
    ["compose", 1234, 9],
  );
  await evaluate(
    "[...document.querySelectorAll('.takeActions button')].find(b=>b.textContent==='Extend this take').click()",
  );
  assert.deepEqual(
    await evaluate(
      "[currentRecipe().mode,currentRecipe().source,currentRecipe().takes]",
    ),
    ["extend", "/one.wav", 1],
  );
  await evaluate("document.querySelector('nav [data-page=hardware]').click()");
  for (
    let n = 0;
    n < 40 &&
    !(await evaluate(
      "document.getElementById('computePanel').textContent.includes('CPU')",
    ));
    n++
  )
    await delay(100);
  assert(
    await evaluate(
      "document.getElementById('computePanel').textContent.includes('CPU')",
    ),
  );
  async function waitFor(expr) {
    for (let n = 0; n < 150; n++) {
      if (await evaluate(expr)) return;
      await delay(50);
    }
    const status = await evaluate(`[document.getElementById('msg').textContent,
      document.querySelector('.vm-daw .daw-status')?.textContent,
      document.querySelector('.vm-daw [data-fill-status]')?.textContent].filter(Boolean).join(" · ")`);
    throw Error("Timeout " + expr + " · " + status);
  }
  await evaluate(`window.navigateProduction('studio');
    document.getElementById('source').value='/take.wav';
    document.getElementById('mode').value='split';
    document.getElementById('splitDo').click()`);
  await waitFor("current?.id");
  const first = await evaluate("current.id");
  assert(await evaluate("window.productionBusy() && document.getElementById('jobs').hidden"));
  assert(await evaluate("!document.getElementById('render').disabled"));
  await evaluate(`document.getElementById('render').click();
    window.navigateProduction('models');
    document.getElementById('searchDo').click();`);
  await waitFor("document.querySelectorAll('#waitingJobs button').length===2");
  await evaluate(`document.getElementById("jobTab").click();
    document.querySelectorAll('#waitingJobs button')[1].click();
    channels[0].pitch = 5;
    window.navigateProduction("restore");
    document.getElementById("p_source").value="/editing.wav"`);
  await waitFor("waiting.length===1");
  fs.writeFileSync(path.join(dataDir, "finish-split"), "");
  await waitFor("current?.request.action === 'mix' && current.id");
  assert(await evaluate("channels[0].pitch===5 && document.getElementById('p_source').value==='/editing.wav'"));
  assert(await evaluate("document.querySelector('#recentJobs').textContent.includes('Use tracks')"));
  assert.equal(await evaluate(`(async()=> (await api('status?id='+${first})).phase)()`), "done");
  assert.equal(await evaluate(`api('stop',{id:${first}}).then(()=>false,e=>e.status===400)`), true);
  assert.equal(await evaluate("api('status').then(x=>x.phase)"),"running");
  const starts = () => fs.readFileSync(path.join(dataDir,"starts.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line));
  for (let i=0; i<80 && starts().length<2; i++) await delay(50);
  assert.deepEqual(starts().map(item=>item.action),["split","mix"]);
  assert.equal(starts()[1].channels[0].pitch,0);
  await evaluate("document.getElementById('stop').click()");
  await waitFor("!window.productionBusy() && document.getElementById('recentJobs').textContent.includes('Stopped')");
  await evaluate("document.getElementById('closeJobs').click()");
  console.log("PASS · Production navigation, immutable queue, scoped stop, job history and pending cancellation.");
  await exerciseArranger(cmd, evaluate, waitFor);
  await evaluate(`activateModel({id:"acestep-v15-sft-Q8_0",name:"ACE-Step 1.5 · SFT · Q8_0",
    role:"compose",category:"music",steps:50, installed:true})`);
  await waitFor('document.querySelector("#p_mode")?.value==="compose"');
  assert.deepEqual(await evaluate('[currentRecipe().steps,currentRecipe().musicModel,marketMusicArgs("rework").musicModel||null]'),
    [50,"acestep-v15-sft-Q8_0",null]);
  await setField("p_outputMode","layers");
  assert.equal(await evaluate('document.querySelectorAll(".instruments input").length'),12);
  await evaluate('document.querySelector(".instruments [value=keyboard]").click()');
  assert.deepEqual(await evaluate('currentRecipe().instruments'),["vocals","drums","bass","guitar","keyboard"]);
  await setField("p_lyrics","Keep this");
  await evaluate('document.querySelector("#lyricWriter").open=true');
  await setField("lyricLanguage","tr");
  await setField("lyricTopic","İzmir");
  fs.writeFileSync(path.join(dataDir,"finish-lyrics"),"");
  await evaluate('document.querySelector("#generateLyrics").click()');
  await waitFor('document.querySelector("#lyricPreview")?.value==="Taslak"');
  assert.equal(await evaluate("currentRecipe().lyrics"),"Keep this");
  await setField("lyricPreview","Edited");
  await evaluate('document.querySelector("#appendLyrics").click()');
  assert.deepEqual(await evaluate('[currentRecipe().lyrics,currentRecipe().songLanguage,"lyricTopic" in currentRecipe()]'),
    ["Keep this\n\nEdited","tr",false]);
  console.log("PASS · SFT routing, 12 instrument choices and editable Turkish drafts with explicit append.");
  await evaluate("document.querySelector('nav [data-page=home]').click()");
  assert.equal(errors.length, 0);
  if (process.env.VM_SCREENSHOT) {
    const shot = await cmd("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(
      process.env.VM_SCREENSHOT,
      Buffer.from(shot.data, "base64"),
    );
  }
  ws.close();
  console.log(
    "Voice controls, preset recall, A/B switching, dialogue cast, music branches and local microphone capture passed in Chrome.",
  );
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    browser?.kill();
    app.kill();
    setTimeout(() => {
      try {
        fs.rmSync(work, { force: true, recursive: true });
      } catch {}
    }, 400);
  });
