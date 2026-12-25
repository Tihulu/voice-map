import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
const load = name => import(pathToFileURL(join(process.argv[2] || "target/web", name)));
const { newTrack, splitClip, cloneTracks, duplicateTrack, channelPlan, flatten, packArrangement, unpackArrangement } =
  await load("arrangement.js");
const { inspectWave, pcmHeader, mixdown, endTime } = await load("media.js");
const { packProject, unpackProject } = await load("project.js");

const rate = 44100;
function silence(frames, channels = 2, bits = 16) {
  return new Blob([pcmHeader(rate, channels, frames, bits),
    new Uint8Array(frames * channels * bits / 8)]);
}
const blob = silence(rate), meta = await inspectWave(blob);
const track = newTrack({
  blob, meta, name: "Field", start: 1, peaks: new Float32Array(2048),
  pan: -0.5, gain: -3, solo: true,
}, 2);
const left = track.clips[0];
left.first = 441;
left.last = 44100 - 441;
const before = cloneTracks([track]);
for (const at of [0, 1, 1.98, 3, NaN, Infinity])
  assert.equal(splitClip(track, left, at), null);
const right = splitClip(track, left, 1.5);
assert.equal(left.last, 22491);
assert.equal(right.first, left.last);
assert.equal(right.start, 1.5);
assert.notEqual(left.id, right.id);
assert.equal(right.peaks, left.peaks);
assert.equal(before[0].clips[0].blob, blob);
assert.equal(before[0].clips[0].last, 43659);
assert.equal(before[0].clips.length, 1);
assert.deepEqual(track.clips, [left, right]);
right.name = "Field tail";
const parts = flatten([track]);
assert.equal(endTime(parts), 1.98);
assert.equal(parts[0].meta.offset, meta.offset + 441 * meta.align);
assert.equal(parts[0].meta.frames, rate / 2);
assert.equal(parts[1].meta.offset, parts[0].meta.offset + parts[0].meta.frames * meta.align);
assert.equal(parts[1].meta.frames, 21168);
assert.equal(parts[1].blob, blob);
assert.equal(meta.frames, rate);
assert.equal(parts[1].pan, track.pan);
assert.equal(parts[0].gain, track.gain);
assert.equal(parts[1].solo, true);
const bounce = await inspectWave(await mixdown(parts, 0, endTime(parts)));
assert.equal(bounce.frames, 87318);
assert.equal(bounce.channels, 2);

const mono = silence(10, 1, 24), shortMeta = await inspectWave(mono);
const second = newTrack({ blob: mono, meta: shortMeta, name: "Mono", mute: true }, 3);
second.clips[0].last = 9;
const config = { title: "Test", bpm: 132, meter: 3 };
const file = packArrangement([track, second], config);
const main = await unpackProject(file);
assert.deepEqual(main.tracks.map(t => t.meta.frames), [22050, 21168, 9]);
assert.equal(main.tracks[0].original, main.tracks[0].blob);
assert.equal(main.tracks[2].blob.size, 44 + 27 + 1);
assert.equal(main.tracks[2].meta.bits, 24);
assert.equal(main.tracks[2].mute, true);
assert.equal(main.tracks[1].start, right.start);
const { tracks, ...settings } = await unpackArrangement(file);
assert.deepEqual(settings, config);
assert.equal(tracks.length, 2);
assert.equal(tracks[0].name, track.name);
assert.equal(tracks[0].color, 2);
assert.equal(tracks[0].clips[1].name, right.name);
assert.equal(tracks[0].clips[0].peaks, tracks[0].clips[1].peaks);
assert.equal(tracks[0].clips[1].meta.frames, rate);
assert.equal(tracks[0].clips[1].blob, tracks[0].clips[0].blob);
assert.equal(tracks[0].clips[1].first, right.first);
assert.equal(tracks[0].clips[0].first, left.first);
assert.equal(tracks[0].clips[1].last, right.last);
assert.equal(tracks[1].mute, true);
assert.equal(packArrangement(tracks, settings).size, file.size);
assert.equal(new Set(flatten(tracks).map(t => t.id)).size, 3);

// Duplicating a multi-region track must preserve trims and channel settings
// without sharing edit identities. The project still deduplicates its audio.
const copy = duplicateTrack(track);
assert.notEqual(copy.id, track.id);
assert.equal(copy.name, "Field copy");
assert.equal(copy.gain, -3);
assert.equal(copy.pan, -0.5);
assert.equal(copy.solo, true);
assert.equal(new Set(flatten([track, copy]).map(t => t.id)).size, 4);
for (const [i,c] of copy.clips.entries()) {
  const src = track.clips[i];
  assert.notEqual(c, src);
  assert.equal(c.blob, src.blob);
  assert.equal(c.peaks, src.peaks);
  assert.deepEqual([c.first, c.last, c.start], [src.first, src.last, src.start]);
}
const duplicateProject = packArrangement([second, copy, track], config);
assert(duplicateProject.size - file.size < 4096);
assert.deepEqual((await unpackArrangement(duplicateProject)).tracks.map(t => t.name),
  ["Mono", "Field copy", "Field"]);
