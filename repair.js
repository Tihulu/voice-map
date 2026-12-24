import { clamp, pcmHeader, readFrames, WaveWriter } from "./media.js";
import { studioDefaults, studioStage } from "./studio-voice.js";

export const repairPresets = {
  "Studio Voice": studioDefaults,
  Speech: {
    mode: "neural",
    denoise: 0.97,
    highpass: 0,
    compression: 0.05,
    gainDb: 0,
    mix: 1,
    gateDb: -58,
  },
  Vocal: {
    mode: "spectral",
    denoise: 0.32,
    highpass: 55,
    compression: 0.2,
    gainDb: 0,
    mix: 1,
    gateDb: -80,
  },
  Gentle: {
    mode: "spectral",
    denoise: 0.18,
    highpass: 35,
    compression: 0.1,
    gainDb: 0,
    mix: 1,
    gateDb: -80,
  },
};

// Match the Rust FFT and its 75% overlap. Three frames of history surround
// every output block so an edit never restarts its window at a block boundary.
const hop = 1024;
const fftSize = 4096;
const margin = fftSize - hop;
const block = 64 * hop;
const windowCount = (block + margin) / hop;
const bins = fftSize / 2 + 1;

function spectralFilter(dsp, { channels, rate }, amount) {
  const { d, alloc, array } = dsp;
  const samples = alloc(block + 2 * margin);
  const spectra = Array.from({ length: channels }, () =>
    alloc(windowCount * bins * 2),
  );
  // The shared stem DSP uses a 1024-band mask. Work on its full complex
  // spectrum before reconstruction so the upper octaves get their own gains.
  const mask = alloc(windowCount * 1024);
  const weights = new Float32Array(windowCount * bins);
  const power = new Float32Array(windowCount * bins);
  const noise = new Float32Array(bins);
  const smoothed = new Float32Array(bins);
  const gain = new Float32Array(bins).fill(1);
  const history = new Float32Array(3 * bins);
  const floor = 10 ** ((-24 * amount) / 20);
  const sensitivity = 1.15 + 0.45 * amount;
  const rejection = 1.4 + 1.1 * amount;
  const follow = (seconds) => 1 - Math.exp(-hop / (rate * seconds));
  const averagePower = follow(0.04),
    open = follow(0.009),
    close = follow(0.045);

  function analyse(input, offset, frames) {
    power.fill(0);
    for (let c = 0; c < channels; c++) {
      const buf = array(samples, block + 2 * margin);
      buf.fill(0);
      buf.set(input[c], offset);
      d.analyse(samples, frames, spectra[c], mask);
      const spec = array(spectra[c], frames * bins * 2);
      for (let k = 0; k < frames * bins; k++)
        power[k] += (spec[2 * k] ** 2 + spec[2 * k + 1] ** 2) / channels;
    }
  }

  // Learn the broadband floor from several quiet regions. Ignore digital
  // silence in aligned stems and cap narrow peaks to avoid learning a vowel.
  async function profile(track) {
    const { blob, meta } = track;
    const windows = [];
    const probes = Math.min(8, Math.ceil(meta.frames / block));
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
      const floor = sum / n;
      noise[k] =
        0.7 * Math.min(average[k], 2 * floor) +
        0.3 * Math.min(floor, 2 * average[k]);
    }
  }

  function process(input, pad, length, first) {
    const frames = Math.ceil(length / hop) + 3;
    analyse(input, pad, frames);
    // Reuse masks on overlapping frames. Linked gains and short temporal
    // and spectral smoothing prevent isolated, ringing noise peaks.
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
        smoothed[k] += averagePower * (local - smoothed[k]);
        const level = Math.max(smoothed[k], local * 0.65);
        const ratio = noise[k] / (level + 1e-12);
        // A continuous knee rounds the noise transition. Keep immediate
        // access to rising transients, even after long silent passages.
        const excess = Math.max(0, 1 - sensitivity * ratio);
        const speech = excess ** 2 / (excess ** 2 + rejection * ratio ** 2);
        const target = floor + (1 - floor) * speech;
        gain[k] += (target > gain[k] ? open : close) * (target - gain[k]);
      }
      for (let k = 0; k < bins; k++) {
        const mean =
          (gain[k ? k - 1 : k] + 2 * gain[k] + gain[k + 1 < bins ? k + 1 : k]) /
          4;
        weights[base + k] = Math.max(gain[k], mean);
      }
    }
    history.set(weights.subarray((frames - 3) * bins, frames * bins));
    array(mask, frames * 1024).fill(1);
    return spectra.map((spectrum) => {
      const spec = array(spectrum, frames * bins * 2);
      for (let i = 0; i < frames * bins; i++) {
        spec[2 * i] *= weights[i];
        spec[2 * i + 1] *= weights[i];
      }
      d.reconstruct(spectrum, mask, frames, samples);
      return array(samples, margin + length).slice(margin);
    });
  }
  return { profile, process };
}

