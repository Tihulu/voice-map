import { WaveWriter, pcmHeader } from "./media.js";

export const stemNames = ["Vocals", "Drums", "Bass", "Other"];

export function stemPlan(settings = {}) {
  const { mode = "auto", selected = stemNames, combine = false } = settings;
  const vocals = { name: "Vocals", parts: ["Vocals"] };
  const backing = { name: "Instrumental", parts: stemNames.slice(1) };
  if (mode === "pair") return [vocals, backing];
  if (mode === "voice") return [vocals];
  if (mode === "instrumental") return [backing];
  if (mode !== "custom" && mode !== "auto")
    throw Error("Choose a separation mode.");
  const parts = mode === "auto"
    ? stemNames
    : stemNames.filter((name) => selected.includes(name));
  if (!parts.length) throw Error("Select at least one stem.");
  if (mode === "custom" && combine && parts.length > 1)
    return [{ name: parts.join(" + "), parts }];
  return parts.map((name) => ({ name, parts: [name] }));
}

const rate = 44100;
const bins = 512 * 1024;
const windowLength = bins + 3072;
const margin = 32 * 1024;
const stride = bins - 2 * margin;

// Compare waveform energy in quarter-second intervals. The absolute floor
// rejects near-silence. Relative thresholds reject low-level model leakage.
// A short prominent passage can qualify even in a multi-hour recording.
export function hasSignal(input, planes, offset = 0) {
  const length = planes[0].length;
  const step = rate / 4;
  let total = 0, signal = 0, prominent = 0, sustained = 0;
  for (let start = 0; start < length; start += step) {
    const end = Math.min(length, start + step);
    let mix = 0, energy = 0;
    for (let c = 0; c < planes.length; c++) {
      const source = input[c], x = planes[c];
      for (let i = start; i < end; i++) {
        mix += source[i + offset] ** 2;
        energy += x[i] ** 2;
      }
    }
    const n = end - start;
    const floor = 1e-8 * n * planes.length;
    if (mix < floor) continue;
    total += mix;
    if (energy < floor) continue;
    signal += energy;
    if (energy > mix * 0.04) prominent += n;
    if (energy > mix * 0.01) sustained += n;
  }
  return signal > total * 0.01 || prominent >= rate / 2 || sustained >= rate * 2;
}

// Reuse one immutable block for silence. While an automatic lane has not
// qualified, retain at most its most recent window as pre-roll. Custom lanes
// always keep the full signal, including very quiet intros.
class StemWriter extends WaveWriter {
  pending = null;

  constructor(channels, automatic, blank) {
    super(rate, channels);
    this.active = !automatic;
    this.blank = blank;
  }

  append(input, count, planes = null) {
    if (planes && !this.active) this.active = hasSignal(input, planes, margin);
    if (this.pending) {
      if (this.active) this.write(this.pending);
      else this.silence(this.pending[0].length);
      this.pending = null;
    }
    if (!planes) this.silence(count);
    else if (this.active) this.write(planes);
    else this.pending = planes;
  }

  silence(n) {
    const bytes = n * this.channels * 3;
    this.pieces.push(n === stride ? this.blank : this.blank.slice(0, bytes));
    this.frames += n;
  }
}

function silent(input, count) {
  for (const x of input) {
    for (let i = margin; i < margin + count; i++)
      if (x[i] !== 0) return false;
  }
  return true;
}

