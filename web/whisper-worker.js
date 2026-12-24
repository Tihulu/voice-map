// This worker accepts PCM buffers only. No inference API or user-provided URL.
import { weights } from "./models.js";
import { env, pipeline } from "./vendor/transformers.mjs";

const files = {
  "tokenizer_config.json": "2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce",
  "tokenizer.json": "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
  "config.json": "46aeea0a406afbeb563fc8e59ca10609203df4299af6a83f73752fef369efd2d",
  "preprocessor_config.json": "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
  "generation_config.json": "f5c67e5a4f7102f8cb4d058bc95da276bbc19eeec997267c3bb0f25ef68facd1",
  "onnx/decoder_model_merged_quantized.onnx": "25e807a962b6349356d0ea5d0dfe530b7e5bf0e2a484aeca0359d03143faddd3",
  "onnx/encoder_model_quantized.onnx": "2af4a414ca47aa30f61246017e5fe82b0a8d229281d1255ba666a2a7f6b84d19"
};
const base = "https://huggingface.co/onnx-community/whisper-tiny/resolve/ff4177021cc41f7db950912b73ea4fdf7d01d8e7/";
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
self.onmessage = async ({data:{pcm,language}}) => {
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
