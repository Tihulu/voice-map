// Playwright uses the two short mono PCM speech fixtures from singer_live.cjs.
// The unchecked lane runs longer than either selected lane, leaving a silent tail.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const site = process.env.LOCAL_CHECK ? "http://127.0.0.1:8431/" : "https://tihulu.github.io/voice-map/";

const source = fs.readFileSync("/tmp/source.wav");
const left = fs.readFileSync("/tmp/target.wav");
const rate = source.readUInt32LE(24);
assert.equal(left.readUInt32LE(24), rate);
for (const wav of [source,left]) {
  assert.equal(wav.readUInt16LE(22),1);
  assert.equal(wav.readUInt16LE(34),16);
  assert.equal(wav.toString("ascii",36,40),"data");
}
const right = Buffer.from(source.subarray(0,44+2*rate*2));
right.writeUInt32LE(right.length-8,4);
right.writeUInt32LE(right.length-44,40);

// Compare the entire export against the original PCM, independently of the
// application mixdown code. Both selected tracks are muted during export.
function verifyMix(wav) {
  const hz = 44100, frames = Math.round((source.length-44)/2/rate*hz);
  assert.equal(wav.toString("ascii",0,4),"RIFF");
  assert.equal(wav.readUInt16LE(22),2);
  assert.equal(wav.readUInt32LE(24),hz);
  assert.equal(wav.readUInt16LE(34),24);
  assert.equal(wav.length,44+frames*6);
  for (const [channel,pcm,offset,db] of [[0,left,hz/4,-4],[1,right,0,-10]]) {
    const count = (pcm.length-44)/2, sample = n =>
      n>=0 && n<count ? pcm.readInt16LE(44+2*n)/32768 : 0;
    let worst = 0, peak = 0;
    for (let i=0; i<frames; i++) {
      const t = (i-offset)*rate/hz, n = Math.floor(t), f = t-n;
      const expected = t<0 || t>=count ? 0 : (sample(n)*(1-f) + sample(n+1)*f)*10**(db/20);
      const actual = wav.readIntLE(44+6*i+3*channel,3)/8388608;
      peak = Math.max(peak,Math.abs(actual));
      worst = Math.max(worst,Math.abs(actual-expected));
    }
    assert.ok(peak>0.001 && worst<1e-6, "Channel "+channel+" peak "+peak+" max error "+worst);
  }
  console.log("PASS · selected WAV matches the two speech excerpts, faders, offset and silent tail");
}

