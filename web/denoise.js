import { readFrames } from "./media.js";
import { weights } from "./models.js";

// The same GTCRN weights used by the desktop speech restoration engine.
// https://github.com/Xiaobin-Rong/gtcrn
const model = [
  "https://huggingface.co/OpenVoiceOS-Model-Exports/gtcrn/resolve/2b680bfb7d1a43ba99adb15c3468697699d9af03/gtcrn_simple.onnx",
  "e77603ac0c23dac3227dd2d7135b3a585cbee2679048aecfa886657d3ae1b534",
];
const rate = 16000,
  size = 512,
  hop = 256;
const block = hop * 64;
const window = Float32Array.from({ length: size }, (_, i) =>
  Math.sin((Math.PI * i) / size),
);
const cosine = Float32Array.from({ length: hop }, (_, i) =>
  Math.cos((2 * Math.PI * i) / size),
);
const sine = Float32Array.from({ length: hop }, (_, i) =>
  Math.sin((2 * Math.PI * i) / size),
);

// Fixed-size, in-place, radix-2 FFT. The model accepts positive frequencies
// as interleaved real/imaginary pairs and returns a complex speech estimate.
function transform(real, imag, inverse) {
  for (let i = 1, j = 0; i < size; i++) {
    let bit = hop;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const r = real[i],
        im = imag[i];
      real[i] = real[j];
      imag[i] = imag[j];
      real[j] = r;
      imag[j] = im;
    }
  }
  for (let width = 2; width <= size; width *= 2) {
    const half = width / 2;
    for (let start = 0; start < size; start += width) {
      for (let i = 0; i < half; i++) {
        const a = start + i,
          b = a + half,
          k = (i * size) / width;
        const c = cosine[k],
          s = inverse ? sine[k] : -sine[k];
        const r = c * real[b] - s * imag[b],
          im = c * imag[b] + s * real[b];
        real[b] = real[a] - r;
        imag[b] = imag[a] - im;
        real[a] += r;
        imag[a] += im;
      }
    }
  }
}

// A short polyphase low-pass avoids folding sibilance into the speech band.
// Evaluate positions from the absolute sample index, including on 44.1 kHz
// files, so the dry and repaired signals never slip on a long recording.
function resampler(sourceRate, targetRate) {
  const ratio = sourceRate / targetRate;
  const radius = Math.ceil(16 * Math.max(1, ratio));
  const cutoff = Math.min(1, 1 / ratio) * 0.94;
  const phases = 256;
  const kernels = Array.from({ length: phases + 1 }, (_, phase) => {
    const coeffs = new Float32Array(radius * 2);
    let sum = 0;
    for (let k = 0; k < coeffs.length; k++) {
      const delta = k - radius + 1 - phase / phases;
      const angle = (Math.PI * delta) / radius;
      const filter =
        Math.abs(delta) < 1e-10
          ? cutoff
          : Math.sin(Math.PI * cutoff * delta) / (Math.PI * delta);
      coeffs[k] =
        filter * (0.42 + 0.5 * Math.cos(angle) + 0.08 * Math.cos(2 * angle));
      sum += coeffs[k];
    }
    for (let k = 0; k < coeffs.length; k++) coeffs[k] /= sum;
    return coeffs;
  });
  function convert(input, inputStart, outputStart, count) {
    if (sourceRate === targetRate)
      return input.slice(
        outputStart - inputStart,
        outputStart - inputStart + count,
      );
    const output = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const absolute = (outputStart + i) * ratio,
        sample = Math.floor(absolute);
      const coeffs = kernels[Math.round((absolute - sample) * phases)];
      const left = sample - inputStart - radius + 1;
      let sum = 0;
      for (let k = 0; k < coeffs.length; k++)
        sum += input[left + k] * coeffs[k];
      output[i] = sum;
    }
    return output;
  }
  return { radius, convert };
}

