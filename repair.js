import { clamp, pcmHeader, readFrames, WaveWriter } from "./media.js";

export const repairPresets = {
  Speech: { denoise: 0.55, highpass: 80, compression: 0.35, gainDb: 0 },
  Vocal: { denoise: 0.25, highpass: 55, compression: 0.2, gainDb: 0 },
  Gentle: { denoise: 0.15, highpass: 35, compression: 0.1, gainDb: 0 },
};

// Match the Rust FFT and its 75% overlap. Three frames of history surround
// every output block so an edit never restarts its window at a block boundary.
const bins = 1024;
const hop = 1024;
const fftSize = 4096;
const margin = fftSize - hop;
const block = 64 * hop;
const windowCount = (block + margin) / hop;
const fftBins = fftSize / 2 + 1;

function spectralFilter(dsp, channels, amount) {
  const { d, alloc, array } = dsp;
  const samples = alloc(block + 2 * margin);
  const spectra = Array.from({ length: channels }, () =>
    alloc(windowCount * fftBins * 2),
  );
  const mask = alloc(windowCount * bins);
  const power = new Float32Array(windowCount * bins);
  const noise = new Float32Array(bins);
  const smoothed = new Float32Array(bins);
  const gain = new Float32Array(bins).fill(1);
  const floor = 10 ** ((-22 * amount) / 20);

  function analyse(input, offset, frames) {
    power.fill(0);
    for (let c = 0; c < channels; c++) {
      const buf = array(samples, block + 2 * margin);
      buf.fill(0);
      buf.set(input[c], offset);
      d.analyse(samples, frames, spectra[c], mask);
      const magnitude = array(mask, frames * bins);
      for (let k = 0; k < magnitude.length; k++)
        power[k] += (magnitude[k] * magnitude[k]) / channels;
    }
  }

  // Learn the broadband floor from several quiet regions. Ignore digital
  // silence in aligned stems and cap narrow peaks to avoid learning a vowel.
  async function profile(track) {
    const { blob, meta } = track;
    const windows = [];
    const probes = Math.min(6, Math.ceil(meta.frames / block));
    const length = Math.min(block, meta.frames);
    if (length < fftSize) return;
    const count = 1 + Math.floor((length - fftSize) / hop);
    for (let i = 0; i < probes; i++) {
      const start = Math.round(
        ((meta.frames - length) * i) / Math.max(1, probes - 1),
      );
      analyse(await readFrames(blob, meta, start, length), 0, count);
      for (let j = 0; j < count; j++) {
        const row = power.subarray(j * bins, (j + 1) * bins);
        let energy = 0;
        for (const value of row) energy += value;
        if (energy > 1e-5) windows.push({ energy, row: row.slice() });
      }
    }
    windows.sort((a, b) => a.energy - b.energy);
    const used = Math.ceil(windows.length * 0.2);
    const average = new Float32Array(bins);
    for (let j = 0; j < used; j++)
      for (let k = 0; k < bins; k++) average[k] += windows[j].row[k] / used;
    for (let k = 0; k < bins; k++) {
      let sum = 0,
        n = 0;
      for (let j = Math.max(0, k - 10); j <= Math.min(k + 10, bins - 1); j++) {
        if (Math.abs(j - k) < 3) continue;
        sum += average[j];
        n++;
      }
      noise[k] = Math.min(average[k], (2 * sum) / n);
    }
  }

  function process(input, pad, length, first) {
    const frames = Math.ceil(length / hop) + 3;
    analyse(input, pad, frames);
    const weights = array(mask, frames * bins);
    // The overlap represents the same windows as the previous block.
    // Reuse the exact masks so smoothing advances only on new frames.
    if (!first) weights.set(history);
    for (let frame = first ? 0 : 3; frame < frames; frame++) {
      const base = frame * bins;
      for (let k = 0; k < bins; k++) {
        const i = base + k;
        const local =
          (power[k ? i - 1 : i] +
            2 * power[i] +
            power[k + 1 < bins ? i + 1 : i]) /
          4;
        smoothed[k] += 0.42 * (local - smoothed[k]);
        const level = Math.max(smoothed[k], local * 0.7);
        const ratio = noise[k] / (level + 1e-12);
        const target = Math.sqrt(
          Math.max(floor * floor, 1 - 1.8 * amount * ratio),
        );
        // Open quickly for consonants, close gradually between syllables.
        gain[k] += (target > gain[k] ? 0.9 : 0.36) * (target - gain[k]);
        weights[i] = gain[k];
      }
    }
    history.set(weights.subarray((frames - 3) * bins));
    return spectra.map((spectrum) => {
      d.reconstruct(spectrum, mask, frames, samples);
      return array(samples, margin + length).slice(margin);
    });
  }
  const history = new Float32Array(3 * bins);
  return { profile, process };
}

