// Temporary upstream speech excerpts only. The runner discards all audio.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const site = process.env.LOCAL_CHECK ? "http://127.0.0.1:8431/" : "https://tihulu.github.io/voice-map/";

async function check() {
  const browser = await chromium.launch({executablePath:process.env.CHROME, args:[
    "--disable-gpu", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
    "--use-file-for-fake-audio-capture=/tmp/target.wav",
  ]});
  try {
    const context = await browser.newContext({viewport:{width:1360,height:840}});
    const page = await context.newPage();
    const errors = [], writes = [];
    let processors = 0;
    page.on("worker", worker => { if (worker.url().endsWith("/process.js")) processors++; });
    context.on("request", r => {
      if (/^https?:/.test(r.url()) && (r.method() !== "GET" || r.postDataBuffer()))
        writes.push(r.method());
    });
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(120000);
    await page.goto(site+"?release=0.7.15");
    if (process.env.LOCAL_CHECK) await page.evaluate(()=>navigator.serviceWorker.register("./sw.js").then(()=>true));
    await page.waitForFunction(()=>window.studioReady && navigator.serviceWorker.controller);
    const quick = page.locator("#tasks [data-start=singer]");
    const panel = page.locator("#panel");
    const button = name=>panel.getByRole("button",{name,exact:true});
    const choose = async (trigger,file)=>{
      const picker = page.waitForEvent("filechooser");
      await trigger.click();
      await (await picker).setFiles(file);
      await page.waitForFunction(()=>!window.studioBusy());
    };
    async function run(name) {
      await button(name).click();
      await page.waitForFunction(()=>!window.studioBusy());
      const msg = await page.locator("#activityText").innerText();
      if (await page.locator("#activity.error").count()) throw Error(msg);
      console.log(msg);
    }
    for (const width of [375,820,1100,1360]) {
      await page.setViewportSize({width,height:840});
      const box = await quick.boundingBox();
      assert.ok(box && box.x >= 0 && box.x+box.width <= width + 1, "Quick start at "+width);
    }
    await choose(quick, "/tmp/source.wav");
    assert.equal(await button("Full song").getAttribute("aria-pressed"),"true");
    // Chromium reads the existing speech fixture as a virtual microphone.
    await button("Record reference").click();
    await page.locator("#referenceStart").click();
    await page.locator("#referenceStop").waitFor({timeout:15000});
    await page.waitForFunction(()=>document.querySelector("#referenceClock").textContent.startsWith("0:02"));
    await page.locator("#referenceStop").click();
    await page.locator("#referenceUse").waitFor({timeout:15000});
    assert.ok(await page.locator("#referencePlayback").isVisible());
    await page.locator("#referenceUse").click();
    await page.waitForFunction(()=>!window.studioBusy());
    assert.match(await page.locator("#activityText").innerText(),/Reference ready/);
    assert.equal(await page.locator("#lanes .lane").count(),1);
    assert.match(await panel.innerText(),/Reference[.](webm|m4a|ogg)/);
    await button("Record reference").click();
    await page.locator("#referenceCancel").click();
    assert.match(await panel.innerText(),/Reference[.](webm|m4a|ogg)/);
    console.log("PASS · microphone capture, review, use and cancel without extra mixer tracks");
    // Emulate the desktop bridge returning the reported write error for every
    // verified model. The real model fetch, processing, UI and WAV export run.
    await page.evaluate(() => {
      window.cacheProbe = {writes:0, hints:0, active:true};
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          super(url, options);
          if (!String(url).endsWith("/process.js") || !window.cacheProbe.active) return;
          const {port1,port2} = new MessageChannel();
          port1.onmessage = ({data:{id,method,bytes}}) => {
            if (method === "active") port1.postMessage({id,value:{name:"QA removable drive",available:true}});
            else if (method === "read") port1.postMessage({id,value:null});
            else if (method === "write" && bytes.byteLength) {
              window.cacheProbe.writes++;
              port1.postMessage({id,error:"Error invoking remote method 'studio:writeModel': Error: The temporary file changed during export."});
            } else throw Error("Unexpected model operation "+method);
          };
          this.addEventListener("message",e=>{
            if (e.data.type==="progress" && e.data.message.includes("in memory")) window.cacheProbe.hints++;
          });
          this.postMessage({op:"model-store",port:port2},[port2]);
          this.storeProbe=port1;
        }
        terminate() {
          this.storeProbe?.close();
          return super.terminate();
        }
      };
    });
    await run("Preview 6 s");
    const downloaded = await page.evaluate(()=>{window.cacheProbe.active=false;return window.cacheProbe.writes;});
    console.log("New models continued after",downloaded,"write errors during preview.");
    assert.ok(downloaded>=2);
    assert.equal(await button("New mix").count(),1);
    assert.equal(await button("New vocal").count(),1);
    assert.equal(await button("Backing").count(),1);
    assert.equal(processors,2);
    console.log("PASS · real separation and OpenVoice preview with an accepted microphone reference");
    for (const name of ["New vocal", "Backing", "Original", "New mix"]) {
      await button(name).click();
      await panel.getByRole("button",{name,exact:true,pressed:true}).waitFor({timeout:6000});
    }
    await button("New mix").click();
    await panel.getByRole("button",{name:"New mix",exact:true,pressed:false}).waitFor({timeout:6000});
    console.log("PASS · four local audition sources start, switch and stop via the monitor graph");
    // Let one full render populate the normal cache.
    const saved = page.waitForEvent("download");
    await run("Save song WAV");
    const file = await saved;
    assert.equal(file.suggestedFilename(), "source-new-singer.wav");
    const bytes = fs.readFileSync(await file.path());
    assert.equal(bytes.toString("ascii",0,4),"RIFF");
    assert.equal(bytes.readUInt16LE(22),2);
    assert.equal(bytes.readUInt32LE(24),44100);
    assert.equal(bytes.readUInt16LE(34),24);
    assert.equal(bytes.length,44+7*44100*6);
    let energy=0;
    for(let i=44; i<bytes.length; i+=3) energy+=(bytes.readIntLE(i,3)/8388608)**2;
    assert.ok(energy/(7*44100*2)>1e-8, "Unexpected silent export");
    console.log("PASS · full mix, 7 second non-silent stereo 24-bit 44.1 kHz WAV");
    assert.equal(await page.locator("#lanes .lane").count(),1);
    assert.equal(processors,4);
    await context.setOffline(true);
    await page.evaluate(()=>{window.cacheProbe.active=true;});
    await button("Remove reference").click();
    await choose(button("Choose reference recording"), "/tmp/target.wav");
    await panel.getByLabel("Output",{exact:true}).selectOption("vocal");
    const solo = page.waitForEvent("download");
    await run("Save vocal WAV");
    const vocal = await solo;
    assert.equal(vocal.suggestedFilename(), "source-new-vocal.wav");
    const pcm = fs.readFileSync(await vocal.path());
    assert.equal(pcm.readUInt16LE(22),1);
    assert.equal(pcm.readUInt32LE(24),22050);
    assert.equal(pcm.readUInt16LE(34),24);
    assert.equal(pcm.length,44+7*22050*3);
    assert.ok(pcm.subarray(44).some(b=>b!==0));
    assert.equal(processors,5,"Changing a voice should run one conversion and no additional separation");
    console.log("PASS · new reference, cached separation and isolated 7 second 22.05 kHz vocal WAV");
    await panel.getByLabel("Output",{exact:true}).selectOption("edit");
    await run("Replace singer");
    assert.equal(processors,6);
    assert.equal(await page.locator("#lanes .lane").count(),3);
    assert.equal(await page.locator("#lanes .lane.muted").count(),1);
    await page.locator("#undo").click();
    assert.equal(await page.locator("#lanes .lane").count(),1);
    assert.equal(await page.locator("#lanes .lane.muted").count(),0);
    assert.deepEqual(errors,[]);
    assert.deepEqual(writes,[]);
    console.log("PASS · offline editable vocals, backing, source mute, undo and no HTTP uploads");

    // The standalone tool must work offline alongside an existing edit.
    const laneIds = () => page.locator("#lanes .lane").evaluateAll(rows=>rows.map(r=>r.dataset.id));
    const original = await laneIds();
    const snapshot = page.waitForEvent("download");
    await page.locator("#saveProject").click();
    await snapshot;
    await page.waitForFunction(()=>!window.studioBusy());
    assert.equal(await page.evaluate(()=>window.hasStudioChanges()),false);
    const cover = page.locator("#coverDialog"), player = page.locator("#coverPlayer");
    await page.locator("#directSinger").click();
    await cover.waitFor();
    await page.locator("#coverRecord").click();
    await page.locator("#referenceStart").click();
    await page.locator("#referenceStop").waitFor({timeout:15000});
    await page.waitForFunction(()=>document.querySelector("#referenceClock").textContent.startsWith("0:02"));
    await page.locator("#referenceStop").click();
    await page.locator("#referenceUse").click();
    await page.waitForFunction(()=>!window.studioBusy());
    assert.match(await page.locator("#coverTarget").innerText(),/Reference[.](webm|m4a|ogg)/);
    assert.deepEqual(await laneIds(),original);
    for (const [id,file] of [["#coverSong","source"],["#coverReference","target"]]) {
      await page.locator(id).setInputFiles("/tmp/"+file+".wav");
      await page.waitForFunction(()=>!window.studioBusy());
    }
    await page.locator("#coverRun").click();
    await page.waitForFunction(()=>!window.studioBusy());
    assert.ok(await player.isVisible(),await cover.innerText());
    assert.equal(await page.evaluate(()=>window.hasStudioChanges()),true,"Unsaved cover needs a close warning");
    await player.evaluate(audio=>audio.play());
    await page.waitForFunction(()=>document.querySelector("#coverPlayer").currentTime>0.05,null,{timeout:6000});
    await player.evaluate(audio=>audio.pause());
    await page.locator("#coverVocalListen").click();
    await page.waitForFunction(()=>document.querySelector("#coverPlayer").readyState>=1 && document.querySelector("#coverPlayer").currentTime>0.04,null,{timeout:6000});
    await page.locator("#coverMixListen").click();
    await page.waitForFunction(()=>document.querySelector("#coverPlayer").readyState>=1 && document.querySelector("#coverPlayer").currentTime>0.04,null,{timeout:6000});
    assert.deepEqual(await laneIds(),original);
    await page.setViewportSize({width:360,height:800});
    for (const id of ["#coverRun","#coverPlayer","#coverSave","#coverSolo","#coverClear","#coverClose"]) {
      const box = await page.locator(id).boundingBox();
      assert.ok(box && box.x>=-1 && box.x+box.width<=361,id+" at 360px "+JSON.stringify(box));
    }
    for (const [id,name,channels,rate] of [
      ["#coverSave","source-cover.wav",2,44100],
      ["#coverSolo","source-cover-vocal.wav",1,22050],
    ]) {
      const requested = page.waitForEvent("download",{timeout:15000});
      await page.locator(id).click();
      const wav = await requested;
      assert.equal(wav.suggestedFilename(),name);
      const data = fs.readFileSync(await wav.path());
      assert.equal(data.toString("ascii",0,4),"RIFF");
      assert.equal(data.readUInt16LE(22),channels);
      assert.equal(data.readUInt32LE(24),rate);
      assert.equal(data.readUInt16LE(34),24);
      assert.equal(data.length,44+7*rate*channels*3);
      assert.ok(data.subarray(44).some(b=>b!==0),name+" is silent");
    }
    await page.waitForFunction(()=>!window.studioBusy());
    assert.equal(await page.evaluate(()=>window.hasStudioChanges()),false);
    await page.locator("#coverClear").click();
    await player.waitFor({state:"hidden",timeout:5000});
    await page.locator("#coverClose").click();
    await cover.waitFor({state:"hidden",timeout:5000});
    assert.deepEqual(await laneIds(),original);
    assert.deepEqual(errors,[]);
    assert.deepEqual(writes,[]);
    const probe = await page.evaluate(()=>window.cacheProbe);
    console.log("Cache fault totals", probe);
    assert.ok(probe.writes>downloaded);
    assert.ok(probe.hints>0);
    console.log("PASS · direct offline cover, local playback, stereo and vocal downloads, mobile fit and unchanged lanes");
  } finally { await browser.close(); }
}
check().catch(e=>{ console.error(e); process.exitCode=1; });
