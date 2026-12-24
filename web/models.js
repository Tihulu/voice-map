import { speakerModels } from "./speakers.js";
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
// Only fixed, versioned model URLs are fetched. Source media stays in this worker.
export async function weights(name, progress, asset = models[name]) {
  const [url, sha] = asset;
  let cache;
  try {
    cache = await caches.open("voice-map-verified-models-v1");
  } catch {}
  const key =
    location.protocol === "studio:"
      ? "https://voice-map.invalid/verified/" + sha
      : new URL("./weights/" + sha, location.href).href;
  const hit = await cache?.match(key);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url, {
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
      progress(`Downloading ${name} · ${(total / 1e6).toFixed(1)} MB`);
      last = Date.now();
    }
  }
  const blob = new Blob(pieces),
    bytes = await blob.arrayBuffer();
  const actual = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
  if (actual !== sha)
    throw Error(`Checksum failed for ${name}. Retry the download.`);
  try {
    await cache?.put(key, new Response(blob));
  } catch {
    /* Inference also works when durable browser storage is full. */
  }
  return new Uint8Array(bytes);
}
