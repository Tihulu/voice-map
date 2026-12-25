// node tests/song-voice.mjs [web-directory] — silent fixtures, no models or playback.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const load = name => import(pathToFileURL(join(process.argv[2] || "web", name)));
const { createSingerCache, replaceSinger, singerMix } = await load("song-voice.js");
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
    assert.deepEqual(request.settings, { mode: "pair", quality: "detail" });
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

const cache = createSingerCache();
const other = { ...source, blob: new Blob([source.blob]) };
let splits = 0, reuses = 0, conversions = 0;
const cached = (input, config = {}, voice = reference) => replaceSinger(
  input, signal, voice, request => {
    assert.deepEqual(request.settings, { mode: "pair", quality: voice.quality ?? "detail" });
    splits++;
    return stems;
  },
  x => {
    conversions++;
    assert.equal(x.blob, vocals.blob, "The converter must always get the raw vocal");
    return new Blob([x.blob]);
  },
  { cache, device: "wasm", onReuse: () => reuses++, ...config },
);
const first = await cached(source);
const second = await cached(source, {}, rvc);
assert.notEqual(first[0].blob, second[0].blob);
assert.equal(second[0].name, "Vocals → Weight");
assert.deepEqual([splits, reuses, conversions], [1, 1, 2]);
await assert.rejects(cached(source, {}, {}), /reference recording/);
assert.equal(reuses, 1, "Validate the target even on a hit");

// A freshly cut preview can match an earlier excerpt but never a full render.
const preview = { preview: true, original: source.blob, first: 0 };
await cached(other, preview);
await cached({ ...other, blob: new Blob([other.blob]) }, preview);
await cached(other, { ...preview, first: 10 });
await cached(other, preview); // previous excerpt evicted
await cached(source);
assert.deepEqual([splits, reuses], [4, 3]);
await cached(other);
await cached(source);
await cached(source, {device:"auto"});
assert.equal(splits, 7, "Source identity, eviction and device changes");
cache.clear();
await cached(source, {device:"auto"});
await cached(other, preview);
assert.equal(splits, 9, "Clear both entries");

// Both wide modes use the same models but produce different stems. A
// singer change may reuse the current split, a quality change may not.
for (const options of [{}, preview]) {
  cache.clear();
  const before = [splits, reuses];
  await cached(source, options);
  await cached(source, options, { ...rvc, quality: "detail" });
  for (const quality of ["strong", "fast", "detail"]) {
    await cached(source, options, { ...reference, quality });
    await cached(source, options, { ...rvc, quality });
  }
  assert.deepEqual([splits - before[0], reuses - before[1]], [4, 4]);
}

for (const stage of ["split", "convert"]) {
  cache.clear();
  const stop = new AbortController();
  await assert.rejects(replaceSinger(source, stop.signal, reference, () => {
    if (stage === "split") stop.abort();
    return stems;
  }, () => {
    stop.abort();
    return vocals.blob;
  }, {cache, device:"wasm"}), { name:"AbortError" });
  const before = splits;
  await cached(source);
  assert.equal(splits, before + 1, "Cancelled work must never populate the cache");
}

for (const clear of [false, true]) {
  cache.clear();
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const stale = replaceSinger(source, signal, reference, () => waiting, () => vocals.blob,
    {cache, device:"wasm"});
  if (clear) cache.clear();
  else await cached(other);
  release(stems);
  await stale;
  const before = splits;
  if (!clear) await cached(other);
  assert.equal(splits, before, "A late render must not evict newer stems");
  await cached(source);
  assert.equal(splits, before + 1, "An old job cannot undo a clear or a newer render");
}

// Share the underlying silent block instead of allocating hundreds of MiB.
const megabyte = new Blob([new Uint8Array(1024 * 1024)]);
for (const [options, blocks] of [[{},128], [preview,4]]) {
  const frames = blocks * megabyte.size / 2;
  const blob = new Blob([pcmHeader(44100, 1, frames, 16), ...Array(blocks).fill(megabyte)]);
  const long = { blob, meta: await inspectWave(blob) };
  let calls = 0;
  for (let i = 0; i < 2; i++)
    await replaceSinger(long, signal, reference, () => {
      calls++;
      return stems.map(({name}) => ({ name, blob }));
    }, () => blob, {cache, ...options});
  assert.equal(calls, 2, "Over-budget separations render normally without being cached");
}
console.log("PASS · bounded song and preview stem reuse, new targets, invalidation and cancellation.");
