// node tests/group.mjs target/web
// Numerical tests for counting, routing and gating. No models or network.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const web = process.argv[2] || "web";
const studio = file => import(pathToFileURL(join(web,file)));
const {estimateCount,speakerName,identifyTurns,recording} = await studio("speakers.js");
const {cascade,matchVoices,separateOverlap,refinePairs,crowded,routeTurns} = await studio("group.js");
const {crossfade,retainSolo,reduceBleed} = await studio("duet.js");
const {WaveWriter,inspectWave,readFrames} = await studio("media.js");

const identity = i => Float32Array.from({length:10},(_,k)=>+(k===i));
for (const count of [1,2,3,4,5,6,7,8]) {
  const turns = Array.from({length:count*3},(_,i)=>({vector:identity(i%count),weight:1}));
  turns.push({vector:identity(9),weight:0.2});
  assert.equal(estimateCount(turns),count);
}
assert.equal(estimateCount([]),0);
assert.equal(estimateCount(Array.from({length:4096},(_,i)=>({vector:identity(i%8),weight:1}))),8);
assert.equal(speakerName(0,1),"Speaker");
assert.equal(speakerName(2,5),"Speaker 3 of 5");
assert.deepEqual(matchVoices([[0.89,0.87],[0.83,0.08]]),[1,0]);
assert.deepEqual(matchVoices([[0,0,1,0],[1,0,0,0],[0,0,0,1]]),[2,0,3]);

// A short reply by A after B's long turn must not automatically go to B.
// The same local label in another window carries no such evidence.
const turns = [
  {start:0,end:16000,localVoice:"0:1",vector:identity(0),weight:.5},
  {start:16000,end:32000,localVoice:"0:2",vector:identity(1),weight:.5},
  {start:32000,end:34000,localVoice:"0:1",vector:null},
  {start:128000,end:130000,localVoice:"128000:1",vector:null},
];
identifyTurns(turns,2);
assert.deepEqual(turns.map(t=>t.channel),[0,1,0,1]);

// Adjacent speakers hand off without an instantaneous switch or level
// change, even when the analysis window starts halfway through the fade.
const handoff=[{start:0,end:900,channel:0},{start:900,end:1800,channel:1}];
for (const offset of [100,895]) {
  const pair=[new Float32Array(900),new Float32Array(900)];
  routeTurns(pair,new Float32Array(900).fill(.3),offset,handoff);
  for (let i=0;i<Math.min(900,1700-offset);i++) {
    assert(Math.abs(pair[0][i]+pair[1][i]-.3)<1e-7);
    if (i>0) assert(Math.abs(pair[0][i]-pair[0][i-1])<.005);
  }
}

// A 12 kHz component must not fold back into speech as a 4 kHz tone.
// Absolute sample phase and filter context must agree at every block cut.
for (const sourceRate of [44100,48000]) {
  const tone=(hz,i)=>.35*Math.sin(2*Math.PI*hz*i/sourceRate);
  const input=Float32Array.from({length:sourceRate},(_,i)=>tone(1000,i)+tone(12000,i));
  const writer=new WaveWriter(sourceRate,1);
  writer.write([input]);
  const blob=writer.finish(), track={blob,meta:await inspectWave(blob)};
  const all=await recording(track,0,16000);
  assert.deepEqual(await recording(track,7143,8857),all.slice(7143));
  assert.deepEqual(await recording(track,0,7143),all.slice(0,7143));
  assert((await recording(track,16000,128)).every(x=>x===0));
  let error=0;
  for (let i=32;i<15968;i++)
    error+=(all[i]-.35*Math.sin(2*Math.PI*1000*i/16000))**2;
  assert(Math.sqrt(error/15936)<.001);
}

// Independent numeric channels. A deterministic test double emits two known
// branches so the assertions cover recursion without evaluating model quality.
let state=123;
function random() {
  state=(Math.imul(state,1664525)+1013904223)>>>0;
  return state/4294967296-0.5;
}
const channels=Array.from({length:4},()=>Float32Array.from({length:8000},random));
const [a,b,c,d]=channels, zero=new Float32Array(a.length);
const plus=(a,b)=>a.map((v,i)=>v+b[i]);
const one=plus(a,b), two=plus(c,d), all=plus(one,two);
let embedding=0;
const encode=async ()=>identity((embedding++)%8);
// Solo restoration cannot copy a second, quieter source or reintroduce
// a rejected background. It still restores a genuine solo level deficit.
const quiet=b.map(v=>v*.04);
// Move a scaled copy back to its original speaker while conserving the
// mixture, including for swapped channels or negative leakage polarity.
for (const gain of [.15,-.06]) {
  const weak=a.map(v=>v*gain), strong=a.map(v=>v*(1-gain));
  reduceBleed(gain>0 ? [strong,weak] : [weak,strong]);
  assert(weak.every(v=>Math.abs(v)<1e-7));
  assert(strong.every((v,i)=>Math.abs(v-a[i])<1e-7));
}
for (const pair of [[a.slice(),quiet.slice()],[quiet.slice(),a.slice()]]) {
  const original=pair.map(x=>x.slice());
  reduceBleed(pair);
  assert.deepEqual(pair,original);
  retainSolo(plus(a,quiet),pair,.75);
  pair.forEach((x,k)=>assert(x.every((v,i)=>Math.abs(v-original[k][i])<1e-7)));
}
const rejected=[zero.slice(),zero.slice()];
retainSolo(a,rejected,.75);
assert(rejected.every(x=>x.every(v=>v===0)));
const attenuated=a.map(v=>v*.9);
retainSolo(a,[attenuated,zero.slice()],1);
assert(attenuated.every((v,i)=>Math.abs(v-a[i])<1e-7));

