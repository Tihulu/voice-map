import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const load = name => import(pathToFileURL(join(process.argv[2] || "target/web", name)));
const { arrangeSections, cloneTracks, flatten, newTrack, packArrangement, unpackArrangement } =
  await load("arrangement.js");
const { inspectWave, pcmHeader } = await load("media.js");
const { packProject, unpackProject } = await load("project.js");

async function silentTrack(name, rate, channels, start, seconds) {
  const frames = seconds * rate;
  const blob = new Blob([pcmHeader(rate, channels, frames, 16), new Uint8Array(frames * channels * 2)]);
  const meta = await inspectWave(blob);
  return newTrack({ name, blob, meta, start, peaks: new Float32Array(2048) }, channels);
}
const stereo = await silentTrack("Stereo", 48000, 2, 0.25, 4);
Object.assign(stereo, { gain: -4, pan: 0.35, solo: true });
Object.assign(stereo.clips[0], { first: 24000, last: 168000 });
const mono = await silentTrack("Mono", 22050, 1, 1.5, 2);
mono.mute = true;
const outside = await silentTrack("Elsewhere", 44100, 1, 8, 1);
const empty = { ...outside, id: crypto.randomUUID(), clips: [] };
const tracks = [stereo, mono, outside, empty], before = cloneTracks(tracks);
const section = (name, from, to, lyrics = "") => ({ name, from, to, lyrics });
const part = section("  Part B  ", 2, 3.5, "  İlk satır\nSecond line  ");
const order = [part, section("Gap", 4, 4.5), section("Part A", 0, 1.75), part];
const result = arrangeSections(tracks, order);
assert.deepEqual(result.sections, [
  section("Part B", 0, 1.5, part.lyrics), section("Gap", 1.5, 2),
  section("Part A", 2, 3.75), section("Part B", 3.75, 5.25, part.lyrics),
]);
assert.equal(part.name, "  Part B  ");
assert.notEqual(result.sections[0], result.sections[3]);
const windows = channels => channels.map(t => t.clips.map(c => [c.start, c.first, c.last]));
assert.deepEqual(windows(result.tracks), [
  [[0, 108000, 168000], [2.25, 24000, 96000], [3.75, 108000, 168000]],
  [[0, 11025, 44100], [3.5, 0, 5513], [3.75, 11025, 44100]], [], [],
]);
for (const [i, t] of result.tracks.entries()) {
  const source = tracks[i];
  assert.deepEqual({ ...t, clips: [] }, { ...source, clips: [] });
  assert.notEqual(t, source);
  for (const clip of t.clips) {
    const original = source.clips[0];
    assert.notEqual(clip, original);
    for (const field of ["blob", "meta", "peaks"]) assert.equal(clip[field], original[field]);
  }
}
const ids = flatten([...tracks, ...result.tracks]).map(c => c.id);
assert.equal(new Set(ids).size, ids.length);
assert.deepEqual(windows(arrangeSections(result.tracks, result.sections).tracks), windows(result.tracks));
assert.deepEqual(tracks, before);

// A cut between sample instants must share one boundary across adjacent clips.
const edge = 0.25 + 20.7 / 48000;
const adjacent = arrangeSections([stereo], [section("A", 0.25, edge), section("B", edge, 3.25)]);
const [a, b] = adjacent.tracks[0].clips;
assert.equal(a.last, 24021);
assert.equal(a.last, b.first);
assert.equal(b.last - a.first, 144000);
assert.deepEqual(windows(arrangeSections([stereo], [section("Offset", 0, 0.25),
  section("Whole", 0.25, 3.25)]).tracks), [[[0.25, 24000, 168000]]]);

const config = { title: "Sections", meter: 3, bpm: 105 };
const markers = [...result.sections, section("Future", 86399, 86400)];
const saved = packArrangement(result.tracks, { ...config, sections: markers });
const restored = await unpackArrangement(saved);
assert.deepEqual(restored.sections, markers);
assert.deepEqual(windows(restored.tracks), windows(result.tracks));
assert.equal(restored.tracks[0].clips[0].blob, restored.tracks[0].clips[2].blob);
assert.equal(restored.tracks[1].mute, true);
assert.equal(restored.tracks[0].pan, 0.35);
const editor = await unpackProject(saved);
assert.deepEqual(editor.tracks.map(t => t.meta.channels), [2, 2, 2, 1, 1, 1]);
assert.deepEqual(editor.tracks.map(t => t.meta.frames), [60000, 72000, 60000, 33075, 5513, 33075]);
assert.equal(editor.tracks[0].blob, editor.tracks[2].blob);
const { tracks: oldTracks, ...oldSettings } = await unpackArrangement(packArrangement(tracks, config));
assert.deepEqual(oldSettings, config);
assert.deepEqual(windows(oldTracks), windows(tracks));
assert.equal((await unpackArrangement(packProject("Editor", editor.tracks))).sections, undefined);
assert.deepEqual((await unpackArrangement(packArrangement(tracks, { sections: [] }))).sections, []);

// Check both boundaries of the allowed counts and reject untrusted metadata.
const longest = section("L".repeat(64), 0, 1, "x".repeat(4000));
const many = Array(64).fill(longest);
assert.equal(flatten(arrangeSections(Array(4).fill(stereo), many).tracks).length, 256);
assert.throws(() => arrangeSections(Array(5).fill(stereo), many), /256/);
assert.throws(() => arrangeSections(Array(257).fill(empty), order), /256/);
assert.throws(() => arrangeSections(tracks, []), /section/);
assert.throws(() => arrangeSections(tracks, [section("Gap", 9, 10)]), /No audio/);
assert.throws(() => arrangeSections(tracks, [section("Day", 0, 86400), part]), /24 hours/);
for (const invalid of [null, {}, Array(65).fill(part), [null], [section(" ", 0, 1)],
  [section("x".repeat(65), 0, 1)], [section("A", 0, 1, "x".repeat(4001))],
  [section("A", 0, 1, false)], [section("A", -1, 1)], [section("A", 0, 86401)],
  [section("A", 1, 1)], [section("A", 1, 0)], [section("A", "0", 1)],
  [section("A", 0, Infinity)], [section("A", NaN, 1)]]) {
  assert.throws(() => arrangeSections(tracks, invalid), /Invalid section/);
  assert.throws(() => packArrangement(tracks, { sections: invalid }), /Invalid section/);
  const bad = packProject("Bad", [], undefined,
    { version: 1, channels: [], bpm: 120, meter: 4, sections: invalid });
  await assert.rejects(unpackArrangement(bad), /Invalid section/);
}
assert.deepEqual(tracks, before);
console.log("PASS · Section order, repeated clips, mixed rates, trims, silence, markers and legacy projects");
