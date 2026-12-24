// Run only against an isolated test profile in a temporary directory.
const {chromium} = require("playwright-core");
const {spawn} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const dir=fs.realpathSync(fs.mkdtempSync(path.join(process.env.RUNNER_TEMP,"voice-map-")));
const profile=path.join(dir,"profile"), drive=path.join(dir,"Portable SSD");
const models=path.join(drive,"Voice Map Models"), exportsDir=path.join(drive,"Exports");
const settings={};
fs.mkdirSync(profile);
for(const [kind,folder] of [["models",models],["exports",exportsDir]]) {
  fs.mkdirSync(folder,{recursive:true});
  settings[kind]={folder,id:crypto.randomUUID()};
  fs.writeFileSync(path.join(folder,".voice-map-folder-id"),settings[kind].id);
}
fs.writeFileSync(path.join(profile,"storage-v1.json"),JSON.stringify(settings));
const hash="e77603ac0c23dac3227dd2d7135b3a585cbee2679048aecfa886657d3ae1b534";
const child=spawn(process.env.BROWSER,["--user-data-dir="+profile,"--remote-debugging-address=127.0.0.1",
   "--remote-debugging-port=9361","--disable-gpu","--mute-audio",...(process.platform==="linux"?["--no-sandbox"]:[])],
  {env:{...process.env,VM_DATA:path.join(dir,"data")},stdio:["ignore","inherit","pipe"],detached:true});
