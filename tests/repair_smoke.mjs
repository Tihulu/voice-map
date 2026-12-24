// Node 22.7+ · node tests/repair_smoke.mjs target/web [gtcrn.onnx clean-speech.wav]
// The optional neural test accepts the desktop GTCRN checkpoint and a short,
// clean spoken recording. Neither source audio nor model data leaves this process.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [, , root = "target/web", modelPath, fixturePath] = process.argv;
const moduleAt = (name) => import(pathToFileURL(join(root, name)));
const { inspectWave, WaveWriter, readFrames } = await moduleAt("media.js");
const { repair, repairPresets } = await moduleAt("repair.js");
const wasm = await readFile(join(root, "vendor/studio-dsp.wasm"));
async function wasmDsp() {
  const { instance } = await WebAssembly.instantiate(wasm);
  const d = instance.exports;
  return {
    d,
    array: (ptr, n) => new Float32Array(d.memory.buffer, ptr, n),
    alloc: (n) => d.reserve(n),
  };
}
const neutral = {
  denoise: 0,
  compression: 0,
  highpass: 0,
  gainDb: 0,
  mix: 1,
  gateDb: -80,
};
let seed = 321;
function noise() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32 - 0.5;
}
function rms(samples) {
  return Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
}
async function track(rate, ...planes) {
  const writer = new WaveWriter(rate, planes.length);
  writer.write(planes);
  const blob = writer.finish();
  return { blob, meta: await inspectWave(blob) };
}
async function render(input, settings) {
  const [cleaned] = await repair(input, settings, undefined, wasmDsp);
  const meta = await inspectWave(cleaned.blob);
  for (const key of ["frames", "rate", "channels"])
    assert.equal(meta[key], input.meta[key], key);
  assert.equal(meta.bits, 24);
  const out = await readFrames(cleaned.blob, meta, 0, meta.frames);
  for (const ch of out)
    assert(ch.every((x) => Number.isFinite(x) && Math.abs(x) <= 0.99501));
  return out;
}

// Opposite polarity detects accidental mono summation. The single test tone
// crosses multiple FFT boundaries while stationary noise continues throughout.
const rate = 48000;
const samples = Float32Array.from(
  { length: rate * 6 + 31 },
  (_, i) =>
    noise() * 0.035 +
    (i >= 2 * rate && i < 4 * rate
      ? 0.1 * Math.sin((2 * Math.PI * 320 * i) / rate)
      : 0),
);
const stereo = await track(
  rate,
  samples,
  samples.map((x) => -x),
);
const [left, right] = await render(stereo, { ...neutral, denoise: 1 });
assert(left.every((x, i) => Math.abs(x + right[i]) < 1e-6));
assert(rms(left.subarray(-rate)) < rms(samples.subarray(-rate)) * 0.3);
assert(rms(left.subarray(110000, 180000)) > 0.06);
assert.equal(
  (await repair(stereo, { ...repairPresets.Speech, mix: 0 }))[0].blob,
  stereo.blob,
);
await assert.rejects(repair(stereo, { gateDb: NaN }), /settings/);

const [gated] = await render(stereo, { ...neutral, gateDb: -30 });
assert(rms(gated.subarray(-rate)) < rms(samples.subarray(-rate)) * 0.03);
assert(rms(gated.subarray(110000, 180000)) > 0.06);
const [blend] = await render(stereo, { ...neutral, mix: 0.25, gainDb: -6 });
assert(
  blend.every(
    (x, i) => Math.abs(x - samples[i] * (0.75 + 0.25 * 10 ** (-6 / 20))) < 1e-6,
  ),
);

// A peak in the first sample of the next block must attenuate the preceding
// samples without shifting the peak itself, even with a one-frame final block.
const pulse = new Float32Array(65537).fill(0.04);
pulse[65536] = 0.8;
const [limited] = await render(await track(44100, pulse), {
  ...neutral,
  gainDb: 18,
});
assert(limited[65536] > 0.994 && limited[65535] < limited[65400] * 0.25);
for (const length of [1, 1024, 4096, 65535, 65536]) {
  const pulseTrack = await track(22050, pulse.subarray(0, length));
  await render(pulseTrack, { ...neutral, denoise: 1 });
}
console.log(
  "PASS · spectral noise reduction, stereo, gate, mix, lookahead and exact frame counts",
);

if (modelPath || fixturePath) {
  assert(
    modelPath && fixturePath,
    "Provide both gtcrn.onnx and clean-speech.wav",
  );
  const model = await readFile(modelPath);
  globalThis.location = new URL("https://localhost/");
  globalThis.fetch = async (url) => {
    assert.match(
      String(url),
      /^https:\/\/huggingface\.co\/.*\/gtcrn_simple\.onnx$/,
    );
    return new Response(model);
  };
  const blob = new Blob([await readFile(fixturePath)]);
  const meta = await inspectWave(blob);
  assert(
    meta && meta.frames > meta.rate,
    "Use at least one second of clean speech",
  );
  const [clean] = await readFrames(
    blob,
    meta,
    0,
    Math.min(meta.frames, 8 * meta.rate),
  );
  const { atRate } = await moduleAt("media.js");
  for (const rate of [44100,48000]) {
    const [speech] = await atRate(blob,meta,0,Math.floor(clean.length*rate/meta.rate),rate);
    const [result] = await render(await track(rate,speech),repairPresets["Studio Voice"]);
    assert(rms(result)>1e-4 && result.some((x,i)=>Math.abs(x-speech[i])>1e-3));
    console.log("PASS · Studio Voice on real speech",rate,"Hz,",result.length,"frames");
  }
  const strength = 0.67 * rms(clean);
  assert(strength > 1e-4);
  const noisy = clean.map((x) => x + strength * noise());
  const input = await track(meta.rate, noisy);
  const [output] = await render(input, {
    ...neutral,
    mode: "neural",
    denoise: 1,
  });
  const snr = (x) =>
    20 * Math.log10(rms(clean) / rms(clean.map((s, i) => s - x[i])));
  const before = snr(noisy),
    after = snr(output);
  assert(after > before, "GTCRN did not improve this speech sample");
  console.log(
    "PASS · GTCRN speech SNR",
    before.toFixed(2),
    "→",
    after.toFixed(2),
    "dB",
  );
}
