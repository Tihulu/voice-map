import { clamp, readFrames } from "./media.js";

// Type 0 MIDI. Absolute sample positions determine each timestamp, so a
// long recording does not accumulate a per-note rounding error.
function noteWriter(bpm, program, offset) {
  const ticks = 480;
  const tempo = Math.round(60000000 / bpm);
  const position = (seconds) =>
    Math.round(((seconds + offset) * ticks * 1000000) / tempo);
  const chunks = [];
  const rows = ["start_seconds,end_seconds,midi_note,amplitude\r\n"];
  let events = [
    0,
    0xff,
    0x51,
    3,
    tempo >> 16,
    (tempo >> 8) & 255,
    tempo & 255,
    0,
    0xc0,
    program,
  ];
  let count = 0,
    last = 0,
    bytes = 0,
    lines = "";
  function flush() {
    bytes += events.length;
    chunks.push(Uint8Array.from(events));
    rows.push(lines);
    events = [];
    lines = "";
  }
  function delta(n) {
    // Split very long silences into empty text events within the MIDI limit.
    while (n > 0x0fffffff) {
      events.push(0xff, 0xff, 0xff, 0x7f, 0xff, 0x01, 0);
      n -= 0x0fffffff;
    }
    if (n >= 1 << 21) events.push(0x80 | (n >> 21));
    if (n >= 1 << 14) events.push(0x80 | ((n >> 14) & 127));
    if (n >= 1 << 7) events.push(0x80 | ((n >> 7) & 127));
    events.push(n & 127);
  }
  function add(note, start, end, amplitude) {
    const on = Math.max(last, position(start));
    const off = Math.max(on + 1, position(end));
    delta(on - last);
    events.push(
      0x90,
      note,
      clamp(Math.round(127 * Math.sqrt(amplitude)), 1, 127),
    );
    delta(off - on);
    events.push(0x80, note, 0);
    last = off;
    lines +=
      [
        (start + offset).toFixed(5),
        (end + offset).toFixed(5),
        note,
        amplitude.toFixed(5),
      ].join(",") + "\r\n";
    count++;
    if (count % 1024 === 0) flush();
  }
  function finish() {
    if (!count)
      throw Error(
        "No steady pitches found. Try a solo track or a lower confidence threshold.",
      );
    events.push(0, 0xff, 0x2f, 0);
    flush();
    const header = new Uint8Array([
      0x4d,
      0x54,
      0x68,
      0x64,
      0,
      0,
      0,
      6,
      0,
      0,
      0,
      1,
      ticks >> 8,
      ticks & 255,
      0x4d,
      0x54,
      0x72,
      0x6b,
      0,
      0,
      0,
      0,
    ]);
    new DataView(header.buffer).setUint32(18, bytes);
    return [
      {
        name: "Notes.mid",
        blob: new Blob([header, ...chunks], { type: "audio/midi" }),
        count,
      },
      { name: "Notes.csv", blob: new Blob(rows, { type: "text/csv" }), count },
    ];
  }
  return { add, finish };
}

// YIN's cumulative mean normalized difference rejects aperiodic frames.
// Pick the first strong minimum rather than a later multiple of the period.
function pitchDetector(rate, confidence) {
  const low = Math.max(2, Math.floor(rate / 1600));
  const high = Math.ceil(rate / 35);
  const difference = new Float64Array(high + 2);
  function detect(input, start) {
    let squares = 0,
      mean = 0;
    for (let i = 0; i < high; i++) {
      const sample = input[start + i];
      squares += sample * sample;
      mean += sample;
    }
    const power = squares / high - (mean / high) ** 2;
    if (power < 1e-6) return null;
    let accumulated = 0;
    for (let lag = 1; lag <= high + 1; lag++) {
      let sum = 0;
      for (let i = start; i < start + high; i++) {
        const d = input[i] - input[i + lag];
        sum += d * d;
      }
      accumulated += sum;
      difference[lag] = accumulated ? (lag * sum) / accumulated : 1;
      const center = lag - 1;
      if (center < low || difference[center] > 1 - confidence) continue;
      const left = difference[center - 1],
        mid = difference[center],
        right = difference[lag];
      if (mid > left || mid >= right) continue;
      const correction = clamp(
        (left - right) / (2 * (left - 2 * mid + right)),
        -0.5,
        0.5,
      );
      const frequency = rate / (center + correction);
      if (frequency < 35 || frequency > 1600) continue;
      return {
        pitch: 69 + 12 * Math.log2(frequency / 440),
        amplitude: Math.min(1, Math.sqrt(2 * power)),
      };
    }
    return null;
  }
  return { detect, radius: high + 1 };
}