const sleep=n=>new Promise(r=>setTimeout(r,n));
async function checkChannelSplit(studio,desk,parts){
 const rows=desk.locator(".daw-track");
 assert.equal(await rows.count(),1);
 const original=await rows.first().locator(".daw-name").inputValue();
 await rows.first().locator("[data-track-menu]").click();
 await desk.locator('[data-track-action="stems"]').click();
 const picker=studio.locator(".daw-stems");
 if(parts.length===4) await picker.locator('[data-stem-preset="all"]').click();
 await picker.locator("[data-stem-run]").click();
 try {
   await studio.waitForFunction(count=>document.querySelectorAll(".vm-daw .daw-track").length===count ||
     document.querySelector(".vm-daw .daw-status.error"),parts.length+1,{timeout:180000});
   const state=await rows.evaluateAll(items=>items.map(row=>{
     const clip=row.querySelector(".daw-clip");
     return {name:row.querySelector(".daw-name").value,
       mute:row.querySelector("[data-mute]").getAttribute("aria-pressed"),
       start:clip.style.left,width:parseFloat(clip.style.width)};
   }));
   assert.equal(state.length,parts.length+1);
   assert.equal(state[0].name,original);
   assert.equal(state[0].mute,"true");
   for(const [i,name] of parts.entries()){
     const stem=state[i+1];
     assert(stem.name.endsWith(name),stem.name);
     assert.equal(stem.mute,"false");
     assert.equal(stem.start,state[0].start);
     assert(Math.abs(stem.width-state[0].width)<.001,"Stem duration changed");
   }
   await desk.locator("[data-undo]").click();
   assert.equal(await rows.count(),1);
   assert.equal(await rows.locator("[data-mute]").getAttribute("aria-pressed"),"false");
 } catch(error) {
   console.error("Stem split failed",await desk.locator(".daw-status").textContent());
   throw error;
 }
}
// Feed an existing speech fixture to the render-completion callback. The
// separation worker and private mixer port are real, no generation is run.
async function checkPostRenderStems(studio,desk,parts){
 const rows=desk.locator(".daw-track");
 const before=await rows.evaluateAll(items=>items.map(row=>row.dataset.track));
 assert.equal(before.length,1);
 await desk.locator("[data-tools]").click();
 const layout=studio.getByLabel("Channels after rendering",{exact:true});
 assert.deepEqual(await layout.locator("option").evaluateAll(opts=>opts.map(o=>o.value)),["mix","layers","pair","four"]);
 await layout.selectOption("layers");
 await studio.locator('.instruments input[value="keyboard"]').check();
 assert.deepEqual(await studio.evaluate(()=>currentRecipe().instruments),["vocals","drums","bass","guitar","keyboard"]);
 await studio.locator("#lyricWriter summary").click();
 await studio.locator("#lyricLanguage").selectOption("tr");
 await studio.locator("#lyricTopic").fill("İzmir");
 assert.equal(await studio.evaluate(()=>"lyricTopic" in currentRecipe()),false);
 await studio.locator("#lyricWriter summary").click();
 console.log("PASS · Independent layer choices and Turkish AI writing controls in Production");
 await layout.selectOption("four");
 const chosen=await studio.evaluate(()=>currentRecipe().outputMode);
 assert.equal(chosen,"four");
 // A subsequent change must not alter an already submitted request.
 await layout.selectOption("mix");
 await studio.locator("#musicDrawer").getByRole("button",{name:"Close",exact:true}).click();
 await studio.evaluate(outputMode=>{
   const audio="/tmp/spoken.wav";
   void productionDone({goal:"music",recipe:{mode:"compose"},files:[audio],
     takes:[{number:1,seed:42,audio,files:[audio]}]},
     {request:{project,goal:"music",mode:"compose",outputMode},musicSession:musicDesk.sessionId()});
 },chosen);
 await studio.waitForFunction(()=>document.querySelector("#msg.error") ||
   (document.querySelectorAll(".vm-daw .daw-track").length===6 &&
    document.querySelector(".vm-daw [data-cancel]").hidden),null,{timeout:180000});
 const state=await rows.evaluateAll(items=>items.map(row=>({
   id:row.dataset.track,name:row.querySelector(".daw-name").value,
   mute:row.querySelector("[data-mute]").getAttribute("aria-pressed"),
   start:row.querySelector(".daw-clip").style.left,
   width:parseFloat(row.querySelector(".daw-clip").style.width)
 })));
 assert.equal(state.length,6,await studio.locator("#msg").textContent());
 assert.equal(state[0].id,before[0]);
 assert.equal(state[1].name,"Song · Take 1");
 assert.equal(state[1].mute,"true");
 for (const [i,name] of parts.entries()) {
   const stem=state[i+2];
   assert.equal(stem.name,"Song · Take 1 · "+name);
   assert.equal(stem.mute,"false");
   assert.equal(stem.start,state[1].start);
   assert(Math.abs(stem.width-state[1].width)<.001,"Post-render stem timing changed");
 }
 await desk.locator("[data-undo]").click();
 assert.deepEqual(await rows.evaluateAll(items=>items.map(row=>row.dataset.track)),before);
 console.log("PASS · Four-channel output control, muted reference, real offline stem separation and one-step undo");
}
async function run(){
 const addr=await new Promise((ok,no)=>{
   let line="";
   const timeout=setTimeout(()=>no(Error("Electron did not start")),30000);
   child.stderr.on("data",c=>{
     process.stderr.write(c);
     line=(line+c).slice(-2000);
     const m=line.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[0-9a-f-]{36})/);
     if(m) {clearTimeout(timeout);ok(m[1]);}
   });
 });
 const browser=await chromium.connectOverCDP(addr);
 const context=browser.contexts()[0];
 let page;
 for(let i=0;i<200&&!page;i++){
    page=context.pages().find(p=>p.url().startsWith("studio://local/"));
    if(!page)await sleep(100);
 }
 assert(page);
 await page.waitForFunction(()=>window.studioReady);
 page.setDefaultTimeout(25000);

 const api=await page.evaluate(async()=>[await voiceMapDesktop.storageInfo(),await voiceMapDesktop.listVoices()]);
 console.log(api);
 assert(api[0].models?.available&&api[0].exports?.available&&Array.isArray(api[1]));
 await page.locator("#audioFiles").setInputFiles("/tmp/spoken.wav");
 await page.waitForFunction(()=>document.querySelectorAll(".lane").length===1 && !window.studioBusy());
 // Exercise the real Electron input path while playback is running.
 const ruler = page.locator("#ruler");
 const initial = await ruler.boundingBox();
 const wave = await page.locator(".clip").first().boundingBox();
 const x = Math.round(initial.x + .37 * initial.width);
 const fraction = (x - initial.x) / initial.width;
 const pageScale = () => page.evaluate(() => [innerWidth, devicePixelRatio, visualViewport.scale]);
 const before = await pageScale();
 await page.locator("#play").click();
 await page.waitForFunction(() => document.getElementById("play").getAttribute("aria-label") === "Pause");
 await page.mouse.move(x, Math.round(wave.y + wave.height / 2));
 await page.keyboard.down("Control");
 try {
   await page.mouse.wheel(0, -55);
   await page.waitForFunction(() => +document.getElementById("zoom").value > 1, null, {timeout:5000});
   const inside = await ruler.boundingBox();
   assert(Math.abs(inside.x + fraction * inside.width - x) <= 2, "Unanchored trackpad zoom");
   assert.deepEqual(await pageScale(), before);
   assert.equal(await page.locator("#play").getAttribute("aria-label"), "Pause");
   await page.mouse.wheel(0, 85);
   await page.waitForFunction(() => +document.getElementById("zoom").value === 1, null, {timeout:5000});
   assert.deepEqual(await pageScale(), before);
   assert.equal((await ruler.boundingBox()).width, initial.width);
 } finally { await page.keyboard.up("Control"); }
 await page.locator("#play").click();
 await page.locator("#rewind").click();
 console.log("PASS · Electron timeline zoom in and out during playback, anchored pointer and unchanged page scale");
 // Use Chromium's trackpad gesture synthesizer, not DOM wheel events.
 const input = await context.newCDPSession(page);
 const y = Math.round(wave.y + wave.height / 2);
 const pinch = scaleFactor => input.send("Input.synthesizePinchGesture", {
   x, y, scaleFactor, relativeSpeed: 650, gestureSourceType: "mouse",
 });
 await pinch(1.7);
 await page.waitForFunction(() => +document.getElementById("zoom").value > 1, null, {timeout:5000});
 const expanded = await ruler.boundingBox();
 assert(Math.abs(expanded.x + fraction * expanded.width - x) <= 3, "Pinch drift");
 assert.deepEqual(await pageScale(), before);
 await pinch(.5);
 await page.waitForFunction(() => +document.getElementById("zoom").value === 1, null, {timeout:5000});
 console.log("PASS · synthesized trackpad pinch in Electron", expanded.width / initial.width);
 // Move mode must not commit an edit on the first touch of a pinch.
 await page.locator("#moveTool").click();
 const savedClock = await page.locator("#clock").innerText();
 await input.send("Emulation.setTouchEmulationEnabled", {enabled:true, maxTouchPoints:2});
 const send = (type, offset) => input.send("Input.dispatchTouchEvent", { type,
   touchPoints:offset ? [{id:1,x:x-offset,y}, {id:2,x:x+offset,y}] : [] });
 await send("touchStart",35);
 await send("touchMove",55);
 await send("touchMove",70);
 await send("touchEnd",0);
 await page.waitForFunction(() => +document.getElementById("zoom").value > 1.5, null, {timeout:5000});
 await input.send("Emulation.setTouchEmulationEnabled", {enabled:false});
 assert.deepEqual(await pageScale(), before);
 assert.equal(await page.locator("#clock").innerText(),savedClock);
 assert.equal(await page.locator(".clip").first().evaluate(c=>c.style.left),"0%");
 assert.equal(await page.locator("#selection").isVisible(),false);
 await page.locator("#zoom").selectOption("1");
 await page.locator("#rangeTool").click();
 await input.detach();
 console.log("PASS · two touchscreen contacts in Move mode leave clips and transport untouched");
 const end = Number(await page.locator("#outTime").inputValue());
 const startField=page.locator("#inTime");
 await startField.fill(String(end-.1));
 await startField.press("Tab");
 await page.locator("#zoomRange").click();
 await page.waitForFunction(()=>document.getElementById("timeline").scrollLeft>0,null,{timeout:5000});
 await page.locator("#zoom").selectOption("1");
 await page.waitForFunction(()=>document.getElementById("timeline").scrollLeft===0,null,{timeout:5000});
 assert.equal((await ruler.boundingBox()).x,initial.x);
 await page.locator("#clearRange").click();
 await page.locator("#rewind").click();
 console.log("PASS · Fit restores the start after zooming into the last 100 ms");
 const click=async locator=>{
   await locator.click();await sleep(100);
   await page.waitForFunction(()=>!window.studioBusy(),null,{timeout:120000});
   const message=await page.locator("#activityText").innerText();
   console.log(message);
   assert.equal(await page.locator("#activity.error").count(),0,message);
 };
 await page.locator('[data-tab="studioVoice"]').click();
 await click(page.getByRole("button",{name:"Preview 6 s",exact:true}));
 const file=path.join(models,hash+".bin");
 assert.equal(crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"),hash);
 // Scope the network override to the mixer. A browser-wide Playwright
 // override can affect newly created loopback targets during startup.
 const netOverride = await context.newCDPSession(page);
 await netOverride.send("Network.enable");
 await netOverride.send("Network.emulateNetworkConditions",{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
 assert.equal(await page.evaluate(()=>navigator.onLine),false);
 await click(page.getByRole("button",{name:"Enhance voice",exact:true}));
 assert.equal(await page.locator(".lane").count(),2);
 for(let i=0;i<2;i++)await click(page.locator("#saveProject"));
 const files=fs.readdirSync(exportsDir).filter(x=>x.endsWith(".vmap"));
 assert.equal(files.length,2);
 for(const name of files)assert(fs.statSync(path.join(exportsDir,name)).size>500000);
 // Two offline model renders and a project save must overlap. Switch to
 // Mixer before either render can complete and adjust an unrelated control.
 const infoCount = await page.evaluate(async () => {
    const ids=[...document.querySelectorAll(".lane")].map(x=>x.dataset.id);
    for(const id of ids) {
      document.querySelector('.lane[data-id="'+id+'"] .laneTitle').click();
      await Promise.resolve();
      const enhance=[...document.querySelectorAll("#panel button")].find(b=>b.textContent==="Enhance voice");
      if (!enhance) throw Error("Missing speech panel");
      enhance.click();
      await Promise.resolve();
    }
    document.querySelector('[data-tab="mixer"]').click();
    document.querySelector("#jobToggle").click();
    document.querySelector("#saveProject").click();
    const slider=document.querySelector('#console [data-fader="gain"] input');
    slider.value="-6";
    slider.dispatchEvent(new Event("input"));
    return [document.querySelectorAll('.jobRow[data-state="running"]').length,
      document.querySelector("#console").inert,document.querySelector("#play").disabled,
      document.querySelector("#jobDrawer").hidden];
 });
 assert.deepEqual(infoCount,[3,false,false,false]);
 await page.waitForFunction(()=>!window.studioBusy(),null,{timeout:120000});
 assert.equal(await page.locator(".lane").count(),4);
 assert.equal(await page.locator(".jobReceipt.failed").count(),0);
 assert.equal(await page.locator("#workspaceName").innerText(),"Mixer");
 assert.equal(await page.locator('#console [data-fader="gain"] input').first().inputValue(),"-6");
 assert.equal(fs.readdirSync(exportsDir).filter(x=>x.endsWith(".vmap")).length,3);
 console.log("PASS · Electron with two offline speech jobs, a concurrent project save and live faders");
 await netOverride.send("Network.emulateNetworkConditions",{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
 await netOverride.detach();
 console.log("Connectivity restored after offline saves");
 const deadline=setTimeout(()=>{ console.error("Production window stalled",context.pages().length); try {process.kill(-child.pid,"SIGKILL")} catch {} process.exit(1); },65000);
 // Exercise the Production shell after the mixer connection has sat idle.
 const studioReady = context.waitForEvent("page", {timeout:30000});
 const clickTool = async view => {
   // Navigate through the same buttons as a person using the app. A hidden
   // source window can stop running pending JS in an occluded macOS window.
   await page.bringToFront();
   const button = page.locator('[data-view="'+view+'"]');
   await button.scrollIntoViewIfNeeded();
   const pos = await button.boundingBox();
   await page.mouse.click(pos.x+pos.width/2,pos.y+pos.height/2);
 };
 if (await page.locator("#jobDrawer").isVisible()) await page.locator("#jobToggle").click();
 await page.locator('[data-tab="channel"]').click();
 const sendToDesk = async action=>{
   await page.bringToFront();
   await page.locator(".lane .channelMore").first().click();
   await page.locator('[data-channel-action="'+action+'"]').click();
 };
 console.log("Opening Music production with a channel copy");
 await sendToDesk("send-all");
 const studio = await studioReady;
 studio.setDefaultTimeout(20000);
 studio.on("pageerror",err=>console.error(err.message));
 const desk = studio.locator(".vm-daw");
 const deskRows = desk.locator(".daw-track");
 const editorRows = page.locator(".lane");
 const waitForDesk = async count=>{
   await studio.waitForFunction(n=>document.querySelectorAll(".daw-track").length===n &&
     document.querySelector(".vm-daw [data-cancel]").hidden,count,{timeout:15000});
 };
 const sendToEditor = async (action,count)=>{
   await studio.bringToFront();
   await desk.locator("[data-track-menu]").first().click();
   await desk.locator('[data-track-action="'+action+'"]').click();
   await page.waitForFunction(n=>document.querySelectorAll(".lane").length===n &&
     !window.studioBusy(),count,{timeout:15000});
   await page.locator("#undo").click();
   assert.equal(await editorRows.count(),4);
   await studio.bringToFront();
   await waitForDesk(count-4);
 };
 await waitForDesk(4);
 assert.deepEqual(await studio.evaluate(()=>outputLocation()), {project:exportsDir,projectId:settings.exports.id});
 assert.match(await studio.locator("#chooseProject").innerText(),/Save to · Exports/);
 assert.equal(await deskRows.first().locator('[title="Channel gain"]').inputValue(),"-6");
 assert.deepEqual(await deskRows.locator(".daw-name").evaluateAll(rows=>rows.map(r=>r.value)),
   await editorRows.locator(".laneTitle").allTextContents());
 await sendToEditor("send-all",8);
 await desk.locator("[data-undo]").click();
 assert.equal(await deskRows.count(),0);
 await sendToDesk("send");
 await waitForDesk(1);
 await sendToEditor("send",5);
 await desk.locator("[data-undo]").click();
 assert.equal(await deskRows.count(),0);
 console.log("PASS · Electron channel copy opens Production, appends one or all both ways and undoes each batch");
 await desk.locator("[data-files]").setInputFiles("/tmp/spoken.wav");
 const region = desk.locator(".daw-clip").first();
 await region.waitFor({state:"visible"});
 const viewport = await region.boundingBox();
 const startScale = await studio.evaluate(()=>[innerWidth,devicePixelRatio,visualViewport.scale]);
 await desk.locator("[data-play]").click();
 await studio.waitForFunction(()=>document.querySelector(".vm-daw [data-play]").getAttribute("aria-pressed")==="true");
 console.log("Production transport is running");
 await studio.mouse.move(viewport.x + .5*viewport.width,viewport.y+35);
 await studio.keyboard.down("Control");
 await studio.mouse.wheel(0,-75);
 await studio.keyboard.up("Control");
 await studio.waitForFunction(()=>+document.querySelector(".vm-daw [data-zoom]").value>1.5);
 const expandedRegion = await region.boundingBox();
 assert(Math.abs(expandedRegion.x+.5*expandedRegion.width-viewport.x-.5*viewport.width)<2);
 assert.deepEqual(await studio.evaluate(()=>[innerWidth,devicePixelRatio,visualViewport.scale]),startScale);
 await desk.locator("[data-stop]").click();
 await desk.locator("[data-zoom]").selectOption("1");
 await studio.waitForFunction(()=>+document.querySelector(".vm-daw [data-zoom]").value===1);
 const touchpad = await context.newCDPSession(studio);
 const gesture = scaleFactor => touchpad.send("Input.synthesizePinchGesture",{
    x:Math.floor(viewport.x+viewport.width*.5),y:Math.floor(viewport.y+35),
    scaleFactor,relativeSpeed:700,gestureSourceType:"mouse"});
 await gesture(1.7);
 await studio.waitForFunction(()=>+document.querySelector(".vm-daw [data-zoom]").value>1.3);
 await gesture(.5);
 await studio.waitForFunction(()=>+document.querySelector(".vm-daw [data-zoom]").value===1);
 await touchpad.detach();
 assert.deepEqual(await studio.evaluate(()=>[innerWidth,devicePixelRatio,visualViewport.scale]),startScale);
 console.log("PASS · Synthesized trackpad pinch in the second window");
 console.log("Switching to models");
 await clickTool("models");
 await studio.locator("#models").waitFor({state:"visible"});
 console.log("Switching to Music production");
 await clickTool("music");
 await region.waitFor({state:"visible"});
 assert.equal(await desk.locator(".daw-clip").count(),1);
 await desk.locator("[data-track-menu]").first().click();
 await desk.locator('[data-track-action="duplicate"]').click();
 assert.equal(await desk.locator(".daw-track").count(),2);
 await desk.locator("[data-track-menu]").last().click();
 await desk.locator('[data-track-action="up"]').click();
 await desk.locator("[data-undo]").click();
 await desk.locator("[data-undo]").click();
 assert.equal(await desk.locator(".daw-track").count(),1);
 console.log("PASS · Production channel duplication, move and undo");
 const projectsBefore=fs.readdirSync(exportsDir).filter(x=>x.endsWith(".vmap"));
 await desk.locator("[data-save]").click();
 await studio.waitForFunction(()=>document.querySelector(".daw-status").textContent.startsWith("Saved "));
 const written=fs.readdirSync(exportsDir).filter(x=>x.endsWith(".vmap")&&!projectsBefore.includes(x));
 assert.equal(written.length,1,"Production must save directly to the shared external folder.");
 assert(fs.statSync(path.join(exportsDir,written[0])).size>1024);
 console.log("PASS · Secondary Production window, audio import, anchored pinch during playback, retained session and local project save");
 clearTimeout(deadline);
 const parts=["Vocals","Drums","Bass","Other"];
 await checkChannelSplit(studio,desk,parts);
 const {models:weights}=await import("../web/models.js");
 for(const part of parts){
   const digest=weights[part][1], model=path.join(models,digest+".bin");
   assert.equal(crypto.createHash("sha256").update(fs.readFileSync(model)).digest("hex"),digest);
 }
 console.log("PASS · Four aligned Production stems, muted source, undo and verified external weights");
 // Re-open this clean, saved test session repeatedly. Every script, style
 // and module must finish loading even after previous idle sockets.
 for(let trial=0;trial<8;trial++){
    await studio.reload({waitUntil:"load",timeout:10000});
    await desk.locator("[data-fill]").waitFor({state:"visible",timeout:10000});
 }
 console.log("PASS · Eight consecutive secondary editor starts after offline work");
 await desk.locator("[data-files]").setInputFiles("/tmp/spoken.wav");
 await region.waitFor({state:"visible"});
 // Keep localhost available to the Production window. The mixer hosts
 // the separation worker and must read all weights from the portable SSD.
 const offlineMixer=await context.newCDPSession(page);
 await offlineMixer.send("Network.enable");
 try {
   await offlineMixer.send("Network.emulateNetworkConditions",{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
   assert.equal(await page.evaluate(()=>navigator.onLine),false);
   await checkChannelSplit(studio,desk,["Vocals","Instrumental"]);
   await checkPostRenderStems(studio,desk,parts);
 } finally {
   await offlineMixer.send("Network.emulateNetworkConditions",{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
   await offlineMixer.detach();
 }
 console.log("PASS · Default vocal/instrumental split and undo after Production reload with the mixer offline");
 await page.bringToFront();
 if (await page.locator("#jobDrawer").isVisible()) await page.locator("#jobToggle").click();
 await page.locator('[data-tab="channel"]').click();
 const numTracks = await page.locator(".lane").count();
 await page.locator(".lane .channelMore").first().click();
 await page.locator('[data-channel-action="duplicate"]').click();
 assert.equal(await page.locator(".lane").count(),numTracks+1);
 await page.locator("#undo").click();
 assert.equal(await page.locator(".lane").count(),numTracks);
 console.log("PASS · Main channel menu and undo");
 const source=page.locator(".lane").last();
 const sourceId=await source.getAttribute("data-id");
 await source.locator(".laneSelect").click();
 await page.locator("#timeline").evaluate(el=>el.dispatchEvent(new Event("scroll")));
 assert.equal(await page.locator("#channelMenu").isVisible(),true,"Channel menu closed on a delayed scroll");
 await page.locator('[data-channel-action="stems"]').click();
 const pane=page.locator("#panel");
 assert.equal(await pane.locator('[data-stem-mode="pair"]').getAttribute("aria-pressed"),"true");
 await pane.locator('[data-stem-mode="custom"]').click();
 for (const part of ["Vocals","Other"]) await pane.getByRole("button",{name:part,exact:true}).click();
 await click(pane.getByRole("button",{name:"Create 2 tracks",exact:true}));
 assert.equal(await page.locator(".lane").count(),numTracks+2);
 assert.equal(await page.locator(".lane").nth(numTracks-1).getAttribute("data-id"),sourceId);
 assert.match(await page.locator(".lane").nth(numTracks).locator(".laneSelect").textContent(),/Drums$/);
 assert.match(await page.locator(".lane").last().locator(".laneSelect").textContent(),/Bass$/);
 await page.locator("#undo").click();
 assert.equal(await page.locator(".lane").count(),numTracks);
 console.log("PASS · Select a different channel by name and keep only drums and bass, then undo");
 // Reuse the existing short speech file as both input and reference.
 // Check routing and duration here. This does not measure singing quality.
 await studio.bringToFront();
 await desk.locator("[data-track-menu]").first().click();
 await desk.locator('[data-track-action="replace-vocal"]').click();
 await page.waitForFunction(()=>document.querySelector("#panel .vocalScope button:last-child[aria-pressed=true]"));
 await page.bringToFront();
 assert.equal(await editorRows.count(),numTracks+1);
 await page.locator("#referenceFile").setInputFiles("/tmp/spoken.wav");
 await page.waitForFunction(()=>!window.studioBusy() && document.querySelector("#panel").innerText.includes("spoken.wav"));
 await click(pane.getByRole("button",{name:"Replace vocal & mix",exact:true}));
 assert.equal(await editorRows.count(),numTracks+4);
 const placed=await editorRows.evaluateAll(rows=>rows.slice(-4).map(row=>({
    muted:row.querySelector(".ms").getAttribute("aria-pressed"),
    start:row.querySelector(".clip").style.left,
    width:parseFloat(row.querySelector(".clip").style.width)
 })));
 assert.deepEqual(placed.map(row=>row.muted),["true","false","false","true"]);
 assert(placed.every(row=>row.start===placed[0].start && Math.abs(row.width-placed[0].width)<.01));
 await click(pane.getByRole("button",{name:"Export vocal + backing",exact:true}));
 assert(fs.readdirSync(exportsDir).some(x=>x.endsWith("-mix.wav")&&fs.statSync(path.join(exportsDir,x)).size>1024));
 await page.locator("#undo").click();
 assert.equal(await editorRows.count(),numTracks+1);
 await page.locator("#undo").click(); // reference
 await page.locator("#undo").click(); // incoming Production channel
 assert.equal(await editorRows.count(),numTracks);
 console.log("PASS · Production to editor, real stem and reference mapping, two active tracks, external stereo save and undo");

 await page.locator('[data-tab="narrate"]').click();
 await page.getByLabel("Narration script").fill("İzmir'de bugün saat 15:30. Hoş geldiniz.");
 await page.locator("#panel select").first().selectOption("tr-cem");
 await page.locator("#narratorReadings").fill("DAW = dav");
 const script = page.getByLabel("Narration script");
 await script.evaluate(el=>el.setSelectionRange(0,8));
 await page.locator('#panel [data-delivery="steady"]').click();
 assert.equal(await script.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)), "İzmir'de");
 await click(page.getByRole("button",{name:"Preview narrator",exact:true}));
 assert.equal(await page.locator(".lane").count(),numTracks,"Preview must not create a track");
 assert((await page.locator(".narratorAudition").innerText()).includes("izmirde"));
 assert.equal(await page.locator(".narratorAudition audio").count(),1);
 console.log("PASS · Selected Turkish web excerpt and unchanged arrangement");
 await click(page.getByRole("button",{name:"Create narration",exact:true}));
 assert.equal(await page.locator(".lane").count(),numTracks+1);
 assert(await page.locator(".lane").last().innerText().then(s=>s.includes("Cem")));
 console.log("PASS · Browser narration via 24 kHz Turkish Cem in Electron");
 await studio.bringToFront();
 await studio.locator('nav [data-goal="narrate"]').click();
 await studio.locator("#p_language").selectOption("tr-cem");
 await studio.locator("#p_text").fill("Merhaba Ege. Burası kısa bir test.");
 await studio.locator("#p_pronunciations").fill("Ege = ege");
 await studio.locator('[data-delivery="steady"]').click();
 await studio.waitForFunction(()=>document.querySelector("#p_speed").value==="0.95");
 await studio.locator("#p_text").evaluate(el=>el.setSelectionRange(13,25));
 await studio.getByRole("button",{name:"Preview narrator"}).click();
 await studio.waitForFunction(()=>document.querySelector(".dryAudition audio") || document.querySelector("#msg.error"),null,{timeout:160000});
 assert(await studio.locator(".dryAudition audio").count(), await studio.locator("#msg").innerText());
 assert.equal(await studio.locator("#p_text").inputValue(),"Merhaba Ege. Burası kısa bir test.");
 assert.equal(await studio.locator(".dryAudition .previewReading").innerText(),"burası kısa");
 assert.equal(await studio.locator("#p_rhythmVariation").inputValue(),"0.25");
 console.log("PASS · Selected Turkish native preview before conversion without replacing the draft");
 await studio.locator('nav [data-page="market"]').click();
 const card=studio.locator('#marketList [data-model-id="gtcrn"]');
 await card.waitFor({timeout:80000});
 assert.equal(await studio.locator('#marketList [data-model-id="acestep-v15-sft-Q8_0"]').count(),1);
 assert.equal(await studio.locator('#marketList [data-model-id="tr-cem"] [data-use]').count(),1);
 if (await card.locator('[data-install]').count()) {
   studio.once("dialog",d=>d.accept());
   await card.locator('[data-install]').click();
 }
 await card.locator('[data-use]').waitFor({timeout:80000});
 await card.locator('[data-use]').click();
 await studio.waitForFunction(()=>document.querySelector("#p_mode")?.value==="speech");
 console.log("PASS · Native AI Market on external storage, speech model activation and Turkish inventory");
 await page.bringToFront();
 await page.locator("#aiMarket").click();
 await page.locator('#modelMarket[open] [data-model="spleeter"] [data-use]').waitFor({timeout:30000});
 await page.keyboard.press("Escape");
 console.log("PASS · AI Market discovers offline four-stem model pack");
 fs.renameSync(drive,drive+" unplugged");
 const info=await page.evaluate(()=>voiceMapDesktop.storageInfo());
 assert(!info.models.available&&!info.exports.available);
 assert.match(await studio.evaluate(()=>verifiedProject().then(()=>"unexpected",e=>e.message)),/Reconnect/);
 assert.match(await studio.locator("#chooseProject").innerText(),/Reconnect · Exports/);
 assert(!fs.existsSync(drive));
 console.log("PASS · Electron, native library, real model download and offline reuse, two project saves, missing disk");
}
run().then(()=>{process.exitCode=0;},err=>{console.error(err);process.exitCode=1;})
 .finally(()=>{try{process.kill(-child.pid,"SIGKILL")}catch{}setTimeout(()=>process.exit(process.exitCode),1000)});
