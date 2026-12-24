import { repair } from "./repair.js";
import { transcribe } from "./notes.js";
import { separateSpeakers } from "./speakers.js";
import { readFrames, atRate, WaveWriter, clamp } from "./media.js";
import { weights } from "./models.js";
const progress = (message, fraction) =>
  postMessage({ type: "progress", message, fraction });
async function wasmDsp() {
  const { instance } = await WebAssembly.instantiateStreaming(
    fetch(new URL("./vendor/studio-dsp.wasm", import.meta.url)),
  );
  const d = instance.exports;
  const array = (ptr, n) => new Float32Array(d.memory.buffer, ptr, n);
  return {
    d,
    array,
    alloc(n, src) {
      const ptr = d.reserve(n);
      if (src) array(ptr, n).set(src);
      return ptr;
    },
    free(p, n) {
      d.release(p, n);
    },
  };
}
async function padded(track, start, n, rate) {
  const offset = Math.min(n, Math.max(0, -start));
  const length = Math.max(
    0,
    Math.min(
      n - offset,
      Math.ceil((track.meta.frames * rate) / track.meta.rate) -
        Math.max(0, start),
    ),
  );
  const x = Array.from(
    { length: track.meta.channels },
    () => new Float32Array(n),
  );
  if (length) {
    const p = await atRate(
      track.blob,
      track.meta,
      Math.max(start, 0),
      length,
      rate,
    );
    x.forEach((v, c) => v.set(p[c], offset));
  }
  return x;
}
const mono = (p) =>
  p.length === 1 ? p[0] : p[0].map((s, i) => (s + p[1][i]) * 0.5);
