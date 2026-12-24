// Offline PCM layout tests. Use signed binary test vectors in both channels.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const load = (name) =>
  import(pathToFileURL(join(process.argv[2] || "target/web", name)));
const { inspectWave, importAudio, readFrames, waveChunks, peakEnvelope } =
  await load("media.js");
const { sliceAiff } = await load("aiff.js");
const { patch } = await load("edits.js");
const { packProject, unpackProject } = await load("project.js");
const be = (v, n = 4) => {
  const a = Buffer.alloc(n);
  a.writeUIntBE(v, 0, n);
  return a;
};
const chunk = (name, body) =>
  Buffer.concat([
    Buffer.from(name),
    be(body.length),
    body,
    Buffer.alloc(body.length % 2),
  ]);
const ctl = new AbortController();
function fixture(codec, bits, channels) {
  const isFloat = codec?.toLowerCase().startsWith("fl");
  const inputs = [-0.75, 0.25, 0.5, -0.5, 0.75, -0.25, 0];
  const samples = Array.from({ length: channels }, (_, c) =>
    inputs.map((x) => (c ? -x : x)),
  );
  const n = inputs.length,
    pcm = Buffer.alloc((channels * n * bits) / 8);
  for (let i = 0, pos = 0; i < n; i++)
    for (let c = 0; c < channels; c++, pos += bits / 8) {
      const x = samples[c][i];
      if (isFloat)
        bits === 32 ? pcm.writeFloatBE(x, pos) : pcm.writeDoubleBE(x, pos);
      else
        pcm[codec === "sowt" ? "writeIntLE" : "writeIntBE"](
          x * 2 ** (bits - 1),
          pos,
          bits / 8,
        );
    }
  const info = Buffer.concat([
    be(channels, 2),
    be(n),
    be(bits, 2),
    Buffer.from("400eac44000000000000", "hex"),
    codec ? Buffer.concat([Buffer.from(codec), be(0, 2)]) : Buffer.alloc(0),
  ]);
  const data = Buffer.concat([be(5), be(0), Buffer.alloc(5), pcm]);
  const body = Buffer.concat([
    Buffer.from(codec ? "AIFC" : "AIFF"),
    chunk("NAME", Buffer.from("odd")),
    chunk("SSND", data),
    chunk("COMM", info),
  ]);
  const file = new Blob([chunk("FORM", body)]);
  return { file, samples };
}
for (const [codec, bits] of [
  [null, 8],
  [null, 16],
  [null, 24],
  [null, 32],
  ["NONE", 16],
  ["twos", 24],
  ["sowt", 16],
  ["sowt", 32],
  ["fl32", 32],
  ["FL64", 64],
]) {
  for (const channels of [1, 2]) {
    const { file, samples } = fixture(codec, bits, channels);
    const target = await importAudio(file, () => {
      throw Error("Browser decoder was called");
    });
    const m = target.meta;
    assert.equal(m.rate, 44100);
    assert.equal(m.channels, channels);
    assert.equal(m.frames, 7);
    const verify = async (blob, want) => {
      const meta = await inspectWave(blob);
      assert.equal(meta.frames, want[0].length);
      const got = await readFrames(blob, meta, 0, meta.frames);
      assert.deepEqual(
        got.map((x) => Array.from(x, (v) => v || 0)),
        want.map((x) => x.map((v) => v || 0)),
      );
    };
    await verify(file, samples);
    await verify(
      sliceAiff(target, 1, 6),
      samples.map((s) => s.slice(1, 6)),
    );
    const chunks = [];
    for await (const b of waveChunks(target, ctl.signal)) chunks.push(b);
    const wav = new Blob(chunks);
    assert.equal(await wav.slice(0, 4).text(), "RIFF");
    await verify(wav, samples);
    const track = {
      ...target,
      original: file,
      name: "test",
      start: 0,
      gain: 0,
      pan: 0,
    };
    const edit = await patch(
      track,
      { from: 0, to: 7 / 44100 },
      "silence",
      ctl.signal,
    );
    await verify(
      edit,
      samples.map((s) => s.map(() => 0)),
    );
    const project = await unpackProject(packProject("Session", [track]));
    await verify(project.tracks[0].blob, samples);
  }
}
await assert.rejects(importAudio(fixture("ima4", 16, 1).file), /codec/);
await assert.rejects(
  importAudio(fixture(null, 16, 2).file.slice(0, -1)),
  /Incomplete AIFF/,
);
await assert.rejects(importAudio(new Blob([])), /empty/);
const f = fixture(null, 24, 2).file;
const m = await inspectWave(f);
ctl.abort();
await assert.rejects(peakEnvelope(f, m, ctl.signal), { name: "AbortError" });
console.log(
  "PASS · AIFF and AIFC PCM, floating point, signed 8-bit, split, patch, project, WAV conversion, unsupported codec, truncated input and cancellation",
);