function segmentNotes(minimum, writer) {
  let active, candidate;
  function end() {
    if (active && active.until - active.start + 1e-8 >= minimum)
      writer.add(active.note, active.start, active.until, active.amplitude);
    active = null;
  }
  function push(frame, time, until) {
    // Small vibrato around a semitone boundary should not retrigger the key.
    if (active && frame && Math.abs(frame.pitch - active.note) < 0.65) {
      active.until = until;
      active.amplitude = Math.max(active.amplitude, frame.amplitude);
      candidate = null;
      return;
    }
    if (frame) {
      const note = Math.round(frame.pitch);
      if (!candidate || candidate.note !== note)
        candidate = { note, start: time, amplitude: 0 };
      candidate.until = until;
      candidate.amplitude = Math.max(candidate.amplitude, frame.amplitude);
      if (until - candidate.start >= 0.02 - 1e-8) {
        end();
        active = candidate;
        candidate = null;
      }
    } else candidate = null;
    if (active && until - active.until >= 0.03 - 1e-8) end();
  }
  return { push, end };
}

export async function transcribe(track, settings = {}, progress = () => {}) {
  const {
    confidence = 0.8,
    minimumMs = 80,
    program = 0,
    bpm = 120,
    offset = 0,
  } = settings;
  if (
    ![confidence, minimumMs, program, bpm, offset].every(Number.isFinite) ||
    confidence < 0.5 ||
    confidence > 0.99 ||
    minimumMs < 30 ||
    minimumMs > 1000 ||
    !Number.isInteger(program) ||
    program < 0 ||
    program > 127 ||
    bpm < 30 ||
    bpm > 300 ||
    offset < 0 ||
    offset > 86400
  )
    throw Error("Check the MIDI transcription settings.");
  const { blob, meta } = track;
  const { frames, rate, channels } = meta;
  const writer = noteWriter(bpm, program, offset);
  const notes = segmentNotes(minimumMs / 1000, writer);
  const factor = Math.max(1, Math.floor(rate / 8000));
  const analysisRate = rate / factor;
  const detector = pitchDetector(analysisRate, confidence);
  const length = Math.ceil(frames / factor);
  // Positions below are in decimated samples. The last window in each
  // block reads its right context directly from the next part of the WAV.
  const step = Math.round(analysisRate * 0.01);
  const chunk = 200 * step;
  const seconds = frames / rate;
  const radius = detector.radius;
  for (let first = 0; first < length; first += chunk) {
    const last = Math.min(first + chunk, length);
    const from = Math.max(0, first - radius);
    const to = Math.min(length, last + radius);
    const input = await readFrames(
      blob,
      meta,
      from * factor,
      Math.min(to * factor, frames) - from * factor,
    );
    const signal = new Float32Array(Math.max(2 * radius, to - from));
    // Box filtering before decimation suppresses out-of-band noise.
    for (let i = 0; i < to - from; i++) {
      const start = i * factor;
      const end = Math.min(start + factor, input[0].length);
      let sum = 0;
      for (let j = start; j < end; j++)
        sum += channels === 2 ? (input[0][j] + input[1][j]) / 2 : input[0][j];
      signal[i] = sum / (end - start);
    }
    for (let position = first; position < last; position += step) {
      const start = clamp(
        position - from - radius,
        0,
        signal.length - 2 * radius,
      );
      const frame = detector.detect(signal, start);
      notes.push(
        frame,
        position / analysisRate,
        Math.min(seconds, (position + step) / analysisRate),
      );
    }
    progress("Tracking solo pitches", last / length);
  }
  notes.end();
  return writer.finish();
}
