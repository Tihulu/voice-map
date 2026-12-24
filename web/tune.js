import { clamp, readFrames, WaveWriter } from "./media.js";

export const tunePresets = {
  soft: { strength: 0.46, retuneMs: 115, attackMs: 40, releaseMs: 95 },
  natural: { strength: 0.75, retuneMs: 65, attackMs: 20, releaseMs: 65 },
  hard: { strength: 1, retuneMs: 4, attackMs: 3, releaseMs: 20 },
};

export const scales = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  pentatonic: [0, 2, 4, 7, 9],
  minorPentatonic: [0, 3, 5, 7, 10],
};

function options(settings) {
  const values = {
    key: 0,
    scale: "chromatic",
    minHz: 65,
    maxHz: 1000,
    referenceHz: 440,
    formants: true,
    ...(Object.hasOwn(tunePresets, settings.preset)
      ? tunePresets[settings.preset]
      : tunePresets.natural),
    ...settings,
  };
  if (!Object.hasOwn(scales, values.scale))
    throw Error("Choose a tuning scale.");
  for (const [field, low, high] of [
    ["key", 0, 11],
    ["strength", 0, 1],
    ["retuneMs", 0, 300],
    ["attackMs", 0, 200],
    ["releaseMs", 0, 300],
    ["referenceHz", 415, 466],
    ["minHz", 50, 500],
    ["maxHz", 100, 1200],
  ]) {
    const n = Number(values[field]);
    if (!Number.isFinite(n))
      throw Error("Invalid tuning value for " + field + ".");
    values[field] = clamp(n, low, high);
  }
  values.key = Math.round(values.key);
  if (values.minHz >= values.maxHz)
    throw Error("The upper register limit must be above the lower limit.");
  return values;
}

// Low-pass only the analysis copy. Three cascaded box filters suppress aliases
// before decimation. Absolute decimated sample positions avoid block drift.
function decimate(samples, factor, length) {
  if (factor === 1) return samples;
  for (let pass = 0; pass < 3; pass++) {
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
      sum += samples[i];
      if (i >= factor - 1) {
        const first = i - factor + 1;
        const old = samples[first];
        samples[first] = sum / factor;
        sum -= old;
      }
    }
  }
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) out[i] = samples[i * factor];
  return out;
}

// A centered YIN difference window. Search from short lags even for a low
// register, so a high voice outside the selected range isn't read an octave down.
function detector(rate, settings) {
  const maxLag = Math.ceil(rate / settings.minHz) + 1;
  const span = Math.max(maxLag, Math.round(rate * 0.016));
  const pad = Math.ceil((span + maxLag + 2) / 2);
  const delta = new Float64Array(maxLag + 2);
  function measure(planes, center) {
    // Use the louder channel for pitch. A stereo downmix can cancel a voice.
    let power = 0,
      samples;
    for (const plane of planes) {
      let sum = 0,
        sum2 = 0;
      const start = center - Math.floor(span / 2);
      for (let i = start; i < start + span; i++) {
        const x = plane[i];
        sum += x;
        sum2 += x * x;
      }
      const variance = sum2 / span - (sum / span) ** 2;
      if (variance > power) {
        samples = plane;
        power = variance;
      }
    }
    if (power < 1e-6) return 0;
    let total = 0,
      previous = 1;
    for (let lag = 1; lag <= maxLag + 1; lag++) {
      let d = 0;
      const start = center - Math.floor((span + lag) / 2);
      for (let i = start; i < start + span; i++) {
        const e = samples[i] - samples[i + lag];
        d += e * e;
      }
      delta[lag] = d;
      total += d;
      const normalized = total ? (d * lag) / total : 1;
      if (lag > 2 && previous < 0.16 && previous < normalized) {
        const period = lag - 1;
        // Refine on the raw difference to avoid CMND's short-period bias.
        const a = delta[period - 1],
          b = delta[period],
          c = delta[period + 1];
        const offset = clamp((a - c) / (2 * (a + c - 2 * b) || 1), -0.5, 0.5);
        const hz = rate / (period + offset);
        return hz < settings.minHz || hz > settings.maxHz
          ? 0
          : 69 + 12 * Math.log2(hz / settings.referenceHz);
      }
      previous = normalized;
    }
    return 0;
  }
  return { measure, pad };
}

