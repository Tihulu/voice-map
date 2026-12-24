import { inspectAiff, swapEncoding } from "./aiff.js";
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
    swapEncoding(pcm, m);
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
export async function importAudio(file, ctx) {
  if (!file.size)
    throw Error("This file is empty. Choose a recording that contains audio.");
  const meta = await inspectWave(file);
  if (meta) return { blob: file, meta };
  if (/\.(aif|aiff|aifc)$/i.test(file.name || ""))
    throw Error(
      "No AIFF header found. Make sure the file is fully downloaded and has the correct extension.",
    );
  let decoded;
  try {
    const context = typeof ctx === "function" ? ctx() : ctx;
    decoded = await context.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw Error(
      "The system decoder could not open this format. Try uncompressed AIFF or PCM WAV. For long recordings, avoid compressed files.",
    );
  }
  if (decoded.numberOfChannels > 2)
    throw Error(
      "Import mono or stereo tracks. Export multichannel files as separate stems first.",
    );
  const writer = new WaveWriter(decoded.sampleRate, decoded.numberOfChannels);
  const planes = Array.from({ length: decoded.numberOfChannels }, (_, c) =>
    decoded.getChannelData(c),
  );
  for (let i = 0; i < decoded.length; i += 65536)
    writer.write(planes.map((x) => x.subarray(i, i + 65536)));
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
export async function mixRange(tracks, first, count, rate = MIX_RATE) {
  const planes = [new Float32Array(count), new Float32Array(count)];
  const anySolo = tracks.some((t) => t.solo);
  await Promise.all(
    tracks.map(async (t) => {
      const gain = channelLevels(t, anySolo);
      if (!gain[0] && !gain[1]) return;
      const start = Math.round(t.start * rate),
        total = Math.round(duration(t) * rate);
      const a = Math.max(first, start),
        b = Math.min(first + count, start + total);
      if (b <= a) return;
      const x = await atRate(t.blob, t.meta, a - start, b - a, rate);
      for (let c = 0; c < 2; c++) {
        const ch = x[c] || x[0];
        for (let i = 0; i < ch.length; i++)
          planes[c][a - first + i] += ch[i] * gain[c];
      }
    }),
  );
  return planes;
}
export async function mixdown(tracks, from, to, onProgress, signal) {
  const first = Math.round(from * MIX_RATE),
    length = Math.round(to * MIX_RATE) - first;
  if (length <= 0) throw Error("Select audio to export.");
  pcmHeader(MIX_RATE, 2, length);
  let peak = 0;
  const block = 65536;
  // One project-wide gain preserves the fader balance and avoids clipped exports.
  for (let pos = 0; pos < length; pos += block) {
    signal?.throwIfAborted();
    const x = await mixRange(
      tracks,
      first + pos,
      Math.min(block, length - pos),
    );
    for (const ch of x)
      for (let i = 0; i < ch.length; i++)
        peak = Math.max(peak, Math.abs(ch[i]));
    onProgress?.((0.5 * (pos + block)) / length);
  }
  const scale = Math.min(1, 0.999 / Math.max(peak, 1e-12)),
    writer = new WaveWriter(MIX_RATE, 2);
  for (let pos = 0; pos < length; pos += block) {
    signal?.throwIfAborted();
    const x = await mixRange(
      tracks,
      first + pos,
      Math.min(block, length - pos),
    );
    if (scale < 1)
      for (const ch of x) for (let i = 0; i < ch.length; i++) ch[i] *= scale;
    writer.write(x);
    onProgress?.(0.5 + (0.5 * (pos + block)) / length);
  }
  return writer.finish();
}
export function formatTime(t) {
  // Compute tenths before decomposing the clock. In binary, 4.6 - 4 < 0.6.
  const ticks = Math.floor(t * 10 + 1e-8);
  return Math.floor(ticks / 600) + ":" +
    String(Math.floor(ticks / 10) % 60).padStart(2, "0") + "." + (ticks % 10);
}