copy.mute = true;
copy.solo = false;
const aligned = channelPlan(copy);
assert.equal(copy.mute, true);
assert.equal(aligned.length, 2);
assert(aligned.every(c => !c.mute && !c.solo && c.gain === -3 && c.pan === -0.5));
copy.gain = -12;
copy.clips[0].start = 0;
assert.equal(track.clips[0].start, 1);
assert.equal(aligned[0].start, 1);
assert.equal(aligned[0].gain, -3);
assert.equal(aligned[1].meta.offset, parts[1].meta.offset);
const exported = await inspectWave(await mixdown(aligned, 0, 3));
assert.deepEqual([exported.frames, exported.channels, exported.bits], [3 * rate, 2, 24]);

const legacy = packProject("Previous session", [{
  name: "Edited", original: blob, blob: mono, gain: -2, pan: 0.6, start: 0.25, color: 5,
}]);
const imported = await unpackArrangement(legacy);
assert.equal(imported.tracks[0].color, 5);
assert.equal(imported.tracks[0].clips[0].last, 10);
assert.equal(imported.tracks[0].clips[0].start, 0.25);
assert.equal(imported.tracks[0].pan, 0.6);

const controller = new AbortController();
controller.abort();
await assert.rejects(unpackArrangement(file, controller.signal), { name: "AbortError" });
assert.throws(() => packArrangement([track], { bpm: Infinity }), /Invalid/);
assert.throws(() => packArrangement(Array(129).fill(track)), /256/);
await assert.rejects(unpackArrangement(file.slice(0, -1)), /Incomplete/);
async function malformed(mutate) {
  const size = new DataView(await file.slice(10, 14).arrayBuffer()).getUint32(0, true);
  const object = JSON.parse(await file.slice(14, 14 + size).text());
  mutate(object);
  const data = new TextEncoder().encode(JSON.stringify(object));
  const head = new DataView(new ArrayBuffer(4));
  head.setUint32(0, data.length, true);
  const bad = new Blob([file.slice(0, 10), head, data, file.slice(14 + size)]);
  await assert.rejects(unpackArrangement(bad), /Invalid|Missing/);
}
await malformed(o => o.arrangement.channels[0].clips[0].first = -1);
await malformed(o => o.arrangement.channels[0].clips.pop());
await malformed(o => o.arrangement.channels[0].pan = 2);
await malformed(o => o.arrangement.meter = 0);
await malformed(o => o.tracks[0].untrimmed = 1234);
console.log("PASS · Production clip boundaries, undo snapshots, mixer, project compatibility and validation.");

const {editorTransfer,arrangementTransfer,readTransfer,sendTransfer,receiveTransfer} = await load("transfer.js");
const token = new AbortController().signal;
const twoClips = duplicateTrack(track);
twoClips.clips[1].start += .25;
twoClips.mute = true;
twoClips.takePath = "/private/production.wav";
const packet = await arrangementTransfer([twoClips, second],token);
const received = await readTransfer(packet,token,2);
assert.equal(received.length,2);
assert.equal(received[0].name,twoClips.name);
assert.equal(received[0].start,1);
assert.equal(received[0].meta.frames,Math.round(1.23*rate));
assert.equal(received[0].gain,-3);
assert.equal(received[0].pan,-.5);
assert.equal(received[0].solo,true);
assert.equal(received[0].mute,true);
assert.equal(received[1].meta.frames,9);
assert.equal(received[1].meta.channels,1);
assert.equal(received[1].original,received[1].blob);
assert(!new TextDecoder().decode(await packet.slice(0,2000).arrayBuffer()).includes("/private"));
const roundTrip = await readTransfer(editorTransfer(received),token,2);
assert.notEqual(roundTrip[0].id,received[0].id);
assert.equal(roundTrip[0].start,received[0].start);
assert.equal(roundTrip[0].meta.frames,received[0].meta.frames);
await assert.rejects(readTransfer(packet,token,1),/space/);
await assert.rejects(readTransfer(packet.slice(0,-1),token,2),/Incomplete/);
await assert.rejects(arrangementTransfer([track],controller.signal),{name:"AbortError"});
// Exercise the actual MessagePort request/acknowledgement with no Electron.
let delivered, openSinger;
globalThis.window = Object.assign(new EventTarget(),{
  postMessage(name,origin,[port]) {
    assert.equal(name,"vm:send-tracks");
    receiveTransfer(port,async (file,signal,singer)=>{
      delivered = await readTransfer(file,signal,2);
      openSinger = singer;
    });
  }
});
await sendTransfer(packet,token);
assert.deepEqual(delivered.map(t=>t.name),[twoClips.name,second.name]);
assert.equal(openSinger,false);
await sendTransfer(await arrangementTransfer([twoClips],token),token,true);
assert.deepEqual(delivered.map(t=>t.name),[twoClips.name]);
assert.equal(openSinger,true);
await assert.rejects(sendTransfer(packet.slice(0,-1),token),/Incomplete/);
delete globalThis.window;
console.log("PASS · Channel copy in both directions, trim boundaries, gaps, mixer settings and private ports.");