function analysis(dsp, channels, routes) {
  const spectra = Array.from({ length: channels }, () => dsp.alloc(512 * 4098));
  const wave = dsp.alloc(windowLength), bp = dsp.alloc(bins);
  const magnitude = new Float32Array(2 * bins);
  const denominator = new Float32Array(2 * bins);
  const masks = routes.map(() => new Float32Array(2 * bins));

  function prepare(input) {
    for (let c = 0; c < channels; c++) {
      dsp.array(wave, windowLength).set(input[c]);
      dsp.d.analyse(wave, 512, spectra[c], bp);
      magnitude.set(dsp.array(bp, bins), c * bins);
    }
    // The pinned stereo model requires two inputs even for one microphone.
    if (channels === 1) magnitude.copyWithin(bins, 0, bins);
    denominator.fill(1e-10);
    for (let k = 0; k < routes.length; k++)
      masks[k].fill(routes[k].parts.length * 2.5e-11);
    return magnitude;
  }

  function accumulate(name, prediction) {
    if (prediction.length !== denominator.length)
      throw Error("Unexpected output size from the " + name + " model.");
    const destination = masks[routes.findIndex((r) => r.parts.includes(name))];
    for (let j = 0; j < prediction.length; j++) {
      const power = prediction[j] * prediction[j];
      denominator[j] += power;
      if (destination) destination[j] += power;
    }
  }

  function synthesize(index, count) {
    const numerator = masks[index], planes = [];
    for (let c = 0; c < channels; c++) {
      const mask = dsp.array(bp, bins);
      for (let i = 0; i < bins; i++) {
        const j = c * bins + i;
        mask[i] = numerator[j] / denominator[j];
        // Average the normalized masks before the single mono inverse FFT.
        if (channels === 1)
          mask[i] = (mask[i] + numerator[i + bins] / denominator[i + bins]) * 0.5;
      }
      dsp.d.reconstruct(spectra[c], bp, 512, wave);
      planes.push(dsp.array(wave, windowLength).slice(margin, margin + count));
    }
    return planes;
  }
  return { prepare, accumulate, synthesize };
}

export async function separateStems(track, settings = {}, context) {
  const routes = stemPlan(settings);
  const automatic = (settings.mode ?? "auto") === "auto";
  if (routes.length === 1 && routes[0].parts.length === 4)
    return [{ name: "Full mix", blob: track.blob }];
  const { channels, frames } = track.meta;
  const total = Math.max(1, Math.round(frames * rate / track.meta.rate));
  pcmHeader(rate, channels, total); // Enforce RIFF limits before inference.
  const { network, Tensor, wasmDsp, padded, progress, checkpoint, backend } = context;
  const blank = new Blob([new Uint8Array(stride * channels * 3)]);
  const writers = routes.map(() => new StemWriter(channels, automatic, blank));
  const nets = [];
  let dsp;
  try {
    for (let pos = 0; pos < total; pos += stride) {
      await checkpoint?.(pos / total);
      const count = Math.min(stride, total - pos);
      const input = await padded(track, pos - margin, windowLength, rate);
      if (silent(input, count)) {
        for (const writer of writers) writer.append(input, count);
        progress("Preserving silent passage", (pos + count) / total);
        continue;
      }
      if (!dsp) {
        for (const name of stemNames) nets.push(await network(name));
        dsp = analysis(await wasmDsp(), channels, routes);
      }
      // All estimates contribute to the ratio denominator. Accumulate the
      // requested outputs, then dispose each tensor before the next model.
      const tensor = new Tensor("float32", dsp.prepare(input), [2, 1, 512, 1024]);
      try {
        for (let i = 0; i < nets.length; i++) {
          const fraction = (pos + count * i / nets.length) / total;
          await checkpoint?.(fraction);
          progress(backend + " · separating " + stemNames[i].toLowerCase(), fraction);
          const { y } = await nets[i].run({ x: tensor });
          try {
            dsp.accumulate(stemNames[i], y.data);
          } finally {
            y.dispose();
          }
        }
      } finally {
        tensor.dispose();
      }
      for (let i = 0; i < routes.length; i++)
        writers[i].append(input, count, dsp.synthesize(i, count));
    }
    const result = [];
    for (let i = 0; i < routes.length; i++) {
      const writer = writers[i];
      if (!writer.active) continue;
      if (writer.frames !== total) throw Error("Stem alignment changed.");
      result.push({ name: routes[i].name, blob: writer.finish() });
    }
    if (!result.length)
      throw Error("No clear stems detected. Choose a louder passage or use Custom to keep quiet parts.");
    progress("Separation complete", 1);
    return result;
  } finally {
    for (const net of nets) await net.release();
  }
}
