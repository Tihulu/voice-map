const { contextBridge, ipcRenderer } = require("electron");
const invoke = (name, ...args) => ipcRenderer.invoke("studio:" + name, ...args);
contextBridge.exposeInMainWorld("voiceMapDesktop", {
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