function outputStage(
  rate,
  channels,
  { highpass, compression, gainDb, gateDb, mix },
  polish,
) {
  // Butterworth high-pass in transposed direct form II. Filter state is
  // independent per channel, while gain reduction is linked for stereo.
  const k = Math.tan((Math.PI * highpass) / rate);
  const norm = 1 / (1 + Math.SQRT2 * k + k * k);
  const a1 = 2 * (k * k - 1) * norm;
  const a2 = (1 - Math.SQRT2 * k + k * k) * norm;
  const z1 = new Float64Array(channels),
    z2 = new Float64Array(channels);
  const time = (seconds) => 1 - Math.exp(-1 / (seconds * rate));
  const attack = time(0.008),
    release = time(0.14);
  const step = Math.max(1, Math.round(rate / 1000));
  const trim = 10 ** (gainDb / 20);
  const threshold = 10 ** (gateDb / 10);
  const gateAttack = time(0.001),
    gateRelease = time(0.075),
    detect = time(0.003);
  const hold = Math.round(rate * 0.06);
  let gateLevel = 1,
    gatePower = 0,
    remainingHold = 0,
    isOpen = true;
  let envelope = 0,
    reduction = 1,
    increment = 0,
    remaining = 0;
  return (input, dry) => {
    for (let i = 0; i < input[0].length; i++) {
      if (highpass) {
        for (let c = 0; c < channels; c++) {
          const x = input[c][i] * norm;
          const y = x + z1[c];
          z1[c] = z2[c] - 2 * x - a1 * y;
          z2[c] = x - a2 * y;
          input[c][i] = y;
        }
      }
      if (polish) polish(input, i);
      let peak = 0;
      for (let c = 0; c < channels; c++)
        peak = Math.max(peak, Math.abs(input[c][i]));
      const power = peak * peak;
      if (gateDb > -80) {
        // Reopen at the selected RMS threshold, then hold through breath
        // pauses and release only after falling a further 4 dB.
        gatePower += detect * (power - gatePower);
        if (gatePower >= threshold) {
          isOpen = true;
          remainingHold = hold;
        } else if (remainingHold > 0) remainingHold--;
        else if (gatePower < threshold * 0.398) isOpen = false;
        gateLevel += isOpen
          ? gateAttack * (1 - gateLevel)
          : gateRelease * (0.01585 - gateLevel);
      }
      if (compression) {
        envelope += (power - envelope) * (power > envelope ? attack : release);
        if (!remaining) {
          const target = Math.max(1, envelope / 0.01) ** (-0.4 * compression);
          increment = (target - reduction) / step;
          remaining = step;
        }
        reduction += increment;
        remaining--;
      }
      const level = trim * reduction * gateLevel;
      for (let c = 0; c < channels; c++)
        input[c][i] = dry[c][i] * (1 - mix) + input[c][i] * level * mix;
    }
  };
}

// A stereo-linked lookahead limiter protects both the wet and blended signal.
// Carry just the final two milliseconds until the next block arrives. Flush
// the exact tail once, without inserting silence or shifting any sample.
function limiter(rate, writer) {
  const ahead = Math.ceil(rate * 0.002);
  const release = 1 - Math.exp(-1 / (rate * 0.065));
  let tail,
    level = 1;
  return (input, last) => {
    const offset = tail?.[0].length ?? 0;
    const n = input[0].length + offset;
    const count = last ? n : Math.max(0, n - ahead);
    const planes = input.map((x, c) => {
      if (!offset) return x;
      const out = new Float32Array(n);
      out.set(tail[c]);
      out.set(x, offset);
      return out;
    });
    const limit = new Float32Array(n);
    let next = 1;
    for (let i = n - 1; i >= 0; i--) {
      const peak = Math.max(
        Math.abs(planes[0][i]),
        planes.length === 2 ? Math.abs(planes[1][i]) : 0,
      );
      next = Math.min(1, next + 1 / ahead, 0.995 / Math.max(peak, 1e-12));
      limit[i] = next;
    }
    for (let i = 0; i < count; i++) {
      level = Math.min(limit[i], level + release * (1 - level));
      for (let c = 0; c < planes.length; c++) planes[c][i] *= level;
    }
    tail = planes.map((x) => x.slice(count));
    if (count) writer.write(planes.map((x) => x.subarray(0, count)));
  };
}

