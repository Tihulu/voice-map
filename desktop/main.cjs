const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  session,
  shell,
} = require("electron");
const { spawn } = require("node:child_process"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { pathToFileURL } = require("node:url"),
  { createInterface } = require("node:readline"),
  { randomUUID } = require("node:crypto");
const studio = "studio://local/",
  smoke = process.argv.includes("--studio-smoke-test");
const pageRoot = path.resolve(__dirname, "web"),
  block = 4 * 1024 * 1024;
const views = new Set([
  "home",
  "studio",
  "training",
  "models",
  "hardware",
  "market",
  "voice",
  "restore",
  "narrate",
  "vocals",
  "music",
  "midi",
]);
let mixer,
  production,
  backend,
  child,
  pending,
  active,
  quitting = false;
protocol.registerSchemesAsPrivileged([
  {
    scheme: "studio",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      codeCache: true,
    },
  },
]);
// Packaging sets the edition. An environment variable must never enable a
// production subprocess or a pairing server in a mixer-only installation.
const portable = require("./package.json").edition === "portable";
app.setName(portable ? "Voice Map Portable" : "Voice Map");
function nativeExe() {
  if (process.env.VM_NATIVE_EXE) return path.resolve(process.env.VM_NATIVE_EXE);
  return process.platform === "darwin"
    ? path.join(process.resourcesPath, "..", "MacOS", "voice-map")
    : "/usr/bin/voice-map";
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let changingModels = false;
async function prepareModelChange() {
  if (active || (production && !production.isDestroyed()) || pairing.status().connected)
    throw Error("Finish the render, close Production and disconnect the paired studio before switching model folders.");
  if (pending) await pending.catch(()=>{});
  if (!backend) return;
  const previous = child;
  await api("quit", {});
  for(let i=0; i<50 && previous && child===previous; i++) await wait(50);
  if (child) throw Error("The production engine is busy. Try again in a moment.");
}
async function getBackend() {
  if (portable) throw Error("The native production engine is not bundled with Voice Map Portable.");
  if (backend) return backend;
  if (changingModels) throw Error("Finish choosing the model folder first.");
  if (pending) return pending;
  pending = storage.modelRoot().then(modelHome => new Promise((resolve, reject) => {
    const env = {...process.env};
    if (modelHome) env.VM_MODEL_HOME = modelHome;
    else delete env.VM_MODEL_HOME;
    const p = spawn(nativeExe(), ["--headless"], {
      stdio: ["ignore", "pipe", "pipe"], env,
    });
    child = p;
    let settled = false,
      last = "";
    const timer = setTimeout(() => {
      if (!settled) {
        p.kill();
        reject(Error("The local voice engine did not start."));
      }
    }, 20000);
    p.stderr.on("data", (x) => {
      last = (last + x.toString()).slice(-1000);
    });
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    createInterface({ input: p.stdout }).on("line", (line) => {
      if (
        settled ||
        !/^http:\/\/127\.0\.0\.1:\d+\/#(?:[a-f0-9]{48})$/.test(line)
      )
        return;
      const u = new URL(line);
      settled = true;
      clearTimeout(timer);
      const candidate = { origin: u.origin, token: u.hash.slice(1) };
      // A second headless process can return the URL of an older engine.
      // Never send work to a server pointing at a different library.
      requestApi(candidate, "session").then(session => {
        if ((session.modelHome ?? null) !== modelHome)
          throw Error("Close the other Voice Map engine before changing model folders.");
        backend = candidate;
        resolve(candidate);
      }).catch(e => {
        p.kill();
        reject(e);
      });
    });
    p.on("exit", (code) => {
      clearTimeout(timer);
      if (child === p) {
        child = null;
        backend = null;
      }
      if (!settled)
        reject(Error(last.trim() || "The local engine exited (" + code + ")."));
    });
  })).finally(() => {
    pending = null;
  });
  return pending;
}
async function api(name, body) {
  return requestApi(await getBackend(),name,body);
}
async function requestApi({ origin, token }, name, body) {
  const response = await fetch(origin + "/api/" + name, {
    method: body === undefined ? "GET" : "POST",
    headers: { "X-Voice-Map": token, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok)
    throw Error(result.error || "The local engine rejected the request.");
  return result;
}
function secureWindow(win, allowed) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (
        u.protocol === "https:" &&
        (u.hostname === "github.com" ||
          u.hostname === "huggingface.co" ||
          u.hostname === "tihulu.github.io")
      )
        shell.openExternal(u.href);
    } catch {}
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!allowed(url)) e.preventDefault();
  });
  win.webContents.on("will-attach-webview", (e) => e.preventDefault());
}
async function openProduction(view) {
  const { origin, token } = await getBackend();
  if (!views.has(view)) throw Error("Unknown workspace.");
  if (!production || production.isDestroyed()) {
    production = new BrowserWindow({
      width: 1240,
      height: 850,
      minWidth: 690,
      minHeight: 480,
      title: "Voice Map · Production Studio",
      webPreferences: {
        preload: path.join(__dirname, "production-preload.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    secureWindow(production, (url) => url.startsWith(origin + "/"));
    production.webContents.on("will-prevent-unload", event => {
      if (quitting || dialog.showMessageBoxSync(production, {
        type:"warning", buttons:["Keep working","Close Production"],
        defaultId:0, cancelId:0, message:"Close Production with work in progress?",
        detail:"Closing discards unsaved arrangements, recordings and queued work. A running native job can finish in the background.",
      })===1) event.preventDefault();
    });
    production.on("closed", () => {
      production = null;
    });
  }
  if (production.webContents.getURL().startsWith(origin + "/")) {
    // Switching tools should not reload the renderer or discard its queue.
    await production.webContents.executeJavaScript(
      "window.navigateProduction(" + JSON.stringify(view) + ")"
    );
  } else {
    await production.loadURL(origin + "/?view=" + encodeURIComponent(view) + "#" + token);
  }
  production.show();
  production.focus();
}
// Transfer a private channel directly between these two renderers. PCM and
// model bytes never pass through the main process or the pairing server.
ipcMain.on("production:stems", event => {
  const [port] = event.ports;
  if (!port) return;
  if (!production || production.isDestroyed() || event.sender !== production.webContents ||
      event.senderFrame !== production.webContents.mainFrame || !backend ||
      !event.senderFrame.url.startsWith(backend.origin + "/") ||
      !mixer || mixer.isDestroyed() || !mixer.webContents.getURL().startsWith(studio)) {
    port.postMessage({error:"Open the main Voice Map mixer and try again."});
    port.close();
    return;
  }
  mixer.webContents.postMessage("studio:stems", null, [port]);
});
// Only the two trusted top-level pages can exchange channel snapshots.
// The port is opaque to this process and never exposed to paired browsers.
ipcMain.on("studio:transfer",event=>{
  const [port] = event.ports;
  if (!port) return;
  if (event.ports.length!==1 || !backend || !production || production.isDestroyed() ||
      !mixer || mixer.isDestroyed() || event.senderFrame!==event.sender.mainFrame ||
      !production.webContents.getURL().startsWith(backend.origin+"/") ||
      !mixer.webContents.getURL().startsWith(studio) ||
      ![mixer.webContents,production.webContents].includes(event.sender)) {
    port.postMessage({error:"Open both editors and try again."});
    port.close();
    return;
  }
  const target = event.sender===mixer.webContents ? production : mixer;
  target.webContents.postMessage("studio:receive-tracks",null,[port]);
  target.show();
  target.focus();
});
// Both editors have independent origins. Only the local top-level renderers
// share the listening level. The mixer supplies the stored value on startup.
let masterVolume;
function masterWindow(win) {
  const prefix = win === mixer ? studio : backend && backend.origin + "/";
  if (!prefix || !win || win.isDestroyed()) return;
  const contents = win.webContents;
  if (!contents.isDestroyed() && contents.getURL().startsWith(prefix)) return contents;
}
function masterSender(event) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
  for (const win of [mixer, production]) {
    if (event.sender === masterWindow(win) &&
        event.senderFrame.url.startsWith(win === mixer ? studio : backend.origin + "/"))
      return win;
  }
}
ipcMain.handle("studio:master-current", event => masterSender(event) && masterVolume);
ipcMain.on("studio:master-set", (event, value) => {
  const sender = masterSender(event);
  if (!sender || !value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== 2 || !Number.isInteger(value.level) ||
      value.level < 0 || value.level > 100 || typeof value.muted !== "boolean") return;
  const { level, muted } = value;
  if (masterVolume?.level === level && masterVolume.muted === muted) return;
  masterVolume = { level, muted };
  masterWindow(sender === mixer ? production : mixer)?.send("studio:master", masterVolume);
});
const handlers = new Map();
let progressMessage = "";
function register(name, fn, desktopOnly = false) {
  // Only the local folder APIs and the scheduler are shared with Portable.
  if (portable && !desktopOnly) return;
  if (!desktopOnly) handlers.set(name, fn);
  ipcMain.handle("studio:" + name, (e, ...args) => {
    if (
      !mixer ||
      e.sender !== mixer.webContents ||
      e.senderFrame !== mixer.webContents.mainFrame ||
      !e.senderFrame.url.startsWith(studio)
    )
      throw Error("Unknown studio window.");
    return fn(...args);
  });
}
function state(id) {
  if (!active || active.id !== id)
    throw Error("This render is no longer active.");
  return active;
}
function current(id) {
  const s = state(id);
  if (s.cancelled) throw Error("Render cancelled.");
  return s;
}
async function stopActive() {
  const s = active;
  if (!s) return;
  s.cancelled = true;
  if (s.job != null) {
    const job = await api("status?id=" + s.job);
    if (job.id === s.job && job.phase === "running") await api("stop", {id:s.job});
  }
}
async function release(s) {
  if (!s) return;
  await s.out?.close().catch(() => {});
  await s.input?.close().catch(() => {});
  await fs.rm(s.dir, { force: true, recursive: true });
  if (active === s) active = null;
}
const fields = [
  "character",
  "pitch",
  "indexRate",
  "protection",
  "dynamics",
  "correction",
  "blend",
  "gainDb",
  "method",
  "speakerId",
  "registerHz",
  "formantTone",
  "formantQuefrency",
  "pitchCents",
  "filterRadius",
  "pitchRange",
];
// The session owner is never accepted from an IPC payload.
const hex = portable ? null : require("./hex.cjs").createHexHelper();
const storage = require("./storage.cjs").createStorage({
  userData: app.getPath("userData"),
  async chooseFolder(kind) {
    const result = await dialog.showOpenDialog(mixer, {
      title: kind === "models" ? "Choose where to store Voice Map Models" : "Choose the export folder",
      properties: ["openDirectory", "createDirectory"],
      buttonLabel: "Use this folder",
    });
    return result.canceled ? null : result.filePaths[0];
  },
});
// Filesystem access belongs to the built-in studio. Do not register these
// capabilities in the optional browser bridge's map of native operations.
for (const name of ["pickStorage", "resetStorage"]) {
  register(name, async (kind) => {
    if (kind !== "models") return storage[name](kind);
    if (changingModels) throw Error("Another folder selection is in progress.");
    changingModels = true;
    try {
      if (!portable) await prepareModelChange();
      return await storage[name](kind);
    } finally { changingModels = false; }
  }, true);
}
for (const name of [
  "storageInfo", "modelExists", "readModel", "writeModel",
  "startExport", "appendExport", "finishExport", "cancelExport",
]) register(name, storage[name], true);
// Let the OS throttle idle windows, but keep the job scheduler responsive
// while an audio task is running under a different foreground application.
register("render-activity", busy => {
  if (typeof busy !== "boolean") throw Error("Invalid mixer state.");
  mixer.webContents.setBackgroundThrottling(!busy);
}, true);
const studioOwner = Symbol("Electron transcription");
register("hex-status", () => hex.status());
register("hex-transcribe", (bytes, language) =>
  hex.transcribe(studioOwner, bytes, language),
);
register("hex-cancel", () => hex.cancel(studioOwner));

const speakerImports = new Map();
const pairing = portable ? null : require("./bridge.cjs").bridge({
  hex,
  handlers,
  views,
  backend: getBackend,
  imports: speakerImports,
  progress: () => progressMessage,
  activeRender: () => active,
});
register("issue-code", () => pairing.issue());
register("connection", () => pairing.status());
register("disconnect", () => {
  if (active) throw Error("Finish your render before disconnecting.");
  pairing.stop();
});
app.on("will-quit", () => {
  pairing?.stop();
  void hex?.close();
});
async function speakerRows() {
  const [sessionInfo, job] = await Promise.all([api("session"), api("status")]);
  const saved = Array.isArray(sessionInfo.saved?.channels)
    ? sessionInfo.saved.channels
    : [];
  const paths =
    job.phase === "done" && ["split", "pixit"].includes(job.action)
      ? job.result?.tracks
      : null;
  const rows = Array.isArray(paths)
    ? paths.map(
        (file) => saved.find((row) => row.path === file) || { path: file },
      )
    : saved;
  return rows
    .filter(
      (row) =>
        typeof row?.path === "string" &&
        path.isAbsolute(row.path) &&
        /\.wav$/i.test(row.path),
    )
    .slice(0, 256);
}
register("speaker-count", async () => (await speakerRows()).length);
register("release-speakers", () => {
  speakerImports.clear();
});
register("speaker-files", async () => {
  const rows = await speakerRows();
  const valid = await Promise.all(
    rows.map(async (row, i) => {
      const file = await fs.realpath(row.path);
      if (!(await fs.stat(file)).isFile())
        throw Error(
          "A speaker WAV is missing. Open Conversation to select its recording.",
        );
      const id = randomUUID();
      const settings = Object.fromEntries(
        fields
          .filter((key) => Object.hasOwn(row, key))
          .map((key) => [key, row[key]]),
      );
      return {
        id,
        file,
        name: "Speaker " + (i + 1),
        settings,
        model: row.model || "",
      };
    }),
  );
  speakerImports.clear();
  return valid.map(({ id, file, ...info }) => {
    speakerImports.set(id, file);
    return { ...info, url: studio + "clips/" + id };
  });
});
register("voices", async () =>
  (await api("session")).models.map(({ id, name, index }) => ({
    id,
    name,
    index: !!index,
  })),
);
register("production", openProduction);
register("begin", async (opts) => {
  if (active) throw Error("Finish the active render first.");
  if (!/^[a-f0-9]{16}$/.test(opts?.model))
    throw Error("Choose a local RVC weight.");
  const settings = Object.fromEntries(
    fields
      .filter((k) => Object.hasOwn(opts.settings || {}, k))
      .map((k) => [k, opts.settings[k]]),
  );
  const s = { id: randomUUID(), model: opts.model, settings, size: 0 };
  active = s;
  progressMessage = "";
  try {
    s.dir = await fs.mkdtemp(path.join(os.tmpdir(), "voice-map-render-"));
    s.source = path.join(s.dir, "input.wav");
    s.input = await fs.open(s.source, "wx", 0o600);
    return s.id;
  } catch (e) {
    if (s.dir) await release(s);
    else active = null;
    throw e;
  }
});
register("append", async (id, data) => {
  const s = current(id);
  if (
    !s.input ||
    s.job != null ||
    !(data instanceof Uint8Array) ||
    !data.length ||
    data.length > block ||
    s.size + data.length > 0x100000008
  )
    throw Error("Invalid WAV block.");
  await s.input.writeFile(data);
  s.size += data.length;
});
register("render", async (id) => {
  const s = current(id);
  if (!s.input || s.size < 44) throw Error("Choose a complete WAV recording.");
  await s.input.close();
  s.input = null;
  const sessionInfo = await api("session");
  if (!sessionInfo.models.some((x) => x.id === s.model))
    throw Error("The selected voice is missing from the library.");
  current(id);
  // Production and RVC share one native slot. Wait for it without blocking
  // the renderer. The server arbitrates simultaneous starts atomically.
  while (s.job == null) {
    current(id);
    try {
      const resp = await api("job", {
        action: "recipe", goal: "voice", owner:"mixer",
        target:s.model, source:s.source, project:s.dir, ...s.settings,
      });
      s.job = resp.id;
    } catch (e) {
      if (!e.message.startsWith("Another job is running")) throw e;
      progressMessage = "Waiting for the local production engine…";
      mixer?.webContents.send("studio:progress",progressMessage);
      await wait(600);
    }
  }
  if (s.cancelled) await stopActive();
  let last = "";
  for (;;) {
    const job = await api("status?id=" + s.job);
    if (job.id !== s.job) throw Error("The local render was replaced.");
    if (job.phase === "done") {
      current(id);
      const file = await fs.realpath(job.result.files[0]),
        dir = await fs.realpath(s.dir);
      if (!file.startsWith(dir + path.sep))
        throw Error("Unexpected render location.");
      s.out = await fs.open(file, "r");
      s.resultSize = (await s.out.stat()).size;
      return s.resultSize;
    }
    if (job.phase === "cancelled") throw Error("Render cancelled.");
    if (job.phase === "error")
      throw Error(
        job.logs?.filter((x) => x.includes("failed")).at(-1) ||
          job.logs?.at(-1) ||
          "RVC conversion failed.",
      );
    const log = job.logs?.at(-1);
    if (log && log !== last) {
      last = log;
      progressMessage = log.slice(0, 250);
      mixer?.webContents.send("studio:progress", log.slice(0, 250));
    }
    await wait(300);
  }
});
register("read", async (id, start) => {
  const s = current(id);
  if (
    !s.out ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start >= s.resultSize
  )
    throw Error("Invalid render offset.");
  const buffer = Buffer.alloc(Math.min(block, s.resultSize - start));
  const { bytesRead } = await s.out.read(buffer, 0, buffer.length, start);
  if (!bytesRead) throw Error("Incomplete render.");
  return buffer.subarray(0, bytesRead);
});
register("cancel", stopActive);
register("close", async (id) => {
  const s = state(id);
  await release(s);
});
function setupProtocol() {
  const mime = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".wasm": "application/wasm",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webmanifest": "application/manifest+json",
    ".txt": "text/plain",
    ".woff2": "font/woff2",
  };
  protocol.handle("studio", async (req) => {
    const u = new URL(req.url);
    if (
      u.hostname === "local" &&
      req.method === "GET" &&
      u.pathname.startsWith("/clips/")
    ) {
      const file = speakerImports.get(u.pathname.slice(7));
      if (!file) return new Response(null, { status: 404 });
      try {
        const r = await net.fetch(pathToFileURL(file).href);
        return new Response(r.body, {
          status: r.status,
          headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store" },
        });
      } catch {
        return new Response(null, { status: 404 });
      }
    }
    let rel;
    try {
      rel = decodeURIComponent(u.pathname).slice(1) || "index.html";
    } catch {
      return new Response(null, { status: 400 });
    }
    if (
      u.hostname !== "local" ||
      req.method !== "GET" ||
      !/^([a-z0-9._-]+|vendor\/[a-z0-9._-]+)$/i.test(rel) ||
      rel.includes("..")
    )
      return new Response(null, { status: 404 });
    let r;
    try {
      r = await net.fetch(pathToFileURL(path.join(pageRoot, rel)).href);
    } catch {
      return new Response(null, { status: 404 });
    }
    const headers = {
      "Content-Type": mime[path.extname(rel)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; img-src 'self' data:; connect-src 'self' https://huggingface.co https://*.huggingface.co https://*.hf.co blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'",
    };
    return new Response(r.body, { status: r.status, headers });
  });
}
function discardChanges() {
  return (
    dialog.showMessageBoxSync(mixer, {
      type: "warning",
      buttons: ["Keep editing", "Discard and close"],
      defaultId: 0,
      cancelId: 0,
      message: "Close the studio and discard unsaved changes?",
      detail:
        "Save your project before closing to keep the current tracks and edits.",
    }) === 1
  );
}
function createMixer() {
  mixer = new BrowserWindow({
    width: 1380,
    height: 890,
    minWidth: 600,
    minHeight: 460,
    show: !smoke,
    backgroundColor: "#111217",
    title: portable ? "Voice Map Portable" : "Voice Map Studio",
    icon: path.join(pageRoot, "icon-512.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      additionalArguments: portable ? ["--vm-portable"] : [],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  secureWindow(mixer, (url) => url.startsWith(studio));
  mixer.webContents.on("render-process-gone", () => void storage.close());
  mixer.webContents.on("will-prevent-unload", (event) => {
    if (quitting || discardChanges()) event.preventDefault();
  });
  mixer.on("closed", () => {
    void hex?.cancel(studioOwner);
    if (storage.busy()) void storage.close();
    mixer = null;
  });
  mixer
    .loadURL(studio)
    .then(async () => {
      if (!smoke) return;
      try {
        const ok = await mixer.webContents.executeJavaScript(`
          (async () => {
            if (!window.studioReady || !document.querySelector('#timeline')) return false;
            const {instance} = await WebAssembly.instantiateStreaming(fetch('./vendor/studio-dsp.wasm'));
            if (typeof instance.exports.spectrum !== 'function') return false;
            const api = window.voiceMapStorage || window.voiceMapDesktop;
            const info = await api.storageInfo();
            if (!('models' in info && 'exports' in info)) return false;
            if (${portable}) {
              if (!window.voiceMapStorage || window.voiceMapDesktop || api.issueCode || api.openProduction) return false;
              if (!document.querySelector('#native').hidden) return false;
              document.querySelector('[data-view="music"]').click();
              for (let i=0; i<100 && !document.querySelector('#musicDesk[open] [data-copy]'); i++)
                await new Promise(resolve => setTimeout(resolve, 50));
              return !!document.querySelector('#musicDesk[open] [data-copy]');
            }
            return typeof (await api.hexStatus()).available === 'boolean' && Array.isArray(await api.listVoices());
          })()
        `);
        if (!ok) throw Error("Studio failed to initialize.");
        const volume = await mixer.webContents.executeJavaScript(`
          new Promise(resolve => {
            const timer = setTimeout(() => resolve(null), 3000);
            const stop = window.voiceMapMaster.listen(value => {
              clearTimeout(timer);
              stop();
              resolve(value);
            });
          })
        `);
        if (!volume || volume.level !== masterVolume?.level || volume.muted !== masterVolume.muted)
          throw Error("Master volume IPC failed to initialize.");
        console.log("Electron master volume snapshot passed.");
        console.log(portable ? "Portable mixer, arranger, WASM and storage IPC passed." :
          "Electron mixer, local WASM and native IPC passed.");
        if (child) await api("quit", {});
        app.exit(0);
      } catch (e) {
        console.error(e);
        app.exit(1);
      }
    })
    .catch((e) => {
      console.error(e);
      if (smoke) app.exit(1);
    });
}
if (!smoke && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mixer) {
      mixer.restore();
      mixer.show();
      mixer.focus();
    }
  });
  app.whenReady().then(() => {
    setupProtocol();
    session.defaultSession.setPermissionRequestHandler((wc, p, cb, d) =>
      cb(
        ((wc === mixer?.webContents && wc.getURL().startsWith(studio)) ||
          (backend &&
            wc === production?.webContents &&
            wc.getURL().startsWith(backend.origin + "/"))) &&
          p === "media" &&
          (d.mediaTypes || []).every((t) => t === "audio"),
      ),
    );
    if (process.platform !== "darwin") Menu.setApplicationMenu(null);
    createMixer();
  });
  app.on("activate", () => {
    if (!mixer && app.isReady()) createMixer();
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (e) => {
    if (quitting || (!production && !child && !active && !hex?.busy() && !storage.busy())) return;
    e.preventDefault();
    (async () => {
      if (
        mixer &&
        (await mixer.webContents
          .executeJavaScript("window.hasStudioChanges?.()")
          .catch(() => false)) &&
        mixer &&
        !discardChanges()
      )
        return;
      const job = backend ? await api("status").catch(() => null) : null;
      const pendingProduction=production &&
        await production.webContents.executeJavaScript("window.productionBusy?.()").catch(()=>false);
      if (
        pendingProduction || (job && ["running", "stopping"].includes(job.phase)) ||
        active ||
        hex?.busy() || (mixer && storage.busy())
      ) {
        const { response } = await dialog.showMessageBox({
          type: "question",
          buttons: ["Keep working", "Stop and quit"],
          defaultId: 0,
          cancelId: 0,
          message: "Quit Voice Map and discard unsaved work or stop active tasks?",
        });
        if (response !== 1) {
          if (!mixer) createMixer();
          return;
        }
        if (production && !production.isDestroyed()) production.destroy();
        if (job?.phase === "running") await api("stop", {id:job.id}).catch(() => {});
        for (
          let n = 0;
          backend && n < 40 &&
          ["running", "stopping"].includes(
            (await api("status").catch(() => ({}))).phase,
          );
          n++
        )
          await wait(150);
      }
      await hex?.close();
      await storage.close();
      if (child && backend) await api("quit", {}).catch(() => {});
      if (active) await release(active).catch(() => {});
      quitting = true;
      app.quit();
    })().catch((err) => {
      console.error(err);
      quitting = true;
      app.quit();
    });
  });
}