function stream(ort, session) {
  const alloc = (shape) =>
    new ort.Tensor(
      "float32",
      new Float32Array(shape.reduce((n, x) => n * x, 1)),
      shape,
    );
  const mix = alloc([1, 257, 1, 2]);
  let conv = alloc([2, 1, 16, 16, 33]),
    tra = alloc([2, 3, 1, 1, 16]),
    inter = alloc([2, 1, 33, 16]);
  const real = new Float32Array(size),
    imag = new Float32Array(size);
  const tail = new Float32Array(hop);
  // Keep the last synthesized hop and one hop of lookahead for resampling.
  const carry = new Float32Array(size);
  const releaseState = () => {
    conv.dispose();
    tra.dispose();
    inter.dispose();
  };
  let quiet = true;
  async function render(input, first, n) {
    const out = new Float32Array(n + size);
    // Aligned speaker stems can contain minutes of exact digital silence.
    // Always drain one full silent block after audio before skipping inference.
    const silent = input.every((x) => x === 0);
    if (quiet && silent) return out;
    quiet = silent;
    out.set(carry);
    for (let i = first ? 0 : size; i <= n + hop; i += hop) {
      // A centered STFT requires one leading hop and a final flush. Carry
      // recurrent context and overlap-add samples across every subsequent block.
      for (let j = 0; j < size; j++) real[j] = input[i + j] * window[j];
      imag.fill(0);
      transform(real, imag, false);
      for (let k = 0; k <= hop; k++) {
        mix.data[2 * k] = real[k];
        mix.data[2 * k + 1] = imag[k];
      }
      const result = await session.run({
        mix,
        conv_cache: conv,
        tra_cache: tra,
        inter_cache: inter,
      });
      releaseState();
      conv = result.conv_cache_out;
      tra = result.tra_cache_out;
      inter = result.inter_cache_out;
      const enhanced = result.enh.data;
      for (let k = 0; k <= hop; k++) {
        real[k] = enhanced[2 * k];
        imag[k] = enhanced[2 * k + 1];
        if (k > 0 && k < hop) {
          real[size - k] = real[k];
          imag[size - k] = -imag[k];
        }
      }
      result.enh.dispose();
      transform(real, imag, true);
      for (let j = 0; j < hop; j++) {
        out[i + j] = tail[j] + (real[j] * window[j]) / size;
        tail[j] = (real[j + hop] * window[j + hop]) / size;
      }
    }
    if (silent) {
      tail.fill(0);
      carry.fill(0);
      conv.data.fill(0);
      tra.data.fill(0);
      inter.data.fill(0);
    } else carry.set(out.subarray(n));
    return out;
  }
  return {
    render,
    close() {
      mix.dispose();
      releaseState();
    },
  };
}

// GTCRN processes audio at 16 kHz. Use the same resampling kernels on the
// unprocessed input to isolate real detail above the model band. Restore it
// only while the model retains speech, with smooth gains across block edges.
function upperBand(sampleRate) {
  const attack = 1 - Math.exp(-1 / (0.008 * sampleRate));
  const release = 1 - Math.exp(-1 / (0.035 * sampleRate));
  let original = 0, speech = 0, mix = 0;
  return (dry, low, wet) => {
    for (let i=0; i<wet.length; i++) {
      original += attack * (low[i]*low[i] - original);
      speech += attack * (wet[i]*wet[i] - speech);
      const keep = 0.82 * Math.min(1, speech / (0.55 * original + 1e-6));
      mix += (keep > mix ? attack : release) * (keep - mix);
      wet[i] += mix * (dry[i] - low[i]);
    }
  };
}

export async function* speechBlocks(track, progress, studio = false) {
  const { blob, meta } = track;
  const toModel = resampler(meta.rate, rate),
    toSource = resampler(rate, meta.rate);
  const count = Math.ceil((meta.frames * rate) / meta.rate);
  const ort = await import("./vendor/ort.wasm.min.mjs");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = new URL("./vendor/", import.meta.url).href;
  ort.env.logLevel = "error";
  progress("Preparing the GTCRN speech model", 0);
  const bytes = await weights("GTCRN", progress, model).catch((error) => {
    throw Error(
      `GTCRN could not load. ${error.message} ` +
        (studio ? "Set Noise reduction to 0% to use Studio Voice offline." :
          "Choose spectral repair to work offline."),
    );
  });
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "basic",
  });
  const channels = Array.from({ length: meta.channels }, () =>
    stream(ort, session),
  );
  const details = studio && meta.rate > rate
    ? channels.map(() => upperBand(meta.rate)) : null;
  try {
    for (let start = 0; start < count; start += block) {
      const n = Math.min(block, Math.ceil((count - start) / hop) * hop);
      const from = Math.ceil((start * meta.rate) / rate);
      const end = Math.min(
        meta.frames,
        Math.ceil(((start + n) * meta.rate) / rate),
      );
      const first =
        Math.floor(((start - hop) * meta.rate) / rate) - toModel.radius;
      const last =
        Math.ceil(((start + n + size) * meta.rate) / rate) + toModel.radius;
      const inputStart = Math.max(0, first),
        inputEnd = Math.min(meta.frames, last);
      const data = await readFrames(
        blob,
        meta,
        inputStart,
        inputEnd - inputStart,
      );
      const dry = [],
        wet = [];
      for (let c = 0; c < channels.length; c++) {
        const padded = new Float32Array(last - first);
        padded.set(data[c], inputStart - first);
        const samples = toModel.convert(
          padded,
          first,
          start - hop,
          n + 3 * hop,
        );
        const cleaned = await channels[c].render(samples, start === 0, n);
        const output = toSource.convert(cleaned, start - hop, from, end - from);
        const source = data[c].subarray(from - inputStart, end - inputStart);
        if (details) {
          const low = toSource.convert(samples, start - hop, from, end - from);
          details[c](source, low, output);
        }
        if (!output.every(Number.isFinite))
          throw Error("Invalid speech model output. Try spectral repair.");
        dry.push(source);
        wet.push(output);
      }
      yield { dry, wet, end };
      if (end === meta.frames) break;
    }
  } finally {
    for (const channel of channels) channel.close();
    await session.release();
  }
}
