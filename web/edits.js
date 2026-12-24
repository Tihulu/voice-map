import { swapEncoding } from "./aiff.js";
import {
  atRate,
  backgroundMedia,
  clamp,
  duration,
  inspectWave,
  readFrames,
  WaveWriter,
} from "./media.js";

// Selection times are absolute on the session timeline. Round the two endpoints
// independently, so adjacent edits never duplicate or skip a sample.
export function bounds(t, range) {
  const m = t.meta,
    sample = (s) => clamp(Math.round((s - t.start) * m.rate), 0, m.frames);
  const first = range ? sample(range.from) : 0,
    last = range ? sample(range.to) : m.frames;
  if (last <= first)
    throw Error(
      "The selection misses this clip. Drag inside the waveform or clear the selection.",
    );
  return { first, last, frames: last - first, start: t.start + first / m.rate };
}
export function fits(a, b, range) {
  if (!b || a === b) return false;
  const tolerance = 1 / Math.min(a.meta.rate, b.meta.rate);
  const from = Math.max(range?.from ?? a.start, a.start),
    to = Math.min(range?.to ?? Infinity, a.start + duration(a));
  return (
    to > from &&
    from >= b.start - tolerance &&
    to <= b.start + duration(b) + tolerance
  );
}

// Keep unedited WAV and AIFF data byte-for-byte, including float recordings and metadata.
function encode(channels, m) {
  const bytes = new ArrayBuffer(channels[0].length * m.align),
    v = new DataView(bytes);
  const scale = 2 ** (m.bits - 1);
  for (let i = 0, p = 0; i < channels[0].length; i++)
    for (let c = 0; c < m.channels; c++, p += m.bits / 8) {
      const sample = channels[c][i];
      if (m.type === 3) {
        if (m.bits === 64) v.setFloat64(p, sample, true);
        else v.setFloat32(p, sample, true);
        continue;
      }
      const val = clamp(Math.round(sample * scale), -scale, scale - 1);
      if (m.bits === 8) v.setUint8(p, val + 128);
      else if (m.bits === 16) v.setInt16(p, val, true);
      else if (m.bits === 24) {
        v.setUint16(p, val & 65535, true);
        v.setInt8(p + 2, val >> 16);
      } else v.setInt32(p, val, true);
    }
  swapEncoding(new Uint8Array(bytes), m);
  return new Blob([bytes]);
}
export async function patch(t, range, action, signal, replacement, amount = 0) {
  const m = t.meta,
    { first, last, frames, start } = bounds(t, range);
  const clip = ({ blob, meta, start }) => ({ blob, meta, start });
  const edit = backgroundMedia(frames, {
    op: "patch", track: clip(t), range, action, amount,
    replacement: replacement?.meta ? clip(replacement) : replacement,
  }, signal);
  if (edit) return edit;
  let origin = 0;
  if (replacement) {
    if (!replacement.meta)
      replacement = { blob: replacement, meta: await inspectWave(replacement) };
    if (!replacement.meta) throw Error("Unsupported replacement audio.");
    if (action === "swap") {
      if (!fits(t, replacement, range))
        throw Error("The other clip must cover the selected interval.");
      origin = Math.max(0, Math.round((start - replacement.start) * m.rate));
    } else if (Math.abs(duration(replacement) - frames / m.rate) > 0.03)
      throw Error(
        "The processed audio has a different duration. The original track is unchanged.",
      );
  }
  const pieces = [t.blob.slice(0, m.offset + first * m.align)];
  const fade = Math.min(Math.round(m.rate * 0.006), Math.floor(frames / 2));
  const gain = 10 ** (amount / 20);
  for (let pos = 0; pos < frames; pos += 65536) {
    signal.throwIfAborted();
    const n = Math.min(frames - pos, 65536),
      planes = await readFrames(t.blob, m, first + pos, n);
    const target = replacement
      ? await atRate(
          replacement.blob,
          replacement.meta,
          origin + pos,
          n,
          m.rate,
        )
      : null;
    for (let i = 0; i < n; i++) {
      const k = i + pos,
        f = k / Math.max(1, frames - 1);
      // Smooth the entry/exit of every patch. Preserve alignment even for a
      // partial word swapped between channels of different sample rates.
      const ramp = fade
        ? Math.min(
            1,
            first > 0 ? k / fade : 1,
            last < m.frames ? (frames - 1 - k) / fade : 1,
          )
        : 1;
      const mix = ramp * ramp * (3 - 2 * ramp);
      for (let c = 0; c < m.channels; c++) {
        const dry = planes[c][i];
        let wet;
        if (target)
          wet =
            m.channels === 1 && target.length === 2
              ? (target[0][i] + target[1][i]) / 2
              : (target[c] || target[0])[i];
        else if (action === "silence") wet = 0;
        else if (action === "fadeIn") wet = dry * Math.sin(f * Math.PI * 0.5);
        else if (action === "fadeOut") wet = dry * Math.cos(f * Math.PI * 0.5);
        else if (action === "gain") wet = clamp(dry * gain, -1, 1);
        else throw Error("Unknown audio edit.");
        planes[c][i] = dry + (wet - dry) * mix;
      }
    }
    pieces.push(encode(planes, m));
  }
  pieces.push(t.blob.slice(m.offset + last * m.align));
  return new Blob(pieces, { type: m.container ? "audio/aiff" : "audio/wav" });
}

// Already isolated mics require no classification. Preserve every frame of both
// inputs, including simultaneous speech, leading silence and gaps between words.
export async function stereoMics({ blob, meta: m }, progress) {
  if (m.channels !== 2)
    throw Error(
      "Stereo mics requires a stereo recording with one person on each side.",
    );
  const out = [new WaveWriter(m.rate, 1), new WaveWriter(m.rate, 1)];
  for (let i = 0; i < m.frames; i += 131072) {
    const planes = await readFrames(blob, m, i, Math.min(131072, m.frames - i));
    out[0].write([planes[0]]);
    out[1].write([planes[1]]);
    if (i % 1048576 === 0)
      progress("Splitting left and right microphones", i / m.frames);
  }
  return out.map((writer, i) => ({
    name: i ? "Speaker B · Right" : "Speaker A · Left",
    blob: writer.finish(),
  }));
}
