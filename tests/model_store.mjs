// node tests/model_store.mjs [web-directory] — real worker ports and temporary disk, no network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { createStorage } from "../desktop/storage.cjs";

const root = workerData?.root || process.argv[2] || "web";
const load = name => import(pathToFileURL(join(root, name)));
const digest = data => createHash("sha256").update(data).digest("hex");
const fixture = Uint8Array.of(17, 0, 3, 5, 65);
const sha = digest(fixture);
globalThis.location = new URL("studio://voice-map/");

if (!isMainThread) {
  const { bindModelStore, modelFolder } = await load("storage.js");
  const { weights } = await load("models.js");
  await assert.rejects(modelFolder(), /not connected/i);
  const [{ op, port }] = await once(parentPort, "message");
  assert.equal(op, "model-store");
  bindModelStore(port);
  let downloads = 0, cacheOpens = 0, cacheWrites = 0;
  globalThis.caches = {
    async open() {
      cacheOpens++;
      return { match: async () => null, put: async () => cacheWrites++ };
    },
  };
  const url = "https://fixture.invalid/model";
  globalThis.fetch = async (target, options) => {
    downloads++;
    assert.equal(target, url);
    assert.equal(options.cache, "no-store");
    assert.equal(options.credentials, "omit");
    return new Response(fixture);
  };
  try {
    const data = await weights("test", () => {}, [url, sha]);
    assert.deepEqual(data, fixture);
    const folder = await modelFolder();
    const [saved, missing] = await Promise.all([folder.readModel(sha), folder.readModel("0".repeat(64))]);
    assert.deepEqual(saved, fixture);
    assert.equal(missing, null);
    parentPort.postMessage({ downloads, cacheOpens, cacheWrites });
  } catch (error) {
    parentPort.postMessage({ downloads, cacheOpens, cacheWrites, error: error.message });
  }
} else {
  const tmp = await fs.mkdtemp(join(await fs.realpath(tmpdir()), "voice-map-store-"));
  const models = join(tmp, "SSD"), exports = join(tmp, "Projects");
  const make = () => createStorage({
    userData: join(tmp, "config"), chooseFolder: kind => ({ models, exports })[kind],
  });
  let disk = make();
  // Keep the mock preload stable across a restart of the underlying storage.
  const portable = process.argv.includes("--portable");
  globalThis[portable ? "voiceMapStorage" : "voiceMapDesktop"] = {
    storageInfo: () => disk.storageInfo(),
    readModel: key => disk.readModel(key),
    writeModel: (...args) => disk.writeModel(...args),
    startExport: (...args) => disk.startExport(...args),
    appendExport: (...args) => disk.appendExport(...args),
    finishExport: (...args) => disk.finishExport(...args),
    cancelExport: (...args) => disk.cancelExport(...args),
  };
  try {
    const storage = await load("storage.js");
    assert.equal(storage.portable, portable);
    const { connectModelStore, copyModels, saveToFolder, modelFolder, cacheName } = storage;
    async function run(downloads, failure) {
      const worker = new Worker(new URL(import.meta.url), { workerData: { root } });
      const result = once(worker, "message", { signal: AbortSignal.timeout(10000) });
      const close = connectModelStore(worker);
      try {
        const [stats] = await result;
        if (failure) assert.match(stats.error, failure);
        else assert.equal(stats.error, undefined);
        assert.equal(stats.downloads, downloads);
        assert.equal(stats.cacheWrites, 0, "External model duplicated into internal cache");
        if (!downloads) assert.equal(stats.cacheOpens, 0, "Unexpected fallback to internal cache");
      } finally {
        close();
        await worker.terminate();
      }
    }

    await Promise.all([fs.mkdir(models), fs.mkdir(exports)]);
    assert.equal(await modelFolder(), null);
    assert.equal(await saveToFolder(new Blob(["x"]), "draft.vmap"), null);
    await disk.pickStorage("models");
    await disk.pickStorage("exports");
    const file = join(models, "Voice Map Models", sha + ".bin");
    await run(1);
    assert.deepEqual(await fs.readFile(file), Buffer.from(fixture));
    await disk.close();
    disk = make();
    await run(0);
    await fs.rename(models, models + "-offline");
    await run(0, /unavailable|reconnect/i);
    await fs.rename(models + "-offline", models);
    await fs.writeFile(file, "broken");
    await run(0, /checksum/i);
    assert.equal(await fs.readFile(file, "utf8"), "broken");

    const cached = Uint8Array.of(1, 2, 3, 4);
    const key = { url: "https://voice-map.invalid/verified/" + digest(cached) };
    globalThis.caches = { open: async name => {
      assert.equal(name, cacheName);
      return { keys: async () => [key], match: async () => new Response(cached) };
    } };
    const copies = [];
    assert.equal(await copyModels(n => copies.push(n)), 1);
    assert.deepEqual(copies, [1]);
    assert.deepEqual(new Uint8Array(await disk.readModel(digest(cached))), cached);
    key.url = key.url.replace(digest(cached), "b".repeat(64));
    await assert.rejects(copyModels(), /checksum/i);

    const content = Buffer.alloc(5 * 1024 * 1024, 97);
    content.write("tail", content.length - 4);
    const blob = new Blob([content]), progress = [];
    assert.equal(await saveToFolder(blob, "test.vmap", null, n=>progress.push(n)), "test.vmap");
    assert(progress.some(x=>x>0 && x<1) && progress.at(-1) === 1);
    assert.deepEqual(await fs.readFile(join(exports, "test.vmap")), content);
    const stop = new AbortController();
    await assert.rejects(saveToFolder(blob,"stop.wav",stop.signal,()=>stop.abort()), {name:"AbortError"});
    assert(!(await fs.readdir(exports)).some(name=>name === "stop.wav" || name.endsWith(".part")));
    await fs.rename(exports, exports + "-offline");
    await assert.rejects(saveToFolder(blob, "lost.wav"), /reconnect/i);
    key.url = "https://voice-map.invalid/verified/" + digest(cached);
    assert.equal(await copyModels(), 1, "The copy count must not depend on a progress listener");
    console.log("PASS · worker model RPC, disk reuse, corruption and disconnect, cache copy, streamed export and cancellation");
  } finally {
    await disk.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
