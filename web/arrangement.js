import { sliceAiff } from "./aiff.js";
import { pcmHeader, peakEnvelope } from "./media.js";
import { packProject, unpackProject } from "./project.js";

const uid = () => crypto.randomUUID();
const label = (name) => String(name || "Audio").slice(0, 100);

export function newTrack({
  blob, meta, peaks, name, start = 0, gain = 0, pan = 0, mute = false, solo = false, vocalMix,
}, colorIndex = 0) {
  name = label(name);
  return {
    id: uid(), name, color: colorIndex % 8, gain, pan, mute, solo, vocalMix,
    clips: [{ id: uid(), name, start, first: 0, last: meta.frames, blob, meta, peaks }],
  };
}

// Media, source metadata and peak maps are immutable and shared across edits.
export function cloneTracks(tracks) {
  return tracks.map(t => ({ ...t, clips: t.clips.map(c => ({ ...c })) }));
}

// Independent edit identities prevent a move or fill on the copy from
// targeting the source. Keep immutable blobs and peak maps shared.
export function duplicateTrack(track) {
  const [copy] = cloneTracks([track]);
  copy.id = uid();
  delete copy.vocalMix;
  copy.name = track.name.slice(0, 95).trimEnd() + " copy";
  for (const clip of copy.clips) clip.id = uid();
  return copy;
}

// An isolated bounce prints the faders even if the channel is muted in
// the live mix. Keep each clip's absolute session position and source trim.
export function channelPlan(track) {
  return flatten([{ ...track, mute: false, solo: false }]);
}

// Source boundaries are integer frames in [first, last). Only the playback
// view changes byte offsets. Trimming either edge remains reversible.
export function flatten(tracks) {
  return tracks.flatMap(({ clips, gain, pan, mute, solo, color }) =>
    clips.map(({ id, name, start, first, last, blob, meta }) => ({
      id, name, start, blob, gain, pan, mute, solo, color,
      meta: { ...meta, offset: meta.offset + first * meta.align, frames: last - first },
    })),
  );
}

export function splitClip(track, clip, timeSeconds) {
  const pos = track.clips.indexOf(clip);
  if (pos < 0 || !Number.isFinite(timeSeconds)) return null;
  const frames = Math.round((timeSeconds - clip.start) * clip.meta.rate);
  const at = clip.first + frames;
  if (at <= clip.first || at >= clip.last) return null;
  const right = { ...clip, id: uid(), first: at, start: clip.start + frames / clip.meta.rate };
  clip.last = at;
  track.clips.splice(pos + 1, 0, right);
  return right;
}

function check(ok) {
  if (!ok) throw Error("Invalid arrangement settings or clip boundaries.");
}
function tempo(bpm, meter) {
  check(Number.isFinite(bpm) && bpm >= 30 && bpm <= 300 &&
    [2,3,4,6].includes(meter));
}
function channel({ name, gain, pan, mute, solo, color, vocalMix }) {
  check(Number.isFinite(gain) && gain >= -60 && gain <= 12 &&
    Number.isFinite(pan) && pan >= -1 && pan <= 1 &&
    Number.isInteger(color) && color >= 0 && color < 8);
  const mix = { name: label(name), gain, pan, mute: !!mute, solo: !!solo, color };
  if (typeof vocalMix?.id === "string" && /^[a-f0-9-]{36}$/.test(vocalMix.id) &&
      ["lead","backing","vocal"].includes(vocalMix.role))
    mix.vocalMix = {id:vocalMix.id,role:vocalMix.role};
  return mix;
}
function bounds(first, last, frames) {
  check(Number.isInteger(first) && Number.isInteger(last) &&
    first >= 0 && first < last && last <= frames);
}

// Keep the ordinary .vmap playback rows compatible with the main editor.
// Blob parts reference the unchanged bytes, preserving float and AIFF data.
export function trimmed(clip) {
  const { blob, meta: m, first, last } = clip;
  if (first === 0 && last === m.frames) return blob;
  if (m.container) return sliceAiff(clip, first, last);
  const head = pcmHeader(m.rate, m.channels, last - first, m.bits, m.type);
  const data = blob.slice(m.offset + first * m.align, m.offset + last * m.align);
  const pad = data.size % 2;
  if (pad) new DataView(head).setUint32(4, data.size + 37, true);
  return new Blob([head, data, new Uint8Array(pad)], { type: "audio/wav" });
}

export function packArrangement(tracks, { title, bpm = 120, meter = 4 } = {}, signal) {
  signal?.throwIfAborted();
  tempo(bpm, meter);
  if (tracks.length > 256 || tracks.reduce((n, t) => n + t.clips.length, 0) > 256)
    throw Error("A Voice Map project supports up to 256 tracks and 256 clips.");
  const rows = [], renders = new Map();
  const channels = tracks.map(t => {
    const mix = channel(t);
    const clips = t.clips.map(c => {
      const { first, last, start, blob } = c;
      bounds(first, last, c.meta.frames);
      check(Number.isFinite(start) && start >= 0 && start <= 86400);
      // Repeated regions share both their full asset and their playable slice.
      if (!renders.has(blob)) renders.set(blob, new Map());
      const assets = renders.get(blob), key = first + ":" + last;
      if (!assets.has(key)) assets.set(key, trimmed(c));
      const render = assets.get(key);
      rows.push({ ...mix, start, original: render, blob: render, untrimmed: blob });
      return { name: label(c.name), first, last };
    });
    return { ...mix, clips };
  });
  return packProject(title, rows, undefined, { version: 1, bpm, meter, channels });
}

export async function unpackArrangement(file, signal) {
  const { title, tracks: rows, arrangement: a } =
    await unpackProject(file, { arrange: true, signal });
  let tracks, bpm = 120, meter = 4;
  if (a === undefined) {
    // An ordinary editor project imports its current renders, not raw takes.
    tracks = rows.map(t => newTrack(t, t.color));
  } else {
    check(a?.version === 1 && Array.isArray(a.channels) && a.channels.length <= 256);
    ({ bpm, meter } = a);
    tempo(bpm, meter);
    let next = 0;
    tracks = a.channels.map(t => {
      check(Array.isArray(t?.clips) && t.clips.length <= rows.length - next);
      const mix = channel(t);
      const clips = t.clips.map(c => {
        const row = rows[next++], meta = row.originalMeta;
        check(c && row.meta.rate === meta.rate && row.meta.channels === meta.channels &&
          row.meta.frames === c.last - c.first);
        bounds(c.first, c.last, meta.frames);
        return {
          id: uid(), name: label(c.name), start: row.start, first: c.first, last: c.last,
          blob: row.original, meta,
        };
      });
      return { ...mix, id: uid(), clips };
    });
    check(next === rows.length);
  }
  // Validate the entire arrangement before starting any expensive reads.
  // Never run an unbounded worker pool for projects containing many assets.
  const peaks = new Map();
  for (const t of tracks) {
    for (const c of t.clips) {
      signal?.throwIfAborted();
      if (!peaks.has(c.blob))
        peaks.set(c.blob, await peakEnvelope(c.blob, c.meta, signal));
      c.peaks = peaks.get(c.blob);
    }
  }
  signal?.throwIfAborted();
  return { title, tracks, bpm, meter };
}
