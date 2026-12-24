// Hex Helper 0.12.10 bundles whisper.cpp alongside its desktop application.
// Only the local speech CLI is used. No account, HTTP control server or database.
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { join } = path;
const languages = new Set(["auto", "tr", "en", "de", "fr", "es", "it", "ar", "ru", "pt", "ja", "zh"]);
const rate = 16000;
const maxBytes = 60*rate*3+65536;
const cancelled = () => Error("Transcription cancelled.");

// Re-encode canonical PCM16 so the subprocess sees no arbitrary embedded
// metadata, additional streams or files masquerading as audio.
function pcm(input) {
  if (!(input instanceof Uint8Array || input instanceof ArrayBuffer) || input.byteLength>maxBytes)
      throw Error("Send up to 60 seconds of mono 16 kHz PCM WAV audio.");
  const b = Buffer.from(input);
  const invalid = () => Error("Expected mono 16 kHz, 16-bit or 24-bit PCM WAV.");
  if (
    b.length < 44 || b.toString("latin1", 0, 4) !== "RIFF" ||
    b.toString("latin1", 8, 12) !== "WAVE" || b.readUInt32LE(4) !== b.length - 8
  ) throw invalid();
  let step, src;
  for (let p = 12; p+8 <= b.length; ) {
    const key = b.toString("latin1", p, p+4), n = b.readUInt32LE(p+4);
    p += 8;
    if (p+n>b.length) throw invalid();
    if (key === "fmt ") {
      if (step || n<16 || b.readUInt16LE(p) !== 1||b.readUInt16LE(p+2) !== 1||b.readUInt32LE(p+4) !== rate) throw invalid();
      step = b.readUInt16LE(p+14)/8;
      if (![2, 3].includes(step) || b.readUInt16LE(p+12) !== step || b.readUInt32LE(p+8) !== rate*step) throw invalid();
    } else if (key === "data") {
      if (src) throw invalid();
      src = b.subarray(p, p+n);
    }
    p += n+(n&1);
  }
  const frames = src?.length/step;
  if (!Number.isInteger(frames) || frames <= 0||frames>60*rate) throw invalid();
  const wav = Buffer.alloc(44+frames*2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length-8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate*2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames*2, 40);
  if (step === 2) src.copy(wav, 44);
  else for (let i = 0; i<frames; i++) wav.writeInt16LE(src.readInt16LE(3*i+1), 44+2*i);
  return {wav, duration:frames/rate};
}

