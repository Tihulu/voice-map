// node tests/studio_voice.mjs [web-directory] — in-memory DSP checks, no model download.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const load = name => import(pathToFileURL(join(process.argv[2] || "web", name)));
const { repair, repairPresets } = await load("repair.js");
const { studioProfiles } = await load("studio-voice.js");
const { packProject, unpackProject } = await load("project.js");
const { inspectWave, readFrames, WaveWriter } = await load("media.js");
const preset = { ...repairPresets["Studio Voice"], denoise: 0 };
assert.equal(preset.mode, "studio");
const flat = {
  ...preset, highpass: 0, compression: 0, gateDb: -80, gainDb: 0, mix: 1,
  room: 0, warmth: 0, clarity: 0, deEss: 0, leveling: 0,
};
async function track(rate, ...planes) {
  const writer = new WaveWriter(rate, planes.length);
  writer.write(planes);
  const blob = writer.finish();
  return { blob, meta: await inspectWave(blob) };
}
async function render(input, settings = preset) {
  const [{ blob }] = await repair(input, settings);
  const meta = await inspectWave(blob);
  for (const key of ["frames", "rate", "channels", "bits"])
    assert.equal(meta[key], input.meta[key], key);
  const output = await readFrames(blob, meta, 0, meta.frames);
  for (const ch of output)
    assert(ch.every(x => Number.isFinite(x) && Math.abs(x) <= 0.99501), "Peak limit");
  return output;
}

for (const [rate, frames] of [[8000, 1], [16000, 501], [44100, 65537]]) {
  const [silent] = await render(await track(rate, new Float32Array(frames)));
  assert(silent.every(x => x === 0), "Nonzero output for digital silence");
}
const rate = 48000;
const calibration = (hz, i) => Math.sin(2 * Math.PI * hz * i / rate);
const signal = Float32Array.from({ length: 65537 }, (_, i) => 0.1 * calibration(360, i));
signal[65536] = 0.85;
const stereo = await track(rate, signal, signal.map(x => -x));
const [left, right] = await render(stereo);
assert(left.some(x => Math.abs(x) > 0.01), "Lost opposite-polarity input");
assert(left.every((x, i) => Math.abs(x + right[i]) < 1e-6), "Broken stereo linking");
const [loud, empty] = await render(await track(rate, signal, new Float32Array(signal.length)),
  { ...flat, gainDb: 18 });
assert(loud.at(-1) > 0.85, "Lost peak in one-frame final block");
assert(empty.every(x => x === 0), "Audio leaked into silent channel");
assert.equal((await repair(stereo, { ...preset, mix: 0 }))[0].blob, stereo.blob);
for (const key of ["room", "warmth", "clarity", "deEss", "leveling"])
  await assert.rejects(repair(stereo, { ...preset, [key]: NaN }), /settings|invalid/i);

// Compare the target segment with a control segment so a global gain change
// alone cannot pass. All other effects stay disabled for each comparison.
function rms(x, from, to) {
  const region = x.subarray(Math.round(from * rate), Math.round(to * rate));
  return Math.sqrt(region.reduce((sum, v) => sum + v * v, 0) / region.length);
}
async function reduction(key, data, target, control) {
  const input = await track(rate, data);
  const [off] = await render(input, flat);
  const [on] = await render(input, { ...flat, [key]: 1 });
  const ratio = x => rms(x, ...target) / rms(x, ...control);
  const dB = 20 * Math.log10(ratio(off) / ratio(on));
  assert(Number.isFinite(dB) && dB > 0.5, key + " reduction: " + dB + " dB");
  console.log(key, "relative reduction", dB.toFixed(2), "dB");
}
let seed = 43;
const noise = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5);
const decay = Float32Array.from({ length: rate * 2 }, (_, i) =>
  0.3 * noise() * Math.exp(-10 * Math.max(0, i / rate - 1)));
await reduction("room", decay, [1.12, 1.26], [0.6, 0.9]);
const hiss = Float32Array.from({ length: rate * 2 }, (_, i) =>
  0.12 * calibration(i < rate ? 380 : 6300, i));
await reduction("deEss", hiss, [1.35, 1.9], [0.35, 0.9]);
const levels = Float32Array.from({ length: rate * 6 }, (_, i) =>
  (i < rate * 3 ? 0.025 : 0.27) * calibration(380, i));
await reduction("leveling", levels, [5, 5.9], [2, 2.9]);

const probe = await track(rate, Float32Array.from({ length: 2 * rate }, (_, i) =>
  0.1 * calibration(i < rate ? 180 : 3100, i)));
const [full] = await render(probe, { ...flat, ...studioProfiles.Full, profile: "Full" });
const [bright] = await render(probe, { ...flat, ...studioProfiles.Bright, profile: "Bright" });
assert(rms(full, 0.5, 0.9) > 1.03 * rms(bright, 0.5, 0.9), "Missing low-frequency contrast");
assert(rms(bright, 1.5, 1.9) > 1.03 * rms(full, 1.5, 1.9), "Missing presence contrast");

const row = { name: "Mic", original: probe.blob, blob: probe.blob, start: 0, pan: 0, gain: 0 };
const studioVoice = { ...preset, ...studioProfiles.Full, profile: "Full", room: 0.17, mix: 0.73 };
const project = await unpackProject(packProject("Settings", [{ ...row, studioVoice }, row]));
assert.deepEqual(project.tracks[0].studioVoice, studioVoice);
assert.equal(project.tracks[1].studioVoice, undefined, "Profile leaked into an unprocessed track");
console.log("PASS · Studio Voice dynamics, tone profiles, project settings, stereo, timing, bypass and limiting");
