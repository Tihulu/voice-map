import { inspectAiff, sliceAiff, swapEncoding } from "./aiff.js";
// Keep the main thread available to the transport and controls. In workers,
// Node, and for short edits, keep the direct path to avoid startup overhead.
const MediaWorker = typeof document === "undefined" ? null : globalThis.Worker;
export function backgroundMedia(frames, data, signal, progress) {
  signal?.throwIfAborted();
  if (!MediaWorker || frames < 262144) return null;
  const worker = new MediaWorker(new URL("./media-worker.js", import.meta.url), {
    type: "module",
  });
  return new Promise((resolve, reject) => {
    const stop = () => {
      worker.terminate();
      signal?.removeEventListener("abort", cancel);
    };
    const fail = (error) => {
      stop();
      reject(error);
    };
    const cancel = () => fail(signal.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    worker.onmessage = ({ data: result }) => {
      if (result.error) return fail(Error(result.error));
      if (result.progress !== undefined) {
        progress?.(result.progress);
        return;
      }
      stop();
      resolve(result.output);
    };
    worker.onerror = (e) => fail(Error(e.message || "Media worker failed."));
    worker.onmessageerror = () => fail(Error("Unable to read media result."));
    try {
      worker.postMessage(data);
    } catch (e) {
      fail(e);
    }
  });
}
// A microtask yield alone would starve clicks and playback scheduling. Avoid
// animation frames here because they stop when the user switches applications.
const yieldControl = () =>
  globalThis.scheduler?.yield?.() ?? new Promise((done) => setTimeout(done, 0));
// PCM is read by range for playback, peak generation, inference and export.
export const MIX_RATE = 44100;
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const fourCC = (v, at) =>
  String.fromCharCode(...new Uint8Array(v.buffer, v.byteOffset + at, 4));
export async function inspectWave(blob) {
  const head = new DataView(await blob.slice(0, 12).arrayBuffer());
  if (
    head.byteLength === 12 &&
    fourCC(head, 0) === "FORM" &&
    ["AIFF", "AIFC"].includes(fourCC(head, 8))
  )
    return inspectAiff(blob, head);
  if (
    head.byteLength !== 12 ||
    fourCC(head, 0) !== "RIFF" ||
    fourCC(head, 8) !== "WAVE"
  )
    return null;
  let format, data;
  for (let p = 12; p + 8 <= blob.size; ) {
    const h = new DataView(await blob.slice(p, p + 8).arrayBuffer()),
      k = fourCC(h, 0),
      size = h.getUint32(4, true),
      start = p + 8;
    if (start + size > blob.size)
      throw Error("This WAV file ends inside an audio chunk.");
    if (k === "fmt ") {
      const v = new DataView(
        await blob.slice(start, start + Math.min(size, 40)).arrayBuffer(),
      );
      if (v.byteLength < 16) throw Error("Incomplete WAV format.");
      let type = v.getUint16(0, true);
      if (type === 65534 && v.byteLength >= 40) type = v.getUint16(24, true);
      format = {
        type,
        channels: v.getUint16(2, true),
        rate: v.getUint32(4, true),
        align: v.getUint16(12, true),
        bits: v.getUint16(14, true),
      };
    } else if (k === "data") {
      data = { start, size };
    }
    if (format && data) break;
    p = start + size + (size % 2);
  }
  if (!format || !data) throw Error("Missing WAV format or audio data.");
  const { type, bits, channels, align, rate } = format;
  if (
    !(
      (type === 1 && [8, 16, 24, 32].includes(bits)) ||
      (type === 3 && [32, 64].includes(bits))
    ) ||
    channels > 2 ||
    channels < 1
  )
    return null;
  if (rate < 4000 || rate > 384000 || align !== (channels * bits) / 8)
    throw Error("Unsupported WAV channel layout or sample rate.");
  const frames = Math.floor(data.size / align);
  if (!frames) throw Error("This recording is empty.");
  return { ...format, offset: data.start, frames };
}
export async function readFrames(blob, m, start, count) {
  const n = Math.max(0, Math.min(count, m.frames - start)),
    out = Array.from({ length: m.channels }, () => new Float32Array(count));
  if (!n) return out;
  const bytes = await blob
    .slice(m.offset + start * m.align, m.offset + (start + n) * m.align)
    .arrayBuffer();
  if (m.container) swapEncoding(new Uint8Array(bytes), m);
  const v = new DataView(bytes);
  for (let i = 0, p = 0; i < n; i++)
    for (let c = 0; c < m.channels; c++, p += m.bits / 8) {
      let s;
      if (m.type === 3)
        s = m.bits === 64 ? v.getFloat64(p, true) : v.getFloat32(p, true);
      else if (m.bits === 16) s = v.getInt16(p, true) / 32768;
      else if (m.bits === 24)
        s =
          (v.getUint8(p) |
            (v.getUint8(p + 1) << 8) |
            (v.getInt8(p + 2) << 16)) /
          8388608;
      else if (m.bits === 32) s = v.getInt32(p, true) / 2147483648;
      else s = (v.getUint8(p) - 128) / 128;
      out[c][i] = Number.isFinite(s) ? s : 0;
    }
  return out;
}
// A short polyphase low-pass avoids folding sibilance into the speech band.
// Evaluate positions from the absolute sample index, including on 44.1 kHz
// files, so the dry and repaired signals never slip on a long recording.
export function resampler(sourceRate, targetRate) {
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

// Absolute sample positions keep the interpolation phase continuous across blocks.
export async function atRate(blob, m, outStart, count, rate) {
  if (rate === m.rate) return readFrames(blob, m, outStart, count);
  const ratio = m.rate / rate,
    from = Math.floor(outStart * ratio),
    end = Math.ceil((outStart + count) * ratio) + 1;
  const input = await readFrames(blob, m, from, Math.max(1, end - from));
  return input.map((x) => {
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const ix = (outStart + i) * ratio - from,
        k = Math.floor(ix),
        f = ix - k;
      out[i] = x[k] * (1 - f) + (x[k + 1] ?? x[k]) * f;
    }
    return out;
  });
}
export function pcmHeader(rate, channels, frames, bits = 24, type = 1) {
  const align = (channels * bits) / 8,
    size = frames * align;
  if (size + 36 > 0xffffffff)
    throw Error(
      "This export exceeds the 4 GB WAV limit. Export a shorter selection.",
    );
  const b = new ArrayBuffer(44),
    v = new DataView(b);
  const id = (s, p) =>
    [...s].forEach((x, i) => v.setUint8(p + i, x.charCodeAt(0)));
  id("RIFF", 0);
  v.setUint32(4, 36 + size, true);
  id("WAVE", 8);
  id("fmt ", 12);
  v.setUint32(16, 16, true);
  v.setUint16(20, type, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * align, true);
  v.setUint16(32, align, true);
  v.setUint16(34, bits, true);
  id("data", 36);
  v.setUint32(40, size, true);
  return b;
}
// Yield complete PCM frames for file output and transfers to the local RVC engine.
export async function* waveChunks({ blob, meta: m }, signal, progress) {
  const maxBytes = 4 * 1024 * 1024;
  if (!m.container) {
    for (let pos = 0; pos < blob.size; pos += maxBytes) {
      signal?.throwIfAborted();
      yield new Uint8Array(await blob.slice(pos, pos + maxBytes).arrayBuffer());
      progress?.(Math.min(1, (pos + maxBytes) / blob.size));
    }
    return;
  }
  const header = pcmHeader(m.rate, m.channels, m.frames, m.bits, m.type);
  const length = m.align * m.frames;
  if (length % 2) new DataView(header).setUint32(4, length + 37, true);
  yield new Uint8Array(header);
  const block = Math.floor(maxBytes / m.align) * m.align;
  for (let offset = 0; offset < length; offset += block) {
    signal?.throwIfAborted();
    const start = m.offset + offset;
    const pcm = new Uint8Array(
      await blob
        .slice(start, start + Math.min(block, length - offset))
        .arrayBuffer(),
    );
    // Swapping high-resolution AIFF can otherwise monopolize a whole frame.
    const step = Math.floor(524288 / m.align) * m.align;
    let deadline = performance.now() + 8;
    for (let i = 0; i < pcm.length; i += step) {
      swapEncoding(pcm.subarray(i, i + step), m);
      if (performance.now() >= deadline) {
        await yieldControl();
        deadline = performance.now() + 8;
      }
      signal?.throwIfAborted();
    }
    yield pcm;
    progress?.((offset + pcm.byteLength) / length);
  }
  if (length % 2) yield new Uint8Array(1);
}
export class WaveWriter {
  constructor(rate, channels) {
    this.rate = rate;
    this.channels = channels;
    this.frames = 0;
    this.pieces = [];
  }
  write(planes) {
    const n = planes[0].length;
    const a = new Uint8Array(n * this.channels * 3);
    for (let i = 0, p = 0; i < n; i++)
      for (let c = 0; c < this.channels; c++) {
        const x = clamp(Math.round(planes[c][i] * 8388608), -8388608, 8388607);
        a[p++] = x;
        a[p++] = x >> 8;
        a[p++] = x >> 16;
      }
    this.pieces.push(new Blob([a]));
    this.frames += n;
  }
  finish() {
    const file = new Blob(
      [pcmHeader(this.rate, this.channels, this.frames), ...this.pieces],
      { type: "audio/wav" },
    );
    this.pieces = [];
    return file;
  }
}
export async function clipPart(t, first, last, signal, keepFormat = false) {
  signal.throwIfAborted();
  if (keepFormat && t.meta.container) {
    const blob = sliceAiff(t, first, last);
    return { blob, meta: await inspectWave(blob) };
  }
  // Only pass the immutable audio and format. Project, transcript and undo
  // state must stay on the main thread, even for long selections.
  const task = backgroundMedia(last - first, {
    op: "clip", track: { blob: t.blob, meta: t.meta }, first, last,
  }, signal);
  if (task) return task;
  const writer = new WaveWriter(t.meta.rate, t.meta.channels);
  for (let i = first; i < last; i += 65536) {
    signal.throwIfAborted();
    writer.write(
      await readFrames(t.blob, t.meta, i, Math.min(last - i, 65536)),
    );
  }
  const blob = writer.finish();
  return { blob, meta: await inspectWave(blob) };
}
export async function importAudio(file, ctx, signal) {
  signal?.throwIfAborted();
  if (!file.size)
    throw Error("This file is empty. Choose a recording that contains audio.");
  const meta = await inspectWave(file);
  signal?.throwIfAborted();
  if (meta) return { blob: file, meta };
  if (/\.(aif|aiff|aifc)$/i.test(file.name || ""))
    throw Error(
      "No AIFF header found. Make sure the file is fully downloaded and has the correct extension.",
    );
  let decoded;
  try {
    const context = typeof ctx === "function" ? ctx() : ctx;
    const bytes = await file.arrayBuffer();
    signal?.throwIfAborted();
    decoded = await context.decodeAudioData(bytes);
  } catch {
    signal?.throwIfAborted();
    throw Error(
      "The system decoder could not open this format. Try uncompressed AIFF or PCM WAV. For long recordings, avoid compressed files.",
    );
  }
  signal?.throwIfAborted();
  if (decoded.numberOfChannels > 2)
    throw Error(
      "Import mono or stereo tracks. Export multichannel files as separate stems first.",
    );
  const writer = new WaveWriter(decoded.sampleRate, decoded.numberOfChannels);
  const planes = Array.from({ length: decoded.numberOfChannels }, (_, c) =>
    decoded.getChannelData(c),
  );
  let deadline = performance.now() + 8;
  for (let i = 0; i < decoded.length; i += 65536) {
    writer.write(planes.map((x) => x.subarray(i, i + 65536)));
    if (performance.now() >= deadline) {
      await yieldControl();
      signal?.throwIfAborted();
      deadline = performance.now() + 8;
    }
  }
  const blob = writer.finish();
  return { blob, meta: await inspectWave(blob) };
}
export async function peakEnvelope(
  blob,
  m,
  signal,
  previous = null,
  section = null,
  progress = null,
) {
  // Retain a high-resolution peak map for long conversations. Re-read only
  // the touched bins after a range edit. Old maps remain available to undo.
  const bins = Math.min(
    360000,
    Math.max(2048, Math.ceil((m.frames / m.rate) * 45)),
    m.frames,
  );
  const patch = previous?.length === bins && section;
  const scan = backgroundMedia(
    patch ? section.last - section.first : m.frames,
    { op: "peaks", blob, meta: m, previous: patch ? previous : null, section },
    signal,
    progress,
  );
  if (scan) return scan;
  const peaks = patch ? previous.slice() : new Float32Array(bins);
  const first = patch ? Math.floor((section.first * bins) / m.frames) : 0;
  const last = patch ? Math.ceil((section.last * bins) / m.frames) : bins;
  peaks.fill(0, first, last);
  const from = Math.ceil((first * m.frames) / bins),
    to = Math.ceil((last * m.frames) / bins);
  const step = m.frames > m.rate * 600 ? 524288 : 131072;
  let tick = 0;
  for (let start = from; start < to; start += step) {
    signal?.throwIfAborted();
    if (progress && Date.now() >= tick) {
      progress((start - from) / (to - from));
      tick = Date.now() + 150;
    }
    const count = Math.min(step, to - start),
      planes = await readFrames(blob, m, start, count);
    for (let i = 0; i < count; i++) {
      const k = Math.floor(((start + i) * bins) / m.frames);
      let h = Math.abs(planes[0][i]);
      if (m.channels > 1) h = Math.max(h, Math.abs(planes[1][i]));
      if (h > peaks[k]) peaks[k] = h;
    }
  }
  return peaks;
}
export const duration = (t) => t.meta.frames / t.meta.rate;
export const endTime = (tracks) =>
  Math.max(0, ...tracks.map((t) => t.start + duration(t)));
export function channelLevels(t, anySolo) {
  const volume = t.mute || (anySolo && !t.solo) ? 0 : 10 ** (t.gain / 20),
    pan = clamp(t.pan, -1, 1);
  return [
    volume * (pan > 0 ? Math.cos((pan * Math.PI) / 2) : 1),
    volume * (pan < 0 ? Math.cos((-pan * Math.PI) / 2) : 1),
  ];
}
export async function mixRange(tracks, first, count, rate = MIX_RATE, signal) {
  const planes = [new Float32Array(count), new Float32Array(count)];
  const anySolo = tracks.some((t) => t.solo);
  // Limit in-flight PCM to four tracks even in a large multitrack session.
  // Accumulate in project order so both passes round identically.
  for (let batch = 0; batch < tracks.length; batch += 4) {
    signal?.throwIfAborted();
    const inputs = await Promise.all(
      tracks.slice(batch, batch + 4).map(async (t) => {
        const gain = channelLevels(t, anySolo);
        if (!gain[0] && !gain[1]) return;
        const start = Math.round(t.start * rate),
          total = Math.round(duration(t) * rate);
        const a = Math.max(first, start),
          b = Math.min(first + count, start + total);
        if (b <= a) return;
        const x = await atRate(t.blob, t.meta, a - start, b - a, rate);
        return { x, a, gain };
      }),
    );
    for (const input of inputs) {
      if (!input) continue;
      const { x, a, gain } = input;
      for (let c = 0; c < 2; c++) {
        const ch = x[c] || x[0];
        for (let i = 0; i < ch.length; i++)
          planes[c][a - first + i] += ch[i] * gain[c];
      }
    }
  }
  return planes;
}
// Keep one set of fader settings for every block. Avoid copying peak maps,
// undo history, transcripts or references into the media worker.
const mixSnapshot = tracks => tracks.map(({ blob, meta, start, gain, pan, mute, solo }) =>
  ({ blob, meta, start, gain, pan, mute, solo }));
const mixBlock = 65536;
async function mixPeak(tracks, first, length, onProgress, signal) {
  let peak = 0;
  for (let pos = 0; pos < length; pos += mixBlock) {
    signal?.throwIfAborted();
    const x = await mixRange(
      tracks,
      first + pos,
      Math.min(mixBlock, length - pos),
      MIX_RATE, signal,
    );
    for (const ch of x)
      for (let i = 0; i < ch.length; i++)
        peak = Math.max(peak, Math.abs(ch[i]));
    onProgress?.(Math.min(1, (pos + mixBlock) / length));
  }
  signal?.throwIfAborted();
  return peak;
}

// Measure the actual stereo sum at the playback rate. Keep 3 dB of headroom
// on a new take without boosting quiet material or changing its stereo image.
export async function takeTrim(tracks, onProgress, signal) {
  signal?.throwIfAborted();
  const solo = tracks.some(t => t.solo);
  tracks = mixSnapshot(tracks.filter(t => !t.mute && (!solo || t.solo)));
  if (!tracks.length) return 0;
  const length = Math.max(...tracks.map(t =>
    Math.round(t.start * MIX_RATE) + Math.round(duration(t) * MIX_RATE)));
  const job = backgroundMedia(
    length * tracks.length, { op: "takeTrim", tracks }, signal, onProgress,
  );
  if (job) return job;
  const peak = await mixPeak(tracks, 0, length, onProgress, signal);
  if (!Number.isFinite(peak)) throw Error("The generated take exceeds the mixer range.");
  if (peak <= 10 ** (-3 / 20)) return 0;
  // Round down to the next fader step so the result stays below the ceiling.
  return Math.floor((-3 - 20 * Math.log10(peak)) * 10) / 10;
}

export async function mixdown(tracks, from, to, onProgress, signal) {
  const first = Math.round(from * MIX_RATE),
    length = Math.round(to * MIX_RATE) - first;
  if (length <= 0) throw Error("Select audio to export.");
  pcmHeader(MIX_RATE, 2, length);
  tracks = mixSnapshot(tracks);
  const job = backgroundMedia(
    length * tracks.length, { op: "mix", tracks, from, to }, signal, onProgress,
  );
  if (job) return job;
  // One project-wide gain preserves the fader balance and avoids clipped exports.
  const block = mixBlock;
  const peak = await mixPeak(tracks, first, length, n => onProgress?.(0.5 * n), signal);
  const scale = Math.min(1, 0.999 / Math.max(peak, 1e-12)),
    writer = new WaveWriter(MIX_RATE, 2);
  for (let pos = 0; pos < length; pos += block) {
    signal?.throwIfAborted();
    const x = await mixRange(
      tracks,
      first + pos,
      Math.min(block, length - pos),
      MIX_RATE, signal,
    );
    if (scale < 1)
      for (const ch of x) for (let i = 0; i < ch.length; i++) ch[i] *= scale;
    writer.write(x);
    onProgress?.(0.5 + 0.5 * Math.min(1, (pos + block) / length));
  }
  return writer.finish();
}
export function formatTime(t) {
  // Compute tenths before decomposing the clock. In binary, 4.6 - 4 < 0.6.
  const ticks = Math.floor(t * 10 + 1e-8);
  return Math.floor(ticks / 600) + ":" +
    String(Math.floor(ticks / 10) % 60).padStart(2, "0") + "." + (ticks % 10);
}