// The overlap scanner only opens the gate for occupied time cells.
const lead=Float32Array.from({length:48000},random);
const reply=new Float32Array(48000);
reply.set(Float32Array.from({length:11200},random),16000);
assert.deepEqual(await crowded([lead,reply],encode,36000),[{start:52000,end:63200}]);
assert.deepEqual(await crowded([lead,lead],encode,36000),[]);
const split=async x=>x===all?[one,two]:x===one?[a,b]:[c,d];
const four=await cascade(all,4,split,encode,0);
assert.equal(four.length,4);
assert(four.every((t,i)=>t.samples===channels[i]));
// In a dense window, try cross-branch pairs. A channel permutation
// must follow the source, and a collapsed split must be ignored.
let remixCall=0;
const remix=async ()=>[ [c,a], [b,d] ][remixCall++].slice();
const realigned=await refinePairs(four,remix,encode);
assert(realigned.every((t,i)=>t.samples.every((v,j)=>v===channels[i][j])));
assert.deepEqual(await refinePairs(four,async x=>[zero,x],encode),four);
const inferred=await cascade(all,4,split,encode,0,true,true);
assert.equal(inferred.length,4);
const three=await cascade(all,3,split,encode,0);
assert.equal(three.length,3);
const restored=three.map(t=>t.samples).reduce(plus);
assert(restored.every((v,i)=>Math.abs(v-all[i])<1e-6));
const solo=await cascade(a,4,async x=>[x,zero],encode,0);
assert.equal(solo.length,1);
assert.equal(solo[0].samples,a);
const duplicated=await cascade(a,4,async x=>[x,x],encode,0);
assert.equal(duplicated.length,1);
const prev=channels.map((_,i)=>new Float32Array(400).fill(i+1));
const next=channels.map((_,i)=>new Float32Array(600).fill(2*(i+1)));
crossfade(prev,next);
for (let i=0;i<4;i++) {
  assert.equal(next[i][0],i+1);
  assert.equal(next[i][399],2*(i+1));
  assert.equal(next[i][599],2*(i+1));
  assert(next[i].every((v,k,x)=>k===0||v>=x[k-1]));
}

// Keep all sources active across window boundaries. Reverse the mock model's
// ordering every other window and compare the entire exported lanes to their
// inputs, including the fades. A fourth slot must not turn into a silent track.
for (const [count,present,uneven] of [[3,3],[4,4],[4,3],[4,4,true]]) {
  const frames=6*16000;
  const refs=Array.from({length:present},()=>Float32Array.from(
    {length:frames},()=>Math.round(random()*8192)/16384));
  const mix=refs.reduce(plus), writer=new WaveWriter(16000,1);
  writer.write([mix]);
  const blob=writer.finish(), track={blob,meta:await inspectWave(blob)};
  const branches=new WeakMap();
  let windows=0;
  const separate=async x=>{
    if (refs.some(r=>r.buffer===x.buffer)) return [x,new Float32Array(x.length)];
    let pair=branches.get(x);
    if (!pair) {
      windows++;
      const start=mix.findIndex((v,i)=>v===x[0] && mix[i+1]===x[1] && mix[i+2]===x[2]);
      assert(start>=0,"Unexpected window on the shared recording");
      const [a,b,c,d=new Float32Array(x.length)]=refs.map(r=>r.subarray(start,start+x.length));
      if (uneven) {
        const bc=plus(b,c), bcd=plus(bc,d);
        pair=[a,bcd];
        branches.set(bcd,[bc,d]);
        branches.set(bc,[b,c]);
      } else {
        pair=[plus(a,b),plus(c,d)];
        branches.set(pair[0],[a,b]);
        branches.set(pair[1],[c,d]);
      }
    }
    return windows%2 ? pair : [pair[1],pair[0]];
  };
  const voice=async x=>identity(refs.findIndex(r=>r.buffer===x.buffer));
  const separator=async (settings,progress,weights,work)=>work(separate,voice,false);
  const outputs=await separateOverlap(track,{count,refine:false},()=>{},null,null,separator);
  assert(windows>1);
  assert.equal(outputs.length,present);
  const seen=new Set();
  for (const {blob} of outputs) {
    const meta=await inspectWave(blob);
    assert.deepEqual([meta.frames,meta.rate,meta.channels,meta.bits],[frames,16000,1,24]);
    const [samples]=await readFrames(blob,meta,0,frames);
    const id=refs.findIndex(r=>r.every((v,i)=>Math.abs(v-samples[i])<1e-6));
    assert(id>=0 && !seen.has(id),"Missing, duplicated or switched voice");
    seen.add(id);
  }
}
for (const count of [0,1,2.5,5,NaN]) {
  await assert.rejects(separateOverlap({meta:{frames:48000,rate:16000}},{count},()=>{}),/2|two|speaker|voice/i);
}
console.log("Passed speaker count, routing, cascade gates and continuous overlap exports.");
