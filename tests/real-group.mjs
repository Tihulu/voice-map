// node tests/real-group.mjs target/web /tmp/voices.wav
// The same public sherpa-onnx four-speaker speech fixture used by engine_smoke.py.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const [web,fixture]=process.argv.slice(2);
const studio=file=>import(pathToFileURL(join(web,file)));
const {inspectWave,atRate,WaveWriter}=await studio("media.js");
const {separateSpeakers,dot}=await studio("speakers.js");
const {separateGroup,matchVoices}=await studio("group.js");
const cache=new Map();
async function weights(name,progress,[url,sha]) {
  if(!cache.has(sha)) {
    const response=await fetch(url,{signal:AbortSignal.timeout(120000)});
    if(!response.ok) throw Error(name+" HTTP "+response.status);
    const bytes=new Uint8Array(await response.arrayBuffer());
    assert.equal(createHash("sha256").update(bytes).digest("hex"),sha);
    cache.set(sha,bytes);
  }
  return cache.get(sha).slice();
}
const rate=16000;
async function track(blob) { return {blob,meta:await inspectWave(blob)}; }
const input=await track(new Blob([await readFile(fixture)]));
const frames=Math.round(input.meta.frames*rate/input.meta.rate);
const progress=msg=>console.log(msg);
async function read(lanes,length) {
  const output=[];
  for(const {blob} of lanes) {
    const meta=await inspectWave(blob);
    assert.deepEqual([meta.frames,meta.rate,meta.channels,meta.bits],[length,rate,1,24]);
    const [x]=await atRate(blob,meta,0,length,rate);
    assert(dot(x,x)>1e-6,"Empty speaker lane");
    output.push(x);
  }
  return output;
}
const turns=await separateSpeakers(input,"auto",()=>{},weights);
console.log("Auto estimated "+turns.length+" speakers");
const lanes=await read(turns,frames);
const anchors=[0.6,7.3,32.2,45.8];
const sources=[];
const dominant=new Set();
for (const seconds of anchors) {
  const start=Math.round(seconds*rate),length=3*rate;
  const [x]=await atRate(input.blob,input.meta,start,length,rate);
  const energy=lanes.map(lane=>{
    const segment=lane.subarray(start,start+length);
    return dot(segment,segment);
  });
  dominant.add(energy.indexOf(Math.max(...energy)));
  const scale=0.036/Math.sqrt(dot(x,x)/length);
  sources.push(x.map(v=>v*scale));
}
console.log("Distinct dominant lanes across four reference excerpts",dominant.size);
function similarity(x,y) {
  return Math.abs(dot(x,y))/Math.sqrt(dot(x,x)*dot(y,y)+1e-14);
}
// The cascade is approximate. Log every source match including missed voices.
// Do not count unassigned or duplicated lanes as evidence of good isolation.
for (const count of [3,4]) {
  const refs=sources.slice(0,count);
  const mix=refs.reduce((a,b)=>a.map((v,i)=>v+b[i]));
  const writer=new WaveWriter(rate,1);
  writer.write([mix]);
  const result=await separateGroup(await track(writer.finish()),{count,device:"wasm"},progress,weights);
  const y=await read(result,mix.length);
  assert(y.length<=count);
  const scores=y.map(out=>refs.map(ref=>similarity(out,ref)));
  const order=matchVoices(scores);
  const recovered=refs.map((ref,i)=>{
    const lane=order.indexOf(i);
    return lane<0 ? null : +scores[lane][i].toFixed(3);
  });
  console.log(JSON.stringify({simultaneous:count,lanes:y.length,
    baseline:refs.map(ref=>+similarity(mix,ref).toFixed(3)),recovered}));
  for(let i=0;i<y.length;i++) for(let j=0;j<i;j++)
    assert(similarity(y[i],y[j])<0.999,"Duplicate output channels");
  assert(y.length>=2,"Failed to resolve overlap");
}
assert.equal(turns.length,4,"Unexpected speaker count on the public speech recording");
assert.equal(dominant.size,4,"A reference speaker was mapped to the wrong lane");

for (const n of [1,2,3,4]) {
  const x=sources.slice(0,n).reduce((a,b)=>a.map((v,i)=>v+b[i]));
  const writer=new WaveWriter(rate,1);
  writer.write([x]);
  const input=await track(writer.finish());
  const a=await separateGroup(input,{count:0,device:'wasm'},()=>{},weights);
  const detected=await read(a,x.length);
  console.log("Blind count on a short excerpt · sources",n,"outputs",detected.length);
}
// A longer reference with all four alternating and a final overlapped passage.
const timed=new WaveWriter(rate,1);
for(const x of sources) {
  timed.write([x]);
  timed.write([new Float32Array(4000)]);
}
const final=sources.reduce((a,b)=>a.map((v,i)=>v+b[i]));
timed.write([final]);
const composite=await track(timed.finish());
const outputs=await separateGroup(composite,{count:0,device:'wasm'},()=>{},weights);
const used=await read(outputs,composite.meta.frames);
console.log("Blind count on alternating and overlapping speech",used.length);
console.log("Active lanes during the final 3 s",used.filter(x=>{const t=x.subarray(-48000);return dot(t,t)>0.1}).length);

const {speechPlan}=await studio("speakers.js");
const {withSeparator}=await studio("duet.js");
const desc=v=>+v.toFixed(3);
const evidence=([a,b])=>Math.min(dot(a,a),dot(b,b))/(Math.max(dot(a,a),dot(b,b))+1e-14)*(1-similarity(a,b));
const info=async(y,encode)=>{
 const a=await encode(y[0]),b=await encode(y[1]);
 const act=Array.from({length:30},(_,i)=>evidence(y.map(v=>v.subarray(i*1600,(i+1)*1600))));
 return [desc(evidence(y)),desc(dot(a,b)),desc(act.filter(x=>x>.1).length/30)];
};
const plan=await speechPlan(composite,0,()=>{},weights,undefined,true);
console.log("Regions",JSON.stringify([plan.overlaps,plan.turns,plan.profiles.length]));
await withSeparator({device:"wasm"},progress,weights,async (split,encode)=>{
 for(const [name,x] of [
 ...sources.map((x,i)=>['solo-'+i,x]),
 ...[[0,1],[0,2],[0,3],[2,3],[1,3],[1,2],[0,1,2],[1,2,3],[0,2,3],[0,1,2,3]].map(ids=>[ids.join(''),ids.map(i=>sources[i]).reduce((a,b)=>a.map((v,i)=>v+b[i]))])
 ]) {
   const pair=await split(x);
   const branches=[];
   for (const y of pair) branches.push(await info(await split(y),encode));
   console.log('Diagnostic',name,JSON.stringify([await info(pair,encode),...branches]));
 }
});