const {takeTracks,takeWidth,stemTracks,hasAlternateTake} = await load("channel-stems.js");
const mockSeparate = async ({blob},settings)=>{
  const labels = settings.mode==="pair"?["Vocals","Instrumental"]:settings.selected;
  return labels.map(name=>({name,blob}));
};
const source = newTrack({blob,meta,name:"Test take",gain:-2.5,start:0},1);
source.takePath = "/test-only.wav";
const opts = {separate:mockSeparate};
assert.deepEqual(await takeTracks(source,undefined,opts,null,token),[source]);
assert.equal(takeWidth(),1);
assert.throws(()=>takeWidth("bad"),/layout/);
// A manual split (including a split of a split) belongs to its original
// take when Latest takes switches layouts. Its children own no file keys.
const guide = {...source,takeSource:source.takePath,takeLayout:"mix"};
const layers = ["Vocals","Instrumental"].map(name=>({name,blob,meta}));
const manual = stemTracks(guide,layers);
const children = [...manual,...stemTracks(manual[1],layers)];
const saved = cloneTracks([guide,...children,track]);
const replace = new Set([guide.takeSource]);
assert.deepEqual(saved.filter(t=>replace.has(t.takeSource)).map(t=>t.id),
  [guide,...children].map(t=>t.id));
assert(children.every(t=>t.takeLayout==="mix" && !t.takePath));
assert(!stemTracks(track,layers).some(t=>t.takeSource || t.takePath || t.takeLayout));
assert(!(await packArrangement(saved,config).text()).includes(guide.takeSource));
assert(hasAlternateTake(children,{path:guide.takeSource,outputMode:"mix"}));
assert(!hasAlternateTake(children,{path:"another.wav",outputMode:"mix"}));
const instrument = {...guide,takeLayout:"layers",takePath:"drums.wav"};
assert(!hasAlternateTake([instrument],{path:guide.takeSource,outputMode:"layers"}));
assert(hasAlternateTake([instrument],{path:guide.takeSource,outputMode:"pair"}));
// Exercise the desktop recipe bridge without loading the DOM or native engine.
const desk = {window:{voiceMapStemPort:true,addEventListener(){}},project:"test"};
runInNewContext(await readFile(new URL("../ui/production.js",import.meta.url),"utf8"),desk);
desk.drawRecent = ()=>{};
desk.placeTakes = takes=>takes;
const take = {audio:guide.takeSource,number:1};
const route = (outputMode,stemQuality)=>desk.productionDone(
  {goal:"music",takes:[take],recipe:{mode:"compose"}},
  {request:{project:desk.project,outputMode,stemQuality},musicSession:1},
)[0];
const keys = new Set();
for (const mode of ["pair","four"]) {
  for (const quality of ["detail","strong","fast"]) {
    const item = route(mode,quality);
    assert.equal(item.stemQuality,quality);
    assert.equal(item.key,desk.musicTake(take,{outputMode:mode,stemQuality:quality}).key);
    assert(!keys.has(item.key));
    keys.add(item.key);
    let received;
    await takeTracks(source,mode,{separate:(input,settings)=>{
      received = settings;
      return mockSeparate(input,settings);
    }},()=>{},token,item.stemQuality);
    assert.equal(received.quality,quality);
    assert.equal(received.mode,mode==="pair"?"pair":"custom");
  }
  const render = {...guide,takeLayout:mode,takePath:route(mode).key};
  assert.equal(render.takePath,route(mode,"detail").key);
  const group = await takeTracks(render,mode,opts,()=>{},token);
  assert.equal(group.length,mode==="pair"?3:5);
  assert.equal(group[0].mute,true);
  assert.equal(group[0].takePath,render.takePath);
  assert(group.slice(1).every(t=>!t.mute && t.gain===source.gain &&
    !t.takePath && t.clips[0].meta.frames===rate));
  // Deleting just the reference must not let a fixed-seed rerender double its stems.
  assert(hasAlternateTake(group.slice(1),{path:guide.takeSource,key:render.takePath,outputMode:mode}));
  assert.equal(render.mute,false);
  const alternate = await takeTracks({...source,mute:true},mode,opts,()=>{},token);
  assert(alternate.every(t=>t.mute));
}
assert.equal(route("mix","fast").key,guide.takeSource);
desk.window.voiceMapStemPort = false;
assert.equal(route("pair","strong").stemQuality,"detail");
assert.equal(route("pair","fast").stemQuality,"fast");
await assert.rejects(takeTracks(source,"four",{...opts,fullStems:false},()=>{},token),/desktop/);
await assert.rejects(takeTracks(source,"pair",{separate:async()=>[]},()=>{},token),/every requested stem/);
await assert.rejects(takeTracks(source,"four",opts,()=>{},controller.signal),{name:"AbortError"});
console.log("PASS · Generated take layouts, muted originals and alternatives, missing stems and cancellation.");
