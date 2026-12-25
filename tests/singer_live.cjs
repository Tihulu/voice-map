// Temporary upstream speech excerpts only. The runner discards all audio.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const site = "https://tihulu.github.io/voice-map/";

async function check() {
  const browser = await chromium.launch({executablePath:process.env.CHROME, args:["--disable-gpu"]});
  try {
    const context = await browser.newContext({viewport:{width:1360,height:840}});
    const page = await context.newPage();
    const errors = [], writes = [];
    context.on("request", r => {
      if (/^https?:/.test(r.url()) && (r.method() !== "GET" || r.postDataBuffer()))
        writes.push(r.method());
    });
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(120000);
    await page.goto(site+"?release=0.7.13");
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
    await choose(button("Choose reference recording"), "/tmp/target.wav");
    await run("Preview 6 s");
    assert.equal(await button("New mix").count(),1);
    console.log("PASS · real separation and OpenVoice preview on the published studio");
    await context.setOffline(true);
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
    console.log("PASS · offline render, 7 second non-silent stereo 24-bit 44.1 kHz WAV");
    assert.equal(await page.locator("#lanes .lane").count(),1);
    await panel.getByLabel("Output",{exact:true}).selectOption("edit");
    await run("Replace singer");
    assert.equal(await page.locator("#lanes .lane").count(),3);
    assert.equal(await page.locator("#lanes .lane.muted").count(),1);
    await page.locator("#undo").click();
    assert.equal(await page.locator("#lanes .lane").count(),1);
    assert.equal(await page.locator("#lanes .lane.muted").count(),0);
    assert.deepEqual(errors,[]);
    assert.deepEqual(writes,[]);
    console.log("PASS · offline editable vocals, backing, source mute, undo and no HTTP uploads");
  } finally { await browser.close(); }
}
check().catch(e=>{ console.error(e); process.exitCode=1; });