export async function repair(
  track,
  settings = {},
  progress = () => {},
  wasmDsp,
  checkpoint,
) {
  const { blob, meta } = track;
  const { rate, channels, frames } = meta;
  // Saved projects without a mode should retain the offline spectral path.
  const values = {
    mode: "spectral",
    denoise: 0.55,
    highpass: 80,
    compression: 0.35,
    gainDb: 0,
    mix: 1,
    gateDb: -80,
    ...(settings.mode === "neural" ? repairPresets.Speech : {}),
    ...(settings.mode === "studio" ? studioDefaults : {}),
    ...settings,
  };
  if (!["neural", "spectral", "studio"].includes(values.mode))
    throw Error("Choose a valid repair mode.");
  const studio = values.mode === "studio";
  const options = {};
  for (const [name, min, max] of [
    ["denoise", 0, 1],
    ["highpass", 0, 250],
    ["compression", 0, 1],
    ["gainDb", -24, 18],
    ["mix", 0, 1],
    ["gateDb", -80, -18],
    ...(studio ? ["warmth","clarity","deEss","room","leveling"].map(k=>[k,0,1]) : []),
  ]) {
    if (!Number.isFinite(values[name]))
      throw Error("Check the audio repair settings.");
    options[name] = clamp(values[name], min, max);
  }
  const { denoise, highpass, compression, gainDb, mix, gateDb } = options;
  if (
    !mix ||
    (!studio && !denoise && !highpass && !compression && !gainDb && gateDb === -80)
  )
    return [{ name: "Original audio", blob }];
  pcmHeader(rate, channels, frames);
  const writer = new WaveWriter(rate, channels);
  const polish = studio ? studioStage(rate, channels, options) : null;
  const shape = outputStage(rate, channels, options, polish);
  const write = limiter(rate, writer);
  if ((studio || values.mode === "neural") && denoise) {
    const { speechBlocks } = await import("./denoise.js");
    for await (const { dry, wet, end } of speechBlocks(track, progress, studio)) {
      await checkpoint?.(end / frames);
      if (denoise < 1)
        for (let c = 0; c < channels; c++)
          for (let i = 0; i < wet[c].length; i++)
            wet[c][i] = dry[c][i] + denoise * (wet[c][i] - dry[c][i]);
      shape(wet, dry);
      write(wet, end === frames);
      progress(studio ? "Studio Voice · enhancing speech" : "GTCRN · enhancing speech", end / frames);
    }
  } else {
    let filter;
    if (denoise) {
      progress("WASM · measuring background noise", 0);
      filter = spectralFilter(await wasmDsp(), meta, denoise);
      await filter.profile(track);
    }
    for (let start = 0; start < frames; start += block) {
      await checkpoint?.(start / frames);
      const n = Math.min(block, frames - start);
      const from = filter ? Math.max(0, start - margin) : start;
      const end = filter ? Math.min(frames, start + n + margin) : start + n;
      const input = await readFrames(blob, meta, from, end - from);
      const dry = input.map((x) => x.subarray(start - from, start - from + n));
      const output = filter
        ? filter.process(input, start ? 0 : margin, n, start === 0)
        : dry.map((x) => x.slice());
      shape(output, dry);
      write(output, start + n === frames);
      progress(studio ? "Studio Voice · shaping speech" : "Cleaning the recording", (start + n) / frames);
    }
  }
  if (writer.frames !== frames)
    throw Error("The audio repair output is incomplete.");
  return [{ name: studio ? "Studio Voice" : "Cleaned audio", blob: writer.finish() }];
}
