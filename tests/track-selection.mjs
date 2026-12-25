// node tests/track-selection.mjs [web-directory]
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const load = name => import(pathToFileURL(join(process.argv[2] || "web", name)));
const { trackSelection, pickTrack, gainStep, checkedMix } = await load("track-selection.js");
const { MIX_RATE, WaveWriter, inspectWave, mixdown, readFrames } = await load("media.js");
const rows = ["a","b","c","d"].map((id,i) => ({id, gain: -3*i}));
const pick = (selection, id, options = {}) => pickTrack(rows, selection, id, "b", options);
const empty = trackSelection();
const one = pick(empty, "d");
assert.deepEqual([...one.ids], ["d"]);
assert.deepEqual([...pick(one, "d").ids], []);
assert.deepEqual([...pick(empty, "d", {ctrlKey:true}).ids], ["b","d"]);
assert.deepEqual([...pick(empty, "a", {metaKey:true}).ids], ["b","a"]);
const toggled = pick(pick(empty, "d", {ctrlKey:true}), "d", {metaKey:true});
assert.deepEqual(pick(toggled, "b", {shiftKey:true}).ids, new Set(["b","c","d"]));
assert.deepEqual([...pick(empty, "d", {shiftKey:true}).ids], ["b","c","d"]);
assert.deepEqual(pick(one, "b", {shiftKey:true}).ids, new Set(["b","c","d"]));
assert.deepEqual([...pick(one, "a").ids], ["d","a"]);
assert.deepEqual([...one.ids], ["d"], "Previous selection mutated");
assert.equal(empty.ids.size, 0);
assert.equal(pick(one, "missing"), one);
assert.equal(trackSelection(rows).ids.size, 4);
assert.equal(gainStep(rows, 1), 1);
assert.equal(gainStep([{gain:11.5},{gain:-20}], 1), 0.5);
assert.equal(gainStep([{gain:-59.75},{gain:3}], -1), -0.25);
assert.equal(gainStep([{gain:-60},{gain:1}], -1), 0);
assert.equal(gainStep([{gain:12},{gain:-20}], 1), 0);

// Two small PCM buffers at different offsets. Muting either channel should
// have no effect on a deliberate export of those checked tracks.
const writer = new WaveWriter(MIX_RATE, 1);
writer.write([new Float32Array([0.25, 0, 0, 0])]);
const blob = writer.finish(), meta = await inspectWave(blob);
const originals = [
  {blob, meta, start:0, pan:-1, gain:0, mute:true, solo:false},
  {blob, meta, start:2/MIX_RATE, pan:1, gain:-6, mute:false, solo:true},
];
const snapshot = checkedMix(originals);
assert.equal(originals[0].mute, true);
assert.equal(originals[1].solo, true);
originals[0].pan = 1;
originals[1].gain = 0;
const result = await mixdown(snapshot, 0, 8/MIX_RATE);
const info = await inspectWave(result);
assert.equal(info.frames, 8);
assert.equal(info.channels, 2);
const [left, right] = await readFrames(result, info, 0, info.frames);
assert.deepEqual([...left], [0.25,0,0,0,0,0,0,0]);
assert.ok(Math.abs(right[2] - .25 * 10 ** (-6/20)) < 1e-6);
assert.equal(right.filter(x => x !== 0).length, 1);
console.log("PASS · track selection, ranges, balanced gain and aligned stereo export");
