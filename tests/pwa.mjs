// Exercise the real service-worker handlers with an in-memory origin and no network.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

const root = process.argv[2] || "target/web";
const scope = "https://example.invalid/preview/voice-map/";
const url = path => new URL(path, scope).href;
const get = path => readFile(join(root, path));
const handlers = {}, entries = new Map(), removed = [];
const keyOf = value => typeof value === "string" ? value : value.url;
const cache = {
  async addAll(requests) {
    for (const request of requests) {
      assert.equal(request.cache, "reload");
      assert(request.url.startsWith(scope));
      const path = request.url.slice(scope.length) || "index.html";
      const file = await get(path);
      assert(file.length, path);
      entries.set(request.url, new Response(file));
    }
  },
  match: async value => entries.get(keyOf(value))?.clone(),
};
const old = "voice-map-shell:" + scope + ":old";
let current;
runInNewContext((await get("sw.js")).toString(), {
  self: {
    registration: {scope}, clients: {claim() {}}, skipWaiting() {},
    addEventListener(name, fn) { handlers[name] = fn; },
  },
  caches: {
    async open(key) { current = key; return cache; },
    async keys() { return [current, old, "voice-map-shell:https://example.invalid/other/:old", "voice-map-verified-models-v1"]; },
    async delete(key) { removed.push(key); },
  },
  URL, Response,
  Request: class extends Request { constructor(path, options) { super(url(path), options); } },
  fetch: async request => { throw Error("Unexpected network request " + request.url); },
});
async function event(name, path, mode = "navigate") {
  let response, done;
  handlers[name]({
    request: {method:"GET", mode, url:url(path), headers:new Headers()},
    respondWith(value) { response = value; },
    waitUntil(value) { done = value; },
  });
  await done;
  return response;
}
await event("install");
await event("activate");
assert.deepEqual(removed, [old]);
for (const path of ["./?app=home", "./index.html?from=bookmark"]) {
  const page = await event("fetch", path);
  assert.match(await page.text(), /rel="manifest"/);
}
for (const path of ["./my.vmap", "./private.wav", "./weights/1234", "../other/", "https://other.invalid/"])
  assert.equal(await event("fetch", path), undefined);
const manifest = await (await event("fetch", "./manifest.webmanifest", "cors")).json();
for (const field of ["scope", "start_url", "id"]) assert.equal(url(manifest[field]), scope);
assert.equal(manifest.display, "standalone");
for (const size of [180, 192, 512]) {
  const name = size === 180 ? "icon-180.png" :
    manifest.icons.find(item => item.sizes === size + "x" + size).src;
  const bytes = Buffer.from(await (await event("fetch", name, "no-cors")).arrayBuffer());
  assert.equal(bytes.readUInt32BE(16), size);
  assert.equal(bytes.readUInt32BE(20), size);
}
const wasm = await (await event("fetch", "./vendor/studio-dsp.wasm", "cors")).arrayBuffer();
assert.equal(typeof (await WebAssembly.instantiate(wasm)).instance.exports.spectrum, "function");
console.log("PASS ·", entries.size, "offline URLs, scoped updates, icons, local WASM and private file exclusions");
