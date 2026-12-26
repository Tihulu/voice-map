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
// The hop is independent of the number of bins predicted by each model.
const hop = 1024;
const windowLength = 512 * hop + 3072;
const margin = 32 * hop;
const spectrumStride = 2 * (4096 / 2 + 1); // Interleaved real and imaginary bins, including Nyquist.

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
    this.pieces.push(bytes === this.blank.size ? this.blank : this.blank.slice(0, bytes));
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

// A central voice can acquire a wandering stereo image when the two
// channel estimates disagree. Share the allocation only where both
// complex spectra show the same signal (including inverted polarity).
// Require agreement across adjacent frames as well as the current one
// so a chance phase match or an isolated attack cannot steer its peers.
function stereoLinks(left, right, width, links) {
  for (let frame = 0; frame < 512; frame++) {
    const first = Math.max(0, frame - 1) * spectrumStride;
    const last = Math.min(511, frame + 1) * spectrumStride;
    for (let k = 0; k < width; k++) {
      const i = frame * width + k;
      links[i] = 0;
      const j = frame * spectrumStride + 2*k;
      const x = left[j], y = left[j+1], u = right[j], v = right[j+1];
      const power = x*x + y*y + u*u + v*v;
      const dot = 2 * (x*u + y*v);
      if (!power || Math.abs(dot) <= 0.9 * power) continue;
      let energy = power, correlation = dot;
      for (let p = first + 2*k; p <= last + 2*k; p += spectrumStride) {
        if (p === j) continue;
        const a = left[p], b = left[p+1], c = right[p], d = right[p+1];
        correlation += 2 * (a*c + b*d);
        energy += a*a + b*b + c*c + d*d;
      }
      const similarity = Math.min(Math.abs(dot) / power, Math.abs(correlation) / energy);
      const t = Math.max(0, Math.min(1, (similarity - 0.9) / 0.095));
      links[i] = t*t*(3 - 2*t);
    }
  }
}

function analysis(dsp, channels, routes, quality) {
  const wide = quality !== "fast";
  const width = wide ? 1536 : 1024, bins = 512 * width;
  const forward = wide ? "analyse_wide" : "analyse";
  const inverse = wide ? "reconstruct_wide" : "reconstruct";
  const spectrumSize = 512 * spectrumStride;
  const spectra = Array.from({ length: channels }, () => dsp.alloc(spectrumSize));
  const wave = dsp.alloc(windowLength), bp = dsp.alloc(bins);
  const magnitude = new Float32Array(2 * bins);
  const denominator = new Float32Array(2 * bins);
  const links = channels === 2 ? new Float32Array(bins) : null;
  const masks = routes.map(() => new Float32Array(2 * bins));

  function prepare(input) {
    for (let c = 0; c < channels; c++) {
      dsp.array(wave, windowLength).set(input[c]);
      dsp.d[forward](wave, 512, spectra[c], bp);
      magnitude.set(dsp.array(bp, bins), c * bins);
    }
    // The pinned stereo model requires two inputs even for one microphone.
    if (channels === 1) magnitude.copyWithin(bins, 0, bins);
    else stereoLinks(dsp.array(spectra[0], spectrumSize), dsp.array(spectra[1], spectrumSize), width, links);
    denominator.fill(0);
    for (const mask of masks) mask.fill(0);
    return magnitude;
  }

  function accumulate(name, prediction) {
    if (prediction.length !== denominator.length)
      throw Error("Unexpected output size from the " + name + " model.");
    const destination = masks[routes.findIndex((r) => r.parts.includes(name))];
    for (let j = 0; j < prediction.length; j++) {
      // A steeper ratio pushes ambiguous energy towards the strongest
      // source. Apply it to all four estimates *before* grouping, so a
      // pair and the four individual outputs use the same allocation.
      const m = Math.abs(prediction[j]);
      const power = m * m * (quality === "strong" ? m : wide ? Math.sqrt(m) : 1);
      denominator[j] += power;
      if (!Number.isFinite(denominator[j])) throw Error("Invalid " + name + " estimate.");
      if (destination) destination[j] += power;
    }
  }

  function synthesize(index, count, offset) {
    const numerator = masks[index], planes = [];
    // A fixed additive epsilon used to copy 25% of unclassified sound
    // into every track. Keep it in Other, including the backing in a pair.
    const residual = routes[index].parts.includes("Other") ? 1 : 0;
    for (let i = 0; i < bins; i++) {
      const r = i + bins;
      const a = denominator[i], b = denominator[r];
      const shared = a + b > 0 ? (numerator[i] + numerator[r]) / (a + b) : residual;
      if (channels === 1) {
        numerator[i] = shared;
        continue;
      }
      const left = a > 0 ? numerator[i] / a : residual;
      const right = b > 0 ? numerator[r] / b : residual;
      numerator[i] = left + links[i] * (shared - left);
      numerator[r] = right + links[i] * (shared - right);
    }
    for (let c = 0; c < channels; c++) {
      dsp.array(bp, bins).set(numerator.subarray(c * bins, (c + 1) * bins));
      dsp.d[inverse](spectra[c], bp, 512, wave);
      planes.push(dsp.array(wave, windowLength).slice(offset, offset + count));
    }
    return planes;
  }
  return { width, prepare, accumulate, synthesize };
}