async function runtime(gpu) {
  const ort = gpu
    ? await import("./vendor/ort.webgpu.min.mjs")
    : await import("./vendor/ort.wasm.min.mjs");
  ort.env.wasm.numThreads = self.crossOriginIsolated
    ? Math.min(4, navigator.hardwareConcurrency || 1)
    : 1;
  ort.env.wasm.wasmPaths = new URL("./vendor/", import.meta.url).href;
  ort.env.logLevel = "error";
  return ort;
}
async function network(name, ort, gpu) {
  progress("Preparing " + name);
  const bytes = await weights(name, progress);
  return ort.InferenceSession.create(bytes, {
    executionProviders: gpu ? ["webgpu", "wasm"] : ["wasm"],
    graphOptimizationLevel: "basic",
    enableCpuMemArena: false,
    enableMemPattern: false,
  });
}
async function split(track, ort, gpu) {
  const dsp = await wasmDsp(),
    names = ["Vocals", "Drums", "Bass", "Other"],
    nets = [];
  const L = 512 * 1024,
    N = L + 3072,
    S = 512 * 4098,
    margin = 32 * 1024,
    stride = L - 2 * margin,
    total = Math.round((track.meta.frames * 44100) / track.meta.rate);
  const writers = names.map(() => new WaveWriter(44100, 2));
  try {
    for (const n of names) nets.push(await network(n, ort, gpu));
    const spectra = [dsp.alloc(S), dsp.alloc(S)],
      ip = dsp.alloc(N),
      op = dsp.alloc(N),
      bp = dsp.alloc(L);
    for (let pos = 0; pos < total; pos += stride) {
      const count = Math.min(stride, total - pos),
        input = await padded(track, pos - margin, N, 44100);
      const mag = new Float32Array(2 * L);
      for (let c = 0; c < 2; c++) {
        dsp.array(ip, N).set(input[c] || input[0]);
        dsp.d.analyse(ip, 512, spectra[c], bp);
        mag.set(dsp.array(bp, L), c * L);
      }
      const tensor = new ort.Tensor("float32", mag, [2, 1, 512, 1024]);
      const predictions = [];
      for (let i = 0; i < 4; i++) {
        progress(
          `${gpu ? "WebGPU / WASM" : "WASM"} · separating ${names[i].toLowerCase()}`,
          (pos + (count * i) / 4) / total,
        );
        const result = await nets[i].run({ x: tensor });
        predictions.push(result.y);
      }
      const denom = new Float32Array(2 * L).fill(1e-10);
      for (const t of predictions) {
        const a = t.data;
        for (let i = 0; i < a.length; i++) denom[i] += a[i] * a[i];
      }
      for (let k = 0; k < 4; k++) {
        const a = predictions[k].data,
          planes = [];
        for (let c = 0; c < 2; c++) {
          const mask = dsp.array(bp, L);
          for (let i = 0; i < L; i++) {
            const j = c * L + i;
            mask[i] = (a[j] * a[j] + 2.5e-11) / denom[j];
          }
          dsp.d.reconstruct(spectra[c], bp, 512, op);
          planes.push(dsp.array(op, N).slice(margin, margin + count));
        }
        writers[k].write(planes);
        predictions[k].dispose();
      }
      tensor.dispose();
    }
    return names.map((name, i) => ({ name, blob: writers[i].finish() }));
  } finally {
    for (const n of nets) await n.release();
  }
}
async function changeVoice(track, ref, amount, gpu) {
  const sr = 22050,
    total = Math.max(1, Math.round((track.meta.frames * sr) / track.meta.rate));
  const writer = new WaveWriter(sr, 1),
    ort = await runtime(gpu),
    dsp = await wasmDsp();
  let encoder, converter;
  function spectrum(wave, column) {
    const frames = Math.floor(wave.length / 256),
      n = frames * 513,
      ip = dsp.alloc(wave.length, wave),
      op = dsp.alloc(n);
    dsp.d.spectrum(ip, wave.length, op, column);
    const output = dsp.array(op, n).slice();
    dsp.free(ip, wave.length);
    dsp.free(op, n);
    return new ort.Tensor(
      "float32",
      output,
      column ? [1, 513, frames] : [1, frames, 513],
    );
  }
  async function embed(clip) {
    const length = Math.round((clip.meta.frames * sr) / clip.meta.rate),
      windows = Math.max(1, Math.min(4, Math.ceil(length / (7 * sr)))),
      emb = new Float32Array(256);
    let used = 0;
    // Choose voiced excerpts even when an aligned speaker track has a long silent lead-in.
    for (let section = 0; section < windows; section++) {
      const end = Math.round(((section + 1) * length) / windows);
      for (
        let start = Math.round((section * length) / windows);
        start < end;
        start += sr * 4
      ) {
        const x = mono(
          await padded(clip, start, Math.min(sr * 7, end - start), sr),
        );
        let first = 0,
          last = x.length - 1;
        while (first < x.length && Math.abs(x[first]) < 0.003) first++;
        while (last > first && Math.abs(x[last]) < 0.003) last--;
        if (last - first < sr * 0.18) continue;
        const wav = x.slice(
          Math.max(0, first - 256),
          Math.min(x.length, last + 257),
        );
        const spec = spectrum(wav, false);
        const y = await encoder.run({ spec });
        for (let i = 0; i < 256; i++) emb[i] += y.se.data[i];
        y.se.dispose();
        spec.dispose();
        used++;
        break;
      }
    }
    if (!used)
      throw Error(
        "Choose a reference and source with at least a short audible voice passage.",
      );
    return emb.map((v) => v / used);
  }
  try {
    encoder = await network("ref", ort, gpu);
    progress("Listening to source and target voices");
    const source = await embed(track),
      target = await embed(ref);
    await encoder.release();
    encoder = null;
    const src_se = new ort.Tensor("float32", source, [1, 256, 1]),
      tgt_se = new ort.Tensor(
        "float32",
        target.map((v, i) => source[i] * (1 - amount) + v * amount),
        [1, 256, 1],
      );
    converter = await network("voice", ort, gpu);
    // Fixed context on both sides of each section retains timing. Adjacent renders crossfade.
    const step = 256 * 320,
      edge = 256 * 18,
      overlap = 256 * 6;
    let previous;
    let state = 12345;
    const uniform = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return (state + 0.5) / 4294967296;
    };
    for (let pos = 0; pos < total; pos += step) {
      const n = Math.min(step, total - pos),
        extra = Math.min(overlap, Math.max(0, total - pos - n)),
        paddedN = Math.ceil((edge * 2 + n + extra) / 256) * 256;
      const x = mono(await padded(track, pos - edge, paddedN, sr));
      let energy = 0;
      for (const sample of x) energy += sample * sample;
      let out = new Float32Array(n + extra);
      if (energy > 1e-9) {
        const spec = spectrum(x, true),
          t = spec.dims[2],
          random = new Float32Array(192 * t);
        for (let i = 0; i < random.length; i += 2) {
          const r = Math.sqrt(-2 * Math.log(uniform())),
            p = 2 * Math.PI * uniform();
          random[i] = r * Math.cos(p);
          random[i + 1] = r * Math.sin(p);
        }
        const noise = new ort.Tensor("float32", random, [1, 192, t]);
        const y = await converter.run({ spec, noise, src_se, tgt_se });
        out = y.wav.data.slice(edge, edge + n + extra);
        if (out.length !== n + extra || !out.every(Number.isFinite))
          throw Error("The voice model returned an invalid segment.");
        spec.dispose();
        noise.dispose();
        y.wav.dispose();
      }
      if (previous) {
        for (let j = 0; j < Math.min(n, previous.length); j++) {
          const a = (j + 1) / previous.length;
          out[j] = previous[j] * (1 - a) + out[j] * a;
        }
      }
      previous = out.slice(n);
      writer.write([out.subarray(0, n)]);
      progress(
        (gpu ? "WebGPU / WASM" : "WASM") + " · mapping voice character",
        (pos + n) / total,
      );
    }
    src_se.dispose();
    tgt_se.dispose();
    return [{ name: "Mapped voice", blob: writer.finish() }];
  } finally {
    if (encoder) await encoder.release();
    if (converter) await converter.release();
  }
}
async function transpose(track, semis, formants) {
  if (semis === 0) return [{ name: "Original pitch", blob: track.blob }];
  const { default: create } = await import("./vendor/stretch.mjs"),
    m = await create();
  m._main();
  const { rate, channels, frames } = track.meta;
  m._presetDefault(channels, rate);
  m._setTransposeSemitones(semis, Math.min(8000 / rate, 0.49));
  m._setFormantSemitones(0, !!formants);
  m._setFormantBase(0);
  const latency = m._inputLatency() + m._outputLatency(),
    block = 1024,
    ptr = m._setBuffers(channels, block),
    writer = new WaveWriter(rate, channels);
  for (let base = 0; base < frames + latency; base += 32768) {
    const length = Math.min(32768, frames + latency - base),
      inFrames = Math.max(0, Math.min(length, frames - base));
    const input = inFrames
      ? await readFrames(track.blob, track.meta, base, inFrames)
      : [];
    for (let offset = 0; offset < length; offset += block) {
      const count = Math.min(block, length - offset);
      let buf = m.exports?.memory.buffer || m.HEAP8.buffer;
      for (let c = 0; c < channels; c++) {
        const v = new Float32Array(buf, ptr + 4 * c * block, count);
        v.fill(0);
        if (input[c] && offset < inFrames)
          v.set(input[c].subarray(offset, Math.min(inFrames, offset + count)));
      }
      m._process(count, count);
      const from = clamp(latency - (base + offset), 0, count);
      if (from < count) {
        buf = m.exports?.memory.buffer || m.HEAP8.buffer;
        writer.write(
          Array.from({ length: channels }, (_, c) =>
            new Float32Array(
              buf,
              ptr + 4 * (c + channels) * block,
              count,
            ).subarray(from),
          ),
        );
      }
    }
    progress(
      "WASM · transposing without changing tempo",
      Math.min(1, (base + length) / (frames + latency)),
    );
  }
  if (writer.frames !== frames)
    throw Error("Transposition lost its alignment.");
  return [{ name: "Transposed", blob: writer.finish() }];
}
let pauseRequested = false,
  resume;