const hopMs = 10;
async function analyze({ blob, meta }, settings, progress) {
  const factor = Math.max(1, Math.floor(meta.rate / 9000));
  const rate = meta.rate / factor;
  const hop = (rate * hopMs) / 1000;
  const { measure, pad } = detector(rate, settings);
  const pitches = new Float32Array(Math.ceil(meta.frames / factor / hop) + 1);
  // Only the pitch contour is retained. The input may be several hours long.
  const chunk = 400;
  for (let base = 0; base < pitches.length; base += chunk) {
    const stop = Math.min(base + chunk, pitches.length);
    const first = Math.max(0, Math.round(base * hop) - pad);
    const n = Math.round((stop - 1) * hop) + pad + 1 - first;
    const planes = (
      await readFrames(
        blob,
        meta,
        first * factor,
        n * factor + 3 * (factor - 1),
      )
    ).map((x) => decimate(x, factor, n));
    for (let i = base; i < stop; i++) {
      const center = Math.round(i * hop) - first;
      if (center >= pad) pitches[i] = measure(planes, center);
    }
    progress("Tracking vocal pitch", (0.4 * stop) / pitches.length);
  }
  return pitches;
}

function nearest(pitch, settings, last) {
  let target = last;
  // A small hysteresis band stops rapid switching near the midpoint.
  let distance = last ? Math.abs(pitch - last) - 0.1 : Infinity;
  for (const interval of scales[settings.scale]) {
    const root = settings.key + interval;
    const candidate = root + 12 * Math.round((pitch - root) / 12);
    const diff = Math.abs(pitch - candidate);
    if (diff < distance) {
      distance = diff;
      target = candidate;
    }
  }
  return target;
}

// Average a linear ramp over each hop, including ramps shorter than a hop.
function ramp(frame, duration) {
  const ms = frame * hopMs;
  if (ms >= duration) return 1;
  const span = Math.min(duration - ms, hopMs);
  return 1 - (span / hopMs) * (1 - (ms + span / 2) / duration);
}

// Separate pitch correction from dry/wet gain. Strength scales the frequency
// shift, never a parallel mix of two differently pitched copies of a vowel.
function contour(pitches, settings) {
  const shifts = new Float32Array(pitches.length);
  const wet = new Uint8Array(pitches.length);
  const speed = settings.retuneMs
    ? 1 - Math.exp(-hopMs / settings.retuneMs)
    : 1;
  let active = false;
  for (let start = 0, stop; start < pitches.length; start = stop) {
    stop = start + 1;
    if (!pitches[start]) continue;
    while (stop < pitches.length && pitches[stop]) stop++;
    if (stop - start < 3) continue;
    let target = 0,
      shift = 0;
    let previous = pitches[start],
      previous2 = previous;
    for (let i = start; i < stop; i++) {
      let pitch = pitches[i];
      if (i > start && i + 1 < stop) {
        const a = pitches[i - 1],
          b = pitches[i + 1];
        pitch = clamp(pitch, Math.min(a, b), Math.max(a, b));
      }
      // A sharp register jump starts a new pitch trajectory. Carrying the
      // previous correction through it can push the new note further off key.
      if (Math.abs(pitch - previous2) > 0.75) {
        target = 0;
        shift = 0;
      }
      previous2 = previous;
      previous = pitch;
      target = nearest(pitch, settings, target);
      const error = target - pitch;
      shift += speed * (error - shift);
      // Look ahead at the end of the phrase. Finish the release on the vowel,
      // never carry its pitch change into a breath, a fricative or a rest.
      const gain = Math.min(
        ramp(i - start, settings.attackMs),
        ramp(stop - i - 1, settings.releaseMs),
      );
      shifts[i] = shift * gain * settings.strength;
      // Fade between dry and processed samples inside the voiced region.
      if (i > start && i + 1 < stop) {
        wet[i] = 1;
        if (Math.abs(shifts[i]) > 0.003) active = true;
      }
    }
  }
  return active ? { shifts, wet } : null;
}

