import { connectToStudio } from "./bridge.js";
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
  $("platform").textContent = builtIn ? "Desktop studio" : "Web studio";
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
  cacheInfo();
}
export function openProduction(view) {
  if (!desktop) {
    engineSettings();
    return;
  }
  return desktop.openProduction(view);
}
const cacheName = "voice-map-verified-models-v1";
async function cacheInfo() {
  try {
    const cache = await caches.open(cacheName),
      keys = await cache.keys();
    $("cacheState").textContent = keys.length
      ? keys.length + " verified model files stored on this device."
      : "Models download when first needed.";
    $("clearCache").disabled = locked() || !keys.length;
  } catch {
    $("cacheState").textContent =
      "The model cache is unavailable in this session.";
    $("clearCache").disabled = true;
  }
}
export function initEngine(onConnection, busy) {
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
        "Delete the downloaded browser models? The next render will download them again.",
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
