// Local integration test. Supply two dry speech clips from distinct speakers.
// node tests/duet.mjs <built-web-dir> <model-dir> speaker-a.wav speaker-b.wav
// The directory contains ConvTasNet.onnx and WeSpeaker.onnx. No network use.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [web, models, first, second] = process.argv.slice(2);
assert(
  second,
  "Supply the built studio, models directory and two speech WAVs.",
);
const studio = (file) => import(pathToFileURL(join(web, file)));
const { inspectWave, WaveWriter, atRate } = await studio("media.js");
const { separateDuet } = await studio("duet.js");
const rate = 16000,
  frames = 29 * rate + 217;
const read = async (file) => {
  const blob = new Blob([await readFile(file)]);
  const meta = await inspectWave(blob);
  assert(meta.frames >= meta.rate, "Choose a speech clip at least 1 s long.");
  const [x] = await atRate(
    blob,
    meta,
    0,
    Math.round((meta.frames * rate) / meta.rate),
    rate,
  );
  const gain = 0.055 / Math.sqrt(power(x) / x.length);
  assert(Number.isFinite(gain), "Input clip is silent.");
  return x.map((v) => v * gain);
};
function dot(x, y) {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * y[i];
  return s;
}
function power(x) {
  return dot(x, x);
}
function correlation(x, y) {
  return dot(x, y) / Math.sqrt(power(x) * power(y) + 1e-14);
}
function siSdr(x, y) {
  const centered = (v) => {
    const mean = v.reduce((sum, z) => sum + z, 0) / v.length;
    return v.map((z) => z - mean);
  };
  const r = correlation(centered(x), centered(y)) ** 2;
  return 10 * Math.log10(r / (1 - r + 1e-14));
}

const references = [new Float32Array(frames), new Float32Array(frames)];
const passages = [
  [0, 4, [0]],
  [4, 10, [0, 1]],
  [10, 14, [1]],
  [19, 23, [1]],
  [23, 29, [0, 1]],
];
for (const c of [0, 1]) {
  const clip = await read(c ? second : first);
  for (const [a, b, active] of passages) {
    if (!active.includes(c)) continue;
    for (let i = a * rate; i < b * rate; i++) {
      const gain = Math.min(1, (i - a * rate) / 800, (b * rate - i) / 800);
      references[c][i] =
        gain * clip[(i - a * rate + a * 531 + c * 3870) % clip.length];
    }
  }
}
const mixture = references[0].map((x, i) => x + references[1][i]);
const writer = new WaveWriter(rate, 1);
writer.write([mixture]);
const blob = writer.finish(),
  track = { blob, meta: await inspectWave(blob) };
const load = async (name, progress, [, sha]) => {
  const bytes = await readFile(join(models, name + ".onnx"));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha);
  return new Uint8Array(bytes);
};
const start = performance.now();
const tracks = await separateDuet(track, { device: "wasm" }, () => {}, load);
assert.equal(tracks.length, 2);
const lanes = [];
for (const { blob } of tracks) {
  const meta = await inspectWave(blob);
  assert.deepEqual(
    [meta.rate, meta.channels, meta.bits, meta.frames],
    [rate, 1, 24, frames],
  );
  const [lane] = await atRate(blob, meta, 0, frames, rate);
  assert(
    power(lane.subarray(15 * rate, 18 * rate)) < 3 * rate * 1e-8,
    "Silent gap contains signal",
  );
  lanes.push(lane);
}
// Fix one permutation for the entire recording, including the long gap.
if (correlation(references[0], lanes[1]) > correlation(references[0], lanes[0]))
  lanes.reverse();
for (const [a, b, active] of passages) {
  const segment = (x) => x.subarray(a * rate, b * rate);
  for (const c of active) {
    const ref = segment(references[c]),
      out = segment(lanes[c]);
    const score = siSdr(ref, out);
    console.log(
      a +
        "–" +
        b +
        " s, speaker " +
        (c + 1) +
        ", SI-SDR " +
        score.toFixed(2) +
        " dB",
    );
    if (active.length === 2)
      assert(
        score > siSdr(ref, segment(mixture)) + 3,
        "Insufficient improvement during overlap",
      );
    else
      assert(
        power(out) > 10 * power(segment(lanes[1 - c])),
        "Solo voice leaked or switched lanes",
      );
  }
}
console.log(
  "Passed in " + ((performance.now() - start) / 1000).toFixed(2) + " s",
);
