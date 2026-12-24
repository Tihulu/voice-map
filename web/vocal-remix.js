import { clamp, duration, endTime, inspectWave, mixdown } from "./media.js";

// Keep one vocal and one backing from the same separation. Neither job
// mutates the session. A cancelled conversion must leave no partial stems.
async function aligned(blob, source, label) {
  const meta = blob instanceof Blob && await inspectWave(blob);
  if (!meta || Math.abs(meta.frames / meta.rate - duration(source)) >
      1 / source.meta.rate + 1 / meta.rate)
    throw Error(label + " is missing or out of sync. The original is unchanged.");
  return {blob, meta};
}

export async function replaceVocal(source, split, map, signal) {
  signal.throwIfAborted();
  const stems = await split(source, signal);
  signal.throwIfAborted();
  const find = name => stems?.find(part => part.name === name)?.blob;
  const vocal = await aligned(find("Vocals"), source, "The isolated vocal");
  const backing = await aligned(find("Instrumental"), source, "The backing");
  signal.throwIfAborted();
  const converted = await map(vocal, signal);
  signal.throwIfAborted();
  const lead = await aligned(converted, source, "The mapped vocal");
  return {lead, backing, vocal};
}

export function vocalRows(parts, name, target, level = 0) {
  const id = crypto.randomUUID();
  const row = (role, label, offset = 0) => {
    const suffix = " · " + label.slice(0, 68);
    return {
      name: name.slice(0, 100 - suffix.length).trimEnd() + suffix,
      blob: parts[role].blob,
      vocalMix: {id, role},
      offset,
    };
  };
  return [row("lead", "Vocal → " + target, level),
    row("backing", "Instrumental"), row("vocal", "Original vocal")];
}

export function vocalLevels(row, source) {
  const dry = row.vocalMix.role === "vocal";
  return {
    gain: clamp(source.gain + row.offset, -60, 12),
    pan: source.pan, mute: dry || source.mute, solo: !dry && source.solo,
    vocalMix: row.vocalMix,
  };
}

export function vocalPair(tracks, t) {
  const id = t.vocalMix?.id;
  if (!id) return;
  const matches = tracks.filter(x => x.vocalMix?.id === id);
  const pair = ["lead", "backing"].map(role => matches.filter(x => x.vocalMix.role === role));
  if (pair.every(rows => rows.length === 1)) return pair.flat();
}

// Render only this edited pair. Exclude the dry vocal, reference tracks,
// muted original and every other track regardless of the global solo state.
export function renderVocalMix(pair, signal, progress) {
  const start = Math.min(...pair.map(t => t.start));
  return mixdown(pair.map(t => ({...t, mute:false, solo:false})),
    start, endTime(pair), progress, signal);
}

export async function vocalPreview({lead, backing, vocal}, level, signal) {
  const pair = [lead, backing].map((p,i) => ({...p, start:0, pan:0, gain:i ? 0 : level}));
  return [
    {previewLabel:"New mix", blob:await renderVocalMix(pair, signal)},
    {previewLabel:"Vocal only", blob:lead.blob},
    {previewLabel:"Before mapping", blob:vocal.blob},
  ];
}
