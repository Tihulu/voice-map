const { contextBridge, ipcRenderer } = require("electron");
const invoke = (name, ...args) => ipcRenderer.invoke("studio:" + name, ...args);
const storage = {
  renderActivity: busy => invoke("render-activity", busy),
  storageInfo: () => invoke("storageInfo"),
  pickStorage: (kind) => invoke("pickStorage", kind),
  resetStorage: (kind) => invoke("resetStorage", kind),
  modelExists: sha => invoke("modelExists",sha),
  readModel: (sha) => invoke("readModel", sha),
  writeModel: (sha, bytes) => invoke("writeModel", sha, bytes),
  startExport: (name, size) => invoke("startExport", name, size),
  appendExport: (id, bytes) => invoke("appendExport", id, bytes),
  finishExport: (id) => invoke("finishExport", id),
  cancelExport: (id) => invoke("cancelExport", id),
};
if (process.argv.includes("--vm-portable")) {
  contextBridge.exposeInMainWorld("voiceMapStorage", storage);
} else {
  exposeProduction();
}

function exposeProduction() {
  contextBridge.exposeInMainWorld("voiceMapDesktop", {
    ...storage,
    speakerCount: () => invoke("speaker-count"),
    speakerFiles: () => invoke("speaker-files"),
    releaseSpeakerFiles: () => invoke("release-speakers"),
    issueCode: () => invoke("issue-code"),
    connection: () => invoke("connection"),
    disconnect: () => invoke("disconnect"),
    listVoices: () => invoke("voices"),
    hexStatus: () => invoke("hex-status"),
    hexTranscribe: (bytes, language = "auto") =>
      invoke("hex-transcribe", bytes, language),
    cancelHex: () => invoke("hex-cancel"),
    openProduction: (view) => invoke("production", view),
    beginMap: (options) => invoke("begin", options),
    appendMap: (id, bytes) => invoke("append", id, bytes),
    renderMap: (id) => invoke("render", id),
    readMap: (id, position) => invoke("read", id, position),
    closeMap: (id) => invoke("close", id),
    cancelMap: () => invoke("cancel"),
    onProgress: (listener) => {
      const cb = (_e, message) => listener(message);
      ipcRenderer.on("studio:progress", cb);
      return () => ipcRenderer.removeListener("studio:progress", cb);
    },
  });

  ipcRenderer.on("studio:stems", event => {
    if (event.ports.length === 1) window.postMessage("vm:stem-request", "*", event.ports);
  });

  window.addEventListener("message", e=>{
    if (e.source===window && e.data==="vm:send-tracks" && e.ports.length===1)
      ipcRenderer.postMessage("studio:transfer",null,e.ports);
  });
  ipcRenderer.on("studio:receive-tracks",event=>{
    if (event.ports.length===1) window.postMessage("vm:receive-tracks","*",event.ports);
  });
}

// Keep Electron events private. A slider move takes precedence over an
// outstanding initial read, even when it came from this window.
let masterWrites = 0;
contextBridge.exposeInMainWorld("voiceMapMaster", {
  set(value) {
    if (!Number.isInteger(value?.level) || value.level < 0 ||
        value.level > 100 || typeof value.muted !== "boolean") return;
    masterWrites++;
    ipcRenderer.send("studio:master-set", { level: value.level, muted: value.muted });
  },
  listen(callback) {
    if (typeof callback !== "function") throw TypeError("Expected a volume listener.");
    const writes = masterWrites;
    let waiting = true;
    const receive = (_event, value) => {
      waiting = false;
      callback(value);
    };
    ipcRenderer.on("studio:master", receive);
    ipcRenderer.invoke("studio:master-current").then(value => {
      if (value && waiting && writes === masterWrites) callback(value);
    });
    return () => {
      waiting = false;
      ipcRenderer.removeListener("studio:master", receive);
    };
  },
});
