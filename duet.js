import { clamp, WaveWriter } from "./media.js";
import {
  speakerModels,
  recording,
  dot,
  normalized,
  infer,
  speakerEncoder,
} from "./speakers.js";

// JorisCos/ConvTasNet_Libri2Mix_sepnoisy_16k, ONNX export by iamdgarcia.
export const duetModels = {
  ConvTasNet: [
    "https://huggingface.co/iamdgarcia/ConvTasNet_Libri2Mix_sepnoisy_16k-onnx/resolve/da34e6715813c8825f2b238977b35ebdf21e3c7e/convtasnet_sepnoisy_16k.onnx",
    "3fa85c7bb2537ced4bb7acb2ea91255c7d6b222fd3d0fae5088e8a3999a963fd",
  ],
  WeSpeaker: speakerModels.WeSpeaker,
};
const rate = 16000,
  size = 4 * rate,
  hop = 3 * rate;

// Swapping the two outputs inverts their difference. Ignore the edges where
// the separator has less context and avoid matching tiny noise in long pauses.
function continuity(previous, current) {
  if (!previous) return 0;
  let xx = 0,
    yy = 0,
    xy = 0;
  const n = previous[0].length,
    edge = Math.floor(n / 10);
  for (let i = edge; i < n - edge; i++) {
    const x = previous[0][i] - previous[1][i],
      y = current[0][i] - current[1][i];
    xx += x * x;
    yy += y * y;
    xy += x * y;
  }
  return xy / Math.sqrt((xx + n * 1e-8) * (yy + n * 1e-8));
}

// A solo voice may appear on either output after a pause. Keep two independent
// voices across the recording, using only substantial excerpts as references.
function identityTracker(encode) {
  const profiles = [null, null];
  let consecutiveMatches = 0;
  return async (channels, previous) => {
    const link = continuity(previous, channels);
    // Stable waveform matches require no additional neural pass. Refresh
    // references periodically and immediately when continuity is lost.
    if (
      Math.abs(link) > 0.95 &&
      profiles.every(Boolean) &&
      consecutiveMatches < 4
    ) {
      consecutiveMatches++;
      if (link < 0) channels.reverse();
      return;
    }
    consecutiveMatches = 0;
    const energy = channels.map((x) => dot(x, x));
    const loudest = Math.max(...energy);
    if (loudest < size * 1e-10) return;
    const vectors = [null, null];
    for (let c = 0; c < 2; c++) {
      if (energy[c] < loudest * 0.012) continue;
      const x = channels[c];
      let start = 0,
        end = size;
      const threshold = Math.sqrt(energy[c] / size) * 0.1;
      while (start < end && Math.abs(x[start]) < threshold) start++;
      while (start < end && Math.abs(x[end - 1]) < threshold) end--;
      if (end - start >= rate * 0.4)
        vectors[c] = await encode(x.subarray(start, end));
    }
    const match = (c, ref) =>
      vectors[c] && profiles[ref] ? dot(vectors[c], profiles[ref]) - 0.26 : 0;
    const vote = match(0, 0) + match(1, 1) - match(0, 1) - match(1, 0);
    // When a second voice enters, a short solo overlap can still be highly
    // correlated with the wrong output. A clear embedding margin wins.
    const assignment =
      Math.abs(vote) > 0.42 || Math.abs(link) < 0.4 ? vote + link * 0.25 : link;
    if (assignment < 0) {
      channels.reverse();
      vectors.reverse();
    }
    for (let c = 0; c < 2; c++) {
      const voice = vectors[c],
        ref = profiles[c];
      if (!voice) continue;
      if (!ref) profiles[c] = voice;
      else if (dot(ref, voice) > 0.2) {
        for (let j = 0; j < ref.length; j++)
          ref[j] = 0.85 * ref[j] + 0.15 * voice[j];
        normalized(ref);
      }
    }
  };
}

// The separator may attenuate the overall level during overlap. Estimate a
// common correction for both outputs, preserving their relative amplitude.
function restoreLevel(mixture, [a, b]) {
  let xx = 0,
    xy = 0;
  for (let i = 0; i < mixture.length; i++) {
    const x = a[i] + b[i];
    xx += x * x;
    xy += x * mixture[i];
  }
  const gain = clamp(xy / (xx + 1e-12), 0.8, 1.3);
  for (let i = 0; i < mixture.length; i++) {
    a[i] *= gain;
    b[i] *= gain;
  }
}

