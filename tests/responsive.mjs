// node tests/responsive.mjs [web-directory]. No network or audio devices.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { setTimeout as sleep } from "node:timers/promises";

if (!isMainThread) {
  globalThis.self = { postMessage: (data, list) => parentPort.postMessage(data, list) };
  await import(workerData);
  parentPort.on("message", data => self.onmessage({ data }));
} else {
  const ops = [];
  globalThis.document = {};
  globalThis.Worker = class {
    constructor(url) {
      this.thread = new Worker(new URL(import.meta.url), { workerData: url.href });
      this.thread.on("message", data => this.onmessage({ data }));
      this.thread.on("error", err => this.onerror(err));
    }
    postMessage(data) {
      ops.push(data.op);
      this.thread.postMessage(data);
    }
    terminate() { this.thread.terminate(); }
  };
  const load = name => import(pathToFileURL(join(process.argv[2] || "web", name)));
  const { MIX_RATE, WaveWriter, clipPart, inspectWave, mixdown, peakEnvelope, readFrames } = await load("media.js");
  const { patch } = await load("edits.js");
  const { Transport } = await load("transport.js");
  const controller = new AbortController();
  const writer = new WaveWriter(MIX_RATE, 1);
  const frames = MIX_RATE * 9;
  writer.write([new Float32Array(frames).fill(0.125)]);
  const blob = writer.finish();
  const meta = await inspectWave(blob);
  const track = { id: "a", start: 0, pan: -1, gain: 0, blob, meta };
  const scan = peakEnvelope(blob, meta, controller.signal);
  const exportMix = mixdown([track], 0, 9);
  // Change the live faders during export, including the first pass.
  track.pan = 1;
  track.gain = -60;
  const [mix, peaks] = await Promise.all([exportMix, scan]);
  assert(peaks.every(x => x === 0.125));
  const wav = await inspectWave(mix);
  assert.equal(wav.frames, frames);
  const [left, right] = await readFrames(mix, wav, 0, frames);
  assert(left.every(x => x === 0.125));
  assert(right.every(x => x === 0));
  const edited = await patch(track, { from: 1, to: 8 }, "silence", controller.signal);
  const [samples] = await readFrames(edited, meta, 0, frames);
  assert.equal(samples[100], 0.125);
  assert.equal(samples[MIX_RATE * 2], 0);
  assert.equal(samples[frames - 100], 0.125);
  const partial = await peakEnvelope(edited, meta, controller.signal, peaks, {
    first: MIX_RATE, last: MIX_RATE * 8,
  });
  assert.equal(partial[0], 0.125);
  assert.equal(partial[1024], 0);
  assert(peaks.every(x => x === 0.125), "undo data mutated");
  // Long selections for effects, split, trim and export must not encode
  // samples on the UI thread or try to clone unrelated editor state.
  const source = { ...track, blob: edited, unrelated: () => {} };
  const part = await clipPart(source, 1, frames - 2, controller.signal, true);
  assert.equal(part.meta.frames, frames - 3);
  assert.equal(part.meta.rate, MIX_RATE);
  const [cut] = await readFrames(part.blob, part.meta, 0, part.meta.frames);
  assert.deepEqual(cut, samples.subarray(1, frames - 2));
  const short = await clipPart(source, 0, 100, controller.signal);
  assert.equal(short.meta.frames, 100);
  const stop = new AbortController();
  const cutting = clipPart(source, 0, frames, stop.signal);
  stop.abort();
  await assert.rejects(cutting, { name: "AbortError" });
  const cancelled = peakEnvelope(blob, meta, controller.signal);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.deepEqual(ops, ["peaks", "mix", "patch", "peaks", "clip", "clip", "peaks"]);

  // A fixed audio clock lets us verify exactly which scheduled nodes survive
  // a background edit, including stale reads finishing after another edit.
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  const node = () => ({
    connect() {}, disconnect() {},
    gain: {
      cancelScheduledValues() { this.events = []; },
      setTargetAtTime(value, time) { this.events.push([value, time]); },
    },
    start(time, offset) { this.started = { time, offset }; },
    stop(time = 0) { this.stopped = time; },
  });
  const errors = [];
  const tracks = [track, { ...track, id: "b" }];
  const transport = new Transport(() => tracks, () => {}, e => errors.push(e));
  transport.ctx = {
    currentTime: 0, resume: async () => {}, destination: node(),
    createChannelSplitter: node, createChannelMerger: node,
    createGain: node, createAnalyser: node, createBufferSource: node,
    createBuffer() { return { copyToChannel() {} }; },
  };
  try {
    await transport.play();
    const before = Array.from(transport.nodes);
    assert(before.length > 2);
    transport.ctx.currentTime = 0.25;
    const pos = transport.position;
    tracks[0] = { ...track, blob: edited };
    transport.syncTracks();
    assert.equal(transport.position, pos);
    for (const [source, lane] of before) {
      assert.equal(source.stopped, lane.id === "a" ? 0.33 : undefined);
    }
    for (let i = 0; i < 100 && transport.nodes.size === before.length; i++) await sleep(2);
    const change = Array.from(transport.nodes).find(([, lane]) => lane.blob === edited);
    assert(change, "replacement was not scheduled");
    assert.equal(change[0].started.time, 0.33);
    assert.equal(transport.playing, true);
    tracks[1].gain = 0;
    transport.levels();
    assert.deepEqual(transport.buses.get("b").gains[1].gain.events, [[1, 0.25]]);
    let failRead;
    const pending = new Promise((_, no) => { failRead = no; });
    const slow = { slice: () => ({ arrayBuffer: () => pending }) };
    tracks.push({ ...track, id: "c", blob: slow });
    transport.syncTracks();
    tracks.pop();
    transport.syncTracks();
    failRead(Error("removed clip"));
    await sleep(10);
    assert.equal(transport.playing, true);
    assert.deepEqual(errors, []);
    assert(!Array.from(transport.nodes.values()).some(t => t.id === "c"));
  } finally { transport.pause(); }
  assert.equal(transport.nodes.size, 0);
  console.log("PASS · concurrent waveform scans, mix snapshot, long selections, range patch, cancellation and uninterrupted unrelated playback");
}
