import {channelPlan, newTrack} from "./arrangement.js";
import {mixdown, endTime, inspectWave, peakEnvelope} from "./media.js";

const parts = ["Vocals","Drums","Bass","Other"];
export function stemPicker(root, track, full, start) {
  const box = document.createElement("dialog");
  box.className = "daw-stems";
  box.setAttribute("aria-label","Separate stems");
  box.style.setProperty("--color",root.querySelector('[data-track="'+track.id+'"]').style.getPropertyValue("--color"));
  box.innerHTML = `
    <header><span>Separate stems</span><button type="button" aria-label="Close">×</button></header>
    <strong></strong>
    <div class="stem-presets" role="group" aria-label="Stem groups">
      <button type="button" data-stem-preset="pair">Vocals + instrumental</button>
      <button type="button" data-stem-preset="all">Four stems</button>
    </div>
    <div class="stem-choices" role="group" aria-label="Choose tracks"></div>
    <p class="stem-info"></p><small>The original stays muted. Use Undo to restore it.</small>
    <footer><small></small><button type="button" data-stem-run></button></footer>`;
  const q = key=>box.querySelector(key);
  q("strong").textContent = track.name;
  q("header button").onclick = ()=>box.close();
  box.addEventListener("close",()=>box.remove(),{once:true});
  q("footer small").textContent = full ? "Local · 79 MB on first use" : "Local · UVR";
  let grouped = true, selected;
  const buttons = [];
  function refresh() {
    const labels = grouped ? ["Vocals","Instrumental"] : parts;
    q("[data-stem-preset=pair]").setAttribute("aria-pressed",String(grouped));
    q("[data-stem-preset=all]").setAttribute("aria-pressed",String(!grouped));
    q(".stem-info").textContent = grouped
      ? "Instrumental keeps the entire backing together."
      : "Other includes keys, guitars and remaining instruments.";
    for (const [i,b] of buttons.entries()) {
      b.hidden = i>=labels.length;
      b.textContent = labels[i] || "";
      b.setAttribute("aria-label",b.textContent);
      b.setAttribute("aria-pressed",String(selected.has(i)));
      b.disabled = selected.size===1 && selected.has(i);
    }
    q("[data-stem-run]").textContent = selected.size===1 ? "Create 1 track" : "Create "+selected.size+" tracks";
  }
  for (let i=0;i<4;i++) {
    const b = document.createElement("button");
    b.type = "button";
    b.onclick = ()=>{ if (!selected.delete(i)) selected.add(i); refresh(); };
    buttons.push(b);
    q(".stem-choices").append(b);
  }
  function preset(pair) {
    grouped = pair;
    selected = new Set(pair ? [0,1] : [0,1,2,3]);
    refresh();
  }
  q(".stem-presets").hidden = !full;
  q("[data-stem-preset=pair]").onclick = ()=>preset(true);
  q("[data-stem-preset=all]").onclick = ()=>preset(false);
  q("[data-stem-run]").onclick = ()=>{
    const settings = grouped
      ? {mode:selected.size===2?"pair":selected.has(0)?"voice":"instrumental"}
      : {mode:"custom",selected:parts.filter((_,i)=>selected.has(i))};
    box.close();
    start(settings,selected.size);
  };
  preset(true);
  root.append(box);
  box.showModal();
  q("[data-stem-run]").focus();
}

// Compare media edits, not mixer changes. A fader adjustment or track
// reorder during inference is retained. A replaced clip invalidates the job.
export function sameMedia(before, current) {
  return current && before.length===current.clips.length && before.every((clip,i)=>{
    const original = current.clips[i];
    return ["id","blob","start","first","last"].every(k=>clip[k]===original[k]);
  });
}

export async function splitChannel(track, settings, separate, progress, signal) {
  const sources = channelPlan({...track,gain:0,pan:0});
  const start = Math.min(...sources.map(c=>c.start));
  const blob = await mixdown(sources,start,endTime(sources),
    n=>progress("Reading channel",n),signal);
  signal.throwIfAborted();
  const meta = await inspectWave(blob);
  const outputs = await separate({blob,meta},settings,progress,signal);
  const layers = [];
  for (const out of outputs) {
    signal.throwIfAborted();
    const m = await inspectWave(out.blob);
    if (!m || Math.abs(m.frames/m.rate - meta.frames/meta.rate)>1/m.rate)
      throw Error("Stem duration changed. The original is unchanged.");
    const peaks = await peakEnvelope(out.blob,m,signal,null,null,n=>progress("Drawing "+out.name,n));
    layers.push({name:out.name,start,blob:out.blob,meta:m,peaks});
  }
  return layers;
}

export function stemTracks(source, layers) {
  return layers.map((layer,i)=>{
    const {gain,pan,mute,solo} = source;
    const name = source.name.slice(0,96-layer.name.length).trimEnd()+" · "+layer.name;
    return newTrack({...layer,name,gain,pan,mute,solo},source.color+i+1);
  });
}

// Prepare the complete take before touching the timeline. Keep its original
// audio for comparison, but never play a mix on top of its own stems.
export function takeWidth(mode = "mix",layers) {
  if (mode === "layers") {
    if (!Array.isArray(layers) || !layers.length || layers.length>12 ||
        layers.some(x=>!x.path || typeof x.load!=="function") ||
        new Set(layers.map(x=>x.path)).size!==layers.length)
      throw Error("Incomplete set of instrument tracks.");
    return 1+layers.length;
  }
  if (mode === "mix") return 1;
  if (mode === "pair") return 3;
  if (mode === "four") return 5;
  throw Error("Choose a supported track layout.");
}

export async function takeTracks(track,mode,options,progress,signal) {
  signal.throwIfAborted();
  const width = takeWidth(mode);
  if (width === 1) return [track];
  if (!options.separate || (mode === "four" && options.fullStems === false))
    throw Error("Open the desktop app to use this stem layout.");
  const settings = mode === "pair" ? {mode:"pair"} : {mode:"custom",selected:[...parts]};
  const layers = await splitChannel(track,settings,options.separate,progress,signal);
  signal.throwIfAborted();
  const expected = mode === "pair" ? ["Vocals","Instrumental"] : parts;
  if (layers.length !== width - 1 || !expected.every(name=>layers.some(layer=>layer.name===name)))
    throw Error("The separator did not return every requested stem.");
  return [{...track,mute:true,solo:false}, ...stemTracks(track,layers)];
}
