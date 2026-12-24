import { WaveWriter } from "./media.js";
import { turkishReading } from "./turkish.js";
import { weights } from "./models.js";

// Voices are pinned separately. Use the actual training rate of each model.
const voiceRoot =
  "https://huggingface.co/diffusionstudio/piper-voices/resolve/840e38a7e26d813bd6221b78cfbaefa3585b3f71/";
const voices = {
  en: {
    label: "English · Lessac",
    espeak: "en-us",
    path: "en/en_US/lessac/medium/en_US-lessac-medium.onnx",
    sha: "5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f",
  },
  "en-amy": {
    label: "English · Amy",
    espeak: "en-us",
    path: "en/en_US/amy/medium/en_US-amy-medium.onnx",
    sha: "b3a6e47b57b8c7fbe6a0ce2518161a50f59a9cdd8a50835c02cb02bdd6206c18",
  },
  de: {
    label: "German · Thorsten",
    espeak: "de",
    path: "de/de_DE/thorsten/medium/de_DE-thorsten-medium.onnx",
    sha: "7e64762d8e5118bb578f2eea6207e1a35a8e0c30595010b666f983fc87bb7819",
  },
  "tr-cem": {
    label: "Turkish · Cem",
    espeak: "tr",
    rate: 24000,
    url: "https://huggingface.co/dcx514ai/piper-tr-turkish-tts-high/resolve/3e5aedb158846c9fd8f1f0f11d160b800e90328f/last.onnx",
    sha: "c4090e21a40edddb604eb7bc1083231970a90f24cbee5b0c75c819934c5fd7f4",
  },
  tr: {
    label: "Turkish · Fettah",
    espeak: "tr",
    path: "tr/tr_TR/fettah/medium/tr_TR-fettah-medium.onnx",
    sha: "5d14d5222f36aea2b8fc8dba097fcb18dcf8f5b33e5b2aa76b5e0b44602aa8d7",
  },
  "tr-fahrettin": {
    label: "Turkish · Fahrettin",
    espeak: "tr",
    path: "tr/tr_TR/fahrettin/medium/tr_TR-fahrettin-medium.onnx",
    sha: "39081c47270180e8a0dfac69b07bf329fb6d039fcc1279dbe26c2daf2848b190",
  },
};
export const narrators = Object.fromEntries(
  Object.entries(voices).map(([id, voice]) => [id, voice.label]),
);

export function narratorAsset(id) {
  if (!Object.hasOwn(voices, id)) throw Error("Choose a supported narrator.");
  const voice = voices[id];
  return [voice.url ?? voiceRoot + voice.path, voice.sha];
}

async function phonemizer(language) {
  async function asset(ext) {
    const url = new URL("./vendor/piper_phonemize." + ext, import.meta.url);
    const response = await fetch(url);
    if (!response.ok)
      throw Error("The speech engine could not load its language files.");
    return response.arrayBuffer();
  }
  const [{ default: create }, dictionaries, wasm] = await Promise.all([
    import("./vendor/piper_phonemize.mjs"),
    asset("data"),
    asset("wasm"),
  ]);
  let ids;
  const engine = await create({
    wasmBinary: new Uint8Array(wasm),
    getPreloadedPackage: () => dictionaries,
    print: (line) => {
      const row = JSON.parse(line);
      if (row.phoneme_ids?.length) ids.push(...row.phoneme_ids);
    },
  });
  return (text) => {
    ids = [];
    const result = engine.callMain([
      "-l",
      language,
      "--input",
      JSON.stringify([{ text }]),
      "--espeak_data",
      "/espeak-ng-data",
    ]);
    if (result !== 0 || !ids.length)
      throw Error("The selected voice could not read this passage.");
    return ids;
  };
}

function passages(text) {
  const parts = [];
  for (let sentence of text.trim().split(/(?<=[.!?…])\s+|[\r\n]+/u)) {
    sentence = sentence.trim();
    while (sentence.length > 240) {
      let cut = sentence.lastIndexOf(" ", 240);
      if (cut < 1) cut = 240;
      if (/[\uD800-\uDBFF]/.test(sentence[cut - 1])) cut--;
      parts.push(sentence.slice(0, cut));
      sentence = sentence.slice(cut).trim();
    }
    if (sentence) parts.push(sentence);
  }
  return parts;
}

export async function narrate(settings, progress, ort) {
  const {
    text,
    language = "en",
    speed = 1,
    sentencePause = 0.14,
    timbreVariation = 0.667,
    rhythmVariation = 0.8,
  } = settings;
  if (typeof text !== "string" || !text.trim() || text.length > 80000)
    throw Error("Enter a script of 1–80,000 characters.");
  if (!Object.hasOwn(voices, language))
    throw Error("Choose a supported narrator.");
  if (
    ![speed, sentencePause, timbreVariation, rhythmVariation].every(
      Number.isFinite,
    ) ||
    speed < 0.6 ||
    speed > 1.6 ||
    sentencePause < 0 ||
    sentencePause > 3 ||
    timbreVariation < 0 ||
    timbreVariation > 1.4 ||
    rhythmVariation < 0 ||
    rhythmVariation > 1.4
  )
    throw Error("Check reading speed, pauses and voice variation.");
  const voice = voices[language];
  const parts = passages(voice.espeak === "tr"
    ? turkishReading(text, settings.pronunciations ?? "")
    : text);
  progress("WASM · preparing " + voice.label);
  const phonemes = await phonemizer(voice.espeak);
  const model = await weights(voice.label, progress, narratorAsset(language));
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ["wasm"],
    enableCpuMemArena: false,
    enableMemPattern: false,
  });
  const rate = voice.rate ?? 22050;
  const writer = new WaveWriter(rate, 1);
  const silence = new Float32Array(Math.round(sentencePause * rate));
  const scales = new ort.Tensor(
    "float32",
    Float32Array.of(timbreVariation, 1 / speed, rhythmVariation),
    [3],
  );
  try {
    for (let i = 0; i < parts.length; i++) {
      progress(
        "Reading passage " + (i + 1) + " of " + parts.length,
        i / parts.length,
      );
      const ids = phonemes(parts[i]);
      const input = new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [
        1,
        ids.length,
      ]);
      const lengths = new ort.Tensor(
        "int64",
        BigInt64Array.of(BigInt(ids.length)),
        [1],
      );
      let output;
      try {
        ({ output } = await session.run({
          input,
          input_lengths: lengths,
          scales,
        }));
        if (!output?.data.length || !output.data.every(Number.isFinite))
          throw Error(
            "The narrator could not read this passage. Try a shorter sentence.",
          );
        if (i && silence.length) writer.write([silence]);
        writer.write([output.data]);
      } finally {
        output?.dispose();
        input.dispose();
        lengths.dispose();
      }
    }
    progress("Narration ready", 1);
    return [{ name: "Narration", blob: writer.finish() }];
  } finally {
    scales.dispose();
    await session.release();
  }
}
