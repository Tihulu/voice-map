// Use the same short mono speech excerpt as singer_live.cjs.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const site = process.env.LOCAL_CHECK ? "http://127.0.0.1:8431/" : "https://tihulu.github.io/voice-map/";

async function check() {
  const browser = await chromium.launch({executablePath:process.env.CHROME, args:["--disable-gpu"]});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:850}});
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const controls = bar => {
      const master = page.locator(bar+" .masterVolume");
      return {master,level:master.locator("[data-master-level]"),
        mute:master.locator("[data-master-mute]"),reset:master.locator("[data-master-reset]")};
    };
    const editor = controls(".transport"), music = controls(".daw-transport");
    async function layout({master}, name) {
      await master.waitFor();
      await page.evaluate(()=>document.fonts.ready.then(()=>true));
      for (const width of [360,768,1024,1440]) {
        await page.setViewportSize({width,height:850});
        await master.scrollIntoViewIfNeeded();
        const issues = await master.evaluate(el=>{
          const bar = el.closest(".transport,.daw-transport").getBoundingClientRect();
          const issues = [];
          for (const key of ["level","mute","reset"]) {
            const control = el.querySelector("[data-master-"+key+"]");
            const box = control.getBoundingClientRect();
            const hit = document.elementFromPoint(box.x + box.width/2, box.y + box.height/2);
            if (box.left < Math.max(0,bar.left)-1 || box.right > Math.min(innerWidth,bar.right)+1 ||
              box.top < bar.top-1 || box.bottom > bar.bottom+1 || box.width < (key==="level"?36:12) ||
              box.height < 6 || !control.contains(hit))
              issues.push({key,box:box.toJSON(),bar:bar.toJSON(),hit:hit?.tagName});
          }
          return issues;
        });
        assert.deepEqual(issues,[],name+" at "+width+"px "+JSON.stringify(issues));
      }
      console.log("PASS · "+name+" master controls fit 360, 768, 1024 and 1440 px");
    }

    await page.goto(site);
    await page.waitForFunction(()=>window.studioReady);
    assert.equal(await editor.level.inputValue(),"100");
    await layout(editor,"Editor");
    await editor.level.fill("37");
    await page.locator('#rail [data-view="music"]').click();
    await layout(music,"Music production");
    assert.equal(await music.level.inputValue(),"37");
    await music.level.fill("62");
    await page.keyboard.press("Escape");
    await page.locator("#musicDesk").waitFor({state:"hidden"});
    assert.equal(await editor.level.inputValue(),"62");
    await page.reload();
    await page.waitForFunction(()=>window.studioReady);
    assert.equal(await editor.level.inputValue(),"62");
    await editor.reset.click();
    assert.equal(await editor.level.inputValue(),"100");
    console.log("PASS · bidirectional level sync, persistence after reload and reset");

    await page.evaluate(()=>document.querySelector("#audioFiles").addEventListener("change",e=>{window.hotSpeech=e.target.files[0];},true));
    await page.locator("#audioFiles").setInputFiles("/tmp/source.wav");
    await page.locator("#lanes .lane").waitFor();
    await page.waitForFunction(()=>!window.studioBusy());
    async function exportMix() {
      const download = page.waitForEvent("download");
      await page.locator("#exportMix").click();
      const bytes = fs.readFileSync(await (await download).path());
      await page.waitForFunction(()=>!window.studioBusy());
      assert.equal(bytes.toString("ascii",0,4),"RIFF");
      assert.ok(bytes.subarray(44).some(b=>b!==0),"Silent export");
      return bytes;
    }
    const reference = await exportMix();
    // Send an intentionally hot copy of the same speech to the actual worklet.
    const levels = await page.evaluate(async () => {
      const source = await window.hotSpeech.arrayBuffer();
      const c = new OfflineAudioContext(2, 44100*7+128, 44100);
      await c.audioWorklet.addModule("./monitor-limiter.js");
      const input = c.createBufferSource();
      input.buffer = await c.decodeAudioData(source);
      const signal = c.createGain(), guard = new AudioWorkletNode(c, "vm-monitor-limiter", {
        channelCount:2, channelCountMode:"explicit", outputChannelCount:[2],
      });
      const peak = data => data.reduce((m,v)=>Math.max(m, Math.abs(v)),0);
      const original = peak(input.buffer.getChannelData(0));
      signal.gain.value = 4/original;
      input.connect(signal).connect(guard).connect(c.destination);
      input.start();
      const audio = await c.startRendering();
      return [original,peak(audio.getChannelData(0)),peak(audio.getChannelData(1))];
    });
    assert.ok(levels[0]>0 && levels.slice(1).every(v=>v>0.70 && v<0.941), JSON.stringify(levels));
    console.log("PASS · real Chrome worklet controlled 4x full-scale speech, stereo peaks",levels.slice(1));
    // Both output meters follow the first mono channel. Compare simultaneous
    // readings, so changing speech loudness doesn't affect the result.
    async function meter(gain) {
      const sample = await page.evaluate(async gain=>{
        const start = performance.now(), clock = document.querySelector("#clock");
        const first = clock.textContent;
        let hits = 0, last;
        const read = i => {
          const clip = Number(i.style.clipPath.match(/([\d.]+)%/)?.[1]);
          return clip === 100 ? 0 : 10 ** (-clip/34);
        };
        while (performance.now()-start < 8500) {
          await new Promise(requestAnimationFrame);
          const source = read(document.querySelector("#lanes .lane .meter i"));
          if (source < 0.02 || !Number.isFinite(source)) continue;
          const ratios = Array.from(document.querySelectorAll(".mainMeter i"),i=>read(i)/source);
          last = {source,ratios};
          if (ratios.length===2 && ratios.every(r=>Math.abs(r-gain)<(gain?0.035:0.001))) hits++;
          if (hits>=4 && first!==clock.textContent) break;
        }
        return {hits,first,end:clock.textContent,last,playing:document.querySelector("#play").dataset.icon};
      },gain);
      assert.ok(sample.hits>=4 && sample.first!==sample.end && sample.playing==="pause",
        "Expected ongoing playback at gain "+gain+" "+JSON.stringify(sample));
      console.log("PASS · live stereo meter ratio at "+gain, sample.last.ratios);
    }
    await page.locator("#loop").click();
    await page.locator("#play").click();
    await meter(1);
    await editor.level.fill("50");
    await meter(0.5);
    await editor.mute.click();
    assert.equal(await editor.level.inputValue(),"50");
    await meter(0);
    assert.ok(reference.equals(await exportMix()),"Monitor mute or level changed the exported WAV");
    await editor.mute.click();
    await meter(0.5);
    await editor.reset.click();
    await meter(1);
    await page.locator("#play").click();
    assert.deepEqual(errors,[]);
    console.log("PASS · playback continues through mute and reset, WAV unchanged byte for byte");
  } finally { await browser.close(); }
}
check().catch(e=>{ console.error(e); process.exitCode=1; });
