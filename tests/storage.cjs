// Exercise desktop folder persistence and transfers on temporary, local media.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { createHash } = require("node:crypto");
const { createStorage } = require("../desktop/storage.cjs");

async function test() {
  const tmp = await fs.mkdtemp(join(await fs.realpath(tmpdir()), "voice-map-storage-"));
  const models = join(tmp, "Model disk"), library = join(models, "Voice Map Models");
  const exports = join(tmp, "Export disk"), userData = join(tmp, "App data");
  const chosen = { models, exports };
  const make = () => createStorage({ userData, chooseFolder: kind => chosen[kind] });
  const clean = async () => {
    for (const dir of [exports, library, userData])
      assert(!(await fs.readdir(dir)).some(name => name.endsWith(".part")));
  };
  const data = Uint8Array.from([1, 2, 3, 4, 5]);
  const sha = createHash("sha256").update(data).digest("hex");
  const bin = join(library, sha + ".bin");
  let s = make();
  try {
    await fs.mkdir(exports);
    await fs.mkdir(models);
    assert.deepEqual(await s.storageInfo(), { models: null, exports: null });
    assert.equal(await s.projectInfo(), null);
    const local = await s.renderSpace();
    await local.validate();
    await local.remove();
    await assert.rejects(fs.stat(local.dir), /ENOENT/);
    assert.equal(await s.modelRoot(), null);
    await assert.rejects(s.startExport("file.wav", 9), /Choose/);
    await assert.rejects(s.pickStorage("other"), /Unknown/);
    await fs.symlink(exports, library);
    await assert.rejects(s.pickStorage("models"), /regular folder/);
    await fs.unlink(library);
    await Promise.all([s.pickStorage("models"), s.pickStorage("exports")]);
    s = make();
    const available = {
      models: { name: "Model disk", available: true },
      exports: { name: "Export disk", available: true },
    };
    assert.deepEqual(await s.storageInfo(), available);
    const projectId = await fs.readFile(join(exports, ".voice-map-folder-id"), "utf8");
    const project = { project: exports, projectId, available: true };
    assert.deepEqual(await s.projectInfo(), project);
    const render = await s.renderSpace();
    assert.equal(require("node:path").dirname(render.dir), exports);
    assert.notEqual(render.id, projectId);
    assert.equal(await fs.readFile(join(render.dir, ".voice-map-folder-id"), "utf8"), render.id);
    await fs.writeFile(join(render.dir, "input.bin"), data);
    await render.validate();
    // A replacement at the same path must not be recursively deleted.
    await fs.rename(render.dir, render.dir + "-old");
    await fs.mkdir(render.dir);
    await fs.writeFile(join(render.dir, "keep"), "untouched");
    await assert.rejects(render.remove(), /changed/);
    assert.equal(await fs.readFile(join(render.dir, "keep"), "utf8"), "untouched");
    await fs.rm(render.dir, {recursive:true});
    await fs.rename(render.dir + "-old", render.dir);
    await render.remove();
    await assert.rejects(fs.stat(render.dir), /ENOENT/);
    assert.deepEqual(await s.projectInfo(), project);
    assert.equal(await s.modelRoot(), library);
    chosen.exports = null;
    assert.deepEqual(await s.pickStorage("exports"), available);
    await assert.rejects(s.readModel("../bad"), /checksum/);
    assert.equal(await s.readModel(sha), null);
    await assert.rejects(s.writeModel(sha, new Uint8Array(4)), /checksum/);
    await s.writeModel(sha, data);
    await s.writeModel(sha, data);
    assert.deepEqual(await fs.readFile(bin), Buffer.from(data));
    assert.deepEqual(await s.readModel(sha), data);
    await fs.writeFile(bin, "existing");
    await assert.rejects(s.readModel(sha), /checksum/);
    await assert.rejects(s.writeModel(sha, data), /checksum/);
    assert.equal(await fs.readFile(bin, "utf8"), "existing");
    await fs.rename(bin, bin + ".old");
    await fs.symlink(bin + ".old", bin);
    await assert.rejects(s.readModel(sha));
    await assert.rejects(s.writeModel(sha, data));
    assert.equal(await fs.readFile(bin + ".old", "utf8"), "existing");
    await fs.unlink(bin);
    await s.writeModel(sha, data);

    for (const name of ["../bad.txt", "/bad.wav", "a\\b.mid", ".bad.wav", "tmp.exe", "bad\0.csv"])
      await assert.rejects(s.startExport(name, 0), /filename/);
    await assert.rejects(s.startExport("good.wav", -1), /size/);
    const save = async name => {
      const id = await s.startExport(name, data.length);
      await Promise.all([s.appendExport(id, data.slice(0, 3)), s.appendExport(id, data.slice(3))]);
      const file = await s.finishExport(id);
      assert.deepEqual(await fs.readFile(join(exports, file)), Buffer.from(data));
      return file;
    };
    for (const ext of ["vmap", "wav", "mid", "midi", "srt", "txt", "json", "csv", "vtt"])
      assert.equal(await save("şarkı." + ext), "şarkı." + ext);
    const existing = join(exports, "existing.wav");
    await fs.writeFile(existing, "original");
    await fs.symlink(existing, join(exports, "existing (2).wav"));
    assert.equal(await save("existing.wav"), "existing (3).wav");
    assert.equal(await fs.readFile(existing, "utf8"), "original");
    const link = fs.link;
    try {
      fs.link = async () => { throw Object.assign(Error("exFAT"), { code: "EPERM" }); };
      assert.equal(await save("existing.wav"), "existing (4).wav");
      assert.equal(await fs.readFile(existing, "utf8"), "original");
    } finally { fs.link = link; }

    const id = await s.startExport("short.vmap", 6);
    await s.appendExport(id, data);
    await assert.rejects(s.finishExport(id), /Incomplete/);
    await assert.rejects(fs.stat(join(exports, "short.vmap")), /ENOENT/);
    const large = await s.startExport("large.wav", 8 * 1024 * 1024);
    await assert.rejects(s.appendExport(large, new Uint8Array(4194305)), /block/);
    const cancel = await s.startExport("cancel.srt", 10);
    await s.appendExport(cancel, data);
    await s.cancelExport(cancel);
    await assert.rejects(s.finishExport(cancel), /Unknown/);
    await s.startExport("unfinished.txt", 1);
    await s.close();
    assert(!s.busy());
    await clean();

    // Another disk at the same path must not be used, even if it has the
    // same nested directory names. A disconnected disk is not a cache miss.
    await fs.rename(models, models + "-offline");
    await fs.mkdir(library, { recursive: true });
    assert.equal((await s.storageInfo()).models.available, false);
    await assert.rejects(s.modelRoot(), /unavailable/);
    await assert.rejects(s.readModel(sha), /unavailable/);
    await assert.rejects(s.writeModel(sha, data), /unavailable/);
    assert.deepEqual(await fs.readdir(library), []);
    await fs.rmdir(library);
    await fs.rmdir(models);
    await fs.rename(models + "-offline", models);
    assert.deepEqual(await s.readModel(sha), data);
    const interrupted = await s.startExport("interrupted.wav", data.length);
    const draft = await s.renderSpace();
    await fs.rename(exports, exports + "-offline");
    await assert.rejects(s.renderSpace(), /unavailable/);
    await assert.rejects(fs.stat(exports), /ENOENT/);
    await fs.mkdir(exports);
    assert.deepEqual(await make().projectInfo(), {...project, available:false});
    await assert.rejects(s.renderSpace(), /unavailable/);
    await assert.rejects(draft.validate(), /unavailable/);
    await assert.rejects(draft.remove(), /unavailable/);
    await assert.rejects(s.appendExport(interrupted, data), /unavailable/);
    await assert.rejects(s.finishExport(interrupted), /Unknown/);
    await assert.rejects(s.startExport("session.vmap", 12), /unavailable/);
    assert.deepEqual(await fs.readdir(exports), []);
    await fs.rmdir(exports);
    await fs.rename(exports + "-offline", exports);
    assert.deepEqual(await make().projectInfo(), project);
    await draft.remove();
    const partials = (await fs.readdir(exports)).filter(name => name.endsWith(".part"));
    assert.equal(partials.length, 1); // The ejected disk could not be cleaned during cancellation.
    await fs.unlink(join(exports, partials[0]));
    await s.resetStorage("models");
    assert.deepEqual(await make().storageInfo(), { models: null, exports: available.exports });
    await s.resetStorage("exports");
    assert.equal(await make().projectInfo(), null);
    assert.equal((await make().storageInfo()).exports, null);
    assert.deepEqual(await fs.readFile(bin), Buffer.from(data));
    assert.equal(await fs.readFile(existing, "utf8"), "original");
    await clean();
    console.log("PASS · persistent Production target, protected render workspace, disconnect, checksums, exFAT, exclusive exports and cleanup");
  } finally {
    await s.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
test().catch(error => { console.error(error); process.exitCode = 1; });
