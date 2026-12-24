// The renderer only supplies a digest, export basename or opaque transfer ID.
// All paths come from the native folder picker or the app's private settings.
const fs = require("node:fs/promises");
const { constants: flags } = require("node:fs");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { createHash, randomUUID } = require("node:crypto");

const modelDir = "Voice Map Models";
const marker = ".voice-map-folder-id";
const maxModel = 512 * 1024 * 1024;
const maxBlock = 4 * 1024 * 1024;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const kinds = ["models", "exports"];
function checkKind(kind) {
  if (!kinds.includes(kind)) throw Error("Unknown storage folder.");
}
function checkHash(sha) {
  if (typeof sha !== "string" || !/^[0-9a-f]{64}$/.test(sha))
    throw Error("Invalid model checksum.");
}
function exportName(name, index) {
  if (typeof name !== "string" || name !== name.trim() ||
      /^[.]/.test(name) || /[\\/<>:"|?*\x00-\x1f\x7f]/.test(name) ||
      !/^.+\.(vmap|wav|mid|midi|srt|txt|json|csv|vtt)$/i.test(name))
    throw Error("Choose a valid Voice Map export filename.");
  const ext = path.extname(name);
  let base = path.basename(name, ext);
  // Leave room for a suffix, even on a byte-limited filesystem.
  if (Buffer.byteLength(base) > 230)
    base = Array.from(base).slice(0, 57).join("");
  return base + (index > 1 ? " (" + index + ")" : "") + ext;
}
async function readFile(file, limit) {
  const fd = await fs.open(file, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > limit) throw Error("Unexpected storage file.");
    const bytes = await fd.readFile();
    if (bytes.length !== stat.size) throw Error("Incomplete storage file.");
    return bytes;
  } finally {
    await fd.close();
  }
}
async function checkFolder(folder) {
  if (!path.isAbsolute(folder) || folder === path.parse(folder).root ||
      !(await fs.lstat(folder)).isDirectory() || await fs.realpath(folder) !== folder)
    throw Error("Choose a regular folder without symbolic links.");
}
async function identify(folder) {
  // Disk IDs and inode numbers can change across exFAT remounts. Never recreate
  // a missing marker or folder except after an explicit native picker action.
  const file = path.join(folder, marker);
  try {
    await fs.writeFile(file, randomUUID(), { flag: "wx", mode: 0o600 });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  const id = (await readFile(file, 36)).toString();
  if (!/^[0-9a-f-]{36}$/.test(id)) throw Error("Invalid folder identifier.");
  return id;
}
async function verify(entry) {
  if (!entry) throw Error("Choose a storage folder first.");
  try {
    await checkFolder(entry.folder);
    const id = await readFile(path.join(entry.folder, marker), 36);
    if (id.toString() === entry.id) return entry.folder;
  } catch {}
  throw Error("Storage folder unavailable. Reconnect the original disk or choose a folder again.");
}
async function stage(folder) {
  const file = path.join(folder, ".voice-map-" + randomUUID() + ".part");
  const handle = await fs.open(file, "wx", 0o600);
  try {
    return { file, handle, identity: await handle.stat() };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}
async function ownFile(temp) {
  const stat = await fs.lstat(temp.file);
  if (!stat.isFile() || stat.dev !== temp.identity.dev || stat.ino !== temp.identity.ino)
    throw Error("The temporary file changed during export.");
  return stat;
}
async function discard(temp, entry) {
  await temp.handle.close().catch(() => {});
  try {
    if (entry) await verify(entry);
    await ownFile(temp);
    await fs.unlink(temp.file);
  } catch {} // An ejected disk or a replaced path must not trigger more writes.
}
async function publish(temp, destination) {
  await ownFile(temp);
  try {
    // Creating a hard link is atomic and never replaces an existing name.
    await fs.link(temp.file, destination);
  } catch (error) {
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EINVAL"].includes(error.code))
      throw error;
    // exFAT does not support hard links. Keep the same no-replace semantics.
    await fs.copyFile(temp.file, destination, flags.COPYFILE_EXCL);
  }
}

function createStorage({ userData, chooseFolder }) {
  const config = path.join(userData, "storage-v1.json");
  const exports = new Map();
  let settings, queue = Promise.resolve(), pending = 0;
  // Serialize changes to the settings file and concurrent IPC writes/cancels.
  function serial(fn) {
    return (...args) => {
      pending++;
      const result = queue.then(() => fn(...args)).finally(() => { pending--; });
      queue = result.catch(() => {});
      return result;
    };
  }
  async function load() {
    if (settings) return settings;
    let data;
    try {
      data = JSON.parse((await readFile(config, 65536)).toString());
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      data = {};
    }
    settings = {};
    for (const kind of kinds) {
      const entry = data?.[kind];
      settings[kind] = typeof entry?.folder === "string" && typeof entry?.id === "string" &&
        (kind !== "models" || path.basename(entry.folder) === modelDir) ? entry : null;
    }
    return settings;
  }
  async function info() {
    const saved = await load(), out = {};
    for (const kind of kinds) {
      const item = saved[kind];
      out[kind] = item ? {
        name: path.basename(kind === "models" ? path.dirname(item.folder) : item.folder),
        available: await verify(item).then(() => true, () => false),
      } : null;
    }
    return out;
  }
  async function save(kind, entry) {
    const next = { ...await load(), [kind]: entry };
    await fs.mkdir(userData, { recursive: true, mode: 0o700 });
    const temp = await stage(userData);
    try {
      await temp.handle.writeFile(JSON.stringify(next));
      await temp.handle.sync();
      await temp.handle.close();
      await fs.rename(temp.file, config);
      settings = next;
    } finally { await discard(temp); }
    return info();
  }
  async function pickStorage(kind) {
    checkKind(kind);
    const selected = await chooseFolder(kind);
    if (!selected) return info();
    await checkFolder(selected);
    let folder = selected;
    if (kind === "models") {
      folder = path.join(selected, modelDir);
      try {
        await fs.mkdir(folder, { mode: 0o700 });
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
      await checkFolder(folder);
    }
    return save(kind, { folder, id: await identify(folder) });
  }
  async function root() {
    const { models } = await load();
    return models ? verify(models) : null;
  }
  // Only the native Production window needs the path and marker. The mixer
  // and paired browsers never receive them through storageInfo.
  async function projectInfo() {
    const entry = (await load()).exports;
    if (!entry) return null;
    return {
      project: entry.folder, projectId: entry.id,
      available: await verify(entry).then(() => true, () => false),
    };
  }
  // RVC jobs run in their own directory. Keep both the input and the
  // temporary result on the selected disk, even if the setting changes.
  async function renderSpace() {
    const entry = (await load()).exports;
    const parent = entry ? await verify(entry) : await fs.realpath(tmpdir());
    const dir = await fs.mkdtemp(path.join(parent, ".voice-map-render-"));
    const identity = await fs.lstat(dir);
    async function check() {
      if (entry) await verify(entry);
      const current = await fs.lstat(dir);
      if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino)
        throw Error("Render folder changed. Reconnect the original disk.");
    }
    let id;
    try {
      await check();
      id = await identify(dir);
    } catch (error) {
      await check().then(() => fs.rmdir(dir)).catch(() => {});
      throw error;
    }
    async function validate() {
      await check();
      await verify({folder:dir, id});
    }
    return {
      dir, id, validate,
      async remove() {
        await validate();
        await fs.rm(dir, {recursive:true, force:true});
      },
    };
  }
  // Availability only. readModel still checks every byte before inference.
  async function modelExists(sha) {
    checkHash(sha);
    const entry = (await load()).models;
    const folder = await verify(entry);
    try {
      const file = await fs.lstat(path.join(folder,sha + ".bin"));
      return file.isFile() && file.size > 0 && file.size <= maxModel;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await verify(entry);
      return false;
    }
  }
  async function readModel(sha) {
    checkHash(sha);
    const entry = (await load()).models;
    const folder = await verify(entry);
    let bytes;
    try {
      bytes = await readFile(path.join(folder, sha + ".bin"), maxModel);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await verify(entry);
      return null;
    }
    if (!bytes.length || digest(bytes) !== sha)
      throw Error("Saved model checksum mismatch. Check the models folder.");
    // Send only these bytes over IPC, never a shared backing buffer.
    return bytes.byteLength === bytes.buffer.byteLength
      ? new Uint8Array(bytes.buffer)
      : Uint8Array.from(bytes);
  }
  async function writeModel(sha, bytes) {
    checkHash(sha);
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > maxModel ||
        digest(bytes) !== sha) throw Error("Model checksum or size is invalid.");
    if (await readModel(sha)) return;
    const entry = (await load()).models;
    const folder = await verify(entry);
    const temp = await stage(folder);
    try {
      await temp.handle.writeFile(bytes);
      await temp.handle.sync();
      await temp.handle.close();
      await verify(entry);
      try { await publish(temp, path.join(folder, sha + ".bin")); }
      catch (error) {
        if (error.code !== "EEXIST" || !(await readModel(sha))) throw error;
      }
    } finally { await discard(temp, entry); }
  }
  async function startExport(name, size) {
    exportName(name, 1);
    if (!Number.isSafeInteger(size) || size < 0) throw Error("Invalid export size.");
    const entry = (await load()).exports;
    const temp = await stage(await verify(entry));
    const id = randomUUID();
    exports.set(id, { entry, temp, name, size, written: 0 });
    return id;
  }
  async function cancelExport(id) {
    const item = exports.get(id);
    if (!item) return;
    exports.delete(id);
    await discard(item.temp, item.entry);
  }
  async function appendExport(id, data) {
    const item = exports.get(id);
    if (!item) throw Error("Unknown export.");
    try {
      if (!(data instanceof Uint8Array) || !data.length || data.length > maxBlock ||
          item.written + data.length > item.size) throw Error("Invalid export block.");
      await verify(item.entry);
      await item.temp.handle.writeFile(data);
      item.written += data.length;
    } catch (error) {
      await cancelExport(id);
      throw error;
    }
  }
  async function finishExport(id) {
    const item = exports.get(id);
    if (!item) throw Error("Unknown export.");
    const { entry, temp, name, written, size } = item;
    try {
      if (written !== size || (await temp.handle.stat()).size !== size)
        throw Error("Incomplete export.");
      await temp.handle.sync();
      await temp.handle.close();
      const folder = await verify(entry);
      for (let i = 1; i <= 10000; i++) {
        const file = exportName(name, i);
        try {
          await publish(temp, path.join(folder, file));
          return file;
        } catch (e) {
          if (e.code !== "EEXIST") throw e;
        }
      }
      throw Error("Choose another export filename.");
    } finally { await cancelExport(id); }
  }
  return {
    storageInfo: serial(info),
    pickStorage: serial(pickStorage),
    resetStorage: serial(kind => { checkKind(kind); return save(kind, null); }),
    modelRoot: serial(root),
    projectInfo: serial(projectInfo),
    renderSpace: serial(renderSpace),
    modelExists: serial(modelExists),
    readModel: serial(readModel),
    writeModel: serial(writeModel),
    startExport: serial(startExport),
    appendExport: serial(appendExport),
    finishExport: serial(finishExport),
    cancelExport: serial(cancelExport),
    busy: () => pending > 0 || exports.size > 0,
    close: serial(async () => { for (const id of exports.keys()) await cancelExport(id); }),
  };
}
module.exports = { createStorage };
