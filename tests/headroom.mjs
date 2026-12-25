// node tests/headroom.mjs [web-directory] — numeric PCM fixtures only.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

if (!isMainThread) {
  globalThis.self = { postMessage: result => parentPort.postMessage(result) };
  await import(workerData);
  parentPort.on("message", data => self.onmessage({ data }));
} else {
  const jobs = [];
  globalThis.document = {};
  globalThis.Worker = class {
    constructor(url) {
      this.thread = new Worker(new URL(import.meta.url), { workerData: url.href });
      this.thread.on("message", data => this.onmessage({ data }));
      this.thread.on("error", err => this.onerror(err));
    }
    postMessage(data) {
      jobs.push(data.op);
      this.thread.postMessage(data);
    }
    terminate() { this.thread.terminate(); }
  };
  const load = name => import(pathToFileURL(join(process.argv[2] || "web", name)));
  const { MIX_RATE, pcmHeader, inspectWave, mixRange, takeTrim, mixdown, readFrames } =
    await load("media.js");
  const { newTrack, flatten } = await load("arrangement.js");
  const ceiling = 10 ** (-3 / 20);
  async function row(left, right, frames = 8, rate = MIX_RATE) {
    const data = new Float32Array(frames * 2);
    data[2 * frames - 2] = left;
    data[2 * frames - 1] = right;
    const blob = new Blob([pcmHeader(rate, 2, frames, 32, 3), data]);
    return { blob, meta:await inspectWave(blob), start:0, gain:0, pan:0, mute:false, solo:false };
  }
  const loud = await row(.125,-.75), quiet = await row(.125,-.125);
  const guide = {...loud, mute:true, gain:12};
  assert.equal(await takeTrim([guide, quiet]), 0, "A muted guide must not affect the mix");
  assert.equal(await takeTrim([loud, {...quiet,solo:true}]), 0);
  assert.equal(await takeTrim([await row(0,0)]), 0);
  assert.equal(await takeTrim([loud, await row(-.125,.75)]), 0, "Opposite phase");
  assert.equal(await takeTrim([loud,{...loud,start:8/MIX_RATE}]), await takeTrim([loud]));
  assert.equal(await takeTrim([loud,loud]), -6.6, "Right channel peak of 1.5");
  assert.equal(await takeTrim([{...loud, gain:-3}]), 0);
  const group = [guide, loud, {...loud,gain:-3}].map((r,i) => newTrack({...r,name:"Sample"},i));
  const trim = await takeTrim(flatten(group));
  assert.ok(trim < 0);
  for (const track of group) if (!track.mute) track.gain += trim;
  assert.equal(group[0].gain, 12);
  assert.ok(Math.abs(group[1].gain - group[2].gain - 3) < 1e-12);
  const [left,right] = await mixRange(flatten(group), 0, 8);
  assert.ok(Math.abs(right[7]) <= ceiling && Math.abs(right[7]) > ceiling * .988);
  assert.ok(Math.abs(left[7] / right[7] + 1/6) < 1e-6);
  // The headroom scan leaves ordinary exports and unedited sources alone.
  const wav = await mixdown([loud],0,8/MIX_RATE);
  const [,r] = await readFrames(wav, await inspectWave(wav),0,8);
  assert.equal(r[7], -.75);
  assert.equal(loud.gain, 0);
  assert.deepEqual(jobs, []);

  // A nonzero value only in the final, partial scan block. No rendering
  // metadata beyond the required PCM and fader snapshot may be cloned.
  const long = {...await row(-.5, .25, 131073), unrelated:() => {}};
  const progress = [];
  const task = takeTrim([long, long], n => progress.push(n));
  long.gain = -60;
  assert.equal(await task, -3);
  assert.equal(progress.at(-1), 1);
  const stop = new AbortController();
  const cancelled = takeTrim([long, long], null, stop.signal);
  stop.abort();
  await assert.rejects(cancelled, {name:"AbortError"});
  assert.deepEqual(jobs, ["takeTrim","takeTrim"]);
  console.log("PASS · stereo take headroom, relative gain, muted guides, worker snapshot and cancellation");
}

// Exercise the actual worklet using isolated numeric buffers, without devices.
if (isMainThread) {
  let Guard;
  globalThis.sampleRate = 44100;
  globalThis.AudioWorkletProcessor = class {};
  globalThis.registerProcessor = (name, Processor) => {
    assert.equal(name,"vm-monitor-limiter");
    Guard = Processor;
  };
  await import(pathToFileURL(join(process.argv[2] || "web","monitor-limiter.js")));
  const limiter = new Guard();
  function feed(input) {
    const output = [new Float32Array(128), new Float32Array(128)];
    assert.equal(limiter.process([input],[output]),true);
    return output;
  }
  const quiet = [new Float32Array(128).fill(.25), new Float32Array(128).fill(-.125)];
  assert.ok(feed(quiet).every(channel=>channel.every(v=>v===0)));
  assert.deepEqual(feed(quiet),quiet);
  const hot = [new Float32Array(128).fill(2), new Float32Array(128).fill(-4)];
  const [approach] = feed(hot);
  assert.ok(approach[0]===.25 && approach[127]<.07);
  const [x,y] = feed([]);
  assert.ok(y.every(v=>Math.abs(v+.94)<1e-6));
  assert.ok(x.every((v,i)=>v===-.5*y[i]));
  assert.ok(feed([]).every(channel=>channel.every(v=>v===0)));
  for (let i=0;i<640;i++) feed([]);
  assert.ok(feed(quiet)[0].every(v=>v===0));
  assert.ok(feed([])[0].every(v=>Math.abs(v-.25)<1e-6));
  console.log("PASS · monitor limiter lookahead, shared gain, silence, tail and recovery");
}
