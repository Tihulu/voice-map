// This worker accepts PCM buffers only. No inference API or user-provided URL.
import { weights, whisperBase as base, whisperFiles as files } from "./models.js";
import { bindModelStore } from "./storage.js";
import { env, pipeline } from "./vendor/transformers.mjs";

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
