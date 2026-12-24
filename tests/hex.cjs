// Offline integration test. Exercise the real discovery, validation, process
// lifecycle and cleanup paths with a stand-in for the expensive native decoder.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { EventEmitter } = require("node:events");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const cp = require("node:child_process");

function clip() {
  const b = Buffer.alloc(44 + 16000 * 3);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(48000, 28);
  b.writeUInt16LE(3, 32);
  b.writeUInt16LE(24, 34);
  b.write("data", 36);
  b.writeUInt32LE(48000, 40);
  b.writeIntLE(-8388608, 44, 3);
  b.writeIntLE(8388607, 47, 3);
  return b;
}

async function test() {
  const root = await fs.mkdtemp(join(await fs.realpath(tmpdir()), "vm-test-"));
  const mac = process.platform === "darwin";
  const data = mac ? join(root, "Library/Application Support") : root;
  const base = join(data, "jarvis/hex-helper");
  const release = mac ? base : join(base, "versions/rust-test");
  const bin = join(release, "runtimes", mac ? "whisper-cli-metal" : "whisper-cli-cpu");
  const model = join(release, "models/ggml-tiny-q5_1.bin");
  const old = { ...process.env };
  const spawn = cp.spawn;
  const token = (text, from, to) => ({ text, offsets: { from, to } });
  const result = {
    result: { language: "tr" },
    transcription: [{
      ...token(" Merhaba dünya!", 30, 950),
      tokens: [
        token("[_BEG_]", 0, 0), token(" Mer", 30, 190),
        token("haba", 190, 450), token(" dünya", 500, 930), token("!", 930, 950)
      ],
    }],
  };
  let paused, started, scratch, seen;
  try {
    process.env.XDG_DATA_HOME = process.env.HOME = root;
    process.env.TEST_SECRET_DO_NOT_PASS = "private";
    await fs.mkdir(join(release, "runtimes"), { recursive: true, mode: 0o700 });
    await fs.mkdir(join(release, "models"), { mode: 0o700 });
    if (!mac) {
      await fs.writeFile(join(release, ".hex-helper"), "");
      await fs.symlink(release, join(base, "current"));
    }
    await fs.writeFile(bin, Buffer.from(mac ? "cffaedfe" : "7f454c46", "hex"), { mode: 0o700 });
    await fs.writeFile(model, "");
    await fs.truncate(model, 1048576);
    cp.spawn = (exe, args, opts) => {
      const child = new EventEmitter();
      scratch = opts.cwd;
      seen = { exe, args, opts };
      child.kill = () => child.emit("close", null);
      if (paused) started();
      else setImmediate(async () => {
        try {
          const output = args[args.indexOf("-of") + 1];
          await fs.writeFile(join(scratch, output + ".json"), JSON.stringify(result));
          child.emit("close", 0);
        } catch (e) {
          child.emit("error", e);
        }
      });
      return child;
    };
    const { createHexHelper, pcm, normalize, maxBytes } = require("../desktop/hex.cjs");
    const api = createHexHelper(), owner = Symbol("test");
    const data = clip(), { wav, duration } = pcm(data);
    assert.equal(duration, 1);
    assert.equal(wav.readUInt16LE(34), 16);
    assert.equal(wav.readInt16LE(44), -32768);
    assert.equal(wav.readInt16LE(46), 32767);
    assert(pcm(Uint8Array.from(wav).buffer).wav.equals(wav));
    assert.throws(() => pcm(Buffer.alloc(maxBytes + 1)), /60 seconds/);
    const stereo = Buffer.from(data);
    stereo.writeUInt16LE(2, 22);
    assert.throws(() => pcm(stereo), /mono/);
    await assert.rejects(api.transcribe(owner, data, "../model"), /language/);
    await assert.rejects(api.transcribe(owner, "path", "en"), /PCM/);
    assert(!seen);
    const status = await api.status();
    assert.equal(status.available, true);
    assert.equal(status.model, "ggml-tiny-q5_1.bin");
    assert(!JSON.stringify(status).includes(root));
    const out = await api.transcribe(owner, data, "auto");
    assert.equal(out.text, "Merhaba dünya!");
    assert.equal(out.language, "tr");
    assert.deepEqual(out.words, [
      { text: "Merhaba", start: 0.03, end: 0.45 },
      { text: "dünya!", start: 0.5, end: 0.95 },
    ]);
    assert.deepEqual(out.segments, [{ text: out.text, start: 0.03, end: 0.95 }]);
    assert.deepEqual(normalize({ transcription: [token("Hello", 0, 900)] }, 1, "en").words, []);
    assert.equal(seen.exe, bin);
    assert.equal(seen.opts.shell, false);
    assert(!("TEST_SECRET_DO_NOT_PASS" in seen.opts.env));
    assert(seen.args.includes("-ojf") && seen.args.includes(model));
    await assert.rejects(fs.stat(scratch), /ENOENT/);

    paused = true;
    const began = new Promise((ok) => { started = ok; });
    const check = assert.rejects(api.transcribe(owner, data, "de"), /cancelled/);
    await began;
    assert.equal(await api.cancel(Symbol("other")), false);
    await assert.rejects(api.transcribe(Symbol(), data, "fr"), /in progress/);
    assert.equal(await api.cancel(owner), true);
    await check;
    assert.equal(api.busy(), false);
    await assert.rejects(fs.stat(scratch), /ENOENT/);
    if (!mac) {
      await fs.chmod(bin, 0o777);
      assert.equal((await api.status()).available, false);
      await fs.unlink(bin);
      await fs.symlink(process.execPath, bin);
      assert.equal((await api.status()).available, false);
    }
    console.log("PASS · Hex Helper discovery, PCM validation, word times, privacy, cancellation and cleanup");
  } finally {
    cp.spawn = spawn;
    for (const key of ["HOME", "XDG_DATA_HOME", "TEST_SECRET_DO_NOT_PASS"]) {
      if (old[key] == null) delete process.env[key];
      else process.env[key] = old[key];
    }
    await fs.rm(root, { force: true, recursive: true });
  }
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
