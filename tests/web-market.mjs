// node tests/web-market.mjs web  — isolated cache and folder, no network or audio.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const load = name => import(pathToFileURL(join(process.argv[2] || "web",name)));

let selected = null;
const folder = new Map(), internal = new Map();
globalThis.location = new URL("https://example.test/voice-map/index.html");
globalThis.voiceMapDesktop = {
  storageInfo: async () => ({models:selected}),
  modelExists: async sha => folder.has(sha),
  readModel: async sha => folder.get(sha) || null,
  writeModel: async (sha,data)=>folder.set(sha,data),
};
globalThis.caches = {open: async()=>({
  keys: async()=>[...internal.keys()].map(url=>({url})),
  match: async key=>internal.get(key)?.clone(),
  put: async (key,response)=>internal.set(key,response),
})};

const { catalog, searchHub, inventory, installPack } = await load("market.js");
const { narrators, narratorAsset } = await load("narration.js");
const { models, wideStems, weightKey, weights } = await load("models.js");
const { stemNames } = await load("stems.js");
const packs = catalog();
assert.equal(new Set(packs.map(p=>p.id)).size,packs.length);
assert.deepEqual(catalog("TÜRKÇE").map(p=>p.id),["tr-cem","tr","tr-fahrettin"]);
const [wide,fast] = catalog("4 drums");
assert.deepEqual(catalog("4 drums").map(p=>p.id),["spleeter-wide","spleeter"]);
assert.deepEqual(catalog("Spleeter Wide"),[wide]);
assert.deepEqual(catalog("Spleeter Fast"),[fast]);
assert.equal(wide.quality,"detail");
assert.equal(fast.quality,"fast");
assert.equal(new Set([...wide.files,...fast.files].map(([,sha])=>sha)).size,8);
for (const [pack,source,suffix] of [[wide,wideStems,".wide"],[fast,models,""]]) {
  assert.equal(pack.tool,"stems");
  assert.equal(pack.files.length,4);
  assert.deepEqual(pack.files,stemNames.map(name=>source[name]));
  for (const [i,[url]] of pack.files.entries()) {
    const file = stemNames[i].toLowerCase()+suffix+".fp16.onnx";
    assert.equal(url,new URL(file,models[stemNames[i]][0]).href);
  }
}
assert.equal(catalog("whisper")[0].files.length,7);
assert.equal(catalog("gtcrn")[0].tool,"studioVoice");
for (const [id,label] of Object.entries(narrators)) {
  const voice = packs.find(pack=>pack.narrator===id);
  assert.equal(voice.name,label);
  assert.deepEqual(voice.files,[narratorAsset(id)]);
}
for (const p of packs) {
  assert(p.files.length);
  for (const [url,sha] of p.files) {
    assert.match(url,/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[a-f0-9]{40}\//);
    assert.match(sha,/^[a-f0-9]{64}$/);
  }
}
let requests = 0;
globalThis.fetch = async (url, opts) => {
  ++requests;
  assert.equal(url.origin,"https://huggingface.co");
  assert.equal(url.pathname,"/api/models");
  assert.equal(url.searchParams.get("search"),"Cem & Türkçe");
  assert.equal(url.searchParams.get("limit"),"20");
  assert.equal(opts.credentials,"omit");
  assert.equal(opts.referrerPolicy,"no-referrer");
  assert.equal(opts.redirect,"error");
  assert(!opts.body);
  return Response.json([
    { id:"dcx514ai/piper-tr-turkish-tts-high",url:"https://other.invalid/bad.onnx" },
    { id:"unknown/whisper-tiny" }, { id:"Xenova/whisper-tiny" },
    { id:"Best-Practice/spleeter-4stems-onnx" },
    { id:"javascript:alert(1)" }, { id:"../../unsafe" }, { id:"<img>/untrusted" },
  ]);
};
assert.deepEqual(await searchHub("Cem & Türkçe"),[
  {id:"dcx514ai/piper-tr-turkish-tts-high",matches:["tr-cem"]},
  {id:"unknown/whisper-tiny",matches:[]},
  {id:"Xenova/whisper-tiny",matches:["whisper"]},
  {id:"Best-Practice/spleeter-4stems-onnx",matches:["spleeter-wide","spleeter"]},
]);
await assert.rejects(searchHub(" "),/name/);
await assert.rejects(installPack("unknown/whisper-tiny"),/supported/);
await assert.rejects(installPack("gtcrn",null,AbortSignal.abort()),/abort/i);
assert.equal(requests,1);

const fixture = Uint8Array.of(10,20,30);
const asset = ["https://model.invalid/pinned",createHash("sha256").update(fixture).digest("hex")];
globalThis.fetch = async ()=>new Response(fixture);
await assert.rejects(installPack("tr-cem"),/checksum/);
assert.equal(internal.size,0);
const storage = globalThis.caches;
globalThis.caches = {open:async()=>({match:async()=>null,put:async()=>{throw Error("Full");}})};
await assert.rejects(weights("test",null,asset,{persist:true}),/could not be saved/);
assert.deepEqual(await weights("test",null,asset),fixture);
globalThis.caches = storage;
const [url,sha] = narratorAsset("tr-cem");
assert.equal((await inventory()).stored.size,0);
for (const [,hash] of fast.files) internal.set(weightKey(hash),new Response(fixture));
assert.deepEqual((await inventory()).stored,new Set(fast.files.map(([,hash])=>hash)));
await assert.rejects(installPack(wide.id),/checksum/);
assert.equal(internal.size,4);
internal.clear();
internal.set(weightKey(sha),new Response(fixture));
assert((await inventory()).stored.has(sha));
await assert.rejects(installPack("tr-cem"),/checksum/);
selected = {name:"External drive",available:true};
assert.equal((await inventory()).stored.size,0);
for (const [,hash] of wide.files) folder.set(hash,fixture);
assert.deepEqual((await inventory()).stored,new Set(wide.files.map(([,hash])=>hash)));
await assert.rejects(installPack(wide.id),/checksum/);
folder.clear();
console.log("PASS · Spleeter Wide and Fast have independent packs, quality settings and stored files");
folder.set(sha,fixture);
assert((await inventory()).stored.has(sha));
await assert.rejects(installPack("tr-cem"),/checksum/);
assert.equal((await inventory()).location,selected.name);
await weights("external",null,asset,{persist:true});
assert.deepEqual(folder.get(asset[1]),fixture);
assert.equal(internal.size,1);
folder.delete(asset[1]);
const desktop = globalThis.voiceMapDesktop, saveModel = desktop.writeModel;
const messages = [];
desktop.writeModel = async () => { throw Error("The temporary file changed during export."); };
for (const cached of [false,true]) {
  if (cached) internal.set(weightKey(asset[1]),new Response(fixture));
  assert.deepEqual(await weights("test",msg=>messages.push(msg),asset),fixture);
  assert.match(messages.at(-1),/in memory/);
  assert.equal(folder.has(asset[1]),false);
  await assert.rejects(weights("test",null,asset,{persist:true}),/temporary file changed/);
}
const controller = new AbortController();
desktop.writeModel = async () => { controller.abort(); throw Error("Disk unavailable"); };
await assert.rejects(weights("test",null,asset,{signal:controller.signal}),/abort/i);
internal.set(weightKey(asset[1]),new Response(Uint8Array.of(0)));
await assert.rejects(weights("test",null,asset),/checksum/);
desktop.writeModel = saveModel;
internal.delete(weightKey(asset[1]));
console.log("PASS · verified models survive a cache write failure, cancelled work and invalid bytes still stop");
selected.available = false;
await assert.rejects(inventory(),/Reconnect/);
await assert.rejects(installPack("tr-cem"),/Reconnect/);
globalThis.location = new URL("studio://voice-map/");
assert.equal(weightKey(sha),"https://voice-map.invalid/verified/"+sha);
console.log("PASS · AI Market catalog, narrator routing, metadata isolation, verified downloads, cancellation, cache and external storage");
