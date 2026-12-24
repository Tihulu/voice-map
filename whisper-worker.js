// This worker accepts PCM buffers only. No inference API or user-provided URL.
import { weights } from "./models.js";
import { bindModelStore } from "./storage.js";
import { env, pipeline } from "./vendor/transformers.mjs";

const files = {
  "tokenizer_config.json": "2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce",
  "tokenizer.json": "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
  "config.json": "2b2e4e519084e0ea028b19b153f95202735a971870d6844aa26e559edd292e94",
  "preprocessor_config.json": "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
  "generation_config.json": "68ac791fcb4999461a313472125042934656240ba1cba7d1c2627fcbb19ac24c",
  "onnx/decoder_model_merged_quantized.onnx": "6c0c125986b007d2e3734bec84c18bda0152071b90b87fadac6d7764499927a0",
  "onnx/encoder_model_quantized.onnx": "fd9d995b9dcb0520f0dbf6cf68651af639fc385f594d9d876e69ca2802dc438e"
};
const base = "https://huggingface.co/Xenova/whisper-tiny/resolve/5332fcc35e32a33b86612b9a57a89be7906102b1/";
const assetPath = "/vm-local/whisper/";
const request = self.fetch.bind(self);
const progress = message => self.postMessage({type:"progress", message});
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = "/vm-local/";
env.useBrowserCache = false;
env.useFS = false;
env.backends.onnx.wasm.wasmPaths = new URL("./vendor/", import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.proxy = false;

// Keep the library offline. Resolve just its seven expected assets through
// the same checksum-verified cache used by the rest of the studio.
self.fetch = async (input, options) => {
  const url = new URL(input?.url || input, self.location.href);
  if ((options?.method || input?.method || "GET") !== "GET")
    throw Error("The speech worker accepts downloads only.");
  if (url.pathname.startsWith(assetPath)) {
    const name = url.pathname.slice(assetPath.length);
    if (!Object.hasOwn(files, name)) return new Response(null, {status:404});
    const bytes = await weights("Whisper · " + name.split("/").pop(), progress,
      [base + name, files[name]]);
    return new Response(bytes, { headers:{
      "Content-Type": name.endsWith(".json") ? "application/json" : "application/octet-stream",
      "Content-Length": String(bytes.length)
    }});
  }
  if (url.href.startsWith(new URL("./vendor/",self.location.href).href) ||
      Object.keys(files).some(name=>base+name===url.href))
    return request(input,options);
  throw Error("Unknown speech resource.");
};
let asr;
self.onmessage = async ({data}) => {
  if (data.op === "model-store") return bindModelStore(data.port);
  const {pcm,language}=data;
  try {
    if (!asr) {
      progress("Loading multilingual Whisper on this device…");
      asr = await pipeline("automatic-speech-recognition","whisper",{dtype:"q8",device:"wasm"});
    }
    const result = await asr(pcm, {
      ...(language !== "auto" ? {language,task:"transcribe"} : {}),
      return_timestamps: "word",
      max_new_tokens: 300,
      do_sample:false,
    });
    const chunks = result.chunks || [];
    const words = chunks.map((c,i)=>({
      text:c.text.trim(), start:c.timestamp[0] ?? 0,
      end:c.timestamp[1] ?? chunks[i+1]?.timestamp?.[0] ?? pcm.length/16000
    })).filter(w=>w.text);
    self.postMessage({type:"done",words, text:result.text});
  } catch(e) {
    self.postMessage({type:"error",message:e.message || String(e), trace:e.stack?.slice(0,800)});
  }
};
