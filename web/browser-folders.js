// Only directory handles go into IndexedDB. A worker can reuse an existing
// grant, but picking a directory or requesting access requires a user gesture.
const mode = { mode: "readwrite" };
const modelDir = "Voice Map Models";
const maxModel = 512 * 1024 * 1024;

export function supported() {
  return typeof globalThis.showDirectoryPicker === "function" && !!globalThis.indexedDB;
}

function checkKind(kind) {
  if (kind !== "models" && kind !== "exports") throw Error("Unknown storage folder.");
}

async function handle(kind, value) {
  checkKind(kind);
  const write = value !== undefined;
  if (!globalThis.indexedDB) {
    if (write) throw Error("This browser cannot remember local folders.");
    return null;
  }
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("voice-map-browser-folders", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("folders");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("folders", write ? "readwrite" : "readonly");
      const store = tx.objectStore("folders");
      const request = !write ? store.get(kind) :
        value === null ? store.delete(kind) : store.put(value, kind);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || Error("Could not save local folder preferences."));
    });
  } finally {
    db.close();
  }
}

// Permissions may still appear granted after the user unplugs a drive.
async function probe(dir) {
  for await (const _ of dir.keys()) break;
}

async function openFolder(kind, dir, reconnect = false) {
  if (!dir) throw Error("Choose a folder for " + kind + " first.");
  try {
    const permission = reconnect ? await dir.requestPermission(mode) : await dir.queryPermission(mode);
    if (permission !== "granted") throw Error("Folder access is required.");
    if (kind === "models") return await dir.getDirectoryHandle(modelDir);
    await probe(dir);
    return dir;
  } catch (cause) {
    throw Error("Cannot access " + dir.name + ". Check the drive and reconnect the " + kind + " folder.", { cause });
  }
}

export async function storageInfo() {
  async function describe(kind) {
    const dir = await handle(kind);
    if (!dir) return null;
    try {
      await openFolder(kind, dir);
      return { name: dir.name, available: true };
    } catch {
      return { name: dir.name, available: false };
    }
  }
  const [models, exports] = await Promise.all([describe("models"), describe("exports")]);
  return { models, exports };
}

export async function pickStorage(kind) {
  checkKind(kind);
  if (!supported()) throw Error("This browser cannot choose local folders.");
  const dir = await showDirectoryPicker({ id: "voice-map-" + kind, ...mode });
  if (await dir.queryPermission(mode) !== "granted") throw Error("Allow read and write access to this folder.");
  if (kind === "models") await dir.getDirectoryHandle(modelDir, { create: true });
  else await probe(dir);
  await handle(kind, dir);
  return storageInfo();
}

export async function reconnectStorage(kind) {
  await openFolder(kind, await handle(kind), true);
  return storageInfo();
}

export async function resetStorage(kind) {
  await handle(kind, null);
  return storageInfo();
}

function modelName(sha) {
  if (typeof sha !== "string" || !/^[a-f0-9]{64}$/i.test(sha)) throw Error("Invalid model checksum.");
  return sha.toLowerCase() + ".bin";
}

async function lookup(dir, name) {
  try {
    return await dir.getFileHandle(name);
  } catch (error) {
    if (error.name !== "NotFoundError") throw error;
    // A missing directory must never trigger a model download.
    await probe(dir);
    return null;
  }
}

// Inspect folder entries without loading each installed model into memory.
// Inference still verifies the full contents before using a model.
export async function modelExists(sha) {
  const name = modelName(sha);
  const dir = await openFolder("models", await handle("models"));
  const file = await lookup(dir, name);
  if (!file) return false;
  const {size} = await file.getFile();
  return size > 0 && size <= maxModel;
}

export async function readModel(sha) {
  const name = modelName(sha);
  const dir = await openFolder("models", await handle("models"));
  const file = await lookup(dir, name);
  if (!file) return null;
  const saved = await file.getFile();
  if (!saved.size || saved.size > maxModel) throw Error("Invalid model file size. Check the models folder.");
  return new Uint8Array(await saved.arrayBuffer());
}

// Serialize name allocation across same-origin tabs and workers. A second
// save waits until the first has finalized or aborted its temporary write.
let queue = Promise.resolve();
function serialize(kind, work) {
  if (globalThis.navigator?.locks?.request)
    return navigator.locks.request("voice-map-write-" + kind, work);
  const operation = queue.then(work);
  queue = operation.catch(() => {});
  return operation;
}

async function createFile(dir, name, data, signal, progress) {
  signal?.throwIfAborted();
  const file = await dir.getFileHandle(name, { create: true });
  const empty = await file.getFile();
  if (empty.size) throw Error("A file with this name already exists.");
  let writer;
  try {
    writer = await file.createWritable({ mode: "exclusive" });
    const chunk = 4 * 1024 * 1024;
    for (let i = 0; i < data.size; i += chunk) {
      signal?.throwIfAborted();
      progress?.(i / data.size);
      await writer.write(data.slice(i, i + chunk));
    }
    signal?.throwIfAborted();
    const before = await file.getFile();
    if (before.size || before.lastModified !== empty.lastModified)
      throw Error("This file changed while saving. Try another name.");
    await writer.close();
  } catch (error) {
    await writer?.abort().catch(() => {});
    // Only clean up our own uncommitted, unchanged placeholder.
    try {
      const current = await dir.getFileHandle(name);
      const state = await current.getFile();
      if (writer && !state.size && state.lastModified === empty.lastModified && await current.isSameEntry(file))
        await dir.removeEntry(name);
    } catch {}
    throw error;
  }
  progress?.(1);
  return name;
}

export async function writeModel(sha, bytes) {
  const name = modelName(sha);
  if (!(bytes instanceof Uint8Array || bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > maxModel)
    throw Error("Invalid model file size.");
  const dir = await openFolder("models", await handle("models"));
  return serialize("models", async () => {
    const prior = await lookup(dir, name);
    if (prior) {
      const saved = await prior.getFile();
      const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      if (saved.size === data.byteLength) {
        const existing = new Uint8Array(await saved.arrayBuffer());
        if (existing.every((v, i) => v === data[i])) return name;
      }
      throw Error("A different file already exists at " + name + ". Check the model folder.");
    }
    return createFile(dir, name, new Blob([bytes]));
  });
}

export async function saveExport(blob, name, signal, progress) {
  if (typeof name !== "string" || name !== name.trim() || name.startsWith(".") ||
      /[\\/:*?"<>|\x00-\x1f\x7f]/.test(name) ||
      !/^.+\.(vmap|wav|mid|midi|srt|txt|json|csv|vtt)$/i.test(name))
    throw Error("Choose a valid Voice Map export filename.");
  signal?.throwIfAborted();
  const dir = await openFolder("exports", await handle("exports"));
  const dot = name.lastIndexOf(".");
  let base = name.slice(0, dot);
  const extension = name.slice(dot);
  if (new TextEncoder().encode(base).length > 230)
    base = Array.from(base).slice(0, 57).join("");
  return serialize("exports", async () => {
    for (let i = 1; i <= 10000; i++) {
      signal?.throwIfAborted();
      const candidate = base + (i === 1 ? "" : " (" + i + ")") + extension;
      try {
        if (await lookup(dir, candidate)) continue;
      } catch (error) {
        if (error.name === "TypeMismatchError") continue; // Directory at this name.
        throw error;
      }
      return createFile(dir, candidate, blob, signal, progress);
    }
    throw Error("Please choose a different export name.");
  });
}
