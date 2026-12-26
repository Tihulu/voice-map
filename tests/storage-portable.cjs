// Run with VM_STORAGE_TEST_ROOT on a mounted scratch volume for a native check.
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {createStorage} = require("../desktop/storage.cjs");

const external = process.env.VM_STORAGE_TEST_ROOT;
const staged = name => /^\.voice-map-.*\.part$/.test(name);
const parts = async dir => (await fs.readdir(dir)).filter(staged);

// Model a volume that assigns a different inode on first allocation. Both
// descriptor and directory entry agree at any given time. Never alter the
// native checks on the caller's mounted volume.
async function emulate(root, run) {
  const {open, lstat, link} = fs;
  const applies = file => file.startsWith(root + path.sep) && staged(path.basename(file));
  let linkAttempts = 0;
  function allocated(stat) {
    if (!stat.size) stat.ino = typeof stat.ino === "bigint" ? stat.ino + 1n : stat.ino + 1;
    return stat;
  }
  try {
    fs.open = async (file, ...args) => {
      const handle = await open(file, ...args);
      if (applies(file)) {
        const stat = handle.stat.bind(handle);
        handle.stat = async options => allocated(await stat(options));
      }
      return handle;
    };
    fs.lstat = async (file, ...args) => {
      const stat = await lstat(file, ...args);
      return applies(file) ? allocated(stat) : stat;
    };
    fs.link = async (file, dest) => {
      if (!applies(file)) return link(file, dest);
      linkAttempts++;
      throw Object.assign(Error("No hard links on this volume."), {code:"ENOTSUP"});
    };
    await run();
    assert.ok(linkAttempts >= 2, "Exercise the no-hard-link fallback");
  } finally {
    Object.assign(fs, {open, lstat, link});
  }
}

async function check(dir) {
  const userData = path.join(dir, "settings");
  const storage = createStorage({userData, chooseFolder:async () => dir});
  try {
    await storage.pickStorage("models");
    await storage.pickStorage("exports");
    for (const name of ["NUL.wav", "aux.channel.mid", "COM1.srt", "LpT² .txt", "CONOUT$.vmap"]) {
      const transfer = await storage.startExport(name, 0);
      const safe = process.platform === "win32" ? "_" + name : name;
      assert.equal(await storage.finishExport(transfer), safe);
      assert.equal((await fs.stat(path.join(dir, safe))).size, 0);
    }
    const bytes = Buffer.alloc(65437, 0x5a);
    const sha = createHash("sha256").update(bytes).digest("hex");
    assert.equal(await storage.modelExists(sha), false);
    await storage.writeModel(sha, bytes);
    assert.equal(await storage.modelExists(sha), true);
    assert.deepEqual(Buffer.from(await storage.readModel(sha)), bytes);
    await storage.writeModel(sha, bytes);
    assert.deepEqual(await parts(await storage.modelRoot()), []);
    assert.deepEqual(await parts(userData), []);

    await fs.writeFile(path.join(dir, "mix.wav"), "keep me", {flag:"wx"});
    const id = await storage.startExport("mix.wav", bytes.length);
    await storage.appendExport(id, bytes.subarray(0, 123));
    await storage.appendExport(id, bytes.subarray(123));
    assert.equal(await storage.finishExport(id), "mix (2).wav");
    assert.equal(await fs.readFile(path.join(dir, "mix.wav"), "utf8"), "keep me");
    assert.deepEqual(await fs.readFile(path.join(dir, "mix (2).wav")), bytes);
    const cancelled = await storage.startExport("cancel.wav", bytes.length);
    await storage.appendExport(cancelled, bytes.subarray(0, 64));
    await storage.cancelExport(cancelled);
    assert.deepEqual(await parts(dir), []);

    // Replace the name while the handle remains open. Never publish or delete
    // the replacement, even if it is the same size or points to the exact file.
    for (const kind of ["regular", "symlink"]) {
      const name = kind + ".wav";
      const transfer = await storage.startExport(name, bytes.length);
      await storage.appendExport(transfer, bytes);
      const pending = await parts(dir);
      assert.equal(pending.length, 1);
      const file = path.join(dir, pending[0]);
      const original = path.join(dir, kind + "-original");
      await fs.rename(file, original);
      const other = Buffer.alloc(bytes.length, 0x38);
      if (kind === "regular") await fs.writeFile(file, other, {flag:"wx"});
      else {
        try { await fs.symlink(original, file); }
        catch (error) {
          const denied = process.platform === "win32" && error.code === "EPERM";
          if (!denied && (!external || !["EPERM","ENOTSUP","EOPNOTSUPP","ENOSYS","EINVAL"].includes(error.code)))
            throw error;
          await storage.cancelExport(transfer);
          console.log("Skipping symlink check on a volume without symlinks.");
          continue;
        }
      }
      await assert.rejects(storage.finishExport(transfer));
      await assert.rejects(fs.lstat(path.join(dir, name)), {code:"ENOENT"});
      if (kind === "regular") assert.deepEqual(await fs.readFile(file), other);
      else assert.equal(await fs.readlink(file), original);
      assert.deepEqual(await fs.readFile(original), bytes);
      await fs.unlink(file);
    }
    assert.equal(storage.busy(), false);
  } finally {
    await storage.close();
  }
}

async function main() {
  const base = await fs.realpath(external || os.tmpdir());
  for (const simulated of external ? [false] : [false, true]) {
    const dir = await fs.mkdtemp(path.join(base, "vm-storage-"));
    try {
      if (simulated) await emulate(dir, () => check(dir));
      else await check(dir);
      console.log("PASS · model cache, export naming, cleanup and file replacement · " +
        (simulated ? "changing inodes and no hard links" : "native volume"));
    } finally {
      await fs.rm(dir, {recursive:true, force:true});
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