// No path supplied by a renderer or HTTP caller ever enters discovery.
// Resolve the managed 'current' symlink only inside the installer's versions tree.
async function trusted(file, kind = "file") {
  try {
    const stat = await fs.lstat(file);
    if (![0, process.getuid()].includes(stat.uid) || (stat.mode & 0o022)) return false;
    if (file !== await fs.realpath(file)) return false;
    if (kind === "dir") return stat.isDirectory();
    if (!stat.isFile()) return false;
    if (kind !== "bin") return true;
    if (!(stat.mode&0o111)) return false;
    const handle = await fs.open(file, "r");
    try {
      const buf = Buffer.alloc(4);
      await handle.read(buf, 0, 4, 0);
      return process.platform === "darwin"?[0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(buf.readUInt32BE()):buf.readUInt32BE() === 0x7f454c46;
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}
async function discover() {
  if (!["darwin", "linux"].includes(process.platform)) return [];
  const home = os.homedir(), mac = process.platform === "darwin";
  const share = mac
    ? join(home, "Library/Application Support")
    : path.isAbsolute(process.env.XDG_DATA_HOME || "")
      ? process.env.XDG_DATA_HOME
      : join(home, ".local/share");
  const data = join(share, "jarvis/hex-helper");
  const runtimes = [], models = [];
  async function include(binaryDir, modelDir) {
    if (await trusted(binaryDir, "dir")) runtimes.push(binaryDir);
    if (await trusted(modelDir, "dir")) models.push(modelDir);
  }
  if (await trusted(data, "dir")) {
    await include(join(data, "runtimes"), join(data, "models"));
    const current = await fs.realpath(join(data, "current")).catch(() => null);
    const versions = await fs.realpath(join(data, "versions")).catch(() => null);
    if (
      current && versions && versions === join(data, "versions") &&
      path.dirname(current) === versions && await trusted(current, "dir") &&
      await trusted(join(current, ".hex-helper"))
    )
        await include(join(current, "runtimes"), join(current, "models"));
  }
  if (mac) for (const apps of [join(home, "Applications"), "/Applications"]) {
    const app = join(apps, "Hex Helper.app"), root = join(app, "Contents");
    if (
      !await trusted(app, "dir") || !await trusted(root, "dir") ||
      !await trusted(join(root, "MacOS/hex-helper"), "bin")
    ) continue;
    await include(join(root, "Helpers"), join(root, "Resources/models"));
  }
  let model;
  for (const dir of models) {
    const names = await fs.readdir(dir).catch(() => []);
    const accepted = names.filter((name) =>
      /^ggml-(?:tiny|base|small|medium|large-v[123](?:-turbo)?)(?:-q[458]_[01])?\.bin$/.test(name)).sort();
    for (const name of accepted) {
      const f = join(dir, name);
      if (await trusted(f) && (await fs.stat(f)).size >= 1024 * 1024) {
        model = f;
        break;
      }
    }
    if (model) break;
  }
  if (!model) return [];
  const choices = mac
    ? [["coreml", "Core ML"], ["metal", "Metal"], ["metal", "CPU"]]
    : [["cuda", "CUDA"], ["hip", "HIP"], ["vulkan", "Vulkan"], ["cpu", "CPU"]];
  const results = [];
  for (const [suffix, engine] of choices) {
    if (suffix === "coreml") {
      const encoder = model.replace(/(?:-q[458]_[01])?\.bin$/, "-encoder.mlmodelc");
      if (!await trusted(encoder, "dir") || !await trusted(join(encoder, "coremldata.bin"))) continue;
    }
    for (const dir of runtimes) {
      const binary = join(dir, "whisper-cli-"+suffix);
      if (await trusted(binary, "bin")) {
        results.push({ engine, binary, model });
        break;
      }
    }
  }
  return results;
}

function timing(offsets, duration) {
  const a = offsets?.from, b = offsets?.to;
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a<0 || b<a || a>=duration*1000) return;
  return {start:a/1000, end:Math.min(b/1000, duration)};
}
// Full whisper.cpp JSON reports token offsets in milliseconds, not a forced
// alignment. Join continuation pieces without inventing word timestamps.
function wordTimes(row, duration) {
  if (!Array.isArray(row.tokens)) return [];
  const out = [];
  for (const tok of row.tokens) {
    const raw = tok?.text;
    if (typeof raw !== "string" || !raw.trim() || /^\s*\[_/.test(raw)) continue;
    const value = raw.trim(), prev = out.at(-1), t = timing(tok.offsets, duration);
    if (!t) {
      if (prev && !/[\p{L}\p{N}]/u.test(value)) { prev.text += value; continue; }
      return [];
    }
    if (!prev || /^\s/u.test(raw) || /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(value))
      out.push({text:value,...t});
    else {
      prev.text += value;
      prev.end = Math.max(prev.end, t.end);
    }
  }
  if (out.some(w => w.end <= w.start) || out.map(w => w.text).join("").replace(/\s/g, "") !== row.text.replace(/\s/g, "")) return [];
  return out;
}
function normalize(result, duration, language) {
  if (!Array.isArray(result?.transcription)) throw Error("Invalid Hex Helper transcript.");
  const segments = [], words = [], lines = [];
  let valid = true;
  for (const row of result.transcription) {
    if (typeof row?.text !== "string" || !row.text.trim()) continue;
    const text = row.text.trim();
    lines.push(text);
    const t = timing(row.offsets, duration);
    if (t && t.end>t.start)segments.push({text,...t});
    const timed = wordTimes(row, duration);
    if (!timed.length) valid = false;
    for (const w of timed) {
      if (words.length && w.start<words.at(-1).end) valid = false;
      words.push(w);
    }
  }
  const detected = result.result?.language;
  return {
    text: lines.join(" "),
    language: typeof detected === "string" && /^[a-z]{2,3}$/.test(detected) ? detected : language,
    words: valid ? words : [],
    segments,
  };
}

function execute(candidate, job, dir, language, index) {
  const { binary, engine, model } = candidate;
  const args = [
    "-m", model, "-f", "input.wav", "-l", language, "-of", "out" + index,
    "-ojf", "-bs", "3", "-bo", "3", "-nf", "-t", "3",
  ];
  if (engine === "CPU") args.push("-ng");
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      cwd: dir,
      shell: false,
      stdio: "ignore",
      env: {
        HOME: os.homedir(),
        PATH: "/usr/bin:/bin",
        TMPDIR: dir,
        LANG: "en_US.UTF-8",
      },
    });
    job.child = child;
    child.once("error", () => reject(Error("Could not start Hex Helper.")));
    child.once("close", (code) => {
      if (job.child === child) job.child = null;
      if (code === 0) resolve();
      else reject(Error("The Hex Helper runtime failed."));
    });
  });
}

