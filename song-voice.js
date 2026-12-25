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

// Keep the intermediate stems private until both stages have succeeded.
export async function replaceSinger(source, signal, settings, processAudio, convert) {
  signal.throwIfAborted();
  const target = singerTarget(settings);
  const stems = await processAudio({
    op: "split", track: source, settings: { mode: "pair" },
  }, signal);
  signal.throwIfAborted();
  const vocals = await checkedAudio(stems.find(x => x.name === "Vocals")?.blob, source, "vocal");
  const backing = await checkedAudio(stems.find(x => x.name === "Instrumental")?.blob, source, "instrumental");
  signal.throwIfAborted();
  const mapped = await convert(vocals, signal);
  signal.throwIfAborted();
  const voice = await checkedAudio(mapped, vocals, "converted vocal");
  signal.throwIfAborted();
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
