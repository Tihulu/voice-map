// Read-only check of the public studio, with a temporary local speech fixture.
const { chromium }=require("playwright-core");
const assert=require("node:assert/strict");
const { pathToFileURL }=require("node:url");
const fs=require("node:fs");
const path=require("node:path");
async function run(){
 const browser=await chromium.launch({executablePath:process.env.CHROME,headless:true,
   args:["--disable-gpu","--autoplay-policy=no-user-gesture-required"]});
 try {
  const site="https://tihulu.github.io/voice-map/";
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  const page=await context.newPage();
  const requests=[],failures=[];
  context.on("request",r=>{
    const url=new URL(r.url());
    if(!/^https?:$/.test(url.protocol)) return;
    if(r.method()!=="GET" || r.postDataBuffer()) failures.push([url.hostname,r.method()]);
    requests.push(url.hostname);
  });
  page.on("pageerror",e=>console.log("Page error",e.message));
  page.setDefaultTimeout(75000);
  await page.goto(site+"?v=0.7.2");
  await page.waitForFunction(()=>window.studioReady);
  await page.waitForFunction(()=>navigator.serviceWorker.controller);
  const localFile=path.resolve(process.argv[2]);
  const start=Date.now();
  await page.locator("#audioFiles").setInputFiles(localFile);
  await page.waitForFunction(()=>document.querySelectorAll(".lane").length===1 && !document.querySelector("#panel").inert);
  const length=await page.locator("#end").innerText();
  await page.locator('[data-tab="speakers"]').click();
  assert(await page.getByLabel("Scan for missed overlap").isChecked());
  assert.equal(await page.locator("#panel select").first().inputValue(),"0");
  console.log("Default speaker detection and the second pass are enabled");
  console.log("Imported mono AIFF",fs.statSync(localFile).size,"bytes",length,(Date.now()-start)/1000,"s");
  assert.equal(length,"200:56.1");
  // Four distinct speech excerpts share the same 3 seconds of a mono AIFF.
  const click=name=>page.getByRole("button",{name,exact:true}).click();
  const times=async (id,value)=>{
    await page.locator("#"+id).fill(String(value));
    await page.locator("#"+id).press("Tab");
  };
  await times("inTime",12038);
  await times("outTime",12041);
  await page.locator('[data-mode="overlap"]').click();
  assert.deepEqual(await page.locator(".voiceCount button").allTextContents(),["2 voices","3 voices","4 voices"]);
  await click("4 voices");
  async function processAudio(button) {
    await click(button);
    await page.waitForFunction(()=>document.querySelector("#panel").inert || document.querySelector("#activity.error"));
    await page.waitForFunction(()=>!document.querySelector("#panel").inert,null,{timeout:160000});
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
  await page.locator('[data-tab="transcript"]').click();
  await page.locator("#inTime").fill("12044");
  await page.locator("#inTime").press("Tab");
  await page.locator("#panel select").first().selectOption("en");
  for(const offline of [false,true]){
    if(offline)await context.setOffline(true);
    await page.getByRole("button",{name:"Transcribe selection",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#panel").inert || document.querySelector("#activity").classList.contains("error"));
    await page.waitForFunction(()=>!document.querySelector("#panel").inert,null,{timeout:150000});
    const msg=await page.locator("#activityText").innerText();
    console.log("Transcript",offline?"network disabled":"online",msg);
    assert.ok(!await page.locator("#activity.error").count());
    assert.ok(await page.locator(".scriptWord").count()>6);
    await page.locator(".scriptWord").nth(5).click();
    await page.waitForFunction(()=>document.querySelector("#clock").textContent.startsWith("200:"));
    console.log("Word click",await page.locator("#clock").textContent());
    if(await page.locator("#play").getAttribute("aria-label")==="Pause")await page.locator("#play").click();
  }
  console.log("Network hosts",Array.from(new Set(requests)),"non-GET or body requests",failures);
  assert.deepEqual(failures,[]);
  console.log("PASS · published studio, long mono AIFF, web transcription online and offline, timed seek");
 }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
