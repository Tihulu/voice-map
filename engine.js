import { connectToStudio } from "./bridge.js";
import { cacheName, canChooseFolders, copyModels, folders, portable } from "./storage.js";
const $ = (id) => document.getElementById(id);
const builtIn = window.voiceMapDesktop;
export let desktop = builtIn;
export let device = "auto";
try {
  if (localStorage.getItem("vm-device") === "wasm") device = "wasm";
} catch {}
let gpu = false,
  connectedCallback,
  locked;
const panel = $("pairing");
function text(message, warning = false) {
  const element = document.createElement("p");
  element.className = warning ? "hint warning" : "hint";
  element.textContent = message;
  return element;
}
function action(label, fn) {
  const b = document.createElement("button");
  b.textContent = label;
  b.onclick = async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (e) {
      panel.querySelector(".warning")?.remove();
      panel.append(text(e.message, true));
    } finally {
      b.disabled = false;
    }
  };
  return b;
}
function showState() {
  $("platform").textContent = portable ? "Portable studio" : builtIn ? "Desktop studio" : "Web studio";
  $("localState").textContent = desktop
    ? "Local engine connected"
    : "On-device audio";
  $("deviceState").lastChild.textContent =
    device === "auto" && gpu ? "WebGPU + WASM" : "WASM · CPU";
  $("gpuDetail").textContent = gpu
    ? "A WebGPU adapter is available. Overlapping voices, voice mapping and stem separation can use accelerated operators. Unsupported operations fall back to WASM."
    : "This session uses WebAssembly on the CPU. Enable WebGPU in a supported browser to accelerate compatible operators.";
}
function guard() {
  if (locked())
    throw Error("Finish the current job before changing connections.");
}
async function pairing() {
  panel.replaceChildren();
  $("desktopLink").hidden = !!desktop;
  if (portable) {
    panel.append(text("Portable runs the mixer and Music production on this device. Use reference audio to change voices and Whisper Tiny for transcription. RVC weights, training, Hex Helper and ACE-Step need the full desktop edition."));
    return;
  }
  if (builtIn) {
    const status = await builtIn.connection();
    const label = status.connected
      ? "A web studio is paired."
      : status.waiting
        ? "A two-minute connection code is active."
        : "Use the same RVC weights and production tools in your browser.";
    panel.append(
      text(label),
      action(
        status.connected ? "Disconnect web studio" : "Create pairing code",
        async () => {
          guard();
          if (status.connected) {
            await builtIn.disconnect();
            return pairing();
          }
          const code = await builtIn.issueCode(),
            i = document.createElement("input");
          i.type = "text";
          i.readOnly = true;
          i.value = code;
          i.setAttribute("aria-label", "Pairing code");
          panel.replaceChildren(
            text(
              "In the web studio open Engine settings and paste this single-use code within two minutes.",
            ),
            i,
            action("Copy code", async () => {
              i.select();
              await navigator.clipboard.writeText(code);
              i.select();
            }),
            action("Revoke code", async () => {
              guard();
              await builtIn.disconnect();
              await pairing();
            }),
          );
          i.select();
        },
      ),
    );
    return;
  }
  if (desktop) {
    panel.append(
      text(
        "Connected to Voice Map on this computer. The connection lasts until you reload or end this session.",
      ),
      action("Disconnect", async () => {
        guard();
        await desktop.disconnect().catch(() => {});
        desktop = null;
        connectedCallback();
        showState();
        await pairing();
      }),
    );
    return;
  }
  const i = document.createElement("input");
  i.type = "text";
  i.placeholder = "Paste pairing code";
  i.autocomplete = "off";
  i.spellcheck = false;
  i.setAttribute("aria-label", "Pairing code");
  panel.append(
    text(
      "For .pth weights, training and advanced production, open the desktop app on this computer and choose Engine settings → Create pairing code.",
    ),
    i,
    action("Connect local engine", async () => {
      guard();
      const next = await connectToStudio(i.value);
      guard();
      desktop = next;
      connectedCallback();
      showState();
      await pairing();
    }),
  );
}
export function engineSettings() {
  const d = $("settingsDialog");
  if (!d.open) d.showModal();
  pairing().catch((e) => panel.append(text(e.message, true)));
  storagePanel();
}
export function openProduction(view) {
  if (!desktop) {
    engineSettings();
    return;
  }
  return desktop.openProduction(view);
}
let savingFolders = false;
async function storagePanel() {
  const box=$("storageFolders"), message=$("storageMessage");
  if (savingFolders) return;
  message.textContent="";
  box.replaceChildren();
  await cacheInfo();
  if (!canChooseFolders()) {
    box.append(text("Folder access needs the desktop app or a browser with a directory picker. Downloads and the internal cache still work."));
    return;
  }
  let state;
  try { state=await folders.storageInfo(); }
  catch(e) { message.textContent=e.message; return; }
  const control=(label,fn)=>action(label,async()=>{
    guard();
    if (savingFolders) return;
    savingFolders=true;
    box.inert=true;
    $("clearCache").disabled=true;
    let result="";
    try { result=await fn(); }
    catch(e) { if(e.name!=="AbortError") result=e.message; }
    finally {
      box.inert=false;
      savingFolders=false;
      await storagePanel();
      if (typeof result==="string") message.textContent=result;
    }
  });
  for (const kind of ["exports","models"]) {
    const models=kind==="models", selected=state[kind];
    const card=document.createElement("section"), name=document.createElement("strong");
    name.textContent=models?"Models":"Projects and exports";
    const description=selected
      ? selected.name+(models?" / Voice Map Models":"")+(selected.available?"":" · Reconnect drive")
      : models?"Internal storage":"Default downloads";
    card.append(name,text(description,selected && !selected.available));
    const controls=document.createElement("div");
    const update=async fn=>{
      await fn(kind);
      if (models && builtIn) connectedCallback();
    };
    controls.append(control(selected?"Change folder":"Choose folder",()=>update(k=>folders.pickStorage(k))));
    if (selected) {
      if (!selected.available) controls.append(control("Reconnect",()=>
        builtIn || portable ? folders.storageInfo() : folders.reconnectStorage(kind)));
      controls.append(control(models?"Use internal storage":"Use downloads",()=>update(k=>folders.resetStorage(k))));
      if (models && selected.available) controls.append(control("Copy cached models",async()=>{
        const n=await copyModels(n=>message.textContent="Verified "+n+" files…");
        return n ? n+" studio model files ready. The internal cache is unchanged." : "No cached studio models to copy.";
      }));
    }
    card.append(controls);
    if (models) card.append(text("Choose the parent folder of Voice Map Models. New studio models download there on demand."+
      (builtIn?" The production voice library also follows this setting. Close Production before switching.":"")));
    box.append(card);
  }
}
async function cacheInfo() {
  try {
    const cache = await caches.open(cacheName),
      keys = await cache.keys();
    $("cacheState").textContent = keys.length
      ? keys.length + " model files in the internal studio cache."
      : "The internal studio cache is empty.";
    $("clearCache").disabled = locked() || !keys.length;
  } catch {
    $("cacheState").textContent =
      "The model cache is unavailable in this session.";
    $("clearCache").disabled = true;
  }
}
export function initEngine(onConnection, busy) {
  if (portable) {
    document.title = "Voice Map Portable";
    for (const control of document.querySelectorAll('#native, [data-view="training"], [data-view="models"]'))
      control.hidden = true;
  }
  locked = busy;
  connectedCallback = onConnection;
  $("device").value = device;
  $("engine").onclick = $("deviceState").onclick = engineSettings;
  $("help").onclick = $("foothelp").onclick = () => $("guide").showModal();
  $("device").onchange = () => {
    device = $("device").value;
    try {
      localStorage.setItem("vm-device", device);
    } catch {}
    showState();
  };
  $("clearCache").onclick = async () => {
    if (
      !locked() &&
      confirm(
        "Clear the internal studio cache? Files in your selected folder will stay untouched.",
      )
    ) {
      await caches.delete(cacheName);
      await cacheInfo();
    }
  };
  for (const b of document.querySelectorAll("[data-close]"))
    b.onclick = () => b.closest("dialog").close();
  showState();
  connectedCallback();
  if (navigator.gpu)
    navigator.gpu
      .requestAdapter()
      .then((a) => {
        gpu = !!a;
        showState();
      })
      .catch(() => {});
}
