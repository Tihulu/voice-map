import { speakerModels } from "./speakers.js";
import { cacheName, modelFolder, verifyModel } from "./storage.js";
const base = "https://huggingface.co/";
const open =
  "moonbox-dev/OpenVoiceV2-ONNX/resolve/1be2e319a10a88ff2d268eb1ec2977740df729f2/int8/";
const split =
  "Best-Practice/spleeter-4stems-onnx/resolve/486643021f18a4d057d282fff1d11b89a30e9887/";
export const models = {
  ...speakerModels,
  ref: [
    base + open + "ref_encoder.onnx",
    "2e8b8b34c880b6f5759b31e7a8ee4ac0a5eeeca2362ec5d1270c10793703ad02",
  ],
  voice: [
    base + open + "converter.onnx",
    "17c254cb33ca437f192d80e3bdc9cfdde39620aeb995a472345352e393955b64",
  ],
  Vocals: [
    base + split + "vocals.fp16.onnx",
    "db47148ab1c52709ce694893f532c91abfe3edc4d46238939570e036a22878ca",
  ],
  Drums: [
    base + split + "drums.fp16.onnx",
    "7ae4002e5633634674f74dc3356d5875b0da894d59ce0f60e844bb8f9cb8aa92",
  ],
  Bass: [
    base + split + "bass.fp16.onnx",
    "ba4c4949a27222492cca49859901a873b4b71461dc48c7c5a51f93d31eb11f55",
  ],
  Other: [
    base + split + "other.fp16.onnx",
    "3cc59116cb7195946ab9596d8ca25984d09c0f8a70db8cf85d063132f97bc61d",
  ],
};
// Wide and Fast have separate file hashes, so existing Fast installs remain usable.
export const wideStems = {
  Vocals: [
    base + split + "vocals.wide.fp16.onnx",
    "13c7cd7a17d63ee8121dcb0f890ae7ff883b4e6235723a1e993fa5775924723e",
  ],
  Drums: [
    base + split + "drums.wide.fp16.onnx",
    "6249b765acde30520e9a5c0124aa0ffdae5c8615fa91da59b32653a3a5674764",
  ],
  Bass: [
    base + split + "bass.wide.fp16.onnx",
    "fa1c4ed68a97167c79908ee574ecf0bf97d667a9904a629a6103e5a63d8d4740",
  ],
  Other: [
    base + split + "other.wide.fp16.onnx",
    "3dcf5740d23f1c3c7ea925865dc5f08bc823a107b7b6257d39bbb00b4997f6c4",
  ],
};
// The same GTCRN weights used by the desktop speech restoration engine.
// https://github.com/Xiaobin-Rong/gtcrn
export const noiseModel = [
  "https://huggingface.co/OpenVoiceOS-Model-Exports/gtcrn/resolve/2b680bfb7d1a43ba99adb15c3468697699d9af03/gtcrn_simple.onnx",
  "e77603ac0c23dac3227dd2d7135b3a585cbee2679048aecfa886657d3ae1b534",
];

export const whisperFiles = {
  "tokenizer_config.json": "2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce",
  "tokenizer.json": "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
  "config.json": "2b2e4e519084e0ea028b19b153f95202735a971870d6844aa26e559edd292e94",
  "preprocessor_config.json": "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
  "generation_config.json": "68ac791fcb4999461a313472125042934656240ba1cba7d1c2627fcbb19ac24c",
  "onnx/decoder_model_merged_quantized.onnx": "6c0c125986b007d2e3734bec84c18bda0152071b90b87fadac6d7764499927a0",
  "onnx/encoder_model_quantized.onnx": "fd9d995b9dcb0520f0dbf6cf68651af639fc385f594d9d876e69ca2802dc438e"
};
export const whisperBase = "https://huggingface.co/Xenova/whisper-tiny/resolve/5332fcc35e32a33b86612b9a57a89be7906102b1/";

export function weightKey(sha) {
  return location.protocol === "studio:"
    ? "https://voice-map.invalid/verified/" + sha
    : new URL("./weights/" + sha, location.href).href;
}

// Inference can proceed in memory when the browser cache is full. Explicit
// installation, by contrast, must not report success until the write succeeds.
export async function weights(name, progress, asset = models[name], { persist = false, signal } = {}) {
  signal?.throwIfAborted();
  const [url, sha] = asset;
  const folder = await modelFolder();
  // A verified, in-memory model can still finish this render if caching
  // fails. Explicit installs must always report the failed write.
  async function cacheVerified(bytes) {
    try { await folder.writeModel(sha,bytes); }
    catch (error) {
      signal?.throwIfAborted();
      if (persist || error.name === "AbortError") throw error;
      progress?.("Using "+name+" in memory. Could not save it to the models folder.");
    }
    signal?.throwIfAborted();
  }
  if (folder) {
    progress?.("Reading " + name + " from the model folder");
    const stored = await folder.readModel(sha);
    if (stored) {
      await verifyModel(stored,sha);
      return new Uint8Array(stored.buffer,stored.byteOffset,stored.byteLength);
    }
  }
  let cache;
  try {
    cache = await caches.open(cacheName);
  } catch {}
  if (persist && !folder && !cache) throw Error("Enable browser storage or select a model folder.");
  const key = weightKey(sha);
  const hit = await cache?.match(key);
  signal?.throwIfAborted();
  if (hit) {
    const bytes=new Uint8Array(await hit.arrayBuffer());
    await verifyModel(bytes,sha);
    signal?.throwIfAborted();
    if (folder) await cacheVerified(bytes);
    return bytes;
  }
  const res = await fetch(url, {
    signal,
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (!res.ok)
    throw Error(
      `Download of ${name} failed (${res.status}). Reconnect and retry.`,
    );
  const r = res.body.getReader(),
    pieces = [];
  let total = 0,
    last = 0;
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    pieces.push(value);
    total += value.length;
    if (Date.now() - last > 300) {
      progress?.(`Downloading ${name} · ${(total / 1e6).toFixed(1)} MB`);
      last = Date.now();
    }
  }
  const blob = new Blob(pieces),
    bytes = await blob.arrayBuffer();
  await verifyModel(bytes,sha);
  signal?.throwIfAborted();
  if (folder) {
    const data=new Uint8Array(bytes);
    await cacheVerified(data);
    return data;
  }
  try {
    await cache?.put(key, new Response(blob));
  } catch {
    if (persist) throw Error("Model could not be saved. Check free space or choose a model folder.");
  }
  return new Uint8Array(bytes);
}
