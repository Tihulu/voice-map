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
