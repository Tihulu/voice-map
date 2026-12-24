import { restoreTranscript, storeTranscript } from "./words.js";
import { inspectWave } from "./media.js";
const signature = "VMSTUDIO1\n",
  utf = new TextEncoder();
const simple = (t) => ({
  name: t.name,
  transcript: storeTranscript(t.transcript),
  start: t.start,
  gain: t.gain,
  pan: t.pan,
  mute: t.mute,
  solo: t.solo,
  pitch: t.pitch || 0,
  formants: !!t.formants,
  color: t.color,
  character: t.character ?? 1,
  rvc: t.rvc || {},
  pair: t.pair,
  batch: t.batch,
  vocalMix: t.vocalMix,
  repair: t.repair,
  studioVoice: t.studioVoice,
  tune: t.tune,
});
export function packProject(title, tracks, references = new Map(), arrangement) {
  const assets = [],
    ids = new Map();
  const id = (b) => {
    if (!ids.has(b)) {
      ids.set(b, assets.length);
      assets.push(b);
    }
    return ids.get(b);
  };
  const rows = tracks.map((t) => ({
    ...simple(t),
    source: id(t.original),
    render: id(t.blob),
    // Older editors see an ordinary playable clip. Only the arranger needs
    // access to samples beyond its trim handles.
    ...(arrangement ? { untrimmed: id(t.untrimmed) } : {}),
    ...(references.has(t.id)
      ? {
          reference: id(references.get(t.id).blob),
          referenceName: references.get(t.id).name,
        }
      : {}),
  }));
  const json = utf.encode(
    JSON.stringify({
      version: 1,
      title,
      arrangement,
      tracks: rows,
      bytes: assets.map((b) => b.size),
    }),
  );
  if (json.length > 32e6) throw Error('This project has too much transcript data. Export separate projects.');
  const h = new DataView(new ArrayBuffer(4));
  h.setUint32(0, json.length, true);
  return new Blob([signature, h, json, ...assets], {
    type: "application/octet-stream",
  });
}
export async function unpackProject(file, { arrange = false, signal } = {}) {
  signal?.throwIfAborted();
  const header = await file.slice(0, 14).arrayBuffer();
  if (
    header.byteLength < 14 ||
    new TextDecoder().decode(header.slice(0, 10)) !== signature
  )
    throw Error("Choose a Voice Map .vmap project.");
  const n = new DataView(header).getUint32(10, true);
  if (n > 32e6 || 14 + n > file.size) throw Error("Invalid project header.");
  const json = JSON.parse(await file.slice(14, 14 + n).text());
  if (
    json.version !== 1 ||
    !Array.isArray(json.tracks) ||
    json.tracks.length > 256 ||
    !Array.isArray(json.bytes) ||
    json.bytes.length > 768
  )
    throw Error("Unsupported project format.");
  let offset = 14 + n;
  const blobs = json.bytes.map((size) => {
    if (!Number.isSafeInteger(size) || size <= 0 || offset + size > file.size)
      throw Error("Incomplete project audio.");
    const blob = file.slice(offset, offset + size, "audio/wav");
    offset += size;
    return blob;
  });
  if (offset !== file.size) throw Error("Invalid project size.");
  const meta = [];
  for (let i = 0; i < blobs.length; i += 8) {
    signal?.throwIfAborted();
    meta.push(...await Promise.all(blobs.slice(i, i + 8).map(inspectWave)));
  }
  signal?.throwIfAborted();
  for (let i = 0; i < meta.length; i++)
    if (meta[i]?.container)
      blobs[i] = blobs[i].slice(0, blobs[i].size, "audio/aiff");
  if (meta.some((x) => !x))
    throw Error("Project contains an unsupported audio track.");
  const checked = (v, min, max) => {
    if (!Number.isFinite(v) || v < min || v > max)
      throw Error("Invalid project channel setting.");
    return v;
  };
  const arrangement = arrange ? json.arrangement : undefined;
  const tracks = json.tracks.map((t) => {
    if (
      !t ||
      (arrangement && (!Number.isInteger(t.untrimmed) || !blobs[t.untrimmed])) ||
      !Number.isInteger(t.source) ||
      !blobs[t.source] ||
      !Number.isInteger(t.render) ||
      !blobs[t.render]
    )
      throw Error("Missing track media.");
    if (
      t.reference !== undefined &&
      (!Number.isInteger(t.reference) || !blobs[t.reference])
    )
      throw Error("Missing voice reference.");
    return {
      reference:
        t.reference === undefined
          ? undefined
          : {
              blob: blobs[t.reference],
              meta: meta[t.reference],
              name: String(t.referenceName || "Voice reference").slice(0, 120),
              file: true,
            },
      id: crypto.randomUUID(),
      name: String(t.name || "Track").slice(0, 100),
      start: checked(t.start, 0, 86400),
      gain: checked(t.gain, -60, 12),
      pan: checked(t.pan, -1, 1),
      pitch: checked(t.pitch ?? 0, -25, 25),
      character: checked(t.character ?? 1, 0, 1),
      formants: !!t.formants,
      mute: !!t.mute,
      solo: !!t.solo,
      color: Number.isInteger(t.color) ? Math.abs(t.color) % 8 : 0,
      rvc: t.rvc && typeof t.rvc === "object" ? t.rvc : {},
      vocalMix: typeof t.vocalMix?.id === "string" && /^[a-f0-9-]{36}$/.test(t.vocalMix.id) &&
        ["lead","backing","vocal"].includes(t.vocalMix.role)
        ? {id:t.vocalMix.id, role:t.vocalMix.role} : undefined,
      batch: typeof t.batch === "string" ? t.batch.slice(0,40) : undefined,
      pair: typeof t.pair === "string" ? t.pair.slice(0, 40) : undefined,
      repair: t.repair && typeof t.repair === "object" ? t.repair : undefined,
      studioVoice: t.studioVoice && typeof t.studioVoice === "object" ? t.studioVoice : undefined,
      tune: t.tune && typeof t.tune === "object" ? t.tune : undefined,
      transcript: restoreTranscript(t.transcript,meta[t.render].frames/meta[t.render].rate),
      original: blobs[arrangement ? t.untrimmed : t.source],
      originalMeta: meta[arrangement ? t.untrimmed : t.source],
      blob: blobs[t.render],
      meta: meta[t.render],
    };
  });
  return {
    title: String(json.title || "Untitled session").slice(0, 100),
    tracks,
    ...(arrange ? { arrangement } : {}),
  };
}
