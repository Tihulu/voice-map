"use strict";
const {contextBridge, ipcRenderer} = require("electron");
// This window gets one dedicated port, never the main mixer's file APIs.
contextBridge.exposeInMainWorld("voiceMapStemPort", true);
window.addEventListener("message", e => {
  if (e.source === window && e.origin === location.origin && e.data === "vm:split-channel" && e.ports.length === 1)
    ipcRenderer.postMessage("production:stems", null, e.ports);
});

window.addEventListener("message", e=>{
  if (e.source===window && e.data==="vm:send-tracks" && e.ports.length===1)
    ipcRenderer.postMessage("studio:transfer",null,e.ports);
});
ipcRenderer.on("studio:receive-tracks",event=>{
  if (event.ports.length===1) window.postMessage("vm:receive-tracks",location.origin,event.ports);
});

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
