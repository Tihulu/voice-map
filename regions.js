import { flatten } from "./arrangement.js";
import { MIX_RATE } from "./media.js";

// All timeline intervals are half-open in seconds. A source may be referenced
// by many clips, each with a separate [first, last) window in source frames.
const finish = c => c.start + (c.last - c.first) / c.meta.rate;
const day = 86400;
export function describeRegion(track, range, selectedClipId) {
  if (!track?.clips) throw Error("Choose an audio track.");
  if (range == null) {
    const clip = track.clips.find(c => c.id === selectedClipId);
    if (!clip) throw Error("Select a clip or drag a range on the ruler.");
    range = { from: clip.start, to: finish(clip) };
  }
  const { from, to } = range;
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from || to > day)
    throw Error("Choose a positive region within the first 24 hours.");
  return { from, to };
}

// A background edit must never overwrite a later trim, move or new recording.
// History snapshots share immutable assets but clone clip and track objects.
const editKeys = ["id", "start", "first", "last", "blob"];
const formatKeys = ["offset", "frames", "rate", "align", "channels", "bits", "type", "container", "bigEndian"];
export function snapshotRegion(track, range) {
  const { from, to } = describeRegion(track, range);
  return {
    id: track.id, from, to,
    clips: track.clips.map(({ id, start, first, last, blob, meta }) =>
      ({ id, start, first, last, blob, meta: { ...meta } })),
  };
}
export function sameRegion(track, snapshot) {
  return !!track && !!snapshot && track.id === snapshot.id &&
    track.clips.length === snapshot.clips.length &&
    track.clips.every((c, i) => {
      const was = snapshot.clips[i];
      return editKeys.every(k => c[k] === was[k]) &&
        formatKeys.every(k => c.meta[k] === was.meta[k]);
    });
}

// Round inward at each clip's own sample rate. Tolerate subtraction noise
// near exact frame boundaries, including late in day-long sessions.
const down = frames => Math.floor(frames + 0.00001);
const up = frames => Math.ceil(frames - 0.00001);
function slice(c, from, to) {
  const rate = c.meta.rate;
  const first = Math.max(c.first, c.first + up((from - c.start) * rate));
  const last = Math.min(c.last, c.first + down((to - c.start) * rate));
  if (last <= first) return null;
  return { ...c, first, last, start: c.start + (first - c.first) / rate };
}

function applyTake(track, range, take, repeat) {
  const { from, to } = describeRegion(track, range);
  const { blob, meta, peaks, name, first = 0, last = meta?.frames } = take;
  if (!blob?.size || !Number.isFinite(meta?.rate) || meta.rate <= 0 ||
      !Number.isSafeInteger(meta.frames) || !Number.isSafeInteger(first) ||
      !Number.isSafeInteger(last) || first < 0 || last > meta.frames || first >= last)
    throw Error("Choose a valid audio take.");
  const available = down((to - from) * meta.rate), size = last - first;
  if (available < 1) throw Error("The selection is shorter than one sample.");
  const count = repeat ? Math.ceil(available / size) : 1;
  if (count > 256) throw Error("A project supports up to 256 regions.");
  const clips = [];
  for (const c of track.clips) {
    if (finish(c) <= from || c.start >= to) {
      clips.push(c);
      continue;
    }
    const before = slice(c, c.start, from);
    const after = slice(c, to, finish(c));
    if (before) clips.push(before);
    if (after) {
      if (before) after.id = crypto.randomUUID();
      clips.push(after);
    }
  }
  // The replacement never ripples later material. A shorter take leaves a gap.
  if (clips.length + count > 256) throw Error("A project supports up to 256 regions.");
  const inserted = Array.from({ length: count }, (_, i) => ({
    id: crypto.randomUUID(), name: String(name || "Take").slice(0, 100),
    start: from + (i * size) / meta.rate, first,
    last: first + Math.min(size, available - i * size), blob, meta, peaks,
  }));
  track.clips = clips.concat(inserted).sort((a, b) => a.start - b.start);
  return inserted[0];
}

export function replaceRegion(track, range, take) {
  return applyTake(track, range, take, false);
}

export function repeatRegion(track, range, clip) {
  return applyTake(track, range, clip, true);
}

// Isolate the chosen track before the mixer, retaining gaps on its timeline.
// Only trimmed source byte ranges are read by mixdown(plan, 0, length).
export function contextPlan(track, range) {
  const { from, to } = describeRegion(track, range);
  const span = to - from;
  if (span > 600) throw Error("Choose a region of at most 10 minutes.");
  const length = Math.min(600, Math.max(10, up((span + 10) * MIX_RATE) / MIX_RATE));
  const tail = Math.max(to, ...track.clips.map(finish));
  const origin = Math.max(0, Math.min(from - (length - span) / 2, tail - length, day - length));
  const clips = [];
  for (const c of track.clips) {
    if (finish(c) <= origin || c.start >= origin + length) continue;
    const part = slice(c, origin, origin + length);
    if (part) {
      part.start = Math.max(0, part.start - origin);
      clips.push(part);
    }
  }
  if (!clips.length) throw Error("Choose a region closer to audio on this track.");
  const plan = flatten([{ clips, gain: 0, pan: 0, mute: false, solo: false }]);
  return { plan, origin, start: from - origin, end: Math.min(length, to - origin), length };
}
