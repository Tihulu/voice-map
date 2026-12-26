// node tests/stems.mjs target/web
// Exercise the shipping Rust/WASM STFT with deterministic model estimates.
// No recordings, ONNX downloads, audio devices or GPU are needed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const web = process.argv[2];
const studio = (file) => import(pathToFileURL(join(web, file)));
const { inspectWave, readFrames } = await studio("media.js");
const { separateStems, stemPlan, stemNames, hasSignal } = await studio("stems.js");
const { removeMusic } = await studio("stem-panel.js");
const wasm = await readFile(join(web, "vendor/studio-dsp.wasm"));

assert.throws(() => stemPlan({ mode: "custom", selected: [] }), /Select/);
assert.deepEqual(stemPlan({ mode: "pair", combine: true, selected: ["Bass"] }), [
  { name: "Vocals", parts: ["Vocals"] },
  { name: "Instrumental", parts: ["Drums", "Bass", "Other"] },
]);
for (let n = 1; n <= 4; n++) {
  const selected = stemNames.slice(0, n);
  const routes = stemPlan({ mode: "custom", selected });
  assert.deepEqual(routes.map((out) => out.name), selected);
}
const mix = new Float32Array(44100).fill(0.25);
assert.equal(hasSignal([mix], [new Float32Array(mix.length)]), false);
assert.equal(hasSignal([mix], [mix.map((x) => x * 0.02)]), false);
assert.equal(hasSignal([mix], [mix.map((x) => x * 0.5)]), true);

const stride = (512 - 64) * 1024;
const levels = { Vocals: 2, Drums: 1, Bass: 1, Other: 0 };
async function render(settings, {
  start = 0, channels = 1, silent = false, seam = false, failure = "",
  right = -0.25, predict, stereo,
} = {}) {
  const wide = ["strong","detail"].includes(settings.quality);
  const passes = settings.quality === "strong" ? 2 : 1;
  const frames = start + 3101;
  let previous = 0;
  const track = { meta: { rate: 44100, frames, channels } };
  let released = 0, loaded = 0, disposed = 0, runs = 0, checkpoints = 0;
  let analysis = 0, inverse = 0;
  const context = {
    backend: "WASM",
    checkpoint(fraction) {
      assert(fraction >= previous && fraction <= 1);
      previous = fraction;
      checkpoints++;
      if (failure === "cancel" && runs === 4) throw Error("Cancelled");
    },
    progress() {},
    async wasmDsp() {
      const { instance } = await WebAssembly.instantiate(wasm);
      const d = instance.exports;
      return {
        alloc: (n) => d.reserve(n),
        array: (ptr, n) => new Float32Array(d.memory.buffer, ptr, n),
        d: {
          analyse_wide(...args) { analysis++; d.analyse_wide(...args); },
          reconstruct_wide(...args) { inverse++; d.reconstruct_wide(...args); },
          analyse(...args) { analysis++; d.analyse(...args); },
          reconstruct(...args) { inverse++; d.reconstruct(...args); },
        },
      };
    },
    padded(source, first, n, rate) {
      assert.equal(source, track);
      assert.equal(rate, 44100);
      return Array.from({ length: channels }, (_, c) => {
        const input = new Float32Array(n);
        const pos = start + 256 - first;
        if (seam && pos - 512 >= 0 && pos - 512 < n) input[pos - 512] = c ? right : 0.5;
        if (!silent && pos >= 0 && pos < n) input[pos] = c ? right : 0.5;
        return input;
      });
    },
    Tensor: class {
      constructor(type, data, shape) {
        assert.equal(type, "float32");
        assert.deepEqual(shape, [2, 1, 512, wide ? 1536 : 1024]);
        assert.equal(data.length, shape[2] * shape[3] * 2);
        this.data = data;
      }
      dispose() { disposed++; }
    },
    network(name, isWide) {
      assert.equal(isWide, wide);
      loaded++;
      return {
        run({ x }) {
          runs++;
          assert(x.data.some((v) => v > 0));
          const data = new Float32Array(x.data.length).fill(levels[name]);
          if (seam && runs > 4 * passes && name === "Vocals") data.fill(0);
          predict?.(data, name, x.data);
          if (failure === "invalid") data[0] = NaN;
          if (failure === "oversized") data[0] = 1e25;
          return { y: { data, dispose() { disposed++; } } };
        },
        release() { released++; },
      };
    },
  };
  let tracks;
  try {
    tracks = await separateStems(track, settings, context);
  } finally {
    assert.equal(released, loaded);
    if (failure) assert.equal(disposed, runs + 1);
  }
  assert.equal(loaded, silent ? 0 : 4);
  const analyses = silent ? 0 : passes * (seam ? 2 : 1);
  assert.equal(runs, loaded * analyses);
  assert.equal(disposed, 5 * analyses);
  assert.equal(analysis, channels * analyses);
  assert.equal(inverse, channels * analyses * stemPlan(settings).length);
  assert(checkpoints > 0);
  const peaks = {};
  const plan = stemPlan(settings);
  const full = tracks.length === plan.length && plan.flatMap(r=>r.parts).length === 4;
  const sum = full && Array.from({length: channels}, () => new Float64Array(frames));
  for (const { name, blob } of tracks) {
    const meta = await inspectWave(blob);
    assert.equal(meta.channels, channels);
    assert.equal(meta.frames, frames);
    assert.equal(meta.rate, 44100);
    const planes = await readFrames(blob, meta, start + 256, 1);
    peaks[name] = planes[0][0];
    if (full) {
      const pcm = await readFrames(blob, meta, 0, frames);
      for (let c = 0; c < channels; c++)
        for (let i = 0; i < frames; i++) sum[c][i] += pcm[c][i];
    }
    if (channels === 2) {
      if (stereo) stereo(name, planes[0][0], planes[1][0]);
      else assert(Math.abs(planes[1][0] - peaks[name] * right / 0.5) < 0.0001);
    }
    if (start) assert.equal((await readFrames(blob, meta, 256, 1))[0][0], 0);
  }
  if (full) for (let c = 0; c < channels; c++) {
    const expected = new Float64Array(frames);
    if (!silent) expected[start + 256] = c ? right : 0.5;
    if (seam) expected[start - 256] = c ? right : 0.5;
    assert.equal(sum[c].findIndex((value, i) => value !== expected[i]), -1, "PCM24 sum");
  }
  return peaks;
}

