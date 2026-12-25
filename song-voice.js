import { duration, inspectWave, mixdown } from "./media.js";

// Check the queued settings before downloading stem models or processing a song.
export function singerTarget({ target, character, model, settings }) {
  if (settings) {
    if (!model?.id) throw Error("Choose an installed RVC weight.");
    if (!(settings.blend > 0 && settings.character > 0))
      throw Error("Raise Voice character and the RVC blend above zero.");
    return model.name;
  }
  if (!target?.blob?.size || !target.meta?.frames)
    throw Error("Choose a reference recording or a session track first.");
  if (!(character > 0)) throw Error("Raise Voice character above zero to change the singer.");
  return target.name;
}

async function checkedAudio(blob, source, label) {
  const meta = blob?.size && await inspectWave(blob);
  if (!meta) throw Error("No usable " + label + " audio was returned.");
  // Separation, OpenVoice and RVC each round the length at their own sample rate.
  // Never stretch the backing or silently accept a truncated voice render.
  const tolerance = 1 / source.meta.rate + 1 / meta.rate;
  if (Math.abs(duration({ meta }) - duration(source)) > tolerance)
    throw Error("The " + label + " length differs from the song. Try a different voice or section.");
  return { blob, meta };
}

// Keep only the latest full separation and one short audition in memory.
// Weak keys let discarded projects release their sources and stems together.
export function createSingerCache() {
  const song = {}, excerpt = {};
  return {
    clear() {
      for (const slot of [song, excerpt]) {
        slot.data = undefined;
        slot.latest = undefined;
      }
    },
    begin(source, { original = source.blob, first, preview, device, quality = "detail" }) {
      // Preview blobs are freshly cut on each audition. Never guess where a
      // clip came from if the caller did not supply a valid frame offset.
      if (preview && (!Number.isSafeInteger(first) || first < 0)) return;
      if (!preview && original !== source.blob) return;
      const slot = preview ? excerpt : song;
      const limit = (preview ? 8 : 256) * 1024 * 1024;
      const { rate, frames, channels } = source.meta;
      const key = [device, quality, preview ? first : 0, rate, frames, channels];
      const ticket = slot.latest = Symbol();
      const previous = slot.data?.get(original);
      if (previous && key.every((v, i) => previous.key[i] === v))
        return { stems: previous.stems };
      return {
        save(vocals, backing) {
          // A clear, a newer job or a newer hit supersedes in-flight work.
          if (slot.latest !== ticket || vocals.size + backing.size > limit) return;
          const stems = [{ name: "Vocals", blob: vocals }, { name: "Instrumental", blob: backing }];
          slot.data = new WeakMap([[original, { key, stems }]]);
        },
      };
    },
  };
}

// Keep the intermediate stems private until both stages have succeeded.
export async function replaceSinger(source, signal, settings, processAudio, convert, options = {}) {
  signal.throwIfAborted();
  const target = singerTarget(settings);
  const quality = settings.quality ?? "detail";
  const entry = options.cache?.begin(source, { ...options, quality });
  if (entry?.stems) options.onReuse?.();
  const stems = entry?.stems ?? await processAudio({
    op: "split", track: source, settings: { mode: "pair", quality },
  }, signal);
  signal.throwIfAborted();
  const vocals = await checkedAudio(stems.find(x => x.name === "Vocals")?.blob, source, "vocal");
  const backing = await checkedAudio(stems.find(x => x.name === "Instrumental")?.blob, source, "instrumental");
  signal.throwIfAborted();
  const mapped = await convert(vocals, signal);
  signal.throwIfAborted();
  const voice = await checkedAudio(mapped, vocals, "converted vocal");
  signal.throwIfAborted();
  entry?.save?.(vocals.blob, backing.blob);
  return [
    { ...voice, name: "Vocals → " + target, gain: settings.vocalDb ?? 0 },
    { ...backing, name: "Instrumental" },
  ];
}

// The comparison must be independent of other tracks, including any reference
// already playing in the session.
export function singerMix(parts, source, signal, progress) {
  const tracks = parts.map(({ blob, meta, gain = 0 }) => ({
    blob, meta, start: 0, gain, pan: 0, mute: false, solo: false,
  }));
  return mixdown(tracks, 0, duration(source), progress, signal);
}
