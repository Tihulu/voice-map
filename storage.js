// The built-in mixer has a narrow IPC interface. Browser and paired-browser
// sessions only have access to folders explicitly picked in that browser.
import * as browser from "./browser-folders.js";

const native = globalThis.voiceMapStorage || globalThis.voiceMapDesktop;
export const portable = !!globalThis.voiceMapStorage;
export const folders = native || browser;
export const canChooseFolders = () => !!native || browser.supported();
export const cacheName = "voice-map-verified-models-v1";

// Electron preload is available only in the main frame. A private port gives
// each processing worker access to verified weights by digest, never paths,
// native dialogs, project exports or arbitrary filesystem commands.
export function connectModelStore(worker) {
  if (!native) return;
  const {port1,port2} = new MessageChannel();
  port1.onmessage = async ({data:{id,method,sha,bytes}}) => {
    try {
      let value;
      if (method === "active") value = (await native.storageInfo()).models;
      else if (method === "read") value = await native.readModel(sha);
      else if (method === "write") await native.writeModel(sha,bytes);
      else throw Error("Unknown model request.");
      port1.postMessage({id,value},value instanceof Uint8Array ? [value.buffer] : []);
    } catch (e) { port1.postMessage({id,error:e.message}); }
  };
  worker.postMessage({op:"model-store",port:port2},[port2]);
  return () => port1.close();
}

let request;
export function bindModelStore(port) {
  let seq=0;
  const pending=new Map();
  port.onmessage=({data:{id,value,error}})=>{
    const call=pending.get(id);
    if (!call) return;
    pending.delete(id);
    if (error) call.reject(Error(error));
    else call.resolve(value);
  };
  request=(method,sha,bytes)=>new Promise((resolve,reject)=>{
    const id=++seq;
    pending.set(id,{resolve,reject});
    port.postMessage({id,method,sha,bytes});
  });
}

export async function modelFolder() {
  if (globalThis.location?.protocol==="studio:" && !request && !native)
    throw Error("The desktop model folder is not connected. Reopen Voice Map.");
  const selected = request ? await request("active") : (await folders.storageInfo()).models;
  if (!selected) return null;
  if (!selected.available)
    throw Error("Model folder unavailable. Reconnect "+selected.name+" in Engine settings.");
  return request ? {
    readModel: sha=>request("read",sha),
    writeModel: (sha,bytes)=>request("write",sha,bytes),
  } : folders;
}

export async function verifyModel(bytes,sha) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  const actual = Array.from(digest, b=>b.toString(16).padStart(2,"0")).join("");
  if (actual!==sha) throw Error("Model checksum failed. Check the file " + sha + ".bin.");
}

// A copy is deliberately non-destructive. The internal cache remains usable
// until the owner explicitly clears it from Engine settings.
export async function copyModels(progress) {
  const target=await modelFolder();
  if (!target) throw Error("Choose a model folder first.");
  const cache=await caches.open(cacheName);
  let count=0;
  for (const key of await cache.keys()) {
    const sha=new URL(key.url).pathname.split("/").pop();
    if (!/^[a-f0-9]{64}$/.test(sha)) continue;
    const hit=await cache.match(key);
    if (!hit) continue;
    const bytes=new Uint8Array(await hit.arrayBuffer());
    await verifyModel(bytes,sha);
    await target.writeModel(sha,bytes);
    count++; progress?.(count);
  }
  return count;
}

export async function saveToFolder(blob,name,signal,progress) {
  const dir=(await folders.storageInfo()).exports;
  if (!dir) return null;
  if (!dir.available) throw Error("Reconnect the export folder "+dir.name+" in Engine settings.");
  if (!native) return browser.saveExport(blob,name,signal,progress);
  signal?.throwIfAborted();
  const id=await native.startExport(name,blob.size);
  try {
    const step=4*1024*1024;
    for (let i=0;i<blob.size;i+=step) {
      signal?.throwIfAborted();
      const chunk=new Uint8Array(await blob.slice(i,i+step).arrayBuffer());
      await native.appendExport(id,chunk);
      progress?.((i+chunk.length)/blob.size);
    }
    signal?.throwIfAborted();
    return await native.finishExport(id);
  } catch (e) {
    await native.cancelExport(id).catch(()=>{});
    throw e;
  }
}