// The second estimate sometimes contains a much quieter copy of a solo
// voice. Move only its component parallel to the dominant waveform, keeping
// the sum unchanged. Estimate on 100 ms of context before editing samples.
export function reduceBleed([a, b]) {
  const hop = rate / 50, radius = rate / 20;
  const steps = Math.ceil(a.length / hop) + 1;
  const toA = new Float32Array(steps), toB = new Float32Array(steps);
  for (let k = 0; k < steps; k++) {
    const start = Math.max(0, k * hop - radius);
    const end = Math.min(a.length, k * hop + radius);
    const x = a.subarray(start, end), y = b.subarray(start, end);
    const aa = dot(x, x), bb = dot(y, y), strong = Math.max(aa, bb);
    if (strong < x.length * 1e-10 || !aa || !bb) continue;
    const ratio = Math.min(aa, bb) / strong;
    if (ratio >= 0.09) continue;
    const ab = dot(x, y);
    const similarity = Math.abs(ab) / Math.sqrt(aa * bb);
    const strength = clamp((similarity - 0.8) / 0.16, 0, 1)
      * clamp((0.09 - ratio) / 0.05, 0, 1);
    const transfer = aa > bb ? toA : toB;
    transfer[k] = strength * ab / strong;
  }
  for (let i = 0; i < a.length; i++) {
    const k = Math.floor(i / hop), f = (i - k * hop) / hop;
    const gainA = toA[k] + f * (toA[k + 1] - toA[k]);
    const gainB = toB[k] + f * (toB[k + 1] - toB[k]);
    const transfer = gainA * a[i] - gainB * b[i];
    a[i] += transfer;
    b[i] -= transfer;
  }
}

// Restore only the missing residual. Blending the whole input into one
// output would duplicate any quiet voice already present on the other.
export function retainSolo(mixture, [a, b], amount) {
  const block = rate / 20,
    fade = rate / 100,
    weights = new Float32Array(Math.ceil(mixture.length / block));
  for (let k = 0; k < weights.length; k++) {
    const start = k * block,
      end = Math.min(mixture.length, start + block);
    const aa = dot(a.subarray(start, end), a.subarray(start, end));
    const bb = dot(b.subarray(start, end), b.subarray(start, end));
    if (aa + bb < (end - start) * 1e-10) continue;
    const ratio = Math.min(aa, bb) / Math.max(aa, bb);
    if (ratio >= 0.012) continue;
    // A large discarded component may be background noise or another
    // voice. Do not restore it solely because one speaker is dominant.
    let error = 0;
    for (let i = start; i < end; i++)
      error += (mixture[i] - a[i] - b[i]) ** 2;
    const confidence = clamp((0.25 - error / (aa + bb)) / 0.18, 0, 1);
    weights[k] =
      (aa >= bb ? 1 : -1) * amount * confidence * clamp((0.012 - ratio) / 0.01, 0, 1);
  }
  for (let k = 0; k < weights.length; k++) {
    const value = weights[k];
    if (!value) continue;
    const out = value > 0 ? a : b;
    const edge = (j) => clamp((weights[j] ?? value) / value, 0, 1);
    const left = edge(k - 1),
      right = edge(k + 1);
    const n = Math.min(block, mixture.length - k * block);
    for (let i = 0; i < n; i++) {
      const t = k * block + i;
      const gain =
        Math.abs(value) *
        Math.min(
          1,
          left + ((1 - left) * i) / fade,
          right + ((1 - right) * (n - i - 1)) / fade,
        );
      out[t] += gain * (mixture[t] - a[t] - b[t]);
    }
  }
}

export function crossfade(previous, channels) {
  const n = previous[0].length;
  for (let i = 0; i < n; i++) {
    const t = clamp((i / n - 0.1) / 0.8, 0, 1);
    const gain = 0.5 - 0.5 * Math.cos(Math.PI * t);
    for (let c = 0; c < channels.length; c++)
      channels[c][i] = previous[c][i] * (1 - gain) + channels[c][i] * gain;
  }
}

