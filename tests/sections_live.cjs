// Use two independent lanes of the temporary seven-second speech fixture.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const site = process.env.LOCAL_CHECK ? "http://127.0.0.1:8431/" : "https://tihulu.github.io/voice-map/";
const source = fs.readFileSync("/tmp/source.wav");
const rate = source.readUInt32LE(24);
assert.equal(source.length, 44 + 7 * rate * 2);

async function check() {
  const browser = await chromium.launch({executablePath:process.env.CHROME,args:["--disable-gpu"]});
  const page = await browser.newPage({viewport:{width:1440,height:850}});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(15000);
  const daw = page.locator(".vm-daw"), dialog = page.locator(".daw-song");
  const action = key => daw.locator("[data-"+key+"]").click();
  const field = key => dialog.locator("[data-song-"+key+"]");
  const rows = field("row"), clips = daw.locator(".daw-clip");
  const open = async () => { await action("sections"); await dialog.waitFor(); };
  const commit = async key => {
    await field(key).click();
    await dialog.waitFor({state:"hidden"});
  };
  const first = {name:"Part A",from:0,to:2,lyrics:"First line\nİkinci satır"};
  const second = {name:"Part B",from:4,to:7,lyrics:"Second excerpt"};
  async function edit(marker) {
    for (const key of ["name","lyrics","to","from"]) {
      await field(key).fill(String(marker[key]));
      await field(key).blur();
    }
  }
  async function verify(index, marker) {
    await rows.nth(index).click();
    for (const [key,val] of Object.entries(marker)) {
      const actual = await field(key).inputValue();
      assert.equal(typeof val==="number" ? Number(actual) : actual, val, "Row "+index+" "+key);
    }
  }
  try {
    await page.goto(site);
    await page.waitForFunction(()=>window.studioReady);
    await page.locator('#rail [data-view="music"]').click();
    await daw.locator("[data-files]").setInputFiles(["One","Two"].map(name=>
      ({name:name+".wav",mimeType:"audio/wav",buffer:source})));
    await clips.nth(1).waitFor();
    await open();
    await field("add").click();
    assert.equal(await rows.count(),1);
    assert.equal(await field("name").inputValue(),"Verse");
    assert.equal(Number(await field("to").inputValue()),7);
    await field("to").fill("8");
    await field("apply").click();
    assert.match(await field("status").innerText(),/beyond the source/);
    assert.equal(await clips.count(),2);
    await edit(first);
    await field("repeat").click();
    assert.equal(await rows.count(),2);
    await verify(1,first);
    await edit(second);
    await field("up").click();
    await verify(0,second);
    await verify(1,first);
    await commit("save");
    assert.equal(await clips.count(),2);
    console.log("PASS · add, repeat, reorder and save markers without changing either lane");

    await open();
    await verify(0,second);
    // Observe actual Web Audio scheduling and let the normal graph play.
    // Probe sparse PCM samples across both sides of the rearranged cut.
    await page.evaluate(()=>{
      const start = AudioBufferSourceNode.prototype.start;
      window.preview = {probes:[],restore:()=>{AudioBufferSourceNode.prototype.start=start;}};
      AudioBufferSourceNode.prototype.start = function(when=0,offset=0,...rest) {
        start.call(this,when,offset,...rest);
        const view = window.preview, buffer = this.buffer;
        view.ctx = this.context;
        view.origin ??= when-offset;
        const data = buffer.getChannelData(0);
        for (let i=0; i<data.length; i+=1024)
          view.probes.push([when-offset-view.origin+i/buffer.sampleRate,data[i]]);
      };
    });
    await field("preview").click();
    for (const section of [second, first]) {
      await page.waitForFunction(text=>document.querySelector("[data-song-now]").textContent===text,
        section.name+" · "+section.lyrics);
    }
    await page.waitForFunction(()=>window.preview.ctx?.currentTime > window.preview.origin+5.1);
    const probes = await page.evaluate(()=>{
      window.preview.restore();
      return window.preview.probes;
    });
    let before=0, after=0, worst=0;
    for (const [t,actual] of probes) {
      if (t<0 || t>=4.999 || Math.abs(t-3)<0.001) continue;
      const frame = (t<3 ? 4+t : t-3)*rate;
      const n = Math.floor(frame), f = frame-n;
      const read = index => source.readInt16LE(44+index*2)/32768;
      worst = Math.max(worst,Math.abs(actual-read(n)*(1-f)-read(n+1)*f));
      if (t<3) before++; else after++;
    }
    assert.ok(before>50 && after>50 && worst<1e-5,JSON.stringify({before,after,worst}));
    assert.equal(await clips.count(),2);
    console.log("PASS · preview plays the two source ranges in requested order", {before,after,worst});

    await commit("apply");
    assert.equal(await clips.count(),4);
    const saved = page.waitForEvent("download");
    await action("save");
    const download = await saved;
    assert.match(download.suggestedFilename(),/\.vmap$/i);
    const buffer = fs.readFileSync(await download.path());
    const project = JSON.parse(buffer.toString("utf8",14,14+buffer.readUInt32LE(10)));
    const placed = [{...second,from:0,to:3},{...first,from:3,to:5}];
    assert.deepEqual(project.arrangement.sections,placed);
    assert.deepEqual(project.tracks.map(t=>t.start),[0,3,0,3]);
    for (const track of project.arrangement.channels)
      assert.deepEqual(track.clips.map(c=>[c.first,c.last]),[[4*rate,7*rate],[0,2*rate]]);
    await action("undo");
    assert.equal(await clips.count(),2);
    await open();
    await verify(0,second);
    await verify(1,first);
    await commit("save");
    console.log("PASS · apply across both lanes and undo restores original ranges and audio");

    page.once("dialog", dialog=>dialog.accept());
    await daw.locator("[data-project]").setInputFiles({
      name:download.suggestedFilename(),mimeType:"application/octet-stream",buffer,
    });
    await clips.nth(3).waitFor();
    await open();
    assert.equal(await rows.count(),2);
    await verify(0,placed[0]);
    await verify(1,placed[1]);
    assert.deepEqual(errors,[]);
    console.log("PASS · saved project reopens with new ranges, lyrics, channel order and source trims");
  } catch (error) {
    console.error("Sections state",await dialog.textContent({timeout:1000}).catch(()=>""),errors);
    throw error;
  } finally { await browser.close(); }
}
check().catch(e=>{ console.error(e); process.exitCode=1; });
