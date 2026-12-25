// node tests/song-voice.mjs [web-directory] — silent fixtures, no models or playback.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const load = name => import(pathToFileURL(join(process.argv[2] || "web", name)));
const { replaceSinger, singerMix } = await load("song-voice.js");
const { pcmHeader, inspectWave, MIX_RATE } = await load("media.js");

async function silence(rate, frames, channels = 1) {
  const blob = new Blob([pcmHeader(rate, channels, frames, 16), new Uint8Array(frames * channels * 2)]);
  return { blob, meta: await inspectWave(blob) };
}

// Use a duration that rounds differently at each processing stage.
const source = await silence(48000, 48001, 2);
const target = { ...await silence(16000, 4000), name: "Reference" };
const reference = { target, character: 1 };
const rvc = { model: { id: "local", name: "Weight" }, settings: { character: 0.7, blend: 1 } };
const vocals = await silence(44100, 44101, 2);
const backing = await silence(44100, 44101, 2);
const stems = [
  { name: "Instrumental", blob: backing.blob },
  { name: "Vocals", blob: vocals.blob },
];
const unexpected = () => assert.fail("Unexpected processing stage");
const signal = new AbortController().signal;

for (const [settings, error] of [
  [{}, /reference recording/],
  [{ ...reference, target: { ...target, blob: new Blob() } }, /reference recording/],
  [{ ...reference, character: 0 }, /Voice character/],
  [{ ...rvc, model: undefined }, /RVC weight/],
  [{ ...rvc, settings: { character: 1, blend: 0 } }, /blend/],
  [{ ...rvc, settings: { character: 0, blend: 1 } }, /Voice character/],
]) {
  await assert.rejects(replaceSinger(source, signal, settings, unexpected, unexpected), error);
}

for (const [settings, rate, name] of [[reference, 22050, "Reference"], [rvc, 40000, "Weight"]]) {
  const mapped = await silence(rate, Math.round(vocals.meta.frames * rate / vocals.meta.rate));
  const calls = [];
  const parts = await replaceSinger(source, signal, settings, async (request, token) => {
    calls.push(request.op);
    assert.equal(token, signal);
    assert.equal(request.track, source);
    assert.deepEqual(request.settings, { mode: "pair" });
    return stems;
  }, async (input, token) => {
    calls.push("convert");
    assert.equal(token, signal);
    assert.equal(input.blob, vocals.blob);
    assert.deepEqual(input.meta, vocals.meta);
    return mapped.blob;
  });
  assert.deepEqual(calls, ["split", "convert"]);
  assert.deepEqual(parts.map(p => p.name), ["Vocals → " + name, "Instrumental"]);
  assert.equal(parts[0].blob, mapped.blob);
  assert.equal(parts[1].blob, backing.blob);
  assert.deepEqual(parts[1].meta, backing.meta);
  const preview = await inspectWave(await singerMix(parts, source, signal));
  assert.equal(preview.rate, MIX_RATE);
  assert.equal(preview.channels, 2);
  assert.equal(preview.bits, 24);
  assert.equal(preview.frames, Math.round(source.meta.frames * MIX_RATE / source.meta.rate));
}

for (const [badStems, error] of [
  [[stems[0]], /vocal/],
  [[stems[1]], /instrumental/],
  [[stems[0], { name: "Vocals", blob: target.blob }], /length/],
  [[stems[1], { name: "Instrumental", blob: target.blob }], /length/],
]) {
  await assert.rejects(replaceSinger(source, signal, reference, () => badStems, unexpected), error);
}
const run = convert => replaceSinger(source, signal, reference, () => stems, convert);
await assert.rejects(run(() => target.blob), /converted vocal length/);
await assert.rejects(run(() => new Blob()), /converted vocal/);
await assert.rejects(run(() => { throw Error("Conversion failed"); }), /Conversion failed/);

// A model may finish after cancellation. No intermediate or final pair may escape.
for (const stage of ["before", "split", "convert"]) {
  const controller = new AbortController();
  if (stage === "before") controller.abort();
  await assert.rejects(replaceSinger(source, controller.signal, reference, () => {
    assert.notEqual(stage, "before");
    if (stage === "split") controller.abort();
    return stems;
  }, () => {
    assert.equal(stage, "convert");
    controller.abort();
    return vocals.blob;
  }), { name: "AbortError" });
}
console.log("Song voice replacement, alignment, preview, validation and cancellation passed.");
