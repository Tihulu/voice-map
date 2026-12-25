// Numeric PCM fixtures only. No external files, playback or inference.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const load = name => import(pathToFileURL(join(process.argv[2] || "web",name)));
const { newTrack } = await load("arrangement.js");
const { pcmHeader, inspectWave } = await load("media.js");
const { findRepeatedPart } = await load("channel-stems.js");

async function track(left, right, rate = 48000) {
  const channels = right ? 2 : 1;
  const data = Float32Array.from(right ? left.flatMap((v,i)=>[v,right[i]]) : left);
  const blob = new Blob([pcmHeader(rate,channels,left.length,32,3),data]);
  return newTrack({blob,meta:await inspectWave(blob),name:"Test"});
}
async function repeated(group,first,second) {
  const hit = await findRepeatedPart(group);
  assert.ok(hit);
  assert.deepEqual([hit.first,hit.second],[first,second]);
  assert.ok(hit.score>=0.999 && hit.score<=1);
}
const x = [0,.5,-.25,.125,0,0], y = [.5,0,.125,-.25,0,0];
const inverted = x.map(a=>-a);
const guide = await track(x);
Object.assign(guide,{mute:true,gain:-60,pan:1});
const other = await track(y), silence = await track(x.map(()=>0));
assert.equal(await findRepeatedPart([]),null);
assert.equal(await findRepeatedPart([guide]),null);
assert.equal(await findRepeatedPart([guide,other]),null);
assert.equal(await findRepeatedPart([silence,silence,guide]),null);
assert.equal(await findRepeatedPart([silence,await track(x.map(a=>a*1e-8)),guide]),null);
await repeated([guide,await track(x)],0,1);
await repeated([guide,other,await track(inverted.map(a=>a/8))],0,2);
await repeated([guide,await track(x,x)],0,1);
await repeated([other,await track(x,inverted),await track(inverted,x)],1,2);
assert.equal(await findRepeatedPart([guide,await track(x,y)]),null,"right channel differs");
assert.equal(await findRepeatedPart([guide,await track(x,inverted)]),null,"stereo phase differs");
const noisy = k=>x.map((v,i)=>v*.5+y[i]*k);
await repeated([guide,await track(noisy(.001))],0,1);
assert.equal(await findRepeatedPart([guide,await track(noisy(.1))]),null,"distinct shared content");
await repeated([await track(x,undefined,8000),
  await track(x.flatMap((v,i)=>[v,(v+(x[i+1]||0))/2]),undefined,16000)],0,1);
const trim = await track([.7,...x,-.4]);
trim.clips[0].first++;
trim.clips[0].last--;
await repeated([guide,trim],0,1);
assert.equal(await findRepeatedPart([guide,await track([...x,0,0])]),null);

// Virtual ten-minute sources. Check the last frame, the read budget and
// cancellation without allocating full-length audio for the 13 tracks.
let reads = 0, bytes = 0;
const frames = 600*48000;
function virtual(value,abort) {
  const meta = {...guide.clips[0].meta,frames};
  const end = meta.offset + frames*meta.align;
  const blob = {slice(start,stop) {
    assert.ok(start>=meta.offset && stop<=end && stop-start<=8192);
    reads++;
    bytes += stop-start;
    const data = new ArrayBuffer(stop-start);
    if (stop===end) new DataView(data).setFloat32(data.byteLength-4,value,true);
    abort?.abort();
    return new Blob([data]);
  }};
  return newTrack({blob,meta});
}
const batch = Array.from({length:13},(_,i)=>virtual(i===0 ? .5 : i===12 ? -.25 : 0));
await repeated(batch,0,12);
assert.ok(reads<=64*batch.length && bytes<=64*8192*batch.length);
const stop = new AbortController();
await assert.rejects(findRepeatedPart([virtual(.5,stop),virtual(.5)],stop.signal),{name:"AbortError"});
await assert.rejects(findRepeatedPart([guide,other],stop.signal),{name:"AbortError"});
console.log("PASS · PCM copies, polarity, level, stereo, siblings, silence, mixed rates and bounded reads");