async function checkpoint(fraction) {
  if (!pauseRequested) return;
  await new Promise((resolve) => {
    resume = resolve;
    postMessage({ type: "paused", fraction });
  });
}
self.onmessage = async ({ data }) => {
  if (data.op === "pause") {
    pauseRequested = true;
    return;
  }
  if (data.op === "resume") {
    pauseRequested = false;
    resume?.();
    resume = null;
    return;
  }
  try {
    let tracks;
    if (data.op === "voice" && data.character === 0)
      tracks = [{ name: "Mapped voice", blob: data.track.blob }];
    else if (data.op === "split" || data.op === "voice") {
      let gpu = false;
      try {
        gpu =
          data.device !== "wasm" && !!(await navigator.gpu?.requestAdapter());
      } catch {}
      const render = async (useGpu) =>
        data.op === "split"
          ? split(data.track, await runtime(useGpu), useGpu)
          : changeVoice(
              data.track,
              data.reference,
              clamp(data.character, 0, 1),
              useGpu,
            );
      try {
        tracks = await render(gpu);
      } catch (error) {
        if (!gpu) throw error;
        progress("Switching to the WASM CPU backend");
        tracks = await render(false);
      }
    } else if (data.op === "twoVoices") {
      const { separateDuet } = await import("./duet.js");
      tracks = await separateDuet(
        data.track,
        { ...data.settings, device: data.device },
        progress,
        weights,
        checkpoint,
      );
    } else if (data.op === "stereoMics") {
      const { stereoMics } = await import("./edits.js");
      tracks = await stereoMics(data.track, progress);
    } else if (data.op === "tune") {
      const { tune } = await import("./tune.js");
      tracks = await tune(data.track, data.settings, progress);
    } else if (data.op === "repair")
      tracks = await repair(data.track, data.settings, progress, wasmDsp);
    else if (data.op === "midi")
      tracks = await transcribe(data.track, data.settings, progress);
    else if (data.op === "speakers")
      tracks = await separateSpeakers(
        data.track,
        data.count,
        progress,
        weights,
      );
    else if (data.op === "narrate") {
      const { narrate } = await import("./narration.js");
      tracks = await narrate(data.settings, progress, await runtime(false));
    } else if (data.op === "pitch")
      tracks = await transpose(data.track, data.pitch, data.formants);
    else throw Error("Unknown processor.");
    postMessage({ type: "done", tracks });
  } catch (e) {
    postMessage({ type: "error", message: e.message || String(e) });
  }
};