const auto = await render({ mode: "auto" }, { start: stride });
assert.deepEqual(Object.keys(auto), ["Vocals", "Drums", "Bass"]);
assert(Math.abs(auto.Vocals - 1 / 3) < 0.0001);
const full = await render({ mode: "custom" }, { channels: 2 });
assert.deepEqual(Object.keys(full), stemNames);
assert(Math.abs(Object.values(full).reduce((a, b) => a + b) - 0.5) < 0.0001);
const voice = await render({ mode: "voice" });
const backing = await render({ mode: "instrumental" });
assert(Math.abs(voice.Vocals + backing.Instrumental - 0.5) < 0.0001);
// Both routes share one model pass. Even a silent intro must leave both
// tracks at the source's exact frame count and stereo placement.
const pair = await render({ mode: "pair" }, { channels: 2, start: stride });
assert.deepEqual(Object.keys(pair), ["Vocals", "Instrumental"]);
assert(Math.abs(pair.Vocals - voice.Vocals) < 0.0001);
assert(Math.abs(pair.Instrumental - backing.Instrumental) < 0.0001);
assert.deepEqual(await render({ mode: "pair" }, { silent: true }), { Vocals: 0, Instrumental: 0 });
const combined = await render({
  mode: "custom", selected: ["Vocals", "Drums"], combine: true,
});
assert(Math.abs(combined["Vocals + Drums"] - 5 / 12) < 0.0001);
assert.deepEqual(await render({ mode: "voice" }, { silent: true }), { Vocals: 0 });
await assert.rejects(render({ mode: "auto" }, { silent: true }), /No clear stems/);
// A controlled 2:1:1:0 magnitude ratio checks the allocation rule only.
// The test never estimates isolation quality on a real recording.
for (const [quality, exponent] of [["fast",2],["detail",2.5],["strong",3]]) {
  const ratio = 2 ** exponent / (2 ** exponent + 2);
  const group = await render({mode:"pair", quality}, {channels:2});
  assert(Math.abs(group.Vocals - ratio * 0.5) < 0.0001);
  assert(Math.abs(group.Vocals + group.Instrumental - 0.5) < 0.0001);
  const individual = await render({mode:"custom",quality});
  assert(Math.abs(individual.Vocals - group.Vocals) < 0.0001);
  assert(Math.abs(Object.values(individual).reduce((a,b)=>a+b) - 0.5) < 0.0001);

  const isolated = await render({mode:"voice",quality});
  assert(Math.abs(isolated.Vocals - group.Vocals) < 0.0001);
  const start = (quality === "strong" ? 384 : 448) * 1024;
  // Make adjacent windows disagree completely. The last partial window
  // is shorter than the fade and still has to align on both channels.
  const blend = await render({mode:"pair",quality}, {channels:2,start,seam:true});
  const t = 257 / 3102;
  assert(Math.abs(blend.Vocals - group.Vocals * (1 - t*t*(3-2*t))) < 0.0001);
  assert(Math.abs(blend.Vocals + blend.Instrumental - 0.5) < 0.0001);
  const tail = await render({mode:"pair",quality}, {start});
  assert(Math.abs(tail.Vocals - group.Vocals) < 0.0001);
  assert.deepEqual(await render({mode:"pair",quality}, {silent:true,start}), {Vocals:0,Instrumental:0});
}
// Unknown energy belongs to the residual, rather than four identical quiet
// copies which exceed the automatic per-stem activity threshold.
const noEstimate = await render({mode:"auto",quality:"detail"}, {
  predict: data => data.fill(0),
});
assert.deepEqual(noEstimate, {Other:0.5});
// A weak but unambiguous estimate must not be drowned out by an absolute
// regularizer, especially with the higher power used in the two-pass mode.
const weak = await render({mode:"pair",quality:"strong"}, {
  predict: (data, name) => data.fill(name === "Vocals" ? 1e-5 : 0),
});
assert.deepEqual(weak,{Vocals:0.5,Instrumental:0});
// Channel 2 drops out of the predictions while both physical channels
// still carry the exact same source. Preserve polarity and stereo position.
function dropout(data, name, magnitudes) {
  data.fill(0);
  if (name === "Vocals") data.set(magnitudes.subarray(0, data.length / 2));
}
for (const right of [0.5, -0.5]) {
  const result = await render({mode:"pair",quality:"detail"}, {
    channels:2, right, predict:dropout,
  });
  assert.deepEqual(result, {Vocals:0.5,Instrumental:0});
}
// Preserve distinct predictions for an unbalanced stereo source.
await render({mode:"pair",quality:"detail"}, {
  channels:2, right:0.125,
  predict(data, name) {
    data.fill(0);
    if (name==="Vocals") data.fill(1, 0, data.length/2);
    if (name==="Drums") data.fill(1, data.length/2);
  },
  stereo(name, left, right) {
    assert.equal(left, name==="Vocals" ? 0.5 : 0);
    assert.equal(right, name==="Instrumental" ? 0.125 : 0);
  },
});
await assert.rejects(render({mode:"pair",quality:"strong"}, {failure:"cancel"}), /Cancelled/);
await assert.rejects(render({mode:"pair",quality:"detail"}, {failure:"invalid"}), /Invalid Vocals/);
await assert.rejects(render({mode:"pair",quality:"strong"}, {failure:"oversized"}), /Invalid Vocals/);
await assert.rejects(render({mode:"pair",quality:"unknown"}), /quality/);
const original = new Blob(["source"]);
const [unchanged] = await separateStems({ blob: original }, { mode: "custom", combine: true });
assert.equal(unchanged.blob, original);
const clean = await removeMusic({}, null, async (request) => {
  assert.equal(request.op, "split");
  assert.equal(request.settings.mode, "voice");
  return [{ blob: original }];
});
assert.equal(clean, original);
console.log("PASS · stem routing, automatic detection, mono and stereo masks, silence, alignment, cleanup and mix reconstruction");