async function check() {
  const browser = await chromium.launch({executablePath:process.env.CHROME,args:["--disable-gpu"]});
  const page = await browser.newPage({viewport:{width:1440,height:850}});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(15000);
  const el = selector => page.locator(selector);
  const lane = el("#lanes .lane"), strip = el("#console .strip");
  const pick = i => lane.nth(i).locator(".trackPick");
  const action = key => el("#trackBatch [data-batch="+key+"]").click();
  const idle = () => page.waitForFunction(()=>!window.studioBusy());
  const undo = () => el("#undo").click();
  const flags = key => lane.locator('.ms[aria-label^="'+key+' "]')
    .evaluateAll(rows=>rows.map(r=>r.getAttribute("aria-pressed")==="true"));
  const names = () => lane.locator(".laneTitle").allTextContents();
  async function selected(rows) {
    for (const rack of [lane,el("#console .strip,#strips .strip")]) {
      const checked = await rack.evaluateAll(items=>items.flatMap((r,i)=>{
        const value = r.querySelector(".trackPick").checked;
        if (value!==r.classList.contains("checked")) throw Error("Highlight disagrees with checkbox");
        return value ? [i] : [];
      }));
      assert.deepEqual(checked,rows);
    }
    assert.equal(await el("#trackBatch").isVisible(),!!rows.length);
    if (rows.length) assert.equal((await el("#batchCount").textContent()).match(/\d+/)?.[0],String(rows.length));
  }
  try {
    await page.goto(site);
    await page.waitForFunction(()=>window.studioReady);
    await el("#audioFiles").setInputFiles([["Left",left],["Long",source],["Right",right]]
      .map(([name,buffer])=>({name:name+".wav",mimeType:"audio/wav",buffer})));
    await lane.nth(2).waitFor();
    await idle();
    const original = ["Left","Long","Right"];
    assert.deepEqual(await names(),original);
    await selected([]);
    await el('#rail [data-tab="channel"]').click();
    const start = el("#panel").getByLabel("Start on timeline (seconds)");
    await start.fill("0.25");
    await start.blur();
    const title = i => lane.nth(i).locator(".laneTitle");
    await title(2).click({modifiers:["Control"]});
    await selected([0,2]);
    await title(2).click({modifiers:["Meta"]});
    await selected([0]);
    await title(0).click({modifiers:["Shift"]});
    await selected([0,1,2]);
    assert.ok(await el("#channelMenu").isHidden());
    await action("clear");
    await selected([]);
    await pick(0).click();
    await el('#rail [data-tab="mixer"]').click();
    await strip.nth(2).locator(".trackPick").click();
    await selected([0,2]);
    const fader = (i,k) => strip.nth(i).locator("[data-fader="+k+"] input");
    for (const [i,gain,pan] of [[0,-3,-1],[2,-9,1]]) {
      await fader(i,"gain").fill(String(gain));
      await fader(i,"pan").fill(String(pan));
    }
    const gains = () => strip.locator("[data-fader=gain] input").evaluateAll(items=>items.map(x=>+x.value));
    await action("down");
    assert.deepEqual(await gains(),[-4,0,-10]);
    await action("up");
    assert.deepEqual(await gains(),[-3,0,-9]);
    await undo();
    assert.deepEqual(await gains(),[-4,0,-10]);
    await el('#rail [data-tab="channel"]').click();
    await action("solo");
    assert.deepEqual(await flags("Solo"),[true,false,true]);
    await undo();
    assert.deepEqual(await flags("Solo"),[false,false,false]);
    await selected([0,2]);
    console.log("PASS · Ctrl, Cmd, Shift, mixer and timeline picks, relative gain, solo and single Undo");
    await action("mute");
    assert.deepEqual(await flags("Mute"),[true,false,true]);
    const download = page.waitForEvent("download");
    await action("export");
    verifyMix(fs.readFileSync(await (await download).path()));
    await idle();
    assert.deepEqual(await flags("Mute"),[true,false,true]);
    await selected([0,2]);
    await undo();
    assert.deepEqual(await flags("Mute"),[false,false,false]);
    await action("send");
    const desk = el("#musicDesk[open] .daw-track");
    await desk.nth(1).waitFor();
    await idle();
    assert.deepEqual(await desk.evaluateAll(rows=>rows.map(r=>[
      r.querySelector(".daw-name").value,...Array.from(r.querySelectorAll(".daw-fader input"),e=>+e.value)
    ])),[["Left",-4,-1],["Right",-10,1]]);
    await page.keyboard.press("Escape");
    await el("#musicDesk").waitFor({state:"hidden"});
    await selected([0,2]);
    console.log("PASS · Production transfer contains exactly the checked tracks with independent faders");
    await action("duplicate");
    assert.deepEqual((await names()).sort(),[...original,"Left copy","Right copy"].sort());
    assert.equal(new Set(await lane.evaluateAll(rows=>rows.map(r=>r.dataset.id))).size,5);
    await undo();
    assert.deepEqual(await names(),original);
    await selected([0,2]);
    page.once("dialog", dialog=>dialog.accept());
    await action("remove");
    assert.deepEqual(await names(),["Long"]);
    await undo();
    assert.deepEqual(await names(),original);
    await selected([0,2]);
    await action("bounce");
    await lane.nth(3).waitFor();
    await idle();
    const muted = await lane.evaluateAll(rows=>rows.filter(r=>r.querySelector('.ms[aria-label^="Mute "]').getAttribute("aria-pressed")==="true")
      .map(r=>r.querySelector(".laneTitle").textContent));
    assert.deepEqual(muted,["Left","Right"]);
    await undo();
    assert.deepEqual(await names(),original);
    assert.deepEqual(await flags("Mute"),[false,false,false]);
    await selected([0,2]);
    console.log("PASS · duplicate, remove and bounce each restore original tracks and selection with one Undo");
    await action("clear");
    await page.setViewportSize({width:360,height:800});
    await el("#selectTracks").click();
    await selected([0,1,2]);
    await pick(1).click();
    await selected([0,2]);
    for (const node of [el("#selectTracks"),pick(0),...await el("#trackBatch button").all()]) {
      await node.scrollIntoViewIfNeeded();
      const bounds = await node.evaluate(b=>{
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
        return {key:b.dataset.batch || b.id || b.className,left:r.left,right:r.right,visible:b.contains(hit)};
      });
      assert.ok(bounds.left>=-1 && bounds.right<=361 && bounds.visible,JSON.stringify(bounds));
    }
    await action("clear");
    await selected([]);
    assert.deepEqual(errors,[]);
    console.log("PASS · 360 px select all, individual picks, batch button hit testing and clear");
  } catch (error) {
    console.error("Page errors", errors, "Activity", await el("#activityText").textContent({timeout:1500}).catch(()=>""));
    throw error;
  } finally { await browser.close(); }
}
check().catch(e=>{ console.error(e); process.exitCode=1; });