function sample(curve, position) {
  if (position < 0 || position >= curve.length - 1) return 0;
  const index = Math.floor(position);
  return curve[index] + (curve[index + 1] - curve[index]) * (position - index);
}

async function render({ blob, meta }, settings, curve, progress) {
  const { default: create } = await import("./vendor/stretch.mjs");
  const m = await create();
  m._main();
  const { rate, channels, frames } = meta;
  const hop = (rate * hopMs) / 1000;
  const block = Math.round(hop);
  // Keep the FFT window long enough for low registers and update the
  // transposition at each analysis hop, independently of the WAV chunk size.
  m._configure(channels, block * 12, block, 0);
  m._setFormantSemitones(0, !!settings.formants);
  m._setFormantBase(0);
  const outputDelay = m._outputLatency();
  const latency = m._inputLatency() + outputDelay;
  const ptr = m._setBuffers(channels, block);
  const writer = new WaveWriter(rate, channels);
  const chunk = block * 100;
  const report = (end) =>
    progress("WASM · correcting vocal pitch", 0.4 + 0.6 * (end / frames));
  for (let base = -latency; base < frames; base += chunk) {
    const length = Math.min(chunk, frames - base);
    const from = Math.max(0, base);
    // Keep an aligned dry copy in the same read as the look-ahead audio.
    const input = await readFrames(
      blob,
      meta,
      from,
      base + length + latency - from,
    );
    const n = base + length - from;
    // An isolated speaker lane can be mostly empty. Skip the FFT for dry
    // chunks, leaving enough room to prime the next voiced window.
    const lookAhead = Math.ceil((base + length + latency) / hop) + 1;
    if (!curve.wet.subarray(Math.floor(from / hop), lookAhead).includes(1)) {
      writer.write(input.map((x) => x.subarray(0, n)));
      m._reset();
      report(base + length);
      continue;
    }
    const output = input.map(() => new Float32Array(n));
    for (let i = 0; i < length; i += block) {
      const count = Math.min(block, length - i);
      const start = base + i - from;
      const center = base + i + outputDelay + count / 2;
      m._setTransposeSemitones(
        sample(curve.shifts, center / hop),
        Math.min(8000 / rate, 0.49),
      );
      for (let c = 0; c < channels; c++) {
        const buffer = m.exports?.memory.buffer || m.HEAP8.buffer;
        new Float32Array(buffer, ptr + 4 * c * block, count).set(
          input[c].subarray(start + latency, start + latency + count),
        );
      }
      m._process(count, count);
      const buffer = m.exports?.memory.buffer || m.HEAP8.buffer;
      for (let c = 0; c < channels; c++) {
        const tuned = new Float32Array(
          buffer,
          ptr + 4 * (channels + c) * block,
          count,
        );
        for (let j = Math.max(0, -start); j < count; j++) {
          const dry = input[c][start + j];
          const f = sample(curve.wet, (base + i + j) / hop);
          const mix = f * f * (3 - 2 * f);
          output[c][start + j] = dry + mix * (tuned[j] - dry);
        }
      }
    }
    writer.write(output);
    report(base + length);
  }
  if (writer.frames !== frames)
    throw Error("Pitch correction lost its alignment.");
  return writer.finish();
}

export async function tune(track, settings = {}, progress = () => {}) {
  const controls = options(settings);
  const dry = [{ name: "Original pitch", blob: track.blob }];
  if (!controls.strength) {
    progress("Original pitch", 1);
    return dry;
  }
  progress("Tracking vocal pitch", 0);
  const pitches = await analyze(track, controls, progress);
  const curve = contour(pitches, controls);
  if (!curve) {
    progress("No corrections needed", 1);
    return dry;
  }
  return [
    {
      name: "Tuned vocal",
      blob: await render(track, controls, curve, progress),
    },
  ];
}
