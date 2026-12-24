// node tests/browser-folders.mjs [web-directory] — no access to the user's files.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const source = pathToFileURL(join(process.argv[2] || "web", "browser-folders.js"));
const api = await import(source);
const empty = { models: null, exports: null };
const preferences = new Map();
const fail = name => { throw new DOMException(name, name); };
// In-memory mocks reproduce the IDB transaction boundary and file commit on close.
globalThis.indexedDB = {
  open() {
    const request = {};
    request.result = {
      transaction() {
        const tx = {
          objectStore: () => ({
            get: key => ({ result: preferences.get(key) }),
            put: (dir, key) => ({ result: preferences.set(key, dir) }),
            delete: key => ({ result: preferences.delete(key) }),
          }),
        };
        queueMicrotask(() => tx.oncomplete());
        return tx;
      },
      close() {},
    };
    queueMicrotask(() => request.onsuccess());
    return request;
  },
};
class FileHandle {
  data = new Blob();
  async getFile() { return this.data; }
  async isSameEntry(other) { return this === other; }
  async createWritable() {
    const parts = [];
    return {
      write: async chunk => { parts.push(chunk); },
      abort: async () => { parts.length = 0; },
      close: async () => { this.data = new Blob(parts); },
    };
  }
}
class Directory {
  constructor(name) { this.name = name; }
  files = new Map();
  grant = "granted";
  mounted = true;
  async queryPermission() { return this.grant; }
  async requestPermission() { return this.grant = "granted"; }
  async *keys() {
    if (!this.mounted) fail("NotFoundError");
    yield* this.files.keys();
  }
  async entry(name, opts, Type) {
    if (!this.mounted) fail("NotFoundError");
    if (!this.files.has(name)) {
      if (!opts?.create) fail("NotFoundError");
      this.files.set(name, new Type(name));
    }
    if (!(this.files.get(name) instanceof Type)) fail("TypeMismatchError");
    return this.files.get(name);
  }
  getFileHandle(name, opts) { return this.entry(name, opts, FileHandle); }
  getDirectoryHandle(name, opts) { return this.entry(name, opts, Directory); }
  async removeEntry(name) { this.files.delete(name); }
}

const drive = new Directory("External SSD");
const exports = new Directory("Sessions");
const select = async ({ id, mode }) => {
  assert.equal(mode, "readwrite");
  return id === "voice-map-models" ? drive : exports;
};
assert.deepEqual(await api.storageInfo(), empty);
assert(!api.supported());
globalThis.showDirectoryPicker = select;
assert(api.supported());
await assert.rejects(api.pickStorage("../models"));
await api.pickStorage("models");
assert.deepEqual(await api.pickStorage("exports"), {
  models: { name: drive.name, available: true },
  exports: { name: exports.name, available: true },
});
globalThis.showDirectoryPicker = async () => fail("AbortError");
await assert.rejects(api.pickStorage("models"), { name: "AbortError" });
delete globalThis.showDirectoryPicker;
const worker = await import(source + "?worker");
const sha = "a3".repeat(32), bytes = Uint8Array.of(10, 0, 60);
const models = await drive.getDirectoryHandle("Voice Map Models");
assert.equal(await worker.readModel(sha), null);
await assert.rejects(worker.writeModel(sha, new Uint8Array()), /size/);
await Promise.all([worker.writeModel(sha, bytes), worker.writeModel(sha.toUpperCase(), bytes)]);
assert.deepEqual([...models.files.keys()], [sha + ".bin"]);
await assert.rejects(worker.writeModel(sha, Uint8Array.of(1, 2, 3)));
assert.deepEqual(await worker.readModel(sha), bytes);
await assert.rejects(worker.readModel("../" + sha));
drive.grant = "prompt";
assert.equal((await api.storageInfo()).models.available, false);
await assert.rejects(worker.readModel(sha), /reconnect/);
await assert.rejects(worker.writeModel(sha, bytes), /reconnect/);
assert.equal(drive.grant, "prompt");
assert.equal((await api.reconnectStorage("models")).models.available, true);
drive.mounted = false;
await assert.rejects(worker.readModel(sha), /reconnect/);
drive.mounted = true;
models.mounted = false;
await assert.rejects(worker.readModel(sha), { name: "NotFoundError" });
models.mounted = true;

const data = new Blob(["data"]);
for (const name of ["", "..", "/file.wav", "../project.vmap", "..\\out.wav", "D:track.wav", ".hidden.wav", "track.exe"])
  await assert.rejects(api.saveExport(data, name));
const long = await api.saveExport(data, "聲音".repeat(80) + ".srt");
assert(long.endsWith(".srt") && Buffer.byteLength(long) <= 255);
assert.equal(await api.saveExport(data, "take.vmap"), "take.vmap");
const names = await Promise.all(["a", "b"].map(x=>api.saveExport(new Blob([x]),"take.vmap")));
assert.deepEqual(names.sort(), ["take (2).vmap", "take (3).vmap"]);
assert.equal(await (await exports.files.get("take.vmap").getFile()).text(), "data");
const progress = [];
const large = new Blob([new Uint8Array(5 * 1024 * 1024)]);
await api.saveExport(large, "mix.wav", null, n=>progress.push(n));
assert(progress.some(n=>n>0 && n<1) && progress.at(-1) === 1);
const stop = new AbortController();
await assert.rejects(api.saveExport(large, "cancel.wav", stop.signal, () => stop.abort()), {name:"AbortError"});
assert(!exports.files.has("cancel.wav"));
exports.mounted = false;
assert.equal((await api.storageInfo()).exports.available, false);
await assert.rejects(api.saveExport(data, "new.wav"), /reconnect/);
assert(!exports.files.has("new.wav"));
await api.resetStorage("exports");
assert.deepEqual(await api.resetStorage("models"), empty);
assert(exports.files.has("take.vmap") && models.files.has(sha + ".bin"));
await assert.rejects(worker.readModel(sha), /Choose/);
console.log("PASS · browser folders, persisted handles, lost grants, drive removal, model reuse, unique names and cancellation");
