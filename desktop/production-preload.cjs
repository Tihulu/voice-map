"use strict";
const {contextBridge, ipcRenderer} = require("electron");
// The only storage control here is a native folder picker. Never accept a
// renderer-supplied path or expose the main mixer's general storage APIs.
contextBridge.exposeInMainWorld("voiceMapProject", {
  info: () => ipcRenderer.invoke("production:project", false),
  choose: () => ipcRenderer.invoke("production:project", true),
});
ipcRenderer.on("production:project-change", () => window.dispatchEvent(new Event("vm:project-change")));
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
