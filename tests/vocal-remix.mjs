import assert from "node:assert/strict";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
const load = name => import(pathToFileURL(join(process.argv[2] || "target/web",name)));
const {replaceVocal,vocalRows,vocalPair,vocalLevels,vocalPreview,renderVocalMix} = await load("vocal-remix.js");
const {inspectWave,pcmHeader} = await load("media.js");
const {packProject,unpackProject} = await load("project.js");
const silence = (hz,frames=hz) => new Blob([pcmHeader(hz,1,frames,16),new Uint8Array(frames*2)]);
const mix = silence(48000), vocal = silence(44100), backing = silence(44100), mapped = silence(22050);
const source = {blob:mix, meta:await inspectWave(mix), start:3.75, gain:-5, pan:-0.1, solo:true, mute:false};
const control = new AbortController(), signal = control.signal;
const split = async t=>{
  assert.equal(t.blob,mix);
  return [{name:"Instrumental",blob:backing},{name:"Vocals",blob:vocal}];
};
const parts = await replaceVocal(source, split, async t=>{
  assert.equal(t.blob,vocal,"Only the dry vocal may reach the voice engine");
  return mapped;
},signal);
assert.equal(parts.backing.blob,backing);
assert.equal(parts.lead.blob,mapped);
assert.equal(source.mute,false);
const rows = vocalRows(parts,"a".repeat(90),"b".repeat(104),3);
const tracks = rows.map((row,i)=>({...row,...vocalLevels(row,source),start:source.start,
  meta:Object.values(parts)[i].meta,original:row.blob,color:i}));
assert.ok(tracks.every(t=>t.name.length<=100));
assert.deepEqual(tracks.map(t=>[t.mute,t.solo,t.gain]),[[false,true,-2],[false,true,-5],[true,false,-5]]);
assert.equal(vocalPair([tracks[0]],tracks[0]),undefined);
const saved = await unpackProject(packProject("test",tracks));
const pair = vocalPair(saved.tracks,saved.tracks.at(-1));
assert.deepEqual(pair.map(t=>t.vocalMix.role),["lead","backing"]);
assert.ok(pair.every(t=>t.start===3.75 && t.pan===-0.1));
assert.equal((await inspectWave(await renderVocalMix(pair,signal))).frames,44100);
assert.equal((await vocalPreview(parts,1,signal)).length,3);
await assert.rejects(replaceVocal(source,()=>[],()=>mapped,signal),/missing/);
await assert.rejects(replaceVocal(source,split,()=>silence(44100,22050),signal),/out of sync/);
await assert.rejects(replaceVocal(source,split,()=>{control.abort();return mapped;},signal),{name:"AbortError"});
assert.equal(source.blob,mix);
console.log("PASS · vocal-only conversion, aligned pair, dry safety copy, project reload, timing and cancellation");
