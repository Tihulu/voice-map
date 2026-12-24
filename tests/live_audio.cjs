// Read-only check of the public studio, with a temporary local speech fixture.
const { chromium }=require("playwright-core");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
async function run(){
 const browser=await chromium.launch({executablePath:process.env.CHROME,headless:true,
   args:["--disable-gpu","--autoplay-policy=no-user-gesture-required"]});
 try {
  const site=process.env.VM_LOCAL_CHECK ? "http://127.0.0.1:8830/" : "https://tihulu.github.io/voice-map/";
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  const page=await context.newPage();
  const requests=[],failures=[],hubQueries=[];
  context.on("request",r=>{
    const url=new URL(r.url());
    if(!/^https?:$/.test(url.protocol)) return;
    if(r.method()!=="GET" || r.postDataBuffer()) failures.push([url.hostname,r.method()]);
    if(url.hostname==="huggingface.co" && url.pathname==="/api/models")
      hubQueries.push(url.searchParams.get("search"));
    requests.push(url.hostname);
  });
  const pageErrors=[];
  page.on("pageerror",e=>{pageErrors.push(e.message);console.log("Page error",e.message);});
  page.setDefaultTimeout(75000);
  await page.goto(site+"?v=0.7.12");
  await page.waitForFunction(()=>window.studioReady);
  if (process.env.VM_LOCAL_CHECK) await page.evaluate(async()=>{ await navigator.serviceWorker.register("./sw.js"); });
  await page.waitForFunction(()=>navigator.serviceWorker.controller);
  const click=name=>page.getByRole("button",{name,exact:true}).click();
  await page.locator("#engine").click();
  const storage=page.locator("#storageFolders");
  await page.waitForFunction(()=>document.querySelector("#storageFolders > *") || document.querySelector("#storageMessage").textContent);
  assert.equal(await page.locator("#storageMessage").innerText(),"");
  if(await page.evaluate(()=>typeof showDirectoryPicker==="function" && !!window.indexedDB)) {
    assert.deepEqual(await storage.locator("section strong").allTextContents(),["Projects and exports","Models"]);
    assert.match(await storage.innerText(),/Default downloads/);
    assert.match(await storage.innerText(),/Internal storage/);
    assert.equal(await storage.getByRole("button",{name:"Choose folder",exact:true}).count(),2);
    console.log("PASS · independent storage choices and defaults");
  } else {
    assert.match(await storage.innerText(),/directory picker/);
    console.log("PASS · storage fallback on a browser without folder access");
  }
  await click("Close settings");
  const localFile=path.resolve(process.argv[2]);
  const start=Date.now();
  await page.locator("#audioFiles").setInputFiles(localFile);
  await page.waitForFunction(()=>document.querySelectorAll(".lane").length===1 && !window.studioBusy());
  const length=await page.locator("#end").innerText();
  await page.locator('[data-tab="speakers"]').click();
  assert(await page.getByLabel("Scan for missed overlap").isChecked());
  assert.equal(await page.locator("#panel select").first().inputValue(),"0");
  console.log("Default speaker detection and the second pass are enabled");
  console.log("Imported mono AIFF",fs.statSync(localFile).size,"bytes",length,(Date.now()-start)/1000,"s");
  assert.equal(length,"200:56.1");
  // Four distinct speech excerpts share the same 3 seconds of a mono AIFF.
  const times=async (id,value)=>{
    await page.locator("#"+id).fill(String(value));
    await page.locator("#"+id).press("Tab");
  };
  await times("inTime",12038);
  await times("outTime",12041);
  // Check pointer anchoring after scrolling far down a long recording,
  // not just from Fit. The left header stays sticky at every scale.
  const ruler = page.locator("#ruler"), zoom = page.locator("#zoom");
  const fit = await ruler.boundingBox();
  await page.locator("#zoomRange").click();
  await page.waitForFunction(()=>+document.getElementById("zoom").value===2048);
  const x = Math.round(fit.x + fit.width*.63);
  const before = await ruler.boundingBox();
  const fraction = (x - before.x) / before.width;
  assert(before.x < -100000, "Selection did not center near the end");
  await page.mouse.move(x, Math.round(fit.y+16));
  await page.keyboard.down("Control");
  try { await page.mouse.wheel(0, 30); } finally { await page.keyboard.up("Control"); }
  await page.waitForFunction(()=>+document.getElementById("zoom").value < 2048, null, {timeout:5000});
  const after = await ruler.boundingBox();
  assert(after.width>fit.width && after.width<before.width);
  assert(Math.abs(after.x + fraction*after.width - x) <= 2, "Time anchor moved on long session");
  assert.equal(await page.locator("#inTime").inputValue(), "12038");
  assert.equal(await page.locator("#outTime").inputValue(), "12041");
  await zoom.selectOption("1");
  await page.waitForFunction(()=>document.getElementById("timeline").scrollLeft===0,null,{timeout:5000});
  assert.equal((await ruler.boundingBox()).x,fit.x);
  assert.equal((await ruler.boundingBox()).width, fit.width);
  console.log("PASS · zoom to 2048x, pointer anchor near minute 200, preserved selection, Fit");
  await page.locator('[data-mode="overlap"]').click();
  assert.deepEqual(await page.locator(".voiceCount button").allTextContents(),["2 voices","3 voices","4 voices"]);
  await click("4 voices");
  let interactionChecks = 0;
  async function processAudio(button) {
    const previous=await page.locator("#activityText").textContent();
    await click(button);
    await page.waitForFunction(old=>window.studioBusy() ||
      document.querySelector("#activity.error") || document.querySelector("#activityText").textContent!==old,previous);
    if (await page.evaluate(()=>{
      if (!window.studioBusy()) return false;
      const d=document;
      for(const selector of ["#play","#lanes .laneTitle","[data-tab=mixer]","#jobToggle"]) {
        const element=d.querySelector(selector);
        if (!element || element.disabled || element.closest("[inert]")) throw Error("Locked "+selector);
      }
      const jobs=d.getElementById("jobToggle");
      jobs.click();
      const row=d.querySelector("#jobList .jobRow");
      if(!row || row.closest("[hidden]") || !row.querySelector(".jobCancel"))
        throw Error("Cannot inspect active job");
      jobs.click();
      return true;
    })) interactionChecks++;
    await page.waitForFunction(()=>!window.studioBusy(),null,{timeout:160000});
    console.log(button,await page.locator("#activityText").innerText());
    assert.equal(await page.locator("#activity.error").count(),0);
  }
  const expected=["Speaker A","Speaker B","Speaker C","Speaker D"];
  await processAudio("Preview 6 s");
  assert.deepEqual((await page.locator(".audition button").allTextContents()).slice(2),expected);
  await context.setOffline(true);
  try {
    await processAudio("Separate selection");
    assert.deepEqual(await page.locator(".batchNames button").allTextContents(),expected);
    assert.equal(await page.locator(".lane").count(),5);
    await page.locator("#undo").click();
    assert.equal(await page.locator(".lane").count(),1);
    await page.locator("#clearRange").click();
    console.log("PASS · four simultaneous voices, online preview and offline render from 12038s to 12041s with undo");
  } finally { await context.setOffline(false); }

  // Compare only the six-second selection. No full-session export or file upload.
  await page.locator('[data-tab="studioVoice"]').click();
  await times("inTime",12044);
  await times("outTime",12050);
  const profiles=page.locator(".micProfiles button");
  assert.deepEqual(await profiles.locator("strong").allTextContents(),["Natural","Bright","Full","Warm"]);
  assert.equal(await profiles.first().getAttribute("aria-pressed"),"true");
  await profiles.filter({hasText:"Warm"}).click();
  assert.equal(await profiles.last().getAttribute("aria-pressed"),"true");
  assert.ok(Number(await page.getByLabel("Studio mix",{exact:true}).inputValue())>0);
  assert.ok(Number(await page.getByLabel("Noise reduction",{exact:true}).inputValue())>0);
  async function selectedSpeech(){
    assert.equal(await page.locator("#inTime").inputValue(),"12044");
    assert.equal(await page.locator("#outTime").inputValue(),"12050");
    const [download]=await Promise.all([
      page.waitForEvent("download"),click("Export selected channel range"),
    ]);
    const wav=fs.readFileSync(await download.path());
    await download.delete();
    assert.equal(wav.toString("ascii",0,4),"RIFF");
    assert.equal(wav.readUInt16LE(22),1);
    assert.equal(wav.readUInt32LE(24),44100);
    assert.equal(wav.readUInt16LE(34),24);
    assert.equal(wav.length,44+6*44100*3);
    return wav.subarray(44);
  }
  const original=await selectedSpeech();
  await processAudio("Preview 6 s");
  assert.deepEqual((await page.locator(".audition button").allTextContents()).slice(1),["Original","Studio Voice"]);
  assert.ok(await page.evaluate(async()=>{
    const cache=await caches.open("voice-map-verified-models-v1");
    return (await cache.keys()).some(key=>key.url.endsWith("/e77603ac0c23dac3227dd2d7135b3a585cbee2679048aecfa886657d3ae1b534"));
  }),"GTCRN model is missing from the offline cache");
  await context.setOffline(true);
  try {
    await processAudio("Apply to selection");
    assert.match(await page.locator("#activityText").innerText(),/Applied to the selected passage/);
    assert.equal(await page.locator(".lane").count(),1);
    assert.equal(await page.locator("#end").innerText(),length);
    const enhanced=await selectedSpeech();
    let peak=0,change=0;
    for(let i=0;i<enhanced.length;i+=3){
      const sample=enhanced.readIntLE(i,3);
      peak=Math.max(peak,Math.abs(sample));
      change=Math.max(change,Math.abs(sample-original.readIntLE(i,3)));
    }
    assert.ok(peak/8388608>0.01,"The selection became silent");
    assert.ok(change/8388608>0.01,"The selection did not change enough");
    await page.locator("#undo").click();
    assert.ok(await page.locator("#redo").isEnabled());
    assert.ok(original.equals(await selectedSpeech()),"Undo did not restore the original samples");
    await page.locator("#clearRange").click();
    console.log("PASS · Studio Voice preview, offline selection enhancement and sample-exact undo");
  } finally { await context.setOffline(false); }
  await page.locator('[data-tab="transcript"]').click();
  await times("inTime",12044);
  await page.locator("#panel select").first().selectOption("en");
  for(const offline of [false,true]){
    if(offline)await context.setOffline(true);
    await page.getByRole("button",{name:"Transcribe selection",exact:true}).click();
    await page.waitForFunction(()=>window.studioBusy() || document.querySelector("#activity").classList.contains("error"));
    await page.waitForFunction(()=>!window.studioBusy(),null,{timeout:150000});
    const msg=await page.locator("#activityText").innerText();
    console.log("Transcript",offline?"network disabled":"online",msg);
    assert.ok(!await page.locator("#activity.error").count());
    assert.ok(await page.locator(".scriptWord").count()>6);
    await page.locator(".scriptWord").nth(5).click();
    await page.waitForFunction(()=>document.querySelector("#clock").textContent.startsWith("200:"));
    console.log("Word click",await page.locator("#clock").textContent());
    if(await page.locator("#play").getAttribute("aria-label")==="Pause")await page.locator("#play").click();
  }
  // The recorder and arrangement modules must already be in the local
  // service-worker cache, even on first opening Music production offline.
  await page.locator('[data-view="music"]').click();
  const production=page.locator("#musicDesk[open]");
  await production.locator("[data-copy]").click();
  await production.locator(".daw-clip").waitFor();
  await production.locator("[data-zoom]").selectOption("2048");
  await page.waitForFunction(()=>document.querySelector(".daw-ruler").clientWidth>100000);
  assert(await production.locator("canvas").first().evaluate(c=>c.width>0 && c.width<=8192));
  await production.locator("[data-zoom]").selectOption("1");
  await production.locator("[data-fill]").click();
  assert.equal(await production.locator("[data-mode-loop]").getAttribute("aria-pressed"),"true");
  assert.equal(await production.locator("[data-mode-ai]").count(),0);
  assert(await production.locator("[data-apply]").isEnabled());
  await production.locator("[data-mode-file]").click();
  assert(await production.locator("[data-pick-take]").isVisible());
  await production.locator("[data-close-fill]").click();
  console.log("PASS · Offline region panel, loop and import controls");
  const first = production.locator("[data-track-menu]").first();
  await first.click();
  assert.ok(await production.locator('[data-track-action="export"]').isEnabled());
  await page.keyboard.press("Escape");
  assert.ok(await production.locator(".daw-track-menu").isHidden());
  await production.locator("[data-mute]").first().click();
  // Split a separate, short speech fixture. The 200-minute background
  // channel must stay muted and must never be rendered into the input.
  await context.setOffline(false);
  await production.locator("[data-files]").setInputFiles("/tmp/spoken.wav");
  await page.waitForFunction(()=>document.querySelectorAll(".daw-track").length===2);
  const rows=production.locator(".daw-track");
  for (const offline of [false,true]) {
    if (offline) await context.setOffline(true);
    await rows.nth(1).locator(".daw-name").click();
    await production.locator('[data-track-action="stems"]').click();
    const picker=production.locator(".daw-stems");
    if (offline) {
      await picker.locator('[data-stem-preset="all"]').click();
      for (const part of ["Vocals","Other"]) await picker.locator(".stem-choices button").filter({hasText:new RegExp("^"+part+"$")}).click();
    }
    await picker.locator("[data-stem-run]").click();
    await page.waitForFunction(()=>document.querySelectorAll(".daw-track").length===4 ||
      document.querySelector(".daw-status.error"),null,{timeout:160000});
    assert.equal(await rows.count(),4,await production.locator(".daw-status").textContent());
    assert.equal(await rows.nth(0).locator("[data-mute]").getAttribute("aria-pressed"),"true");
    assert.equal(await rows.nth(1).locator("[data-mute]").getAttribute("aria-pressed"),"true");
    const names=await rows.evaluateAll(rr=>rr.slice(2).map(r=>r.querySelector(".daw-name").value.split(" · ").at(-1)));
    assert.deepEqual(names,offline?["Drums","Bass"]:["Vocals","Instrumental"]);
    await production.locator("[data-undo]").click();
    assert.equal(await rows.count(),2);
    assert.equal(await rows.nth(1).locator("[data-mute]").getAttribute("aria-pressed"),"false");
    console.log("PASS · Published channel split and undo",offline?"offline":"online",names);
  }
  // Only the short speech take crosses the first time. The long source
  // stays muted in Production, and the original editor row is untouched.
  const lanes=page.locator("#lanes .lane");
  const originalId=await lanes.first().getAttribute("data-id");
  const clipName="Speech · QA take";
  const speech=rows.nth(1);
  await speech.locator("[data-track-menu]").click();
  await production.locator('[data-track-action="rename"]').click();
  await speech.locator(".daw-name").fill(clipName);
  await speech.locator(".daw-name").press("Enter");
  const gain='input[title="Channel gain"]';
  await speech.locator(gain).evaluate(el=>{
    el.value="-6.5";
    for (const type of ["input","change"]) el.dispatchEvent(new Event(type,{bubbles:true}));
  });
  await speech.locator("[data-track-menu]").click();
  await production.locator('[data-track-action="send"]').click();
  await page.waitForFunction(()=>!document.querySelector("#musicDesk[open]") && !window.studioBusy(),null,{timeout:30000});
  assert.equal(await lanes.count(),2);
  assert.equal(await lanes.first().getAttribute("data-id"),originalId);
  assert.equal(await lanes.last().locator(".laneTitle").textContent(),clipName);
  assert.equal(await page.locator('#strips .strip').last().locator('[data-fader="gain"] input').inputValue(),"-6.5");
  await page.locator('[data-tab="channel"]').click();
  const sourceNames=await lanes.locator(".laneTitle").allTextContents();
  for (const action of ["send","send-all"]) {
    await lanes.last().locator(".channelMore").click();
    await page.locator('#channelMenu [data-channel-action="'+action+'"]').click();
    const sent=action==="send" ? [clipName] : sourceNames;
    await page.waitForFunction(n=>document.querySelectorAll("#musicDesk[open] .daw-track").length===2+n &&
      document.querySelector("#musicDesk [data-cancel]").hidden && !window.studioBusy(),sent.length,{timeout:30000});
    assert.deepEqual(await rows.locator(".daw-name").evaluateAll(all=>all.slice(2).map(el=>el.value)),sent);
    assert.equal(await rows.last().locator(gain).inputValue(),"-6.5");
    assert.equal(await rows.first().locator("[data-mute]").getAttribute("aria-pressed"),"true");
    await production.locator("[data-undo]").click();
    assert.equal(await rows.count(),2,"One undo should restore the entire arrangement");
    assert.equal(await speech.locator(".daw-name").inputValue(),clipName);
    assert.equal(await speech.locator(gain).inputValue(),"-6.5");
    await production.locator("[data-close]").click();
  }
  await page.locator("#undo").click();
  assert.equal(await lanes.count(),1);
  assert.equal(await lanes.first().getAttribute("data-id"),originalId);
  assert.equal(await page.locator("#end").innerText(),length);
  console.log("PASS · Offline web channel transfer both ways, one or all, names, gain and single-step undo");
  assert.equal(await page.locator(".lane.muted").count(),0);
  console.log("PASS · Offline Music production, 200-minute editor copy, 2048x bounded waveform, isolated mute");
  await page.locator('[data-tab="channel"]').click();
  const laneCount=await page.locator(".lane").count();
  await page.locator(".lane .channelMore").first().click();
  await page.locator('[data-channel-action="duplicate"]').click();
  assert.equal(await page.locator(".lane").count(),laneCount+1);
  await page.locator("#undo").click();
  assert.equal(await page.locator(".lane").count(),laneCount);
  console.log("PASS · Offline long-track duplication and undo");
  await context.setOffline(false);
  await page.locator(".lane .laneSelect").first().click();
  await page.locator('[data-channel-action="stems"]').click();
  assert.equal(await page.locator('#panel [data-stem-mode="pair"]').getAttribute("aria-pressed"),"true");
  assert.equal(await page.locator('#panel .stemSummary').innerText(),"2 aligned tracks");
  // The models used above must appear without a new download. Typing in
  // the local filter must not submit the search string to an external site.
  await page.locator("#aiMarket").click();
  const market=page.locator("#modelMarket[open]");
  const search=market.getByRole("searchbox",{name:"Search models"});
  const pack=id=>market.locator('[data-model="'+id+'"]');
  await pack("spleeter").locator("[data-use]").waitFor();
  await market.locator('[data-category="Installed"]').click();
  for (const id of ["gtcrn","whisper","spleeter"])
    assert.ok(await pack(id).locator("[data-use]").isVisible(),id+" should be cached");
  await search.fill("Türkçe");
  assert.equal(await market.locator("[data-model]").count(),3);
  assert.deepEqual(hubQueries,[]);
  await pack("tr-cem").locator("[data-install]").click();
  await page.waitForFunction(()=>document.querySelector('#modelMarket [data-model="tr-cem"] [data-use]') ||
    document.querySelector("#modelMarket .marketTask .warning"),null,{timeout:150000});
  assert.ok(await pack("tr-cem").locator("[data-use]").isVisible(),await market.locator(".marketTask").innerText());
  await pack("tr-cem").locator("[data-use]").click();
  assert.ok(await market.isHidden());
  assert.equal(await page.locator("#panel select").first().inputValue(),"tr-cem");
  assert.equal(await page.locator(".lane").count(),laneCount);
  console.log("PASS · AI Market local search, installed models, verified Cem installation and narrator selection");
  await page.getByLabel("Narration script").fill("İzmir'de bugün saat 15:30. Hoş geldiniz.");
  await page.locator("#narratorReadings").fill("DAW = dav");
  await page.locator('#panel [data-delivery="steady"]').click();
  for (const offline of [false,true]) {
    if (offline) await context.setOffline(true);
    await page.getByLabel("Narration script").evaluate(el=>el.setSelectionRange(0,8));
    await click("Preview narrator");
    await page.waitForFunction(()=>document.querySelector(".narratorAudition audio") || document.querySelector("#activity.error"), null,{timeout:120000});
    assert.equal(await page.locator(".lane").count(),laneCount);
    assert.ok((await page.locator(".narratorAudition").innerText()).includes("izmirde"), await page.locator("#activityText").innerText());
    console.log("PASS · Selected narration without creating a track",offline ? "offline" : "with installed model");
    await click("Create narration");
    await page.waitForFunction(n=>document.querySelectorAll(".lane").length>n || document.querySelector("#activity.error"),laneCount,{timeout:120000});
    await page.waitForFunction(()=>!window.studioBusy());
    assert.equal(await page.locator(".lane").count(),laneCount+1,await page.locator("#activityText").innerText());
    assert((await page.locator(".lane").last().innerText()).includes("Cem"));
    await page.locator("#undo").click();
    assert.equal(await page.locator(".lane").count(),laneCount);
    console.log("PASS · Published Turkish narrator",offline ? "offline" : "with installed model");
  }
  await page.locator("#aiMarket").click();
  await pack("tr-cem").locator("[data-use]").waitFor();
  await market.locator('[data-category="Installed"]').click();
  assert.ok(await pack("tr-cem").locator("[data-use]").isVisible());
  await search.fill("Xenova/whisper-tiny");
  assert.deepEqual(hubQueries,[]);
  await context.setOffline(false);
  await market.getByRole("button",{name:"Search Hugging Face"}).click();
  await market.locator(".marketMatches, .marketResults .warning").waitFor({timeout:30000});
  assert.deepEqual(hubQueries,["Xenova/whisper-tiny"]);
  if (await market.locator(".marketMatches").count()) {
    assert.ok(await pack("whisper").locator("[data-use]").isVisible());
    assert.equal(await market.locator("[data-model]").count(),1);
    assert.equal(await market.locator(".marketListing button").count(),0);
    console.log("PASS · Hugging Face query resolves only the compatible local Whisper pack");
  } else {
    assert.match(await market.locator(".marketResults").innerText(),/Online search unavailable/);
    console.log("Hugging Face unavailable · checking fallback to the installed catalog");
  }
  await context.setOffline(true);
  await pack("whisper").locator("[data-use]").click();
  assert.equal(await page.locator('[data-tab="transcript"]').getAttribute("aria-selected"),"true");
  assert.equal(await page.locator(".lane").count(),laneCount);
  console.log("PASS · Installed AI Market models open offline without changing the session");
  assert.ok(interactionChecks>0);
  console.log("PASS · open Jobs and check playback, channel and mixer controls during processing",interactionChecks);
  console.log("Network hosts",Array.from(new Set(requests)),"non-GET or body requests",failures);
  assert.deepEqual(failures,[]);
  assert.deepEqual(pageErrors,[]);
  console.log("PASS · published studio, long mono AIFF, web transcription online and offline, timed seek");
 }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
