import { clamp } from "./media.js";

const paths = {
  singer: "M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8",
  stems: "M3 9v6m4-9v12m5-15v18m5-15v12m4-9v6",
  up: "M5 10 12 3l7 7M12 3v18",
  down: "M5 14l7 7 7-7M12 3v18",
  rename: "m4 15 11-11 5 5L9 20l-6 1zM12 7l5 5M14 21h7",
  more: "M5 11a1 1 0 1 1 0 2 1 1 0 1 1 0-2m7 0a1 1 0 1 1 0 2 1 1 0 1 1 0-2m7 0a1 1 0 1 1 0 2 1 1 0 1 1 0-2",
  fill: "M10 3c1 6 2 7 8 8-6 1-7 2-8 9-1-7-2-8-8-9 6-1 7-2 8-8ZM19 2v5m-2.5-2.5h5m-3 11v5m-2.5-2.5h5",
  sections: "M3 5h7v5H3zM14 5h7v5h-7zM3 14h12v5H3zM19 14h2v5h-2z",
  rangeTool: "M7 3H4v18h3m10-18h3v18h-3M8 11v2m4-5v8m4-6v4",
  open: "M3 19V5h7l2 3h8v3M3 19l3-8h16l-3 8z",
  save: "M5 3h12l4 4v14H3V3z M7 3v6h9V3M7 21v-8h10v8",
  export: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
  add: "M12 4v16M4 12h16",
  tools: "M3 6h2m4 0h12M3 12h12m4 0h2M3 18h5m4 0h9M6 4h3v4H6zM15 10h3v4h-3zM8 16h3v4H8z",
  close: "M5 5l14 14m0-14L5 19",
  play: "M6 4l13 8-13 8z",
  pause: "M7 5v14M17 5v14",
  home: "M5 5v14M19 5 8 12l11 7z",
  stop: "M5 5h14v14H5z",
  loop: "M16 3l4 4-4 4M20 7H7q-4 0-4 4v2m5 8-4-4 4-4m-4 4h13q4 0 4-4v-2",
  undo: "M8 5 3 10l5 5M3 10h10q7 0 7 8",
  redo: "M16 5l5 5-5 5m5-5h-10q-7 0-7 8",
  split: "M9 8a3.25 3.25 0 1 1-6.5 0A3.25 3.25 0 1 1 9 8M9 17a3.25 3.25 0 1 1-6.5 0A3.25 3.25 0 1 1 9 17M8 15 21 3M8 10l13 11",
  duplicate: "M8 8h13v13H8zM15 5V3H3v12h2",
  delete: "M3 6h18M9 6V3h6v3m-10 0 2 15h10l2-15M10 10v7m4-7v7",
  focus: "M4 4v16M20 4v16M7 12h10M10 9l-3 3 3 3m4-6 3 3-3 3",
  wave: "M2 10v4m4-9v14m4-17v20m4-16v12m4-10v8m4-6v4",
};
const icon = key => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;
const button = (key, label, title, symbol = key) => `<button type="button" data-${key}
  aria-label="${title || label}" title="${title || label}">${symbol ? icon(symbol) : ""}${label ? `<span>${label}</span>` : ""}</button>`;