async function withNetworks(gpu,progress,weights,work) {
  const ort = gpu
    ? await import("./vendor/ort.webgpu.min.mjs")
    : await import("./vendor/ort.wasm.min.mjs");
  ort.env.wasm.numThreads = globalThis.crossOriginIsolated
    ? Math.min(4, navigator.hardwareConcurrency || 1)
    : 1;
  ort.env.wasm.wasmPaths = new URL("./vendor/", import.meta.url).href;
  ort.env.logLevel = "error";
  async function load(name, accelerated) {
    progress("Preparing " + name);
    return ort.InferenceSession.create(
      await weights(name, progress, duetModels[name]),
      {
        executionProviders: accelerated ? ["webgpu", "wasm"] : ["wasm"],
        graphOptimizationLevel: accelerated ? "basic" : "all",
        enableCpuMemArena: false,
        enableMemPattern: false,
      },
    );
  }
  let net, speaker;
  try {
    net = await load("ConvTasNet", gpu);
    speaker = await load("WeSpeaker", false);
    const split=async(x,retention=0)=>{
      const y=await infer(net,new ort.Tensor("float32",x,[1,x.length]));
      if (y.length!==2*x.length || !Number.isFinite(dot(y,y)))
        throw Error("The separator returned invalid samples.");
      const channels=[y.subarray(0,x.length),y.subarray(x.length)];
      restoreLevel(x,channels);
      reduceBleed(channels);
      if(retention)retainSolo(x,channels,retention);
      return channels;
    };
    return await work(split,speakerEncoder(ort,speaker),gpu);
  } finally {
    await net?.release();
    await speaker?.release();
  }
}

export async function withSeparator(settings,progress,weights,work) {
  let gpu=false;
  try {
    gpu=settings?.device!=="wasm" && !!(await globalThis.navigator?.gpu?.requestAdapter());
  } catch {}
  if(gpu) {
    try {
      return await withNetworks(true,progress,weights,work);
    } catch {
      progress("Retrying voice separation with WASM",0);
    }
  }
  return withNetworks(false,progress,weights,work);
}

export async function separateDuet(track,settings,progress,weights,checkpoint) {
  const length = Math.round((track.meta.frames * rate) / track.meta.rate);
  if (length < rate * 0.4)
    throw Error("Choose at least 0.4 seconds of speech.");
  const retention = clamp(settings?.soloRetention ?? 0.75, 0, 1);
  if (!Number.isFinite(retention))
    throw Error("Choose a valid solo retention.");
  return withSeparator(settings,progress,weights,async(split,encode,gpu)=>{
    const align=identityTracker(encode);
    const writers = [new WaveWriter(rate, 1), new WaveWriter(rate, 1)];
    const count = 1 + Math.ceil(Math.max(0, length - size) / hop);
    // Keep the encoder's stride aligned and distribute overlap evenly so
    // the final partial window still receives a full context.
    const startOf = (i) =>
      count === 1
        ? 0
        : Math.ceil(((length - size) * i) / (count - 1) / 16) * 16;
    let pending = null;
    let elapsed = 0;
    for (let w = 0; w < count; w++) {
      await checkpoint?.(w / count);
      const now = performance.now();
      const left = w > 1 ? (elapsed * (count - w)) / w : 0;
      const eta =
        left >= 60000 ? " · ~" + Math.ceil(left / 60000) + " min left" : "";

      const start = startOf(w);
      progress(
        (gpu ? "WebGPU / WASM" : "WASM") +
          " · separating voices · " +
          (w + 1) +
          " / " +
          count +
          eta,
        w / count,
      );
      const x = await recording(track, start, size);
      let channels;
      if (dot(x, x) < size * 1e-12) {
        channels = [new Float32Array(size), new Float32Array(size)];
      } else {
        channels = await split(x);
        await align(channels, pending);
        if (retention) retainSolo(x, channels, retention);
      }
      if (pending) crossfade(pending, channels);
      const emit = (w + 1 === count ? length : startOf(w + 1)) - start;
      for (let c = 0; c < 2; c++)
        writers[c].write([channels[c].subarray(0, emit)]);
      pending = channels.map((x) => x.subarray(emit));
      elapsed += performance.now() - now;
    }
    return writers.map((writer, i) => ({
      name: "Voice " + (i + 1),
      blob: writer.finish(),
    }));
  });
}