function outputStage(rate, channels, { highpass, compression, gainDb }) {
  // Butterworth high-pass in transposed direct form II. Filter state is
  // independent per channel, while gain reduction is linked for stereo.
  const k = Math.tan((Math.PI * highpass) / rate);
  const norm = 1 / (1 + Math.SQRT2 * k + k * k);
  const a1 = 2 * (k * k - 1) * norm;
  const a2 = (1 - Math.SQRT2 * k + k * k) * norm;
  const z1 = new Float64Array(channels),
    z2 = new Float64Array(channels);
  const attack = 1 - Math.exp(-1 / (0.008 * rate));
  const release = 1 - Math.exp(-1 / (0.14 * rate));
  const step = Math.max(1, Math.round(rate / 1000));
  const trim = 10 ** (gainDb / 20);
  let envelope = 0,
    reduction = 1,
    increment = 0,
    remaining = 0;
  return (input) => {
    for (let i = 0; i < input[0].length; i++) {
      let peak = 0;
      for (let c = 0; c < channels; c++) {
        if (highpass) {
          const x = input[c][i] * norm;
          const y = x + z1[c];
          z1[c] = z2[c] - 2 * x - a1 * y;
          z2[c] = x - a2 * y;
          input[c][i] = y;
        }
        peak = Math.max(peak, Math.abs(input[c][i]));
      }
      if (compression) {
        const power = peak * peak;
        envelope += (power - envelope) * (power > envelope ? attack : release);
        if (!remaining) {
          const target = Math.max(1, envelope / 0.01) ** (-0.4 * compression);
          increment = (target - reduction) / step;
          remaining = step;
        }
        reduction += increment;
        remaining--;
      }
      // Apply one ceiling to both sides to preserve the stereo image.
      const level = Math.min(trim * reduction, 0.999 / Math.max(peak, 1e-12));
      for (let c = 0; c < channels; c++) input[c][i] *= level;
    }
  };
}

export async function repair(
  track,
  settings = {},
  progress = () => {},
  wasmDsp,
) {
  const { blob, meta } = track;
  const { rate, channels, frames } = meta;
  const values = { ...repairPresets.Speech, ...settings };
  const options = {};
  for (const [name, min, max] of [
    ["denoise", 0, 1],
    ["highpass", 0, 250],
    ["compression", 0, 1],
    ["gainDb", -24, 18],
  ]) {
    if (!Number.isFinite(values[name]))
      throw Error("Check the audio repair settings.");
    options[name] = clamp(values[name], min, max);
  }
  if (!Object.values(options).some(Boolean))
    return [{ name: "Original audio", blob }];
  pcmHeader(rate, channels, frames);
  const writer = new WaveWriter(rate, channels);
  const shape = outputStage(rate, channels, options);
  let filter;
  if (options.denoise) {
    progress("WASM · measuring background noise", 0);
    filter = spectralFilter(await wasmDsp(), channels, options.denoise);
    await filter.profile(track);
  }
  for (let start = 0; start < frames; start += block) {
    const n = Math.min(block, frames - start);
    const from = filter ? Math.max(0, start - margin) : start;
    const end = filter ? Math.min(frames, start + n + margin) : start + n;
    const input = await readFrames(blob, meta, from, end - from);
    const output = filter
      ? filter.process(input, start ? 0 : margin, n, start === 0)
      : input;
    shape(output);
    writer.write(output);
    progress("Cleaning the recording", (start + n) / frames);
  }
  return [{ name: "Cleaned audio", blob: writer.finish() }];
}
