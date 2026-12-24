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
print("VM_RESULT " + json.dumps(dict(tracks=["/out/new.wav"], folder="/out", mix="/out/mix.wav")))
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
  async function evaluate(expression) {
    const r = await cmd("Runtime.evaluate", {
      expression,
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
    throw Error("Timeout " + expr + " · " + await evaluate("document.getElementById('msg').textContent"));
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
