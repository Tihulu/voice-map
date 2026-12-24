import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const load = name => import(pathToFileURL(join(process.argv[2] || "web", name)));
const { newTrack } = await load("arrangement.js");
const { inspectWave, pcmHeader } = await load("media.js");
const { arrangementTransfer, readTransfer, receiveTransfer, sendTransfer } = await load("transfer.js");
const signal = new AbortController().signal;

// Silent mock clips at fractional-frame boundaries. The production mixer
// rounds start and duration separately. Don't drop the final frame on copy.
const source = new Blob([pcmHeader(48000,1,6,16),new Uint8Array(12)]);
const meta = await inspectWave(source);
const offset = 1.6 / 44100;
const track = newTrack({blob:source,meta,name:"Clips",gain:-2.5,start:offset});
track.clips.push({...track.clips[0],id:crypto.randomUUID(),start:offset+10/44100});
const packet = await arrangementTransfer([track],signal);
const [row] = await readTransfer(packet,signal,1);
assert.deepEqual([row.meta.type,row.meta.bits,row.meta.channels], [3,32,2]);
assert.equal(row.meta.frames, 10 + Math.round(6*44100/48000));
assert.equal(row.start,offset);
assert.equal(row.gain,-2.5);
assert.ok(row.peaks.every(v=>v===0));

const host = globalThis.window = new EventTarget();
function destination(callback) {
  host.postMessage = (name,origin,[port])=>{
    assert.equal(name,"vm:send-tracks");
    receiveTransfer(port,callback);
  };
}
const intents = [];
destination(async (file,token,intent)=>{
  assert.equal((await readTransfer(file,token,1))[0].gain,-2.5);
  intents.push(intent);
});
for (const intent of ["replace-vocal",undefined,"unrelated"]) await sendTransfer(packet,signal,intent);
assert.deepEqual(intents,["replace-vocal",undefined,undefined]);

// An early or invalid acknowledgement must not look like a committed import.
for (const response of [{done:true},null]) {
  host.postMessage = (_name,_origin,[port])=>{port.postMessage(response);port.close();};
  await assert.rejects(sendTransfer(packet,signal),/Could not copy/);
}
host.postMessage = ()=>{throw Error("Unavailable window");};
await assert.rejects(sendTransfer(packet,signal),/Unavailable window/);
destination(async ()=>{throw Error("Destination busy");});
await assert.rejects(sendTransfer(packet,signal),/Destination busy/);
const control = new AbortController();
let notify;
const stopped = new Promise(resolve=>{notify=resolve;});
destination(async (_file,token)=>{
  const cancelled = new Promise(resolve=>token.addEventListener("abort",resolve,{once:true}));
  control.abort();
  await cancelled;
  notify();
});
await assert.rejects(sendTransfer(packet,control.signal),{name:"AbortError"});
await stopped;
delete globalThis.window;
console.log("PASS · Channel timing, floating-point transfer, intent, acknowledgement, failure and cancellation.");

// Run the actual Production controls with a fake DOM and a silent native
// output. The real transfer channel connects both ends in this process.
const { readFile } = await import("node:fs/promises");
const script = await readFile(new URL("../ui/production.js",import.meta.url),"utf8");
const { duplicateTrack, packArrangement, unpackArrangement } = await load("arrangement.js");
const buttons = new Map(), exportsRead = [], received = [];
let inserted;
const desk = {
  sessionId:()=>1,
  async addTakes(items,valid,options){
    assert.equal(valid(),true);
    assert.deepEqual(options,{linked:true});
    inserted=items;
    return items.length;
  },
};
globalThis.window = Object.assign(host,{voiceMapStemPort:true});
destination(async (file,token)=>received.push(await readTransfer(file,token,2)));
const ui = new Function("btn","el","desk","fetch","project","audioURL","filename","note",
  script.replace('import("/transfer.js")','import("'+pathToFileURL(join(process.argv[2]||"web","transfer.js")).href+'")')+
  '\nenterGoal=()=>{};mountMusic=async()=>desk;return {vocalActions,vocalTracks};')(
  (label,run)=>{ const button={run};buttons.set(label,button);return button; },
  ()=>({append(){}}),desk,
  async path=>{exportsRead.push(path);return new Response(source);},
  "fixture",s=>s,s=>s,()=>{});
const output = {
  goal:"vocals",files:["lead.wav","backing.wav","clean.wav","mapped.wav","mix.wav"],
  recipe:{mode:"replace",vocal:"mapped.wav",backing:"backing.wav",gain:-4.5},
};
assert.equal(ui.vocalTracks({...output,files:["lead.wav"]}).length,0);
const stems=ui.vocalTracks(output);
ui.vocalActions({append(){}},stems);
await buttons.get("Edit vocal + backing").run();
assert.deepEqual(inserted.map(t=>[t.path,t.gain]),[["mapped.wav",-4.5],["backing.wav",0]]);
await buttons.get("Copy both to editor").run();
assert.deepEqual(exportsRead,["mapped.wav","backing.wav"]);
const [sent]=received;
assert.deepEqual(sent.map(t=>[t.vocalMix.role,t.gain,t.mute,t.start]),[
  ["lead",-4.5,false,0],["backing",0,false,0]]);
assert.equal(sent[0].vocalMix.id,sent[1].vocalMix.id);
assert.notEqual(sent[0].vocalMix.id,stems[0].vocalMix.id);
const project = packArrangement(sent.map(newTrack),{title:"Pair"},signal);
const {tracks} = await unpackArrangement(project,signal);
assert.deepEqual(tracks.map(t=>t.vocalMix),sent.map(t=>t.vocalMix));
assert.equal(duplicateTrack(tracks[0]).vocalMix,undefined);
const roundTrip = await readTransfer(await arrangementTransfer(tracks,signal),signal,2);
assert.notEqual(roundTrip[0].vocalMix.id,sent[0].vocalMix.id);
assert.equal(roundTrip[0].vocalMix.id,roundTrip[1].vocalMix.id);
delete globalThis.window;
console.log("PASS · Production vocal pair, gain, linked placement, direct copy, isolated pair IDs and project reload.");
