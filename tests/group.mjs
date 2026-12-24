// node tests/group.mjs target/web
// Numerical tests for counting, routing and gating. No models or network.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const web = process.argv[2] || "web";
const studio = file => import(pathToFileURL(join(web,file)));
const {estimateCount,speakerName} = await studio("speakers.js");
const {cascade,matchVoices} = await studio("group.js");
const {crossfade} = await studio("duet.js");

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
const split=async x=>x===all?[one,two]:x===one?[a,b]:[c,d];
const four=await cascade(all,4,split,encode,0);
assert.equal(four.length,4);
assert(four.every((t,i)=>t.samples===channels[i]));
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
console.log("Passed speaker count, routing, cascade gates and four-lane fades.");
