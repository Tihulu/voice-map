import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const load = name => import(pathToFileURL(join(process.argv[2] || "target/web", name)));
const { describeRegion, snapshotRegion, sameRegion, replaceRegion, repeatRegion, contextPlan } =
  await load("regions.js");
const { newTrack, cloneTracks, unpackArrangement, packArrangement } = await load("arrangement.js");
const { pcmHeader, inspectWave, mixdown, MIX_RATE } = await load("media.js");

async function silence(rate, seconds) {
  const count = Math.round(rate * seconds);
  const blob = new Blob([pcmHeader(rate, 1, count, 16), new Uint8Array(count * 2)]);
  return { blob, meta: await inspectWave(blob), peaks: new Float32Array(128), name: "Silence" };
}
const original = await silence(44100, 12), take = await silence(48000, 4);
const track = newTrack({ ...original, start: 5, gain: -3, mute: true, pan: 0.4, solo: true });
const old = track.clips[0];
old.first = 44100;
old.last = 441000;
const full = describeRegion(track, null, old.id);
assert.deepEqual(full, { from: 5, to: 14 });
assert.deepEqual(describeRegion(track, { from: 86399, to: 86400 }), { from: 86399, to: 86400 });
assert.throws(() => describeRegion(track, null, "gone"), /Select/);
for (const [from, to] of [[-1, 0], [1, 0], [1, 1], [1, 86401], [NaN, 1], [1, Infinity]])
  assert.throws(() => describeRegion(track, { from, to }), /24 hours/);
const range = { from: 6, to: 9 };
const snapshot = snapshotRegion(track, range);
const [copy] = cloneTracks([track]);
assert(sameRegion(copy, snapshot));
assert(!sameRegion(null, snapshot));
Object.assign(copy, { gain: -5, mute: false, solo: false, pan: -1, name: "New label" });
copy.clips[0].name = "Edited name";
assert(sameRegion(copy, snapshot));
for (const change of [{ first: 0 }, { last: 450000 }, { start: 6 }, { blob: take.blob },
  { id: "new" }, { meta: { ...old.meta, offset: 55 } }]) {
  const [altered] = cloneTracks([track]);
  Object.assign(altered.clips[0], change);
  assert(!sameRegion(altered, snapshot));
}

const region = replaceRegion(track, snapshot, { ...take, first: 24000 });
assert(!sameRegion(track, snapshot));
assert.equal(track.clips[1], region);
assert.equal(track.clips[0].blob, old.blob);
assert.equal(track.clips[2].peaks, old.peaks);
assert.equal(region.blob, take.blob);
assert.deepEqual(track.clips.map(c => [c.start, c.first, c.last]), [
  [5, 44100, 88200], [6, 24000, 168000], [9, 220500, 441000],
]);
assert.equal(new Set(track.clips.map(c => c.id)).size, 3);
assert.equal(old.last, 441000);
assert.equal(track.gain, -3);
assert(track.mute);
const saved = await unpackArrangement(packArrangement([track]));
assert.deepEqual(saved.tracks[0].clips.map(c => [c.start, c.first, c.last, c.meta.rate]),
  track.clips.map(c => [c.start, c.first, c.last, c.meta.rate]));

const { plan, origin, start, end, length } = contextPlan(track, range);
assert.equal(origin + start, range.from);
assert.equal(origin + end, range.to);
assert.equal(plan.length, 3);
assert.equal(length, 13);
for (const p of plan) {
  assert.deepEqual([p.gain, p.pan, p.solo, p.mute], [0, 0, false, false]);
  assert(p.start >= 0 && p.start + p.meta.frames / p.meta.rate <= length);
}
assert.equal(plan[1].meta.offset, take.meta.offset + 24000 * take.meta.align);
const result = await inspectWave(await mixdown(plan, 0, length));
assert.equal(result.frames, MIX_RATE * length);
assert.equal(result.channels, 2);
assert.throws(() => contextPlan(track, { from: 0, to: 601 }), /10 minutes/);
assert.throws(() => contextPlan(track, { from: 600, to: 601 }), /closer/);
const atLimit = contextPlan(track, { from: 5, to: 605 });
assert.deepEqual([atLimit.length, atLimit.origin, atLimit.start, atLimit.end], [600, 5, 0, 600]);
const center = contextPlan(newTrack({ ...original, start: 10 }), { from: 16, to: 17 });
assert.deepEqual([center.origin, center.start, center.end, center.length], [11, 5, 6, 11]);
assert.equal(center.plan[0].meta.offset, original.meta.offset + 44100 * 2);
assert.equal(center.plan[0].meta.frames, 44100 * 11);

const short = await silence(16000, 0.25);
replaceRegion(track, { from: 5.5, to: 10 }, short);
assert.deepEqual(track.clips.map(c => [c.start, c.first, c.last]), [
  [5, 44100, 66150], [5.5, 0, 4000], [10, 264600, 441000],
]);
const repeat = repeatRegion(track, { from: 6, to: 6.625 }, track.clips[1]);
assert.equal(repeat, track.clips[2]);
assert.deepEqual(track.clips.slice(2, 5).map(c => [c.start, c.last]),
  [[6, 4000], [6.25, 4000], [6.5, 2000]]);
assert.equal(new Set(track.clips.map(c => c.id)).size, 6);
assert.equal(track.clips[5].start, 10);
const all = replaceRegion(track, full, take);
assert.deepEqual(track.clips, [all]);
assert.equal(all.last, take.meta.frames);
replaceRegion(track, { from: 21, to: 22 }, short);
assert.equal(track.clips[0], all);
assert.equal(track.clips[1].start, 21);

const tiny = newTrack(short);
const source = tiny.clips[0];
source.first = 800;
source.last = 2400;
repeatRegion(tiny, { from: 0, to: 25.6 }, source);
assert.equal(tiny.clips.length, 256);
assert(tiny.clips.every(c => c.first === 800 && c.last === 2400 && c.blob === short.blob));
const unchanged = tiny.clips;
assert.throws(() => repeatRegion(tiny, { from: 0, to: 25.7 }, source), /256/);
assert.throws(() => replaceRegion(tiny, { from: 28, to: 30 }, take), /256/);
assert.throws(() => replaceRegion(tiny, full, { ...take, first: -1 }), /valid/);
assert.equal(tiny.clips, unchanged);
const late = newTrack({ ...short, start: 86399.1 });
repeatRegion(late, { from: 86399.1, to: 86399.35 }, late.clips[0]);
assert.equal(late.clips.length, 1);
assert.equal(late.clips[0].last, 4000);
const fractional = newTrack(original);
replaceRegion(fractional, { from: 0.1 / 44100, to: 12 - 0.1 / 44100 }, take);
assert.equal(fractional.clips.length, 1);
console.log("PASS · Source-preserving region replacement, trimmed repeats, bounded context, stale edits and mixed sample rates.");
