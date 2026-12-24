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
async function render(settings, { start = 0, channels = 1, silent = false } = {}) {
  const frames = start + 3101;
  const track = { meta: { rate: 44100, frames, channels } };
  let released = 0, loaded = 0, disposed = 0, runs = 0, checkpoints = 0;
  let analysis = 0, inverse = 0;
  const context = {
    backend: "WASM",
    checkpoint() { checkpoints++; },
    progress() {},
    async wasmDsp() {
      const { instance } = await WebAssembly.instantiate(wasm);
      const d = instance.exports;
      return {
        alloc: (n) => d.reserve(n),
        array: (ptr, n) => new Float32Array(d.memory.buffer, ptr, n),
        d: {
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
        if (!silent && pos >= 0 && pos < n) input[pos] = c ? -0.25 : 0.5;
        return input;
      });
    },
    Tensor: class {
      constructor(type, data, shape) {
        assert.equal(type, "float32");
        assert.deepEqual(shape, [2, 1, 512, 1024]);
        this.data = data;
      }
      dispose() { disposed++; }
    },
    network(name) {
      loaded++;
      return {
        run({ x }) {
          runs++;
          assert(x.data.some((v) => v > 0));
          const data = new Float32Array(x.data.length).fill(levels[name]);
          return { y: { data, dispose() { disposed++; } } };
        },
        release() { released++; },
      };
    },
  };
  const tracks = await separateStems(track, settings, context);
  assert.equal(loaded, silent ? 0 : 4);
  assert.equal(released, loaded);
  assert.equal(runs, loaded);
  assert.equal(disposed, silent ? 0 : 5);
  assert.equal(analysis, silent ? 0 : channels);
  assert.equal(inverse, silent ? 0 : channels * stemPlan(settings).length);
  assert(checkpoints > 0);
  const peaks = {};
  for (const { name, blob } of tracks) {
    const meta = await inspectWave(blob);
    assert.equal(meta.channels, channels);
    assert.equal(meta.frames, frames);
    assert.equal(meta.rate, 44100);
    const planes = await readFrames(blob, meta, start + 256, 1);
    peaks[name] = planes[0][0];
    if (channels === 2) assert(Math.abs(planes[1][0] + peaks[name] / 2) < 0.0001);
    if (start) assert.equal((await readFrames(blob, meta, 256, 1))[0][0], 0);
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