function createHexHelper() {
  let active;
  async function status() {
    const [first] = await discover();
    return {
      available: !!first,
      engine: first?.engine || "",
      model: first ? path.basename(first.model) : "",
    };
  }
  async function transcribe(owner, bytes, language = "auto") {
    if (active) throw Error("Another local transcription is in progress.");
    if (!languages.has(language)) throw Error("Unsupported transcription language.");
    const { wav, duration } = pcm(bytes);
    const job = (active = { owner });
    const guard = () => {
      if (job.cancelled) throw cancelled();
      if (job.timeout) throw Error("Hex Helper timed out.");
    };
    const timer = setTimeout(() => {
      job.timeout = true;
      job.child?.kill("SIGKILL");
    }, 180000);
    let dir;
    try {
      const choices = await discover();
      guard();
      if (!choices.length)
        throw Error("Install Hex Helper with its local multilingual Whisper model.");
      if (!wav.subarray(44).some(Boolean))
        return { text: "", language, words: [], segments: [] };
      dir = await fs.mkdtemp(join(os.tmpdir(), "voice-map-asr-"));
      await fs.writeFile(join(dir, "input.wav"), wav, { mode: 0o600, flag: "wx" });
      for (const [index, candidate] of choices.entries()) {
        guard();
        try {
          await execute(candidate, job, dir, language, index);
          guard();
          const file = join(dir, "out" + index + ".json");
          const stat = await fs.lstat(file);
          if (!stat.isFile() || stat.size > 4194304) throw Error("Invalid transcript.");
          const text = await fs.readFile(file, "utf8");
          guard();
          return {
            ...normalize(JSON.parse(text), duration, language),
            engine: candidate.engine,
          };
        } catch {
          // A bundled GPU runtime can exist without a usable device.
          // Try the next local engine unless the caller has cancelled.
          guard();
        }
      }
      throw Error("Local transcription failed. Verify the Hex Helper runtime and model.");
    } catch (e) {
      guard();
      if (e.code) throw Error("Could not prepare the private transcription workspace.");
      throw e;
    } finally {
      clearTimeout(timer);
      try {
        if (dir) await fs.rm(dir, { recursive: true, force: true });
      } finally {
        active = null;
        job.finish?.();
      }
    }
  }
  async function cancel(owner) {
    if (!active || active.owner !== owner) return false;
    active.cancelled = true;
    const job = active;
    const done = (job.done ??= new Promise((resolve) => {
      job.finish = resolve;
    }));
    job.child?.kill("SIGKILL");
    await done;
    return true;
  }
  return {
    status,
    transcribe,
    cancel,
    busy: () => !!active,
    close: () => active ? cancel(active.owner) : Promise.resolve(),
  };
}
module.exports = { createHexHelper, maxBytes, normalize, pcm };