export function createView(root, options) {
  root.classList.add("vm-daw");
  // Only constant UI strings go into this template. Media names use textContent.
  root.innerHTML = `
    <div class="daw-head">
      <div class="daw-heading"><h1>Music production</h1>
        <input aria-label="Arrangement name" data-title maxlength="52" value="Untitled arrangement"></div>
      <div class="daw-actions">
        ${button("open","Open","Open a .vmap project")}
        ${button("save","Save","Save project with source audio (⌘/Ctrl S)")}
        ${button("export","Export WAV","Export the full stereo mix as 24-bit WAV")}
        ${options.tools ? button("tools","Production tools") : ""}
        ${options.close ? button("close","","Back to editor") : ""}
      </div>
    </div>
    <input type="file" data-files hidden multiple accept="audio/*,.wav,.aif,.aiff,.aifc,.flac,.m4a,.mp3,.ogg,.webm">
    <input type="file" data-project hidden accept=".vmap">
    <div class="daw-board">
      <div class="daw-transport">
        <div class="daw-buttons">
          ${button("home","","Return to start (Home)")}
          ${button("stop","","Stop and rewind")}
          ${button("play","","Play or pause (Space)")}
          <button type="button" data-record title="Record microphone" aria-label="Record microphone"><i></i></button>
          ${button("loop","","Loop the selection or full mix (L)")}
        </div>
        <div class="daw-lcd">
          <div class="daw-counter"><output data-clock>00:00.000</output><small data-position>Bar 1 · Beat 1</small></div>
          <label><input data-bpm type="number" min="30" max="300" step="1" value="120" title="Grid tempo. Audio speed stays unchanged.">BPM</label>
          <label><select data-meter aria-label="Time signature"><option value="4">4/4</option><option value="3">3/4</option><option value="2">2/4</option><option value="6">6/8</option></select>Meter</label>
        </div>
        <div class="daw-master" aria-label="Master output meters"><small>Output</small>
          <div><i></i></div><div><i></i></div>
        </div>
        ${button("add","Add audio","Add one or more tracks")}
      </div>
      <div class="daw-edit">
        <div class="daw-buttons">
          ${button("undo","","Undo (⌘/Ctrl Z)")}${button("redo","","Redo (⌘/Ctrl Shift Z)")}
          <b></b>
          ${button("rangeTool","","Draw a region on a clip (R)")}
          ${button("split","Split","Split at playhead (S)")}${button("duplicate","","Duplicate region (⌘/Ctrl D)")}${button("delete","","Delete region (Delete)")}
          ${button("fill", options.fill ? "AI Fill" : "Fill", "Fill the selected range or clip (F)")}
          ${button("sections","Sections","Song sections and lyrics")}
        </div>
        <div class="daw-buttons">
          <label>Snap<select data-snap aria-label="Snap" title="Snap regions and selections to the grid"><option value="0">Off</option><option value="1">Beat</option><option value="0.5">½ beat</option><option value="0.25">¼ beat</option><option value="bar">Bar</option></select></label>
          <b></b>
          <label>Zoom<select data-zoom aria-label="Zoom" title="Pinch or Ctrl + scroll over the timeline">
            <option value="1">Fit</option>${Array.from({ length: 11 }, (_, i) => `<option value="${2**(i+1)}">${2**(i+1)}×</option>`).join("")}
          </select></label>
          ${button("focus","","Zoom into selected range")}
        </div>
      </div>
      <div class="daw-stage">
        <div class="daw-scroll" tabindex="0" aria-label="Audio arrangement">
          <div class="daw-content">
            <div class="daw-axis">
              <div class="rulerLabel"><strong data-count>Tracks</strong><span>Bars / time</span></div>
              <div class="daw-ruler" title="Click to seek · Drag to select a loop · Pinch to zoom"></div>
            </div>
            <div class="daw-grid"></div>
            <div class="daw-lanes"></div>
            <div class="daw-range" hidden><span></span></div>
            <div class="daw-playhead"></div>
          </div>
        </div>
        <div class="daw-empty">
          <div class="daw-waves" aria-hidden="true">${Array.from({length: 37},(_,i) => `<i></i>`).join("")}</div>
          <strong>Drop audio here</strong>
          <p>Each file gets its own track. You can also record a take or open a project.</p>
          <div>${button("import","Choose files",null,"add")}${options.copy ? button("copy","Copy editor tracks",null,"wave") : ""}</div>
        </div>
      </div>
      <div class="daw-foot">
        <span class="daw-status" role="status"></span>
        <button data-clear type="button" hidden>Clear range</button>
        <button data-cancel type="button" hidden>Cancel</button>
      </div>
    </div>`;
  root.querySelectorAll(".daw-waves i").forEach((el,i) => {
    el.style.height = 4+44*Math.abs(Math.sin(i*.48)*Math.cos(i*.93)*Math.sin(i*Math.PI/36))+"px";
  });
  const $ = sel => root.querySelector(sel);
  return { $, get: attr => $(`[data-${attr}]`), playIcon: playing => icon(playing ? "pause" : "play") };
}

export const palette = ["#62e1bb","#86afff","#f9bb76","#cb9cff","#ff909c","#71d8ed","#c5de76","#ff9f70"];