// Only retain the overlapping samples, never a reference to a whole window.
// All channels and outputs receive the same complementary blend.
function crossfade(planes, previous, count) {
  const tails = [];
  for (let c = 0; c < planes.length; c++) {
    const current = planes[c], last = previous?.[c];
    if (last) {
      for (let j = 0; j < last.length; j++) {
        const t = (j + 1) / (last.length + 1);
        current[j] = last[j] + (current[j] - last[j]) * t * t * (3 - 2 * t);
      }
    }
    tails.push(current.slice(count));
    planes[c] = current.subarray(0, count);
  }
  return tails;
}

// Round a complete set together to avoid leaving quantization noise in a
// quiet stem. Route the residual to the loudest estimate with headroom.
// Never put discarded instruments back into a partial or combined export.
function quantizeMix(outputs, input, count) {
  const scale = 8388608;
  const pcm = x => Math.min(scale - 1, Math.max(-scale, Math.round(x * scale)));
  const samples = new Int32Array(outputs.length);
  for (let c = 0; c < input.length; c++) {
    const planes = outputs.map(out => out[c]);
    for (let i = 0; i < count; i++) {
      let delta = pcm(input[c][margin + i]);
      for (let k = 0; k < planes.length; k++) {
        samples[k] = pcm(planes[k][i]);
        delta -= samples[k];
      }
      while (delta) {
        let best = -1;
        for (let k = 0; k < samples.length; k++) {
          if (delta > 0 ? samples[k] === scale - 1 : samples[k] === -scale) continue;
          if (best < 0 || Math.abs(samples[k]) > Math.abs(samples[best])) best = k;
        }
        // The target lies within one PCM channel, so at least one of the
        // estimates must have room in the required direction.
        if (best < 0) throw Error("Stem level could not be reconciled.");
        const next = Math.min(scale - 1, Math.max(-scale, samples[best] + delta));
        delta -= next - samples[best];
        samples[best] = next;
      }
      for (let k = 0; k < planes.length; k++) planes[k][i] = samples[k] / scale;
    }
  }
}

export async function separateStems(track, settings = {}, context) {
  const routes = stemPlan(settings);
  const quality = settings.quality ?? "fast";
  if (!["fast", "detail", "strong"].includes(quality))
    throw Error("Choose a separation quality.");
  const wide = quality !== "fast";
  // Shift the model's temporal context for the second estimate, keeping
  // both passes on the same STFT grid and leaving space for the overlap.
  const offsets = quality === "strong" ? [margin, 80 * hop] : [margin];
  const stride = (quality === "strong" ? 384 : 448) * hop;
  const tails = [];
  const automatic = (settings.mode ?? "auto") === "auto";
  const complete = routes.reduce((n, route) => n + route.parts.length, 0) === stemNames.length;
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
        tails.length = 0;
        for (const writer of writers) writer.append(input, count);
        progress("Preserving silent passage", (pos + count) / total);
        continue;
      }
      if (!dsp) {
        for (const name of stemNames) {
          await checkpoint?.(pos / total);
          nets.push(await network(name, wide));
        }
        dsp = analysis(await wasmDsp(), channels, routes, quality);
      }
      const extra = Math.min(16 * hop, total - pos - count);
      const outputs = [];
      for (const [pass, offset] of offsets.entries()) {
        const base = (pos + count * pass / offsets.length) / total;
        await checkpoint?.(base);
        const block = pass ? await padded(track, pos - offset, windowLength, rate) : input;
        const tensor = new Tensor("float32", dsp.prepare(block), [2, 1, 512, dsp.width]);
        try {
          for (let i = 0; i < nets.length; i++) {
            const fraction = base + count * i / (nets.length * offsets.length * total);
            await checkpoint?.(fraction);
            const label = offsets.length > 1 ? " · pass " + (pass + 1) + "/2" : "";
            progress(backend + label + " · separating " + stemNames[i].toLowerCase(), fraction);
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
        for (let i = 0; i < routes.length; i++) {
          const planes = dsp.synthesize(i, count + extra, offset);
          if (!pass) outputs.push(planes);
          else for (let c = 0; c < channels; c++) {
            const first = outputs[i][c], next = planes[c];
            for (let j = 0; j < first.length; j++) first[j] = (first[j] + next[j]) * 0.5;
          }
        }
      }
      for (let i = 0; i < routes.length; i++) tails[i] = crossfade(outputs[i], tails[i], count);
      if (complete) quantizeMix(outputs, input, count);
      for (let i = 0; i < routes.length; i++) writers[i].append(input, count, outputs[i]);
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