// Keep the menu outside the scrolling canvas so the last track and narrow
// windows have the same controls. Never interpolate a user-entered name.
export function createTrackMenu(root, enabled, perform, send) {
  const menu = document.createElement("div");
  menu.className = "daw-track-menu";
  menu.setAttribute("role","menu");
  menu.id = "track-actions-" + crypto.randomUUID();
  menu.hidden = true;
  root.append(menu);
  const title = document.createElement("strong");
  menu.append(title);
  let current;
  const actions = [
    ["rename","Rename track"], ["up","Move up"], ["down","Move down"],
    ["duplicate","Duplicate track"], ["stems","Separate stems"],
    ...(send ? [["singer","Replace singer"],["send","Copy to editor"],["send-all","Copy all to editor"]] : []),
    ["export","Export track WAV"], ["remove","Remove track"],
  ].map(([key,label]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role","menuitem");
    b.tabIndex = -1;
    b.dataset.trackAction = key;
    b.innerHTML = icon(key === "remove" ? "delete" : key.startsWith("send") ? "wave" : key);
    if (key.startsWith("send")) b.title = "Append to the main editor. Each channel becomes one track, including gaps.";
    if (key === "singer") b.title = "Copy this track to the editor and choose a new singing voice.";
    b.append(label);
    if (key === "export") b.title = "Aligned from zero to project end, with volume and pan. Ignores mute and solo.";
    if (key === "remove") b.title = "Remove all clips on this track. Undo to restore.";
    b.onclick = () => {
      if (!current) return;
      const { track } = current;
      close(true);
      if (enabled(track,key)) perform(track,key);
    };
    menu.append(b);
    return b;
  });
  function close(restore = false) {
    if (!current) return;
    const { anchor } = current;
    current = null;
    menu.hidden = true;
    anchor.setAttribute("aria-expanded","false");
    if (restore) anchor.focus({ preventScroll:true });
  }
  function open(track,anchor,last = false) {
    close();
    current = {track,anchor};
    anchor.setAttribute("aria-expanded","true");
    menu.setAttribute("aria-label",track.name + " track actions");
    title.textContent = track.name;
    menu.style.setProperty("--color",palette[track.color]);
    for (const b of actions) b.disabled = !enabled(track,b.dataset.trackAction);
    place(anchor);
    const focus = actions.filter(b=>!b.disabled).at(last ? -1 : 0);
    if (!focus) return close(true);
    focus.focus({preventScroll:true});
    menu.scrollTop = last ? menu.scrollHeight : 0;
  }
  function place(anchor) {
    const bounds = root.getBoundingClientRect(), at = anchor.getBoundingClientRect();
    const top = Math.max(0,-bounds.top) + 4;
    const bottom = Math.min(innerHeight,bounds.bottom) - bounds.top - 4;
    menu.style.maxHeight = Math.max(0,bottom - top) + "px";
    menu.hidden = false;
    menu.style.left = clamp(at.right - bounds.left + 5,4,bounds.width - menu.offsetWidth - 4) + "px";
    menu.style.top = clamp(at.top - bounds.top - 5,top,bottom - menu.offsetHeight) + "px";
  }
  function scroll(view) {
    if (!current) return;
    const r = current.anchor.getBoundingClientRect(), box = view.getBoundingClientRect();
    if (r.bottom<=box.top || r.top>=box.bottom) return close();
    place(current.anchor);
  }
  function attach(strip,track) {
    const anchor = document.createElement("button");
    anchor.type = "button";
    anchor.dataset.trackMenu = "";
    anchor.innerHTML = icon("more");
    anchor.title = "Track actions";
    anchor.setAttribute("aria-label","Track actions for " + track.name);
    anchor.setAttribute("aria-haspopup","menu");
    anchor.setAttribute("aria-controls",menu.id);
    anchor.setAttribute("aria-expanded","false");
    anchor.onclick = () => current?.anchor === anchor ? close() : open(track,anchor);
    anchor.onkeydown = e => {
      if (!["ArrowDown","ArrowUp"].includes(e.key)) return;
      e.preventDefault();
      open(track,anchor,e.key === "ArrowUp");
    };
    const name = strip.querySelector(".daw-name");
    name.readOnly = true;
    name.title = track.name+" · Track actions";
    name.onclick = () => { if (name.readOnly) open(track,anchor); };
    name.onblur = () => { name.readOnly = true; };
    strip.oncontextmenu = e => {
      if (e.target.closest("input:not([readonly])")) return;
      e.preventDefault();
      open(track,anchor);
    };
    strip.querySelector(".daw-channel").append(anchor);
    return anchor;
  }
  menu.onkeydown = e => {
    e.stopPropagation();
    if (e.key === "Tab") return close(true);
    if (e.key === "Escape") { e.preventDefault(); return close(true); }
    const list = actions.filter(b=>!b.disabled);
    const i = list.indexOf(e.target);
    const next = { ArrowUp:i - 1, ArrowDown:i + 1, Home:0, End:list.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    list[(next + list.length) % list.length].focus();
  };
  const outside = e => {
    if (current && !menu.contains(e.target) && !current.anchor.contains(e.target)) close();
  };
  document.addEventListener("pointerdown",outside,true);
  document.addEventListener("focusin",outside,true);
  window.addEventListener("blur",()=>close());
  window.addEventListener("resize",()=>close());
  return { close, attach, scroll };
}

export const span = c => (c.last - c.first) / c.meta.rate;
export const stamp = seconds => {
  const ms = Math.round(seconds * 1000);
  return String(Math.floor(ms / 60000)).padStart(2,"0") + ":" +
    String(Math.floor(ms / 1000) % 60).padStart(2,"0") + "." + String(ms % 1000).padStart(3,"0");
};

export function ticks(ruler, grid, extent, beat, meter, viewport) {
  const box = ruler.getBoundingClientRect(), unit = box.width * beat / extent;
  if (!unit) return;
  const step = unit >= 65 ? 1 : meter * 2**Math.max(0, Math.ceil(Math.log2(65 / (meter * unit))));
  const first = Math.max(0, Math.floor((viewport.left - box.left) / (unit*step)));
  const last = Math.min(extent / beat, (viewport.right - box.left) / unit);
  const items = [];
  for (let b = first*step; b < last; b += step) {
    const tick = document.createElement("span");
    tick.style.left = b * unit + "px";
    tick.textContent = Math.floor(b/meter)+1 + (b%meter ? "."+(b%meter+1) : "");
    const time = document.createElement("small");
    time.textContent = stamp(b*beat).slice(0,8);
    tick.append(time);
    items.push(tick);
  }
  ruler.replaceChildren(...items);
  const major = unit * (step === 1 ? meter : step);
  grid.style.backgroundSize = major + "px 100%, " + (unit >= 8 ? unit : major/4) + "px 100%";
}

// Keep the canvas proportional to the viewport even at 2048× on long sources.
// Use absolute sample positions so trimmed edges never stretch a waveform.
const cache = new WeakMap();
export function waveform(canvas, clip, color, view) {
  const rect = canvas.parentElement.getBoundingClientRect();
  const x = view.left - rect.left, y = view.right - rect.left;
  const a = Math.max(0,Math.floor(x - view.width/2));
  const b = Math.min(rect.width,Math.ceil(y + view.width/2));
  const old = cache.get(canvas), ratio = Math.min(2,window.devicePixelRatio || 1);
  if (a >= b || rect.bottom < view.top - 120 || rect.top > view.bottom + 120) {
    if (old) { canvas.width = 0; cache.delete(canvas); }
    return;
  }
  if (old && old.width === rect.width && old.ratio === ratio && old.first === clip.first &&
    old.last === clip.last && old.a <= Math.max(0,x) && old.b >= Math.min(y,rect.width)) return;
  cache.set(canvas, {width:rect.width, ratio, a, b, first:clip.first,last:clip.last});
  canvas.style.left = a+"px";
  canvas.style.width = b-a+"px";
  canvas.width = Math.min(8192, Math.ceil((b-a)*ratio));
  canvas.height = Math.round(58*ratio);
  const g = canvas.getContext("2d"), peaks = clip.peaks, scale = peaks.length / clip.meta.frames;
  const at = i => (clip.first + (clip.last-clip.first)*(a + i*(b-a)/canvas.width)/rect.width)*scale;
  g.fillStyle = color;
  for (let i=0; i<canvas.width; i++) {
    const first = Math.floor(at(i)), last = Math.ceil(at(i+1));
    let value = 0;
    for (let k=first; k<last; k++) value = Math.max(value,peaks[k] || 0);
    const h = Math.max(1, value*canvas.height*.47);
    g.fillRect(i,canvas.height/2-h,1,2*h);
  }
}
