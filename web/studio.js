import { editorTransfer, readTransfer, receiveTransfer, sendTransfer } from "./transfer.js";
import { initMarket, marketBusy } from "./market.js";
import { JobQueue } from "./jobs.js";
import { trackSelection, pickTrack, gainStep, checkedMix } from "./track-selection.js";
import { jobTray } from "./job-tray.js";
import { stemPanel, removeMusic, setStemMode, setStemQuality, stemQuality, stemQualityField } from "./stem-panel.js";
import { createSingerCache, replaceSinger, singerMix } from "./song-voice.js";
import { setupSongCover } from "./song-cover.js";
import { referenceRecorder } from "./reference-recorder.js";
import { transcriptPanel, closeTranscript, followTranscript, useBrowserWhisper } from "./transcript.js";
import { cutTranscript } from "./words.js";
import { bounds, fits, patch } from "./edits.js";
import { createTimeline } from "./timeline.js";
import { scales, tunePresets } from "./tune.js";
import {
  importAudio,
  clipPart,
  waveChunks,
  inspectWave,
  peakEnvelope,
  duration,
  endTime,
  formatTime,
  mixdown,
} from "./media.js";
import { packProject, unpackProject } from "./project.js";
import { Transport, mountMaster } from "./transport.js";

const $ = (id) => document.getElementById(id);
import { icon, decorate } from "./visuals.js";
import {
  initEngine,
  engineSettings,
  openProduction,
  desktop,
  device,
} from "./engine.js";
import { recorder } from "./recorder.js";
import { repairPresets } from "./repair.js";
import { studioProfiles, studioDefaults } from "./studio-voice.js";
import { connectModelStore, folders, portable, saveToFolder } from "./storage.js";
import { narrators } from "./narration.js";
import { delivery, excerpt } from "./narrator-tools.js";
decorate();
let previewURLs = [],
  comparison;
let recording = () => false;

const colors = [
  "#b4a1ff",
  "#62d8c6",
  "#f3a277",
  "#d7a3d8",
  "#dfcf87",
  "#85cbd9",
  "#ec9b96",
  "#b6c980",
];
const rvcDefaults = {
  pitchCents: 0,
  filterRadius: 0,
  pitchRange: 1,
  indexRate: 0.65,
  protection: 0.34,
  dynamics: 0.75,
  correction: 0,
  blend: 1,
  gainDb: 0,
  pitch: 0,
  method: "rmvpe",
  speakerId: 0,
  registerHz: 0,
  formantTone: 1,
  formantQuefrency: 1,
};
// The production window runs a separate classic script in ui/voice-tools.js.
const rvcPresets = {
  speech: { indexRate: 0.55, protection: 0.65, dynamics: 0.85 },
  singing: { method: "singing", indexRate: 0.45, protection: 0.4, dynamics: 1 },
};
let tracks = [],
  selected,
  tab = "channel",
  voices = [],
  dirty = false;
const references = new Map();
let checked = trackSelection();
const songOutputs = new WeakMap();
const singerCache = createSingerCache();
window.addEventListener("pagehide", () => singerCache.clear());
let songTrackId;
const transport = new Transport(() => tracks, updateClock, showError);
mountMaster(document.querySelector(".transport .zoom"));
let cancelClipMove;
const timeline = createTimeline({
  all: () => tracks,
  current: track,
  choose,
  transport,
  locked: () => jobs.exclusive || recording(),
  report: showError,
  refresh: inspector,
  apply: editSelection,
  cancelMove: () => cancelClipMove?.(),
});
function node(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
function button(text, run, cls) {
  const b = node("button", text, cls);
  b.type = "button";
  b.onclick = () => Promise.resolve().then(run).catch(showError);
  return b;
}
function textLine(text) {
  return node("p", text, "hint");
}
function input(label, type, value, change, options = {}) {
  const div = node("div", null, "field"),
    head = node("label", label),
    i = node("input");
  i.id = "control-" + crypto.randomUUID();
  head.htmlFor = i.id;
  i.type = type;
  if (type === "number") i.required = true;
  Object.assign(i, options);
  i.value = value;
  i.onchange = () => {
    if (
      i.reportValidity() &&
      (type !== "number" || Number.isFinite(i.valueAsNumber))
    )
      change(type === "number" ? i.valueAsNumber : i.value);
  };
  div.append(head, i);
  return div;
}
function select(label, entries, value, cb) {
  const div = node("div", null, "field"),
    l = node("label", label),
    s = node("select");
  s.id = "control-" + crypto.randomUUID();
  l.htmlFor = s.id;
  for (const [v, t] of entries) {
    const o = node("option", t);
    o.value = v;
    s.append(o);
  }
  s.value = value;
  s.onchange = () => cb(s.value);
  div.append(l, s);
  return div;
}
const pct = (x) => Math.round(x * 100) + "%";
function slider(
  label,
  value,
  min,
  max,
  step,
  cb,
  fmt = (x) => String(x),
  help,
) {
  const wrap = node("div", null, "field"),
    row = node("div", null, "statRow"),
    l = node("label", label),
    out = node("output"),
    s = node("input");
  s.id = "control-" + crypto.randomUUID();
  l.htmlFor = s.id;
  s.type = "range";
  Object.assign(s, { min, max, step, value });
  out.textContent = fmt(Number(value));
  s.oninput = () => {
    out.textContent = fmt(s.valueAsNumber);
    cb(s.valueAsNumber, s);
  };
  row.append(l, out);
  wrap.append(row, s);
  if (help) wrap.append(node("small", help));
  return wrap;
}
function check(label, value, cb) {
  const l = node("label", null, "check"),
    i = node("input");
  i.type = "checkbox";
  i.checked = value;
  i.onchange = () => cb(i.checked);
  l.append(i, document.createTextNode(label));
  return l;
}
function group(...children) {
  const d = node("div", null, "lineBtns");
  d.append(...children);
  return d;
}
function track() {
  return tracks.find((t) => t.id === selected);
}
const journal = { undo: [], redo: [], last: null, field: null };
document.addEventListener("change", () => {
  journal.field = null;
});
function snapshot() {
  return {
    tracks: tracks.map((t) => ({ ...t, rvc: { ...t.rvc } })),
    selected,
    checked,
    range: transport.range,
    title: $("title").value,
    references: new Map(references),
  };
}
function resetHistory() {
  journal.undo = [];
  journal.redo = [];
  journal.last = snapshot();
  journal.field = null;
  updateHistory();
}
function updateHistory() {
  $("undo").disabled = !canRestore("undo");
  $("redo").disabled = !canRestore("redo");
  $("sessionState").textContent = dirty ? "Unsaved changes" : "";
}
// Selection and range changes do not create undo entries of their own.
// Capture the editor context immediately before a structural edit.
function rememberSelection() {
  if (journal.last) {
    journal.last.range = transport.range;
    journal.last.selected = selected;
    journal.last.checked = checked;
  }
}
function mark(field = null) {
  if (journal.last && (!field || field !== journal.field)) {
    journal.undo.push(journal.last);
    if (journal.undo.length > 25) journal.undo.shift();
  }
  journal.field = field;
  journal.last = snapshot();
  journal.redo = [];
  dirty = true;
  updateHistory();
}
function canRestore(from) {
  const state = journal[from].at(-1);
  if (!state || jobs.exclusive) return false;
  return jobs.pending.every(job=>job.inputs.every(({t,blob,start})=>
    state.tracks.some(x=>x.id===t.id && x.blob===blob && x.start===start && x.transcript===t.transcript)));
}
function restore(from, to) {
  if (!canRestore(from)) return;
  transport.pause();
  journal[to].push(snapshot());
  const state = journal[from].pop();
  tracks = state.tracks.map(saved => {
    const current = tracks.find(t=>t.id===saved.id && reserved(t));
    if (!current) return saved;
    for (const k of Object.keys(current)) if (!(k in saved)) delete current[k];
    return Object.assign(current,saved);
  });
  selected = state.selected;
  checked = state.checked;
  transport.range = state.range ?? null;
  references.clear();
  for (const [id, ref] of state.references) references.set(id, ref);
  $("title").value = state.title;
  dirty = true;
  transport.cursor = Math.min(transport.cursor, endTime(tracks));
  journal.last = snapshot();
  journal.field = null;
  render();
}
function meterDisplay(element, level) {
  const percent =
    level > 0
      ? Math.max(0, Math.min(100, 100 + 20 * Math.log10(level) * 1.7))
      : 0;
  element.style.clipPath = "inset(0 " + (100 - percent) + "% 0 0)";
  element.parentElement.classList.toggle("clipping", level >= 1);
}
function meter() {
  const m = node("div", null, "meter");
  m.append(node("i"));
  return m;
}
function renderMixer() {
  $("tasks").hidden = !!tracks.length;
  const full = tab === "mixer" && tracks.length > 0;
  $("timeline").hidden = full;
  $("workflowBar").hidden = full || !tracks.length;
  if (full) {
    $("editBar").hidden = $("editActions").hidden = true;
  }
  $("zoom").disabled = full || !tracks.length;
  $("console").hidden = !full;
  $("mixRack").hidden = !!full || !tracks.length || tab === "transcript";
  $("strips").replaceChildren();
  $("console").replaceChildren();
  const rack = full ? $("console") : $("strips");
  for (const t of tracks) {
    const c = node("div", null, "strip");
    c.style.setProperty("--track", colors[t.color]);
    c.dataset.id = t.id;
    c.classList.toggle("selected", selected === t.id);
    const head = channelHeading(t, rack);
    const toggles = group();
    for (const [field, caption] of [
      ["mute", "Mute"],
      ["solo", "Solo"],
    ]) {
      const b = button(
        caption,
        () => {
          t[field] = !t[field];
          mark();
          transport.levels();
          renderLanes();
        },
        "switch",
      );
      b.setAttribute("aria-pressed", String(t[field]));
      toggles.append(b);
    }
    const control = (name, label, min, max, step, fmt) => {
      const elem = slider(
        label,
        t[name],
        min,
        max,
        step,
        (v) => {
          t[name] = v;
          mark(elem);
          transport.levels();
          syncFaders(t, name);
        },
        fmt,
      );
      elem.dataset.fader = name;
      return elem;
    };
    c.append(head, meter(), toggles);
    if (full) c.append(control("pan", "Pan", -1, 1, 0.01, formatPan));
    c.append(
      control("gain", "Gain", -60, 12, 0.1, (v) => v.toFixed(1) + " dB"),
    );
    rack.append(c);
  }
  $("workspaceName").textContent = full ? "Mixer" : "Arrangement";
}
function formatPan(v) {
  return v === 0
    ? "Center"
    : Math.round(Math.abs(v) * 100) + (v < 0 ? " L" : " R");
}
function syncFaders(t, name, grouped = false) {
  if (name === "gain") {
    if (!grouped && checked.ids.has(t.id)) updateBatchActions();
    const label = document.querySelector(
      '.lane[data-id="' + t.id + '"] .laneHead small',
    );
    if (label)
      label.textContent =
        formatTime(duration(t)) + " · " + t.gain.toFixed(1) + " dB";
  }
  const value = t[name],
    fmt = name === "gain" ? value.toFixed(1) + " dB" : formatPan(value);
  for (const group of document.querySelectorAll(
    '[data-id="' + t.id + '"] [data-fader="' + name + '"]',
  )) {
    group.querySelector("input").value = value;
    group.querySelector("output").textContent = fmt;
  }
}
function movableClip(clip, body, t) {
  let moving;
  clip.addEventListener("pointerdown", (e) => {
    if (jobs.exclusive || reserved(t) || e.button !== 0 || cancelClipMove) return;
    clip.setPointerCapture(e.pointerId);
    moving = {
      id: e.pointerId,
      left: e.clientX,
      start: t.start,
      end: endTime(tracks),
      changed: false,
    };
    cancelClipMove = () => {
      if (moving.changed) {
        t.start = moving.start;
        clip.style.left = (moving.start / moving.end) * 100 + "%";
        clip.title = "Start " + formatTime(t.start);
      }
      moving = cancelClipMove = null;
    };
  });
  clip.addEventListener("pointermove", (e) => {
    if (moving?.id !== e.pointerId || jobs.exclusive || reserved(t)) return;
    const dx = e.clientX - moving.left;
    if (!moving.changed && Math.abs(dx) < 4) return;
    if (!moving.changed) {
      transport.pause();
      choose(t);
    }
    moving.changed = true;
    const next =
      moving.start + (dx / body.getBoundingClientRect().width) * moving.end;
    t.start = Math.round(Math.max(0, Math.min(86400, next)) * 1000) / 1000;
    clip.style.left = (t.start / moving.end) * 100 + "%";
    clip.title = "Start " + formatTime(t.start);
  });
  const finish = (e) => {
    if (moving?.id !== e.pointerId) return;
    cancelClipMove = null;
    if (moving.changed) {
      if (e.type === "pointercancel") t.start = moving.start;
      else {
        transport.range = null;
        mark();
      }
      transport.cursor = Math.min(transport.cursor, endTime(tracks));
      render();
    }
    moving = null;
  };
  clip.addEventListener("pointerup", finish);
  clip.addEventListener("pointercancel", finish);
  clip.addEventListener("lostpointercapture", e => {
    if (moving?.id === e.pointerId) cancelClipMove?.();
  });
}
function splitClip(t) {
  return work("Splitting track…", async (signal) => {
    const cut = Math.round((jobFor(signal).cursor - t.start) * t.meta.rate);
    if (cut < 1 || cut >= t.meta.frames)
      throw Error("Place the playhead inside this clip first.");
    if (tracks.length >= 256) throw Error("This session is full.");
    const parts = [];
    for (const [first, last] of [
      [0, cut],
      [cut, t.meta.frames],
    ]) {
      const part = await clipPart(t, first, last, signal, true);
      const row = await makeTrack(
        part.blob,
        part.meta,
        t.name + (first ? " · B" : " · A"),
        t.color,
        signal,
      );
      Object.assign(row, {
        start: t.start + first / t.meta.rate,
        transcript: cutTranscript(t.transcript,first/t.meta.rate,last/t.meta.rate),
        pan: t.pan,
        gain: t.gain,
        mute: t.mute,
        solo: t.solo,
        character: t.character,
        rvc: { ...t.rvc },
        repair: t.repair,
        studioVoice: t.studioVoice,
        tune: t.tune,
      });
      parts.push(row);
    }
    const job=validateCommit(signal);
    if (tracks.length>=256) throw Error("A session supports up to 256 tracks.");
    for (const part of parts) Object.assign(part,{gain:t.gain,pan:t.pan,mute:t.mute,solo:t.solo});
    if (references.has(t.id)) {
      for (const part of parts) references.set(part.id, references.get(t.id));
      references.delete(t.id);
    }
    tracks.splice(tracks.indexOf(t), 1, ...parts);
    if (selected === t.id && !following(job)) selected = parts[0].id;
    changedTracks(job,parts[1].id,true);
    return "Split into two aligned clips.";
  }, {lane:"file",targets:[t]});
}
function previewSource(t, signal) {
  const { first, last, frames } = currentRange(t,signal);
  const length = Math.min(frames, 6 * t.meta.rate);
  const pos = jobFor(signal).range
    ? first
    : Math.max(
        first,
        Math.min(
          last - length,
          Math.round((jobFor(signal).cursor - t.start) * t.meta.rate),
        ),
      );
  // The cut itself gets a new Blob each time. Identify the excerpt by its
  // position in the immutable input, using the cursor captured at submission.
  jobFor(signal).previewFirst = pos;
  return clipPart(t, pos, pos + length, signal);
}
const pairRow = (...els) => {
  const div = node("div", null, "fieldPair");
  div.append(...els);
  return div;
};
const tweaks = (label, ...els) => {
  const details = node("details");
  details.append(node("summary", label), ...els);
  return details;
};
function actionRow(options, current, onSelect) {
  const div = node("div", null, "toggleRow");
  for (const [key, label] of options) {
    const b = button(label, () => onSelect(key));
    b.classList.toggle("active", key === current);
    b.setAttribute("aria-pressed", String(key === current));
    div.append(b);
  }
  return div;
}
function setProfile(t, kind, changes, field) {
  t[kind] = { ...t[kind], ...changes };
  mark(field);
}
function profileSlider(t, kind, opts, name, label, min, max, step, fmt) {
  return slider(
    label,
    opts[name],
    min,
    max,
    step,
    (val, field) => {
      opts[name] = val;
      setProfile(t, kind, { ...opts }, field);
    },
    fmt,
  );
}
function currentRange(t, signal) {
  return bounds(t, signal ? jobFor(signal).range : transport.range);
}
async function effectInput(t, signal) {
  if (!jobFor(signal).range) return media(t);
  const { first, last } = currentRange(t,signal);
  return clipPart(t, first, last, signal, true);
}
async function freshVersion(t, blob, range, signal) {
  const meta = await inspectWave(blob);
  if (!meta) throw Error("The edited channel has no readable audio.");
  const peaks = await peakEnvelope(
    blob,
    meta,
    signal,
    t.peaks,
    range ? bounds(t, range) : null,
  );
  return {
    ...t,
    blob,
    meta,
    peaks,
    original: blob,
    originalMeta: meta,
    pitch: 0,
  };
}
function commitVersions(versions, signal) {
  const job=validateCommit(signal);
  const changed = new Map(versions.map(t => [t.id, t]));
  tracks = tracks.map(t => {
    const next=changed.get(t.id);
    // Keep mixer and inspector edits made while a different channel rendered.
    if (!next) return t;
    return {...next,name:t.name,gain:t.gain,pan:t.pan,mute:t.mute,solo:t.solo,
      rvc:t.rvc,character:t.character,repair:t.repair,tune:t.tune,studioVoice:t.studioVoice};
  });
  transport.cursor = Math.min(transport.cursor, endTime(tracks));
  changedTracks(job);
}
function editSelection(action, target) {
  const t = track(),
    r = transport.range;
  if (!t || !r) return;
  const targets=action==="swap" ? [t,tracks.find(x=>x.id===target)].filter(Boolean) : [t];
  return work("Editing selection…", async (signal) => {
    const { first, last, start } = bounds(t, r);
    if (action === "export") {
      const clip = await clipPart(t, first, last, signal);
      signal.throwIfAborted();
      await download(clip.blob, t.name + "-selection.wav", signal);
      return "Selection exported.";
    }
    if (action === "trim") {
      const clip = await clipPart(t, first, last, signal, true);
      const trimmed = await freshVersion(t, clip.blob, null, signal);
      trimmed.start = start;
      trimmed.transcript = cutTranscript(t.transcript,first/t.meta.rate,last/t.meta.rate);
      trimmed.pair = undefined;
      commitVersions([trimmed], signal);
      return "Trimmed to the selection at its original time.";
    }
    if (action === "swap") {
      const other = tracks.find((item) => item.id === target);
      if (!other || !fits(t, other, r) || !fits(other, t, r))
        throw Error("Select a passage covered by both tracks.");
      const rows = [];
      for (const [source, dest] of [
        [t, other],
        [other, t],
      ]) {
        const blob = await patch(source, r, "swap", signal, dest);
        rows.push(await freshVersion(source, blob, r, signal));
      }
      commitVersions(rows, signal);
      return (
        "Exchanged the selected passage with " +
        other.name +
        ". Both channels stay aligned."
      );
    }
    const db = action === "up" ? 3 : action === "down" ? -3 : 0;
    const blob = await patch(t, r, db ? "gain" : action, signal, null, db);
    commitVersions([await freshVersion(t, blob, r, signal)], signal);
    return "Selection edited on " + t.name + ".";
  }, {targets,lane:"file"});
}
async function commitEffect(t, blob, name, signal) {
  const r = jobFor(signal).range;
  if (r) {
    const patched = await patch(t, r, "effect", signal, blob);
    const updated = await freshVersion(t, patched, r, signal);
    commitVersions([updated], signal);
    return "Applied to the selected passage. Surrounding audio is unchanged.";
  }
  await addResults(t, [{ name, blob }], signal);
  return "Added " + name + " and muted the previous version.";
}
function effectActions(p, t, convert, { label, compare, name, message, settings, resources }) {
  const options=()=>({targets:[t],settings:typeof settings==="function"?settings():settings, resources});
  p.append(
    audition(t, convert, compare, options),
    button(
      transport.range ? "Apply to selection" : label,
      () => {
        const outputName=typeof name==="function"?name():name;
        return work(message, async signal => {
          const source = await effectInput(t, signal);
          return commitEffect(t,await convert(source, signal),outputName,signal);
        },options());
      },
      "primary",
    ),
  );
}
function audition(t, convert, compare = "Mapped", options = () => ({targets:[t]})) {
  const container = node("div", null, "audition");
  const preview = button(
    "Preview 6 s",
    () =>
      work("Preparing a listening comparison…", async (signal) => {
        const source = await previewSource(t, signal);
        const out = await convert(source, signal);
        signal.throwIfAborted();
        if (!container.isConnected) return "Preview closed. Select this track to preview again.";
        clearAudition();
        preview.textContent = "Update preview";
        container.replaceChildren(preview);
        let player;
        const pairs = Array.isArray(out)
          ? out.map((x, i) => [x.previewLabel || x.name || ("Voice " + (i+1)), x.blob])
          : [[compare, out]];
        for (const [label, blob] of [["Original", source.blob], ...pairs]) {
          const u = URL.createObjectURL(blob);
          previewURLs.push(u);
          const play = button(label, async () => {
            if (recording()) return;
            transport.pause();
            const pos = player?.currentTime || 0;
            const stop = player?.src === u && !player.paused;
            player?.pause();
            if (stop) {
              player = null;
              return;
            }
            const sound = transport.monitor(new Audio(u));
            player = sound;
            comparison = sound;
            sound.currentTime = pos >= duration(source) - 0.02 ? 0 : pos;
            sound.onplay = () => play.setAttribute("aria-pressed", "true");
            sound.onpause = sound.onended = () =>
              play.setAttribute("aria-pressed", "false");
            await sound.play();
          });
          container.append(play);
        }
        return "Switch between the excerpts to compare at the same playback position.";
      },options()),
    "compact",
  );
  container.append(preview);
  return container;
}
function strategy(options, active, set) {
  const box = node("div", null, "strategy");
  for (const [key, title, desc, symbol] of options) {
    const b = button("", () => set(key));
    b.dataset.mode = key;
    b.setAttribute("aria-pressed", String(active === key));
    const content = node("span");
    content.append(node("strong", title), node("small", desc));
    b.append(icon(symbol), content, icon("circle-check"));
    box.append(b);
  }
  return box;
}
const conversation = {
  mode: "group",
  count: 0,
  overlapCount: null,
  scan: true,
  soloRetention: 0.75,
  clean: false,
  polish: false,
};
function speakers(p, t) {
  const members=t.batch?tracks.filter(x=>x.batch===t.batch):[];
  if(members.length>2 && !t.mute){
    p.append(node("h3","Review "+members.length+" voices"),
      textLine("Select a voice and solo it to check the split. Choose a passage to repair or swap."));
    const list=node("div",null,"resultNames batchNames");
    for(const x of members) {
      const b=button(x.name,()=>choose(x));
      b.style.setProperty("--track",colors[x.color]);
      b.classList.toggle("active",x===t);
      b.prepend(node("span"));list.append(b);
    }
    p.append(list,group(button(t.solo?"Hear all":"Solo selected",()=>{
      const on=!t.solo;
      for(const row of tracks)row.solo=on&&row===t;
      mark();transport.levels();render();
    }),button("Edit channel",()=>openTool("channel"))),
    tile("Transcribe this voice","text-cursor",()=>openTool("transcript")),
    tile("Studio Voice","mic-vocal",()=>openTool("studioVoice")),
    tile("Clean this voice","wand-sparkles",()=>openTool("repair")),
    tile("Map to another voice","mic-vocal",()=>openTool("voice")));
    return;
  }
  const other = tracks.find(
    (x) => t.pair && t.pair === x.pair && t !== x && !x.mute,
  );
  if (other && !t.mute) {
    p.append(
      node("h3", "Review both voices"),
      textLine(
        "Solo each channel or loop a selection. Use Swap with to fix a sentence assigned to the wrong person.",
      ),
    );
    const list = node("div", null, "resultNames");
    for (const item of tracks.filter((x) => [t.id, other.id].includes(x.id))) {
      const b = button(item.name, () => choose(item));
      b.style.setProperty("--track", colors[item.color]);
      b.classList.toggle("active", item === t);
      b.prepend(node("span"));
      list.append(b);
    }
    p.append(
      list,
      group(
        button(t.solo ? "Hear both" : "Solo selected", () => {
          const on = !t.solo;
          for (const x of tracks) x.solo = on && x === t;
          mark();
          transport.levels();
          render();
        }),
        button("Edit channel", () => openTool("channel")),
      ),
    );
    p.append(
      tile("Transcribe this voice", "text-cursor", () => openTool("transcript")),
      tile("Studio Voice", "mic-vocal", () => openTool("studioVoice")),
      tile("Clean this voice", "wand-sparkles", () => openTool("repair")),
      tile("Map to another voice", "mic-vocal", () => openTool("voice")),
      tile("Auto tune", "chart-spline", () => openTool("tune")),
    );
    p.append(
      button("Separate another track", () => {
        const src = tracks.find((x) => x.mute && !x.pair);
        if (src) choose(src);
        else $("audioFiles").click();
      }),
    );
    return;
  }
  const mode = conversation.mode;
  const voices = conversation.overlapCount ??
    ([2,3,4].includes(conversation.count) ? conversation.count : 2);
  p.append(
    node("h3", "Separate a conversation"),
    strategy(
      [
        [
          "group",
          "Group conversation",
          "Detect people and separate overlapping speech.",
          "audio-lines",
        ],
        [
          "overlap",
          "Overlapping voices",
          "Separate 2–4 people talking at once.",
          "users-round",
        ],
        [
          "stereoMics",
          "Stereo mics",
          "One mic on each side of a stereo file.",
          "columns-2",
        ],
        [
          "speakers",
          "Speaker turns",
          "Faster when people take turns.",
          "audio-lines",
        ],
      ],
      mode,
      (v) => {
        conversation.mode = v;
        inspector();
      },
    ),
  );
  if (mode === "speakers" || mode === "group") {
    p.append(
      select(
        "Number of speakers",
        [["0","Auto detect · 1–8"],...Array.from({length:8},(_,i)=>[String(i+1),String(i+1)])],
        String(conversation.count),
        (v) => (conversation.count = +v),
      ),
      textLine(
        mode==="group"
          ? "Up to four voices at once · experimental. For constant overlap, set the count yourself. Voices can bleed or switch."
          : "Groups speech by person. Overlapping voices may share a track. About 36 MB on first use.",
      ),
    );
    if(mode==="group")p.append(
      check("Scan for missed overlap", conversation.scan, (value)=>conversation.scan=value),
      textLine("Checks every active window. For faster processing on long interviews turn this off."),
      tweaks("Separation settings",
      slider("Keep solo speech · two voices",conversation.soloRetention,0,1,.05,v=>conversation.soloRetention=v,pct),
      textLine("First use downloads speech models. A short preview estimates only the people in that excerpt.")));
  } else if (mode === "overlap") {
    const choices = actionRow(
      [2,3,4].map(n=>[n,n+" voices"]),
      voices,
      (n)=>{
        conversation.overlapCount=n;
        inspector();
        p.querySelector('.voiceCount [aria-pressed="true"]')?.focus({preventScroll:true});
      },
    );
    choices.classList.add("voiceCount");
    choices.setAttribute("role","group");
    choices.setAttribute("aria-label","Simultaneous voices");
    p.append(
      node("h3","Simultaneous voices"),
      choices,
      textLine(voices===2
        ? "For two people sharing one mic. Preview a busy section first."
        : "Experimental. Checks every section for up to "+voices+" voices. Voices can bleed or switch tracks. Preview a busy section first."),
    );
    if (voices===2) p.append(
      tweaks(
        "Separation settings",
        slider(
          "Keep solo speech",
          conversation.soloRetention,
          0,
          1,
          0.05,
          (v) => (conversation.soloRetention = v),
          pct,
          "Higher values restore the original sound when just one person is speaking.",
        ),
      ),
    );
  } else {
    p.append(
      textLine(
        t.meta.channels === 2
          ? "Keeps left and right microphones separate at the recording’s sample rate."
          : "This is a mono recording. Choose Overlapping voices for a shared mic.",
      ),
    );
  }
  if (mode !== "speakers")
    p.append(
      check(
        "Clean each voice after splitting",
        conversation.clean,
        (v) => { conversation.clean = v; inspector(); },
      ),
    );
  if (mode !== "speakers" && conversation.clean)
    p.append(select("Voice treatment", [["clean","Noise reduction"],["studio","Studio Voice · Natural"]],
      conversation.polish ? "studio" : "clean", v=>conversation.polish=v==="studio"));
  const splitOptions=()=>({targets:[t], settings:conversation});
  const separate = async (source, signal) => {
    const conversation=jobFor(signal).settings;
    const parts = await processAudio(
      {
        op: mode,
        track: source,
        settings: { soloRetention: conversation.soloRetention, scan: conversation.scan },
        count: mode === "overlap" ? voices : conversation.count,
      },
      signal,
    );
    if (mode === "overlap")
      parts.forEach((v, i) => (v.name = "Speaker " + "ABCD"[i]));
    if (mode !== "speakers" && conversation.clean) {
      for (const x of parts) {
        const meta = await inspectWave(x.blob);
        const [cleaned] = await processAudio(
          {
            op: "repair",
            track: { blob: x.blob, meta },
            settings: conversation.polish ? studioDefaults : {
              ...repairPresets.Speech,
              denoise: 0.7,
              mix: 0.85,
              compression: 0.12,
            },
          },
          signal,
        );
        x.blob = cleaned.blob;
      }
    }
    return parts;
  };
  if (mode !== "speakers") p.append(audition(t, separate, "Separated", splitOptions));
  const renderButton = button(
    transport.range
      ? "Separate selection"
      : mode === "speakers"
        ? "Separate speakers"
        : mode === "overlap" ? "Separate "+voices+" voices"
        : mode === "group" ? "Separate voices" : "Create two tracks",
    () =>
      work("Separating voices…", async (signal) => {
        const results = await separate(await effectInput(t, signal), signal);
        await insertSeparation(t, results, signal, true);
        if (mode==="overlap" && results.length<voices)
          return "Separated "+results.length+" of "+voices+" voices. Try a passage with clearer speech.";
        return (
          results.length + " channels aligned. Select a channel to edit it."
        );
      },splitOptions()),
    "primary",
  );
  renderButton.disabled = mode === "stereoMics" && t.meta.channels !== 2;
  p.append(renderButton);
  if (!portable) p.append(tile("Long sessions and PixIT", "users-round", () => openProduction("studio")));
  if (desktop)
    p.append(tile("Load speaker tracks", "layers", loadSpeakerTracks));
}
function studioVoicePanel(p, t) {
  const cfg = { ...studioDefaults, ...t.studioVoice, mode: "studio" };
  const profiles = node("div", null, "micProfiles");
  profiles.setAttribute("role","group");
  profiles.setAttribute("aria-label","Mic tone");
  const tags = {Natural:"Balanced", Bright:"More detail", Full:"Deeper lows", Warm:"Softer highs"};
  for (const [name, tone] of Object.entries(studioProfiles)) {
    const b = button("", () => {
      setProfile(t,"studioVoice",{...cfg, ...tone, profile:name});
      inspector();
    });
    b.setAttribute("aria-pressed",String(name===cfg.profile));
    b.append(node("strong",name),node("small",tags[name]));
    profiles.append(b);
  }
  const s = (...args) => profileSlider(t,"studioVoice",cfg,...args);
  const amount = (name,label) => s(name,label,0,1,.01,pct);
  const tone = node("div",null,"voiceCleanup studioCard");
  tone.append(node("h3","Mic tone"),profiles,
    textLine("Smooth uneven speech and soften room sound. Compare a busy passage before applying."));
  p.append(tone, amount("mix","Studio mix"), amount("denoise","Noise reduction"));
  const convert = async (source,signal) =>
    (await processAudio({op:"repair",track:source,settings:jobFor(signal).settings},signal))[0].blob;
  effectActions(p,t,convert,{
    label:"Enhance voice", settings:cfg, compare:"Studio Voice", name:t.name+" · Studio",
    message:"Enhancing speech…",
  });
  const group = tracks.filter(other=>
    (other === t || !other.mute) &&
    ((t.batch && t.batch===other.batch) || (t.pair && t.pair===other.pair)));
  if (group.length>1) {
    p.append(button("Enhance all "+group.length+" voices",()=>
      work("Enhancing speaker tracks…",async (signal,{range})=>{
        const rows=[];
        for (const target of group) {
          const source=await effectInput(target,signal);
          let blob=await convert(source,signal);
          if (range) blob=await patch(target,range,"effect",signal,blob);
          rows.push(await freshVersion(target,blob,range,signal));
        }
        commitVersions(rows,signal);
        return "Enhanced "+rows.length+" aligned voices. Undo restores all of them.";
      }, {targets:group,settings:cfg})),textLine("Applies these settings to the whole speaker group in place. Undo restores every channel."));
  }
  p.append(tweaks("Tone and dynamics",
    amount("room","Reduce room sound"),amount("deEss","Soften sibilance"),
    amount("leveling","Level speech"),amount("warmth","Warmth"),amount("clarity","Clarity"),
    amount("compression","Compression"),
    s("highpass","Low cut",0,250,1,v=>v?v+" Hz":"Off"),
    s("gateDb","Noise gate",-80,-18,1,v=>v<=-80?"Off":v+" dB"),
    s("gainDb","Output gain",-24,18,.1,v=>v.toFixed(1)+" dB")),
    textLine("On-device processing. Noise reduction downloads a 0.54 MB model on first use. Set it to 0% to skip the model."),
    button("Reset Studio Voice",()=>{setProfile(t,"studioVoice",{...studioDefaults});inspector();},"compact"));
}
function repairPanel(p, t) {
  p.append(tile("Studio Voice","mic-vocal",()=>openTool("studioVoice")));
  const remove=(source,signal)=>removeMusic(source,signal,processAudio);
  const card=node("div",null,"voiceCleanup");
  card.append(node("h3","Keep speech only"),
    textLine("Reduce backing music and keep voices together on one track."),
    button("Remove background music",()=>work("Separating voice from music…",async signal=>{
      const source=await effectInput(t,signal);
      const blob=await remove(source,signal);
      return commitEffect(t,blob,t.name+" · Voice only",signal);
    }),"primary"),
    audition(t,remove,"Voice only"),
    button("Choose stems instead",()=>{setStemMode(t,"custom");openTool("stems")},"link"));
  p.append(card);
  const preset = t.repair?.preset || "Speech";
  const cfg = {
    ...repairPresets.Speech,
    mix: 1,
    gateDb: -80,
    ...repairPresets[preset],
    ...t.repair,
    preset,
  };
  const update = (changes) => {
    Object.assign(cfg, changes);
    setProfile(t, "repair", cfg);
  };
  const s = (...args) => profileSlider(t, "repair", cfg, ...args);
  p.append(
    node("h3", "Clean up audio"),
    actionRow(
      Object.keys(repairPresets).filter(n=>repairPresets[n].mode!=="studio").map((n) => [n, n]),
      preset,
      (key) => {
        setProfile(t, "repair", { ...repairPresets[key], preset: key });
        inspector();
      },
    ),
    select(
      "Cleaning method",
      [
        ["neural", "Neural · Speech"],
        ["spectral", "Spectral · Full bandwidth"],
      ],
      cfg.mode || "spectral",
      (mode) => {
        update({ mode });
        inspector();
      },
    ),
    textLine(
      cfg.mode === "neural"
        ? "For dialogue and background noise. The speech model works at 16 kHz."
        : "Preserve high frequencies for singing or a full mix.",
    ),
    s("denoise", "Noise reduction", 0, 1, 0.01, pct),
    s("mix", "Processed mix", 0, 1, 0.01, pct),
    tweaks(
      "Filter, gate and dynamics",
      s("highpass", "High-pass filter", 0, 250, 1, (v) =>
        v ? v + " Hz" : "Off",
      ),
      s("gateDb", "Noise gate", -80, -18, 1, (v) =>
        v <= -80 ? "Off" : v + " dB",
      ),
      s("compression", "Compression", 0, 1, 0.01, pct),
      s("gainDb", "Output gain", -24, 18, 0.1, (v) => v.toFixed(1) + " dB"),
    ),
  );
  const convert = async (source, signal) =>
    (
      await processAudio({ op: "repair", track: source, settings: jobFor(signal).settings }, signal)
    )[0].blob;
  effectActions(p, t, convert, {
    label: "Render cleaned track", settings:cfg,
    compare: "Cleaned",
    name: t.name + " · Clean",
    message: "Reducing background noise…",
  });
  const paired = tracks.find(
    (x) => x !== t && t.pair && x.pair === t.pair && !x.mute,
  );
  if (paired && !t.mute)
    p.append(
      button("Clean both channels", () =>
        work("Cleaning both voices…", async (signal,{range}) => {
          const rows = [];
          for (const target of [t, paired]) {
            const src = await effectInput(target, signal);
            let blob = await convert(src, signal);
            if (range) blob = await patch(target, range, "effect", signal, blob);
            rows.push(await freshVersion(target,blob,range,signal));
          }
          commitVersions(rows, signal);
          return "Both channels cleaned in place. Undo restores both.";
        }, {targets:[t,paired],settings:cfg}),
      ),
    );
  if (!portable) p.append(tile("Advanced restoration", "wind", () => openProduction("restore")));
}
function tunePanel(p, t) {
  const opts = {
    preset: "natural",
    ...tunePresets.natural,
    key: 0,
    scale: "chromatic",
    referenceHz: 440,
    minHz: 65,
    maxHz: 1000,
    formants: true,
    ...t.tune,
  };
  const names = [
    "C",
    "C♯",
    "D",
    "D♯",
    "E",
    "F",
    "F♯",
    "G",
    "G♯",
    "A",
    "A♯",
    "B",
  ];
  const presets = tunePresets;
  const scalesMenu = [
    ["chromatic", "Chromatic"],
    ["major", "Major"],
    ["minor", "Minor"],
    ["harmonicMinor", "Harmonic minor"],
    ["pentatonic", "Major pentatonic"],
    ["minorPentatonic", "Minor pentatonic"],
  ];
  const update = (changes, rebuild = false) => {
    Object.assign(opts, changes);
    setProfile(t, "tune", opts);
    if (rebuild) inspector();
  };
  const s = (...args) => profileSlider(t, "tune", opts, ...args);
  const ms = (x) => x + " ms",
    hz = (x) => x + " Hz";
  p.append(
    node("h3", "Pitch correction"),
    textLine("Use an isolated voice. Choose Chromatic if the key is unknown."),
    actionRow(
      [
        ["soft", "Subtle"],
        ["natural", "Natural"],
        ["hard", "Hard tune"],
      ],
      opts.preset,
      (key) => update({ preset: key, ...presets[key] }, true),
    ),
    pairRow(
      select(
        "Key",
        names.map((n, i) => [String(i), n]),
        String(opts.key),
        (k) => update({ key: +k }, true),
      ),
      select("Scale", scalesMenu, opts.scale, (scale) =>
        update({ scale }, true),
      ),
    ),
  );
  const keys = node("div", null, "tuneKeys");
  for (const [i, n] of names.entries()) {
    const b = button(n, () => update({ key: i }, true));
    b.classList.toggle(
      "note",
      (scales[opts.scale] || scales.chromatic).includes(
        (i - opts.key + 12) % 12,
      ),
    );
    b.classList.toggle("root", i === opts.key);
    b.title = "Set root to " + n;
    keys.append(b);
  }
  p.append(
    keys,
    s("strength", "Correction", 0, 1, 0.01, pct),
    s("retuneMs", "Retune time", 0, 300, 1, ms),
    check("Preserve vocal formants", opts.formants, (v) =>
      update({ formants: v }),
    ),
    tweaks(
      "Response and vocal range",
      s("attackMs", "Attack", 0, 200, 1, ms),
      s("releaseMs", "Release", 0, 300, 1, ms),
      s("minHz", "Low limit", 50, 500, 1, hz),
      s("maxHz", "High limit", 100, 1200, 1, hz),
      s("referenceHz", "Concert A", 415, 466, 0.1, hz),
    ),
  );
  const convert = async (source, signal) =>
    (
      await processAudio({ op: "tune", track: source, settings: jobFor(signal).settings }, signal)
    )[0].blob;
  effectActions(p, t, convert, {
    label: "Render tuned track", settings:opts,
    compare: "Tuned",
    name: t.name + " · Tuned",
    message: "Tuning voiced notes…",
  });
  p.append(tile("Change voice", "mic-vocal", () => openTool("voice")));
}

function tile(name, glyph, action) {
  const b = button("", action, "toolTile");
  b.append(icon(glyph), node("span", name), icon("chevron-right"));
  return b;
}
function property(label, value) {
  const row = node("div", null, "summaryRow");
  row.append(node("span", label), node("strong", value));
  return row;
}
function overview(p) {
  p.append(
    node("h3", "Session"),
    property("Tracks", String(tracks.length)),
    property("Duration", formatTime(endTime(tracks))),
    property("Output", "Stereo · 44.1 kHz"),
    property("Resolution", "24-bit WAV"),
  );
  const heading = node("h3", "Create", "inspectorBlock");
  p.append(
    heading,
    tile("Record a take", "mic", () => $("record").click()),
    tile("Read a script", "square-pen", () => openTool("narrate")),
    tile("Open a project", "folder-open", () => $("projectFile").click()),
  );
  if (desktop)
    p.append(tile("Load speaker tracks", "users-round", loadSpeakerTracks));
  if (portable) {
    p.append(
      node("h3", "Processing", "inspectorBlock"),
      textLine("Portable processes audio on this device. Choose models in AI Market or change the storage folder in Engine settings."),
      tile("Engine settings", "cpu", engineSettings),
    );
    return;
  }
  p.append(
    node("h3", "Processing", "inspectorBlock"),
    textLine(
      desktop
        ? "Local production and browser processors are available."
        : "Audio processing runs on this device. Connect the local engine for RVC training and .pth weights.",
    ),
    tile(desktop ? "Production tools" : "Connect local engine", "cable", () =>
      desktop ? openProduction("home") : engineSettings(),
    ),
  );
}
function midiPanel(p, t) {
  const cfg = {
    confidence: 0.8,
    minimumMs: 80,
    program: 0,
    bpm: 120,
    offset: t.start,
  };
  const exportFiles = node("div", null, "lineBtns");
  const showFiles = files => exportFiles.replaceChildren(...files.map(({blob,name})=>
    button("Save " + name.split(".").at(-1).toUpperCase(),()=>download(blob,t.name+"-"+name))));
  showFiles(midiResults.get(t.blob) || []);
  p.append(
    node("h3", "Transcribe a melody"),
    textLine(
      "Use an isolated vocal or solo instrument. Results follow this channel’s timeline position.",
    ),
    input("Tempo (BPM)", "number", cfg.bpm, (n) => (cfg.bpm = n), {
      min: 30,
      max: 300,
      step: 1,
    }),
    input(
      "General MIDI program (0–127)",
      "number",
      cfg.program,
      (n) => (cfg.program = n),
      { min: 0, max: 127, step: 1 },
    ),
    slider(
      "Pitch confidence",
      cfg.confidence,
      0.5,
      0.99,
      0.01,
      (v) => (cfg.confidence = v),
      pct,
    ),
    slider(
      "Minimum note",
      cfg.minimumMs,
      30,
      1000,
      10,
      (v) => (cfg.minimumMs = v),
      (v) => v + " ms",
    ),
    button(
      transport.range ? "Transcribe selection" : "Transcribe track",
      () =>
        work("Detecting pitches…", async (signal) => {
          const files = await processAudio(
            {
              op: "midi",
              track: await effectInput(t, signal),
              settings: { ...jobFor(signal).settings, offset: currentRange(t,signal).start },
            },
            signal,
          );
          signal.throwIfAborted();
          midiResults.set(t.blob,files);
          if (exportFiles.isConnected) showFiles(files);
          else if (selected === t.id && tab==="midi") inspector();
          return files[0].count + " notes detected. Save from Audio to MIDI.";
        }, {targets:[t],settings:cfg}),
      "primary",
    ),
    exportFiles,
  );
  if (!portable) p.append(tile("Open Basic Pitch", "piano", () => openProduction("midi")));
}
const draft = {
  text: "",
  language: "en",
  speed: 1,
  sentencePause: 0.14,
  timbreVariation: 0.667,
  rhythmVariation: 0.8,
};
function narrationPanel(p) {
  const reading = node("div", null, "field");
  const legend = node("label", "Turkish pronunciation");
  const aliases = node("textarea");
  aliases.id = legend.htmlFor = "narratorReadings";
  aliases.maxLength = 4000;
  aliases.rows = 2;
  aliases.value = draft.pronunciations ?? "";
  aliases.placeholder = "Cagil = Çağıl";
  aliases.oninput = () => { draft.pronunciations = aliases.value; };
  const presets = node("div",null,"speechPresets");
  for (const [key,caption] of [["steady","Steady reading"],["standard","Standard reading"]]) {
    const preset = button(caption, () => {
      const {selectionStart,selectionEnd,scrollTop} = script;
      Object.assign(draft,delivery[key]);
      inspector();
      const next = $("panel").querySelector('[aria-label="Narration script"]');
      next.setSelectionRange(selectionStart,selectionEnd);
      next.scrollTop = scrollTop;
      status(caption+" · Speed and voice variations updated.");
    },"compact");
    preset.dataset.delivery = key;
    presets.append(preset);
  }
  reading.append(legend, aliases, textLine("One spelling = reading per line. Include the suffix for exceptions like Ahmet’i = ahmedi."),presets);
  reading.hidden = !draft.language.startsWith("tr");
  const script = node("textarea");
  script.value = draft.text;
  script.placeholder = "Write or paste the script…";
  script.setAttribute("aria-label", "Narration script");
  script.oninput = () => (draft.text = script.value);
  const audition = node("div",null,"narratorAudition");
  let generation = 0;
  const listen = button("Preview narrator", () => {
    const {text,reading} = excerpt(script,draft);
    const token = ++generation;
    return work("Previewing narrator…", async(signal,{settings}) => {
      const [x] = await processAudio({op:"narrate",settings},signal);
      signal.throwIfAborted();
      if (!audition.isConnected || token !== generation) return "Preview superseded.";
      clearAudition();
      const sound = transport.monitor(node("audio"));
      sound.controls = true;
      sound.src = URL.createObjectURL(x.blob);
      previewURLs.push(sound.src);
      sound.onplay = () => {
        if (recording()) return sound.pause();
        transport.pause();
        comparison = sound;
      };
      audition.replaceChildren(textLine(narrators[settings.language]+" · "+reading),sound);
      return "Narrator preview ready.";
    }, {settings:{...draft,text},targets:[],name:"Narration",resources:["narrator-preview"]});
  },"compact");
  const details = node("details");
  details.append(
    node("summary", "Performance settings"),
    slider(
      "Pause between sentences",
      draft.sentencePause,
      0,
      3,
      0.01,
      (v) => (draft.sentencePause = v),
      (v) => v.toFixed(2) + " s",
    ),
    slider(
      "Timbre variation",
      draft.timbreVariation,
      0,
      1.4,
      0.001,
      (v) => (draft.timbreVariation = v),
      (v) => v.toFixed(2),
    ),
    slider(
      "Rhythm variation",
      draft.rhythmVariation,
      0,
      1.4,
      0.01,
      (v) => (draft.rhythmVariation = v),
      (v) => v.toFixed(2),
    ),
  );
  p.append(
    node("h3", "Script to speech"),
    script,
    select(
      "Narrator",
      Object.entries(narrators),
      draft.language,
      (v) => {
        generation++;
        clearAudition();
        audition.replaceChildren();
        draft.language = v;
        reading.hidden = !v.startsWith("tr");
      },
    ),
    reading,
    slider(
      "Speaking speed",
      draft.speed,
      0.6,
      1.6,
      0.01,
      (v) => (draft.speed = v),
      (v) => v.toFixed(2) + "×",
    ),
    details,
    listen,
    textLine("Select words in the script or preview the first sentence, up to 240 characters."),
    audition,
    button(
      "Create narration",
      () =>
        work("Loading narrator…", async (signal, {settings:draft}) => {
          if (!draft.text.trim()) throw Error("Enter a script to narrate.");
          if (tracks.length >= 256) throw Error("This session is full.");
          const [x] = await processAudio(
            { op: "narrate", settings: draft },
            signal,
          );
          const t = await makeTrack(
            x.blob,
            await inspectWave(x.blob),
            narrators[draft.language],
            tracks.length,
            signal,
          );
          const job=validateCommit(signal);
          if (tracks.length>=256) throw Error("This session is full.");
          t.start = job.cursor;
          tracks.push(t);
          changedTracks(job,t.id);
          return "Narration added at the original playhead position.";
        }, {settings:draft,targets:[],name:"Narration"}),
      "primary",
    ),
    textLine("The first use downloads language files and a local voice model."),
  );
  if (!portable) p.append(tile("Multiple speaking roles", "users-round", () => openProduction("narrate")));
}

function filename(s) {
  return (
    String(s || "Session")
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, "-")
      .trim()
      .slice(0, 100) || "Session"
  );
}
async function download(blob, name, signal) {
  if (!signal)
    return work("Saving…", async token => "Saved " + await download(blob,name,token), {lane:"file",targets:[],name});
  const a = node("a");
  a.download =
    (filename(name.split(".").slice(0, -1).join(".")).replace(/^\.+/,"") || "Session") +
    "." +
    name.split(".").at(-1);
  const saved = await saveToFolder(blob,a.download,signal,
    n=>updateJob(signal,"Saving "+a.download+"…",n));
  if (saved) return saved;
  signal.throwIfAborted();
  a.href = URL.createObjectURL(blob);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return a.download;
}
function status(message, frac, error = false) {
  $("activity").hidden = !message;
  $("activity").classList.toggle("error", error);
  $("activityText").textContent = message || "";
}
function showError(e) {
  status(
    e?.name === "AbortError" ? "Cancelled." : e?.message || String(e),
    undefined,
    e?.name !== "AbortError",
  );
}
const jobs = new JobQueue(receipt => {
  tray(receipt);
  if (receipt && !jobs.busy) status(receipt.message, undefined, receipt.failed);
  if (lastCount !== jobs.pending.length) {
    if (!lastCount || !jobs.busy)
      folders.renderActivity?.(jobs.busy).catch(()=>{});
    lastCount = jobs.pending.length;
    lock();
  }
});
const tray = jobTray(jobs, $);
let lastCount = 0;
const jobFor = signal => jobs.get(signal);
const updateJob = (signal, msg, n) => {
  jobs.progress(signal, msg, n);
  jobFor(signal)?.report?.(msg,n);
};
const reserved = t => jobs.pending.some(j => j.targets.includes(t));
const midiResults = new WeakMap();
window.studioBusy = () => jobs.busy;

function lock() {
  // Replacing an entire project is exclusive. Routine work leaves playback,
  // navigation, other tracks and the mixer available.
  const loading = jobs.exclusive;
  if (loading) closeChannelMenu();
  else if (activeMenu) updateChannelMenu(activeMenu.t);
  $("openProject").disabled = jobs.busy;
  $("openProject").title = jobs.busy ? "Wait for jobs to finish before replacing this session." : "Open a .vmap project";
  for (const id of ["add","choose","record","recordTake","title"]) $(id).disabled = loading;
  for (const id of ["play","rewind","exportMix","saveProject","loop"])
    $(id).disabled = loading || !tracks.length;
  for (const id of ["panel","editBar","editActions","workflowBar","lanes","console","strips","tasks","rail","scriptDock"])
    $(id).inert = loading;
  $("trackBatch").inert = loading;
  updateBatchActions();
  updateHistory();
}
function verifySources(job) {
  for (const {t,blob,start} of job.inputs)
    if (!tracks.includes(t) || blob !== t.blob || start !== t.start)
      throw Error("The source clip changed. Run the job again on the current audio.");
}
function validateCommit(signal) {
  signal.throwIfAborted();
  const job = jobFor(signal);
  verifySources(job);
  rememberSelection();
  return job;
}
function following(job) {
  return selected === job.selection && tab === job.tab &&
    job.rangeAtClick === transport.range && job.revision === journal.last;
}
function changedTracks(job, focus, resetRange = false) {
  const follow = following(job);
  if (follow && focus) selected = focus;
  if (follow && resetRange) transport.range = null;
  mark();
  if (follow || !track() || job.targets.some(t=>t.id===selected && !tracks.includes(t))) render();
  else {
    renderLanes();
    lock();
  }
}
function work(label, fn, options = {}) {
  if (jobs.exclusive || (options.exclusive && jobs.busy))
    return status("Wait for the current jobs before replacing the project.", undefined, true);
  if (jobs.pending.length >= 32)
    return status("The queue is full. Finish or cancel a job first.", undefined, true);
  if (recording() && options.exclusive)
    return status("Finish recording before opening a project.", undefined, true);
  const targets = options.targets || (track() ? [track()] : []);
  const title = (options.name || targets.map(t=>t.name).join(", ") || "Session") +
    " · " + label.replace(/…$/, "");
  const job = {
    label, title, targets, selection:selected, tab, revision:journal.last,
    rangeAtClick:transport.range, range:transport.range && !options.wholeTrack ? {...transport.range} : null,
    cursor:transport.position, device,
    inputs:targets.map(t=>({t,blob:t.blob,start:t.start})),
    settings:structuredClone(options.settings),
    resources:[...targets.map(t=>"track:"+t.id),...(options.resources||[])],
    lane:options.lane || "audio", exclusive:!!options.exclusive,
  };
  return jobs.submit(job, (signal, entry) => {
    verifySources(entry);
    return fn(signal,entry);
  });
}
async function processAudio(data, signal) {
  signal.throwIfAborted();
  return new Promise((ok, no) => {
    const w = new Worker(new URL("./process.js", import.meta.url), {
      type: "module",
    });
    const disconnectStore = connectModelStore(w);
    const job = jobFor(signal);
    if (["overlap","group","speakers","split"].includes(data.op) || data.settings?.mode==="studio") {
      job.pause = () => {
        if (job.state === "paused") {
          job.state = "running";
          job.message = job.label;
          w.postMessage({ op: "resume" });
        } else if (job.state === "running") {
          job.state = "pausing";
          w.postMessage({ op: "pause" });
        }
        tray();
      };
      tray();
    }
    function close() {
      job.pause = null;
      if (job.state === "pausing") job.state = "running";
      tray();
      disconnectStore?.();
      w.terminate();
      signal.removeEventListener("abort", cancel);
    }
    function cancel() {
      close();
      no(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
    w.onmessage = ({ data: r }) => {
      if (r.type === "paused") {
        job.state = "paused";
        updateJob(signal,"Processing paused. Keep this session open.", r.fraction);
      } else if (r.type === "progress") updateJob(signal,r.message, r.fraction);
      else if (r.type === "done") {
        close();
        ok(r.tracks);
      } else if (r.type === "error") {
        close();
        no(Error(r.message));
      }
    };
    w.onerror = (e) => {
      close();
      no(Error(e.message || "Audio processor stopped."));
    };
    try { w.postMessage({ device:job.device, ...data }); } catch(e) { close(); no(e); }
  });
}
const media = (t) => ({ blob: t.blob, meta: t.meta });
function waveformProgress(name,signal) {
  return (fraction) =>
    updateJob(signal,
      "Reading " + name + " · " + Math.floor(fraction * 100) + "%",
      fraction,
    );
}
async function makeTrack(blob, meta, name, index, signal) {
  return {
    id: crypto.randomUUID(),
    name,
    color: index % colors.length,
    original: blob,
    originalMeta: meta,
    blob,
    meta,
    peaks: await peakEnvelope(
      blob,
      meta,
      signal,
      null,
      null,
      meta.frames >= meta.rate * 60 ? waveformProgress(name,signal) : null,
    ),
    start: 0,
    gain: 0,
    pan: 0,
    solo: false,
    mute: false,
    pitch: 0,
    character: 1,
    formants: true,
    rvc: {},
  };
}
async function importFiles(files, forSinger = false) {
  if (!files.length) return;
  if (!forSinger && files.length === 1 && files[0].name.toLowerCase().endsWith(".vmap"))
    return openSession(files[0]);
  await work("Reading audio…", async (signal) => {
    if (tracks.length + files.length > 256)
      throw Error("A session supports up to 256 tracks.");
    const incoming = [];
    for (const f of files) {
      signal.throwIfAborted();
      updateJob(signal,"Reading " + f.name);
      const { blob, meta } = await importAudio(f, () => transport.context(), signal);
      incoming.push(
        await makeTrack(
          blob,
          meta,
          f.name.replace(/\.[^.]+$/, ""),
          tracks.length + incoming.length,
          signal,
        ),
      );
    }
    const job=validateCommit(signal);
    if (tracks.length+incoming.length>256) throw Error("A session supports up to 256 tracks.");
    tracks.push(...incoming);
    const showSinger = forSinger && following(job);
    changedTracks(job, incoming[0].id, true);
    if (showSinger) {
      openSinger(incoming[0]);
      return portable ? "Song ready. Choose or record a reference voice." :
        "Song ready. Choose a reference voice or an installed RVC weight.";
    }
    return (
      incoming.length +
      " track" +
      (incoming.length === 1 ? "" : "s") +
      " imported."
    );
  }, {targets:[],lane:"file",name:files[0].name});
}
async function openSession(file) {
  if (!file) return;
  if (jobs.busy) return showError(Error("Finish your jobs before replacing this project."));
  if (
    dirty &&
    !window.confirm(
      "Replace this session? Save your project first to keep its changes.",
    )
  )
    return;
  await work("Opening project…", async (signal) => {
    transport.pause();
    const p = await unpackProject(file);
    for (const t of p.tracks) {
      signal.throwIfAborted();
      t.peaks = await peakEnvelope(
        t.blob,
        t.meta,
        signal,
        null,
        null,
        waveformProgress(t.name,signal),
      );
    }
    signal.throwIfAborted();
    singerCache.clear();
    references.clear();
    for (const t of p.tracks)
      if (t.reference) {
        references.set(t.id, t.reference);
        delete t.reference;
      }
    transport.range = null;
    tracks = p.tracks;
    checked = trackSelection();
    selected = tracks[0]?.id;
    timeline.resetZoom();
    $("title").value = p.title;
    transport.cursor = 0;
    dirty = false;
    resetHistory();
    render();
    return "Project opened.";
  }, {exclusive:true,targets:[],lane:"file"});
}
function updateClock() {
  const t = transport.position,
    all = endTime(tracks);
  $("clock").textContent = formatTime(t);
  followTranscript(t);
  $("end").textContent = formatTime(all);
  const shape = transport.playing ? "pause" : "play";
  if ($("play").dataset.icon !== shape) {
    $("play").dataset.icon = shape;
    $("play").replaceChildren(icon(shape));
  }
  document
    .querySelectorAll(".mainMeter i")
    .forEach((el, i) =>
      meterDisplay(el, transport.playing ? transport.meters?.[i]?.() || 0 : 0),
    );
  for (const el of document.querySelectorAll("[data-id] .meter i")) {
    const id = el.closest("[data-id]").dataset.id;
    meterDisplay(
      el,
      transport.playing ? transport.buses.get(id)?.meter() || 0 : 0,
    );
  }
  $("play").setAttribute("aria-label", transport.playing ? "Pause" : "Play");
  const ruler = $("ruler");
  $("playhead").hidden = !all;
  if (all)
    $("playhead").style.left =
      ruler.offsetLeft + (t / all) * ruler.clientWidth + "px";
}
function seek(e, el) {
  if (jobs.exclusive || !tracks.length) return;
  const rect = el.getBoundingClientRect();
  transport
    .seek(((e.clientX - rect.left) / rect.width) * endTime(tracks))
    .catch(showError);
}
function drawAll() {
  timeline.draw();
}
// A single menu lives outside the scrolling lanes and mixer. Keep the track
// object itself, not a row number that could change as a job finishes.
const channelMenu = $("channelMenu");
let activeMenu;
function channelHeading(t, rack) {
  const row = node("div", null, "stripHead");
  const pick = node("input", null, "trackPick");
  pick.type = "checkbox";
  pick.setAttribute("aria-label", "Select track " + t.name);
  pick.title = "Select for group actions · Shift to select a range of tracks";
  const toggle = e => {
    if (jobs.exclusive || !tracks.includes(t)) return;
    setChecked(pickTrack(tracks, checked, t.id, selected, e));
  };
  pick.onclick = toggle;
  const name = node("button", t.name, "laneSelect");
  if (rack === $("lanes")) name.classList.add("laneTitle");
  name.title = t.name + " · Open actions · Ctrl/Cmd-click to select multiple · Shift-click for a range";
  const more = node("button", null, "channelMore");
  more.title = "Track actions · " + t.name;
  more.setAttribute("aria-label", more.title);
  for (const trigger of [name, more]) {
    trigger.type = "button";
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-controls", channelMenu.id);
    trigger.setAttribute("aria-expanded", "false");
    trigger.onclick = e => {
      if (jobs.exclusive || !tracks.includes(t)) return;
      if (trigger === name && (e.ctrlKey || e.metaKey || e.shiftKey)) {
        closeChannelMenu();
        return toggle(e);
      }
      if (trigger === name) choose(t);
      if (activeMenu?.trigger === trigger) closeChannelMenu(true);
      else showChannelMenu(t, trigger, rack);
    };
  }
  row.oncontextmenu = e => {
    e.preventDefault();
    showChannelMenu(t, more, rack);
  };
  row.append(pick, name, more);
  return row;
}
function closeChannelMenu(restoreFocus = false) {
  if (!activeMenu) return;
  const {trigger} = activeMenu;
  activeMenu = null;
  channelMenu.hidden = true;
  trigger.setAttribute("aria-expanded", "false");
  if (restoreFocus) trigger.focus({preventScroll:true});
}
function updateChannelMenu(t) {
  const i = tracks.indexOf(t);
  const action = key => channelMenu.querySelector('[data-channel-action="' + key + '"]');
  action("up").disabled = i <= 0;
  action("down").disabled = i >= tracks.length - 1;
  action("duplicate").disabled = tracks.length >= 256;
  action("remove").disabled = reserved(t);
  action("remove").title = reserved(t) ? "Finish or cancel jobs on this track first." : "";
}
function showChannelMenu(t, trigger, rack) {
  closeChannelMenu();
  if (jobs.exclusive || !tracks.includes(t) || !trigger.isConnected) return;
  activeMenu = {t, trigger, rack};
  trigger.setAttribute("aria-expanded", "true");
  $("channelMenuTitle").textContent = t.name;
  channelMenu.style.setProperty("--track", colors[t.color]);
  updateChannelMenu(t);
  channelMenu.hidden = false;
  channelMenu.scrollTop = 0;
  placeChannelMenu(trigger);
  channelMenu.querySelector("button:enabled").focus({preventScroll:true});
}
function placeChannelMenu(trigger) {
  const rect = trigger.getBoundingClientRect();
  const left = Math.min(rect.right + 6, document.documentElement.clientWidth - channelMenu.offsetWidth - 8);
  const top = Math.min(rect.top - 8, innerHeight - channelMenu.offsetHeight - 8);
  channelMenu.style.left = Math.max(8, left) + "px";
  channelMenu.style.top = Math.max(8, top) + "px";
}
for (const event of ["pointerdown", "focusin"]) {
  document.addEventListener(event, e => {
    if (activeMenu && !activeMenu.trigger.contains(e.target) && !channelMenu.contains(e.target))
      closeChannelMenu();
  }, true);
}
window.addEventListener("resize", () => closeChannelMenu());
document.addEventListener("scroll", e => {
  // Focusing a channel near the fold can deliver a delayed scroll event.
  // Keep the popup anchored until the actual channel has left its viewport.
  if (!activeMenu || channelMenu.contains(e.target)) return;
  const {trigger} = activeMenu;
  if (!trigger.isConnected) return closeChannelMenu();
  const r = trigger.getBoundingClientRect();
  const parent = e.target === document ? null : e.target;
  if (parent && !parent.contains(trigger)) return;
  const box = parent?.getBoundingClientRect() ?? {top:0,left:0,right:innerWidth,bottom:innerHeight};
  if (r.bottom<=box.top || r.top>=box.bottom || r.left>=box.right || r.right<=box.left)
    return closeChannelMenu();
  placeChannelMenu(trigger);
}, true);
channelMenu.onkeydown = e => {
  e.stopPropagation();
  if (e.key === "Escape" || e.key === "Tab") {
    if (e.key === "Escape") e.preventDefault();
    closeChannelMenu(true);
    return;
  }
  const items = [...channelMenu.querySelectorAll("button:enabled")];
  const i = items.indexOf(document.activeElement);
  const next = {
    ArrowUp:(i - 1 + items.length) % items.length, ArrowDown:(i + 1) % items.length,
    Home:0, End:items.length - 1,
  }[e.key];
  if (Number.isInteger(next)) {
    e.preventDefault();
    items[next].focus();
  }
};
function focusChannel(rack, id) {
  const target = rack.querySelector('[data-id="' + id + '"] .channelMore');
  if (!target) return;
  target.focus({preventScroll:true});
  target.scrollIntoView({block:"nearest", inline:"nearest"});
}
function renameTrack(t, value) {
  const name = value.trim() || "Track";
  if (!tracks.includes(t) || jobs.exclusive || name === t.name) return;
  rememberSelection();
  t.name = name;
  // Session references retain the media even after a source disappears.
  for (const [id, ref] of references)
    if (ref.id === t.id) references.set(id, {...ref, name});
  mark();
  render();
}
function renameChannel({id, name}, rack) {
  const dialog = $("renameChannel"), field = $("channelName");
  field.value = name;
  field.setCustomValidity("");
  field.oninput = () => field.setCustomValidity("");
  dialog.querySelector("form").onsubmit = e => {
    e.preventDefault();
    if (!field.value.trim()) {
      field.setCustomValidity("Enter a track name.");
      field.reportValidity();
      return;
    }
    dialog.close();
    const current = tracks.find(x => x.id === id);
    if (!current || jobs.exclusive) return showError(Error("This track is no longer available."));
    renameTrack(current, field.value);
    focusChannel(rack, current.id);
  };
  dialog.showModal();
  field.select();
}
function removeTracks(rows) {
  const index = tracks.indexOf(rows[0]);
  if (index < 0 || jobs.exclusive) return;
  if (rows.some(reserved)) return showError(Error("Finish or cancel the selected tracks’ jobs before removing them."));
  const label = rows.length === 1 ? rows[0].name : rows.length + " selected tracks";
  if (!window.confirm("Remove " + label + " from this session? You can undo this change.")) return;
  rememberSelection();
  transport.pause();
  const ids = new Set(rows.map(t => t.id));
  tracks = tracks.filter(t => !ids.has(t.id));
  if (!tracks.length) singerCache.clear();
  for (const id of ids) references.delete(id);
  for (const [id, ref] of references)
    if (ids.has(ref.id)) references.set(id, {...ref, id:undefined, file:true});
  if (ids.has(selected)) selected = (tracks[index] ?? tracks[index - 1])?.id;
  checked = trackSelection(tracks.filter(t => checked.ids.has(t.id)));
  const end = endTime(tracks);
  transport.cursor = Math.min(transport.cursor, end);
  if (transport.range?.to > end) transport.range = null;
  mark();
  render();
  return true;
}
function copyTrack(t, names = new Set(tracks.map(x => x.name))) {
  // Audio, waveform envelopes and transcripts are immutable snapshots.
  // Keep the duplicate independent of the original speaker pair or batch.
  let name = t.name.slice(0, 95) + " copy";
  for (let i = 2; names.has(name); i++) {
    const suffix = " copy " + i;
    name = t.name.slice(0, 100 - suffix.length) + suffix;
  }
  names.add(name);
  const copy = {
    ...t, id:crypto.randomUUID(), name,
    pair:undefined, batch:undefined, rvc:{...t.rvc},
  };
  if (references.has(t.id)) references.set(copy.id, {...references.get(t.id)});
  return copy;
}
const checkedTracks = () => tracks.filter(t => checked.ids.has(t.id));
const batchButton = action => $("trackBatch").querySelector('[data-batch="' + action + '"]');
function updateBatchActions() {
  const rows = checkedTracks(), count = rows.length;
  $("selectTracks").hidden = !tracks.length;
  $("selectTracks").disabled = jobs.exclusive || count === tracks.length;
  $("trackBatch").hidden = !count;
  if (!count) return;
  $("batchCount").textContent = count + " of " + tracks.length + " selected";
  for (const [field, on, off] of [["mute","Mute","Unmute"],["solo","Solo","Unsolo"]]) {
    const b = batchButton(field), all = rows.every(t => t[field]);
    b.textContent = all ? off : on;
    b.setAttribute("aria-pressed", all ? "true" : rows.some(t => t[field]) ? "mixed" : "false");
  }
  batchButton("up").disabled = gainStep(rows, 1) <= 0;
  batchButton("down").disabled = gainStep(rows, -1) >= 0;
  batchButton("duplicate").disabled = tracks.length + count > 256;
  batchButton("bounce").disabled = tracks.length >= 256 || rows.some(reserved);
  batchButton("remove").disabled = rows.some(reserved);
}
function syncChecked() {
  // Discard any IDs removed by another operation, e.g. splitting a clip.
  const rows = checkedTracks();
  if (rows.length !== checked.ids.size) checked = trackSelection(rows);
  for (const el of document.querySelectorAll("#lanes > .lane, #strips > .strip, #console > .strip")) {
    const picked = checked.ids.has(el.dataset.id);
    el.classList.toggle("checked", picked);
    el.querySelector(".trackPick").checked = picked;
  }
  updateBatchActions();
}
function setChecked(next) {
  checked = next;
  rememberSelection();
  syncChecked();
}
$("selectTracks").onclick = () => setChecked(trackSelection(tracks));
function renderChecked(rows, bounce) {
  const initial = checked, sources = checkedMix(rows), end = endTime(tracks);
  const levels = rows.map(({mute,solo}) => ({mute,solo}));
  const name = filename($("title").value || "Session").slice(0, 90);
  const label = bounce ? "Bouncing selected tracks…" : "Exporting selected tracks…";
  return work(label, async signal => {
    const blob = await mixdown(sources, 0, end, n => updateJob(signal, label, n), signal);
    signal.throwIfAborted();
    if (!bounce) {
      const saved = await download(blob, name + "-selection.wav", signal);
      return "Selected tracks exported as " + saved;
    }
    const mix = await makeTrack(blob, await inspectWave(blob), "Bounce · " + rows.length +
      (rows.length === 1 ? " track" : " tracks"), tracks.length, signal);
    const job = validateCommit(signal);
    if (tracks.length >= 256) throw Error("Make room for the bounced track and try again.");
    if (rows.some((t, i) => t.gain !== sources[i].gain || t.pan !== sources[i].pan ||
        t.mute !== levels[i].mute || t.solo !== levels[i].solo))
      throw Error("A selected fader, mute or solo changed. Bounce again with the current settings.");
    mix.solo = rows.some(t => t.solo);
    for (const t of rows) {
      t.mute = true;
      t.solo = false;
    }
    tracks.push(mix);
    const focus = initial === checked && following(job);
    if (focus) checked = trackSelection();
    transport.levels();
    changedTracks(job, focus ? mix.id : undefined);
    return "Stereo bounce added. Originals muted. Undo restores the previous mix.";
  }, {lane: bounce ? "audio" : "file", targets: bounce ? rows : [], name});
}
function batchAction(action) {
  if (jobs.exclusive) return;
  const rows = checkedTracks();
  if (!rows.length) return;
  if (action === "clear") return setChecked(trackSelection());
  if (action === "send") return copyToProduction(rows);
  if (action === "remove") return removeTracks(rows);
  if (action === "export" || action === "bounce") return renderChecked(rows, action === "bounce");
  rememberSelection();
  if (action === "duplicate") {
    if (tracks.length + rows.length > 256) throw Error("A session supports up to 256 tracks.");
    const names = new Set(tracks.map(t => t.name));
    const copies = rows.map(t => copyTrack(t, names));
    tracks.splice(tracks.indexOf(rows.at(-1)) + 1, 0, ...copies);
    selected = copies[0].id;
    checked = trackSelection(copies);
    mark();
    render();
    return;
  }
  if (action === "up" || action === "down") {
    const delta = gainStep(rows, action === "up" ? 1 : -1);
    if (!delta) return;
    for (const t of rows) {
      t.gain = Math.min(12, Math.max(-60, t.gain + delta));
      syncFaders(t, "gain", true);
    }
    mark();
    transport.levels();
    updateBatchActions();
    return;
  }
  if (action === "mute" || action === "solo") {
    const enabled = !rows.every(t => t[action]);
    for (const t of rows) t[action] = enabled;
    mark();
    transport.levels();
    renderLanes();
  }
}
$("trackBatch").onclick = e => {
  const b = e.target.closest("button[data-batch]");
  if (b && !b.disabled) Promise.resolve().then(() => batchAction(b.dataset.batch)).catch(showError);
};
channelMenu.onclick = e => {
  const item = e.target.closest("button[data-channel-action]");
  if (!activeMenu || !item || item.disabled) return;
  const {t, rack} = activeMenu;
  closeChannelMenu(true);
  const i = tracks.indexOf(t), action = item.dataset.channelAction;
  if (i < 0 || jobs.exclusive) return;
  if (action === "rename") return renameChannel(t, rack);
  if (action === "send" || action === "send-all") return copyToProduction(action==="send" ? [t] : tracks);
  if (action === "singer") return openSinger(t);
  if (action === "stems") {
    selected = t.id;
    setStemMode(t, "pair", transport.range);
    openTool("stems");
    $("panel").querySelector('[data-stem-mode="pair"]').focus({preventScroll:true});
    return;
  }
  if (action === "export") return exportAlignedChannel(t);
  if (action === "remove") {
    if (removeTracks([t])) {
      if (tracks.length) focusChannel(rack, (tracks[i] ?? tracks[i-1]).id);
      else $("add").focus();
    }
    return;
  }
  rememberSelection();
  if (action === "duplicate") {
    if (tracks.length >= 256) return showError(Error("A session supports up to 256 tracks."));
    const copy = copyTrack(t);
    tracks.splice(i + 1, 0, copy);
    selected = copy.id;
  } else {
    const target = i + (action === "up" ? -1 : 1);
    if (target < 0 || target >= tracks.length) return;
    [tracks[i], tracks[target]] = [tracks[target], tracks[i]];
  }
  mark();
  render();
  focusChannel(rack, action === "duplicate" ? selected : t.id);
};
function renderLanes() {
  closeChannelMenu();
  cancelClipMove?.();
  transport.syncTracks();
  const lanes = $("lanes");
  lanes.replaceChildren();
  const dur = endTime(tracks),
    anySolo = tracks.some((t) => t.solo);
  renderMixer();
  if (!tracks.length) timeline.resetZoom();
  $("empty").hidden = !!tracks.length;
  $("trackCount").textContent =
    tracks.length + " track" + (tracks.length === 1 ? "" : "s");
  for (const t of tracks) {
    const lane = node("div", null, "lane");
    lane.dataset.id = t.id;
    lane.style.setProperty("--track", colors[t.color]);
    lane.classList.toggle("selected", t.id === selected);
    lane.classList.toggle("muted", t.mute || (anySolo && !t.solo));
    const head = node("div", null, "laneHead"),
      buttons = node("div", null, "laneButtons");
    for (const [key, short] of [
      ["mute", "M"],
      ["solo", "S"],
    ]) {
      const ctl = button(
        short,
        () => {
          t[key] = !t[key];
          mark();
          transport.levels();
          renderLanes();
        },
        "ms",
      );
      ctl.setAttribute(
        "aria-label",
        (key === "mute" ? "Mute " : "Solo ") + t.name,
      );
      ctl.setAttribute("aria-pressed", String(t[key]));
      buttons.append(ctl);
    }
    buttons.append(meter());
    head.append(
      channelHeading(t, lanes),
      buttons,
      node(
        "small",
        formatTime(duration(t)) + " · " + t.gain.toFixed(1) + " dB",
      ),
    );
    const body = node("div", null, "laneBody"),
      clip = node("div", null, "clip"),
      canvas = node("canvas");
    canvas.setAttribute("aria-label", "Waveform of " + t.name);
    clip.style.left = (t.start / dur) * 100 + "%";
    clip.style.width = (duration(t) / dur) * 100 + "%";
    clip.append(canvas);
    movableClip(clip, body, t);
    body.append(clip);
    body.onclick = (e) => {
      if (!jobs.exclusive) {
        choose(t);
        seek(e, body);
      }
    };
    lane.append(head, body);
    lanes.append(lane);
  }
  syncChecked();
  timeline.drawRange();
  timeline.queue();
  updateClock();
}
function choose(t) {
  if (!t || selected === t.id) return;
  selected = t.id;
  timeline.drawRange();
  for (const l of document.querySelectorAll(".lane,.strip"))
    l.classList.toggle("selected", l.dataset.id === selected);
  inspector();
}
function render() {
  renderLanes();
  inspector();
  lock();
}
function channel(p, t) {
  p.append(
    input(
      "Track name",
      "text",
      t.name,
      (v) => renameTrack(t, v),
      { maxLength: 100 },
    ),
    input(
      "Start on timeline (seconds)",
      "number",
      t.start,
      (v) => {
        transport.pause();
        if (reserved(t)) {
          inspector();
          return showError(Error("Finish this track’s jobs before moving it."));
        }
        t.start = v;
        transport.cursor = Math.min(transport.cursor, endTime(tracks));
        mark();
        renderLanes();
      },
      { min: 0, max: 86400, step: "any" },
    ),
    slider(
      "Gain",
      t.gain,
      -60,
      12,
      0.1,
      (v, field) => {
        t.gain = v;
        mark(field);
        syncFaders(t, "gain");
        transport.levels();
      },
      (v) => v.toFixed(1) + " dB",
    ),
    slider(
      "Pan",
      t.pan,
      -1,
      1,
      0.01,
      (v, field) => {
        t.pan = v;
        mark(field);
        syncFaders(t, "pan");
        transport.levels();
      },
      (v) =>
        v === 0
          ? "Center"
          : Math.round(Math.abs(v) * 100) + (v < 0 ? " L" : " R"),
    ),
  );
  p.dataset.id = t.id;
  const faders = p.querySelectorAll(".field");
  faders[2].dataset.fader = "gain";
  faders[3].dataset.fader = "pan";
  let desired = transport.range ? 0 : t.pitch,
    formants = t.formants;
  p.append(
    node("h3", "Transpose"),
    slider(
      "Pitch shift",
      desired,
      -24,
      24,
      0.01,
      (v) => {
        desired = v;
      },
      (v) => (v > 0 ? "+" : "") + v.toFixed(2) + " st",
    ),
    check("Preserve vocal formants", formants, (v) => {
      formants = v;
    }),
    button(
      transport.range ? "Transpose selection" : "Apply transposition",
      () =>
        work("Transposing…", async (signal,{range,settings:{desired,formants}}) => {
          if (range) {
            const src = await effectInput(t, signal);
            const [shifted] = await processAudio(
              { op: "pitch", track: src, pitch: desired, formants },
              signal,
            );
            return commitEffect(t, shifted.blob, t.name, signal);
          }
          const [res] = await processAudio(
            {
              op: "pitch",
              track: { blob: t.original, meta: t.originalMeta },
              pitch: desired,
              formants,
            },
            signal,
          );
          const meta = await inspectWave(res.blob),
            peaks = await peakEnvelope(res.blob, meta, signal);
          const job=validateCommit(signal);
          Object.assign(t, {
            blob: res.blob,
            meta,
            peaks,
            pitch: desired,
            formants,
          });
          changedTracks(job);
          return "Transposition applied. The channel keeps its original duration.";
        }, {targets:[t],settings:{desired,formants}}),
      "primary",
    ),
  );
  p.append(
    group(
      button("Split at playhead", () => splitClip(t)),
      button("Export channel WAV", () => exportChannel(t)),
      button("Remove track", () => removeTracks([t]), "remove"),
    ),
  );
}
async function insertSeparation(t, results, signal, voices = false) {
  if(!results.length) throw Error("No usable audio detected. Try a different section.");
  const span = jobFor(signal).range;
  const { start } = currentRange(t,signal);
  const muted = span
    ? await freshVersion(
        t,
        await patch(t, span, "silence", signal),
        span,
        signal,
      )
    : undefined;
  await addResults(t, results, signal, {
    start,
    muted,
    preserveMute: !voices,
    paired: voices && results.length === 2,
    batch: voices && results.length>2 ? crypto.randomUUID() : undefined,
  });
}
async function addResults(
  source,
  results,
  signal,
  { start = source.start, muted, paired = false, batch, preserveMute = false, muteReference, gainOffsets } = {},
) {
  const pair = paired
    ? crypto.randomUUID()
    : results.length === 1
      ? source.pair
      : undefined;
  if (tracks.length + results.length > 256)
    throw Error("A session supports up to 256 tracks.");
  const added = [];
  for (const x of results) {
    signal.throwIfAborted();
    const meta = await inspectWave(x.blob);
    if (!meta) throw Error("The processor returned unsupported audio.");
    const t = await makeTrack(
      x.blob,
      meta,
      x.name,
      tracks.length + added.length,
      signal,
    );
    Object.assign(t, {
      start,
      pair,
      batch,
      transcript: results.length===1 && !muted && Math.abs(duration(source)-duration(t))<.02 ? source.transcript : undefined,
      repair: source.repair,
      studioVoice: source.studioVoice,
      tune: source.tune,
      gain: source.gain,
      pan: source.pan,
      solo: source.solo,
      character: source.character,
      rvc: { ...source.rvc },
    });
    added.push(t);
  }
  const job = validateCommit(signal);
  const sourceIndex = tracks.indexOf(source);
  if (sourceIndex<0) throw Error("The source clip was removed.");
  if (tracks.length+added.length>256) throw Error("A session supports up to 256 tracks.");
  for (const [i, track] of added.entries()) {
    Object.assign(track,{gain:source.gain,pan:source.pan,solo:source.solo});
    if (gainOffsets) track.gain = Math.min(12, Math.max(-60, source.gain + (gainOffsets[i] ?? 0)));
    if (preserveMute) track.mute = source.mute;
  }
  if (muted) tracks[sourceIndex] = {...source,blob:muted.blob,meta:muted.meta,peaks:muted.peaks,
    original:muted.original,originalMeta:muted.originalMeta,pitch:muted.pitch};
  else {
    source.mute = true;
    source.solo = false;
  }
  if (muteReference) {
    muteReference.mute = true;
    muteReference.solo = false;
  }
  tracks.splice(sourceIndex + 1, 0, ...added);
  if (results.length === 1 && references.has(source.id))
    references.set(added[0].id, references.get(source.id));
  changedTracks(job, added[0].id);
}
function stems(p,t){
  stemPanel(p,t,{node,textLine,button,check,select,actionRow,colors,audition,device,
    transport,work,processAudio,effectInput,insertSeparation,clearAudition,jobFor});
}
function transcript(p,t) {
  transcriptPanel(p,t,{node,button,check,select,textLine,group,work,updateJob,validateCommit,mark,transport,
    currentRange,desktop,download,inspector,report:showError,locked:()=>jobs.exclusive||recording(),
    active:()=>selected===t.id && tab==="transcript",refreshRange:()=>timeline.drawRange()});
}
function settings(t, k, v, field) {
  t.rvc[k] = v;
  mark(field);
}
function openSinger(t) {
  if (jobs.exclusive) return;
  if (!t) return $("songFile").click();
  selected = songTrackId = t.id;
  openTool("voice");
  $("panel").querySelector('.toggleRow [aria-pressed="true"]')?.focus({preventScroll:true});
}
function singerActions(p, t, convert, { settings, resources }) {
  const output = songOutputs.get(t) || { type: "wav", muteReference: true, vocalDb: 0 };
  songOutputs.set(t, output);
  function referenceTrack(ref) {
    if (!ref) return;
    if (ref.id) return tracks.find(x => x !== t && x.id === ref.id);
    // A reopened project can preserve the audio but assign new track IDs.
    const matches = tracks.filter(x => x !== t && x.blob === ref.blob);
    if (matches.length === 1) return matches[0];
  }
  const options = (preview = false) => {
    const edit = !preview && output.type === "edit";
    if (edit && tracks.length > 254) throw Error("Make room for two new tracks before replacing the singer.");
    const config = settings();
    const ref = referenceTrack(config.target);
    if (ref) config.target = { ...media(ref), id: ref.id, name: ref.name };
    const muteRef = edit && output.muteReference ? ref : undefined;
    return {
      targets: muteRef ? [t, muteRef] : [t], wholeTrack: true, resources,
      settings: {
        ...config, quality: stemQuality(t), outputType: output.type, songName: t.name,
        muteRefId: muteRef?.id, vocalDb: output.vocalDb,
      },
    };
  };
  function renderSong(source, signal) {
    const job = jobFor(signal);
    return replaceSinger(source, signal, job.settings, processAudio, convert, {
      cache: singerCache, original: t.blob, device: job.device,
      preview: job.previewFirst !== undefined, first: job.previewFirst,
      onReuse: () => updateJob(signal, "Reusing separated tracks. Converting vocal…"),
    });
  }
  const preview = audition(t, async (source, signal) => {
    const parts = await renderSong(source, signal);
    const mix = await singerMix(parts, source, signal);
    return [
      { previewLabel: "New mix", blob: mix },
      { previewLabel: "New vocal", blob: parts[0].blob },
      { previewLabel: "Backing", blob: parts[1].blob },
    ];
  }, "New mix", () => options(true));
  preview.classList.add("singerPreview");
  const apply = button("", () =>
    work("Replacing singer…", async (signal, job) => {
      const { songName, outputType, muteRefId, vocalDb } = job.settings;
      const source = media(t);
      const parts = await renderSong(source, signal);
      if (outputType !== "edit") {
        // Leave the isolated vocal at the engine's original rate and bit depth.
        const vocal = outputType === "vocal";
        const wav = vocal ? parts[0].blob
          : await singerMix(parts, source, signal, n => updateJob(signal, "Mixing song…", n));
        signal.throwIfAborted();
        const suffix = vocal ? "-new-vocal.wav" : "-new-singer.wav";
        const name = await download(wav, filename(songName).slice(0, 83) + suffix, signal);
        return "Saved " + name + ". Your session is unchanged.";
      }
      for (const part of parts) part.name = songName + " · " + part.name;
      await addResults(t, parts, signal, {
        muteReference: job.targets.find(x => x.id === muteRefId),
        gainOffsets: [vocalDb, 0],
      });
      return "Added vocals and instrumental. Use Export mix to save the session or Undo to restore it.";
    }, options()), "primary");
  const mute = check("Mute the reference track when done", output.muteReference, v => { output.muteReference = v; });
  const note = textLine("");
  const formats = {
    wav: ["Song only · stereo WAV", "Save song WAV", "Saves the new vocal and backing together, excluding other tracks and mixer settings."],
    vocal: ["New vocal only · WAV", "Save vocal WAV", "Saves the isolated voice at the model’s original level and sample rate. Vocal level adjusts the mix only."],
    edit: ["Two editable tracks", "Replace singer", "Adds two tracks at the original position and mutes the source. Undo restores the previous mix."],
  };
  function selectFormat(value) {
    output.type = value;
    mute.hidden = value !== "edit";
    apply.textContent = formats[value][1];
    note.textContent = formats[value][2];
  }
  selectFormat(output.type);
  p.append(
    stemQualityField(t, { node, select }, inspector),
    slider("Vocal level", output.vocalDb, -12, 12, 0.5,
      v => { output.vocalDb = v; }, v => (v > 0 ? "+" : "") + v.toFixed(1) + " dB"),
    preview,
    select("Output", Object.entries(formats).map(([k, row]) => [k, row[0]]), output.type, selectFormat),
  );
  if (referenceTrack(settings().target)) p.append(mute);
  const clear = button("Clear separated audio", () => {
    singerCache.clear();
    inspector();
    status("Separation cache cleared. Your project tracks are unchanged.");
  });
  clear.id = "clearSingerCache";
  p.append(apply, note, tweaks("Separation cache",
    textLine("Try another voice with the same separation quality and device to reuse stems. This session keeps one song and one preview in memory, up to 256 MiB and 8 MiB respectively."),
    clear));
}
function voice(p, t) {
  // Keep the original model ID and settings when a project travels between editions.
  const mode = !portable && t.rvc.mode === "rvc" ? "rvc" : "ref";
  const song = songTrackId === t.id;
  const actions = song ? singerActions : effectActions;
  p.append(
    actionRow([["solo", "Solo voice"], ["song", "Full song"]], song ? "song" : "solo", choice => {
      songTrackId = choice === "song" ? t.id : undefined;
      render();
    }),
    node("h3", song ? "Replace singer" : "Map a voice"),
    textLine(song
      ? "Use a voice you own or have permission to use. The full song keeps its backing. Backing vocals may also change."
      : "The source supplies the words, phrasing and melody. Voice character controls the influence of the target voice."),
  );
  if (portable && t.rvc.mode === "rvc")
    p.append(textLine("This track uses RVC in the full studio. Portable uses a reference recording and keeps the original RVC settings in your project."));
  if (!portable) p.append(
    select(
      "Voice engine",
      [
        ["ref", "Reference audio · OpenVoice"],
        ["rvc", "Installed weight · RVC"],
      ],
      mode,
      (v) => {
        settings(t, "mode", v);
        inspector();
      },
    ),
  );
  p.append(
    slider(
      "Voice character",
      t.character,
      0,
      1,
      0.01,
      (v, field) => {
        t.character = v;
        mark(field);
      },
      (v) => Math.round(100 * (1 - v)) + "% source / " + pct(v) + " target",
    ),
  );
  if (mode === "rvc") {
    nativeVoice(p, t, actions);
    return;
  }
  const ref = references.get(t.id);
  const other = tracks.filter((x) => x !== t);
  const pick = button(ref?.file ? "Change reference recording" : "Choose reference recording",
    () => $("referenceFile").click());
  if (song) {
    const record = button("Record reference", () => {
      if (recording()) throw Error("Finish the current recording first.");
      referenceSongId = t.id;
      referenceMic.open();
    });
    record.prepend(icon("mic"));
    const buttons = group(pick, record);
    buttons.classList.add("singerReference");
    if (ref) buttons.append(button("Remove reference", () => {
      rememberSelection();
      references.delete(t.id);
      mark();
      inspector();
    }));
    p.append(buttons);
  } else p.append(pick);
  p.append(textLine(ref?.name || "Choose an isolated target voice. A short, clean excerpt works best."));
  if (other.length)
    p.append(
      select(
        "Or use a session track",
        [["", "Choose a track…"], ...other.map((x) => [x.id, x.name])],
        ref?.id || "",
        (v) => {
          const x = tracks.find((o) => o.id === v);
          if (x) references.set(t.id, { ...media(x), name: x.name, id: x.id });
          else references.delete(t.id);
          mark();
          inspector();
        },
      ),
    );
  async function convert(source, signal) {
    const {target,character}=jobFor(signal).settings;
    if (!target && character > 0)
      throw Error("Choose a target recording or track.");
    const [result] = await processAudio(
      {
        op: "voice",
        track: source,
        reference: target && media(target),
        character,
      },
      signal,
    );
    return result.blob;
  }
  actions(p, t, convert, {
    label: "Render mapped track", settings:()=>({target:references.get(t.id),character:t.character}),
    name: () => t.name + " → " + (references.get(t.id)?.name || "Source"),
    message: "Preparing reference voice…",
  });
  p.append(textLine(song
    ? "First use downloads about 113 MB. Processing stays on this device. Saved projects include the reference recording."
    : "OpenVoice downloads about 34 MB on first use."));
}
function nativeVoice(p, t, actions) {
  // The song workflow separates the vocal first. Leave an explicit tracker
  // alone and avoid changing a track just by opening the other workflow.
  const song = songTrackId === t.id;
  const defaults = song ? { ...rvcDefaults, ...rvcPresets.singing } : rvcDefaults;
  const current = () => ({ ...defaults, ...t.rvc });
  const v = current();
  if (!desktop)
    p.append(
      textLine(
        "Connect the local engine to load installed .pth weights and render your settings.",
      ),
      button("Connect local engine", engineSettings, "primary"),
    );
  const rows = [
    ["", "Select a voice…"],
    ...voices.map((x) => [x.id, x.name + (x.index ? " · indexed" : "")]),
  ];
  p.append(
    select("Target weight", rows, v.model || "", (id) => {
      settings(t, "model", id);
      inspector();
    }),
    group(
      button("Model library", () => openProduction("models")),
      button("Train a voice", () => openProduction("training")),
      button("Refresh voices", refreshVoices),
    ),
  );
  if (desktop && !voices.length)
    p.append(
      textLine(
        "Import an inference weight in Model library or train a voice, then choose Refresh voices.",
      ),
    );
  const presetName = "vm-rvc-" + (v.model || "default");
  const applyPreset = (changes) => {
    // Read the live field. Editing speaker ID does not redraw the inspector.
    t.rvc = { ...rvcDefaults, ...changes, mode: "rvc", model: v.model,
      speakerId: changes.speakerId ?? t.rvc.speakerId ?? 0 };
    t.character = changes.character ?? 1;
    mark();
    inspector();
  };
  const trackerHint = textLine("");
  function showTracker(method) {
    trackerHint.textContent = (method === "singing"
      ? "Singing follows the source vocal with an F0-guided .pth. Preview for pitch drift. Reset restores RMVPE."
      : "The Singing preset resets pitch edits to follow the original vocal with an F0-guided .pth.") +
      (song ? "" : " For a mixed recording, choose Full song to isolate vocals first.");
  }
  showTracker(v.method);
  p.append(
    group(
      button("Speech", () => applyPreset(rvcPresets.speech)),
      button("Singing", () => applyPreset(rvcPresets.singing)),
      button("Reset", () => applyPreset({})),
    ),
    trackerHint,
  );
  p.append(
    group(
      button("Save preset", () => {
        localStorage.setItem(
          presetName,
          JSON.stringify({ ...current(), character: t.character }),
        );
        status("RVC preset saved locally.");
      }),
      button("Recall preset", () => {
        const saved = localStorage.getItem(presetName);
        if (!saved) throw Error("Save a preset for this voice first.");
        applyPreset(JSON.parse(saved));
      }),
    ),
  );
  const details = node("details", null, "advanced");
  details.open = !song;
  details.append(node("summary", "RVC settings"));
  const rs = (name, label, min, max, step, fmt, help) =>
    details.append(
      slider(
        label,
        v[name],
        min,
        max,
        step,
        (x, field) => settings(t, name, x, field),
        fmt,
        help,
      ),
    );
  rs(
    "indexRate",
    "Feature index influence",
    0,
    1,
    0.01,
    pct,
    "Higher values retrieve more features from the target index, when installed.",
  );
  rs("protection", "Consonant and breath protection", 0, 1, 0.01, pct);
  rs("dynamics", "Follow source loudness", 0, 1, 0.01, pct);
  rs("blend", "Converted signal in output", 0, 1, 0.01, pct);
  rs("pitch", "Pitch transpose", -24, 24, 1, (x) => x + " st");
  rs("pitchCents", "Fine tuning", -100, 100, 1, (x) => x + " ct");
  rs(
    "pitchRange",
    "Pitch expression",
    0,
    2,
    0.05,
    (x) => x.toFixed(2) + "×",
    "Scale the performance’s pitch changes around its median.",
  );
  rs(
    "filterRadius",
    "Median filter radius",
    0,
    7,
    1,
    (x) => (x ? x + " frames" : "Off"),
    "Smooth the pitch contour in 10 ms frames.",
  );
  rs("correction", "Pitch correction", 0, 1, 0.01, pct);
  rs("gainDb", "Output gain", -36, 12, 0.1, (x) => x.toFixed(1) + " dB");
  details.append(
    select(
      "Pitch tracker",
      [
        ["singing", "Singing · follow source"],
        ["rmvpe", "RMVPE"],
        ["fcpe", "FCPE"],
        ["pm", "Praat · PM"],
        ["crepe", "CREPE"],
      ],
      v.method,
      (x) => {
        settings(t, "method", x);
        showTracker(x);
      },
    ),
    input(
      "Speaker ID in weight",
      "number",
      v.speakerId,
      (x) => settings(t, "speakerId", x),
      { min: 0, max: 65535, step: 1 },
    ),
    input(
      "Target register in Hz (0 = original)",
      "number",
      v.registerHz,
      (x) => {
        if (x && x < 65) {
          showError(Error("Choose 65–440 Hz, or 0."));
          return;
        }
        settings(t, "registerHz", x);
      },
      { min: 0, max: 440, step: 1 },
    ),
  );
  rs("formantTone", "Formant timbre", 0.5, 2, 0.01, (x) => x.toFixed(2) + "×");
  rs(
    "formantQuefrency",
    "Formant quefrency",
    0.5,
    2,
    0.01,
    (x) => x.toFixed(2) + "×",
  );
  if (desktop && !voices.find((x) => x.id === v.model)?.index) {
    for (const input of [...details.querySelectorAll("input")].slice(0, 2))
      input.disabled = true;
    details.insertBefore(
      textLine(
        "Choose an indexed weight for feature retrieval and consonant protection.",
      ),
      details.children[1],
    );
  }
  p.append(details);
  async function convert(source, signal) {
    const {model,settings}=jobFor(signal).settings;
    if (!model) throw Error("Choose an installed RVC weight.");
    const cancel = () => desktop.cancelMap().catch(() => {});
    signal.addEventListener("abort", cancel, { once: true });
    let id;
    try {
      id = await desktop.beginMap({
        model: model.id,
        settings,
      });
      for await (const bytes of waveChunks(source, signal, (n) =>
        updateJob(signal,"Preparing channel…", n),
      )) {
        signal.throwIfAborted();
        await desktop.appendMap(id, bytes);
      }
      signal.throwIfAborted();
      const size = await desktop.renderMap(id),
        pieces = [];
      if (!Number.isSafeInteger(size) || size <= 0) throw Error("No RVC audio was returned.");
      for (let pos = 0; pos < size; ) {
        signal.throwIfAborted();
        const bytes = await desktop.readMap(id, pos);
        if (!bytes?.length || bytes.length > size - pos) throw Error("Incomplete RVC audio transfer.");
        pieces.push(new Blob([bytes]));
        pos += bytes.length;
      }
      signal.throwIfAborted();
      return new Blob(pieces, { type: "audio/wav" });
    } finally {
      if (id) await desktop.closeMap(id);
      signal.removeEventListener("abort", cancel);
    }
  }
  if (desktop && voices.some((x) => x.id === v.model))
    actions(p, t, convert, {
      label: "Render RVC track", resources:["rvc"],
      settings:()=>({model:voices.find(x=>x.id===t.rvc.model),settings:{...current(),character:t.character}}),
      name: () => t.name + " → " + voices.find((x) => x.id === v.model).name,
      message: "Starting the local RVC engine…",
    });
}
async function refreshVoices() {
  if (!desktop) return engineSettings();
  const next = await desktop.listVoices();
  if (JSON.stringify(next) !== JSON.stringify(voices)) {
    voices = next;
    if (!jobs.exclusive && tab === "voice") inspector();
  }
}
const titles = {
  channel: "Inspector",
  mixer: "Mixer",
  voice: "Voice map",
  speakers: "Speakers",
  transcript: "Transcript",
  stems: "Stem splitter",
  repair: "Audio repair",
  studioVoice: "Studio Voice",
  tune: "Auto tune",
  midi: "Audio to MIDI",
  narrate: "Narration",
};
function clearAudition() {
  comparison?.pause();
  comparison = null;
  previewURLs.forEach((u) => URL.revokeObjectURL(u));
  previewURLs = [];
}
function inspector() {
  clearAudition();
  closeTranscript();
  timeline.drawRange();
  const p = $("panel"),
    t = track(),
    label = $("selectedLabel");
  p.replaceChildren();
  delete p.dataset.id;
  label.replaceChildren();
  $("toolTitle").textContent = titles[tab];
  $("resetView").hidden = tab === "channel";
  if (t) {
    const head = node("div", null, "trackMeta");
    head.style.setProperty("--track", colors[t.color]);
    head.append(node("span", null, "dot"), node("span", t.name));
    label.append(
      head,
      node(
        "small",
        formatTime(duration(t)) +
          " · " +
          (t.meta.rate / 1000)
            .toFixed(2)
            .replace(/0+$/, "")
            .replace(/\.$/, "") +
          " kHz · " +
          (t.meta.channels === 1 ? "Mono" : "Stereo") +
          (t.meta.container ? " · " + t.meta.container : ""),
      ),
    );
  }
  const activeTool = tab === "voice" && selected && selected === songTrackId ? "singer" : tab;
  for (const el of $("workflowBar").querySelectorAll("[data-start]"))
    el.classList.toggle("active", el.dataset.start === activeTool);
  for (const b of document.querySelectorAll("[data-tab]"))
    b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  if (tab === "narrate") return narrationPanel(p);
  if (!t) {
    if (["channel", "mixer"].includes(tab)) return overview(p);
    const hints = {
      tune: "Choose an isolated vocal or solo instrument to correct its pitch.",
      voice:
        "Import a song and choose Full song to replace the singer, or start with an isolated vocal.",
      speakers:
        "Import a conversation to find speakers and separate overlapping voices.",
      transcript: "Import a recording to transcribe on this device or link timed captions from Hex Helper.",
      stems:
        "Import a mix to isolate vocals, drums, bass and other instruments.",
      repair:
        "Import a recording to reduce steady noise, remove rumble and even out loudness.",
      studioVoice: "Import or record speech to adjust its tone, reduce room sound and balance the level.",
      midi: "Import an isolated melodic instrument or vocal to export MIDI notes.",
    };
    p.append(
      node("h3", "Choose source audio"),
      textLine(hints[tab]),
      button("Import audio", () => $("audioFiles").click(), "primary"),
    );
    if (tab === "speakers" && !portable) {
      p.append(
        tile("Advanced conversation tools", "users-round", () =>
          openProduction("studio"),
        ),
      );
      if (desktop)
        p.append(tile("Load speaker tracks", "layers", loadSpeakerTracks));
    }
    if (tab === "voice") {
      p.append(tile("Replace singer", "music-2", () => openSinger()));
      if (!portable) p.append(tile("Voice library", "library", () => openProduction("models")));
    }
    return;
  }
  ({
    channel,
    mixer: channel,
    transcript,
    stems,
    voice,
    speakers,
    repair: repairPanel,
    studioVoice: studioVoicePanel,
    tune: tunePanel,
    midi: midiPanel,
  })[tab](p, t);
}
function openTool(name) {
  if (jobs.exclusive) return;
  tab = name;
  render();
  if (tab === "voice" && desktop) refreshVoices().catch(showError);
  const el = document.querySelector("aside");
  el.scrollTop = 0;
  if (innerWidth < 781 && name !== "mixer")
    el.scrollIntoView({ block: "start", behavior: "smooth" });
}
for (const b of document.querySelectorAll("[data-tab],[data-start]"))
  b.onclick = () => {
    if (b.dataset.start === "singer") return openSinger(track());
    if (b.dataset.start === "voice") songTrackId = undefined;
    openTool(b.dataset.tab || b.dataset.start);
  };
// Production jobs use the same two audio slots, model folder, pause and
// cancellation as the main editor, without targeting any mixer tracks.
async function separateChannel(source, settings, report, signal) {
  signal.throwIfAborted();
  if (jobs.exclusive || jobs.pending.length >= 32) throw Error("The mixer is busy. Try again shortly.");
  let result, failure;
  const label = "Separating stems…";
  const finished = jobs.submit({
    title:"Music production · Separate stems",label,device,report,
    targets:[],inputs:[],resources:["production:stems"],
  },async token=>{
    try {
      result = await processAudio({op:"split",track:source,settings},token);
      return "Stems ready in Music production.";
    } catch (e) { failure = e; throw e; }
  });
  const entry = jobs.pending.find(j=>j.finished === finished);
  const cancel = ()=>jobs.cancel(entry);
  signal.addEventListener("abort",cancel,{once:true});
  try { await finished; }
  finally { signal.removeEventListener("abort",cancel); }
  signal.throwIfAborted();
  if (!result) throw failure || new DOMException("Separation cancelled.", "AbortError");
  return result;
}
if (window.voiceMapDesktop) window.addEventListener("message",e=>{
  if (e.source !== window || e.data !== "vm:stem-request" || e.ports.length !== 1) return;
  const [port] = e.ports;
  const control = new AbortController();
  const cancel = ()=>control.abort();
  port.onmessageerror = cancel;
  port.addEventListener("close",cancel);
  port.onmessage = async ({data})=>{
    if (data?.cancel) { cancel(); port.close(); return; }
    port.onmessage = cancel;
    try {
      const {blob,settings} = data;
      if (!(blob instanceof Blob) || !["pair","custom","voice","instrumental"].includes(settings?.mode))
        throw Error("Invalid channel separation request.");
      const meta = await inspectWave(blob);
      if (!meta) throw Error("Could not read the selected channel.");
      const send = (message,fraction)=>port.postMessage({message,fraction});
      const outputs = await separateChannel({blob,meta},settings,send,control.signal);
      port.postMessage({outputs});
    } catch (err) {
      port.postMessage({error:err.message});
    } finally { port.close(); }
  };
  port.postMessage({ready:true});
});

function copyToProduction(sources) {
  if (recording()) return showError(Error("Finish recording before copying tracks."));
  const snapshot = sources.map(t=>({...t}));
  return work("Copying to Production…",async signal=>{
    transport.pause();
    comparison?.pause();
    if (window.voiceMapDesktop) {
      await openProduction("music");
      await sendTransfer(editorTransfer(snapshot),signal);
    } else {
      await musicProduction(true);
      await musicDesk.receive(snapshot,signal);
    }
    return "Copied "+snapshot.length+(snapshot.length===1?" track":" tracks")+" to Music production.";
  },{targets:[],lane:"file",name:"Editor"});
}
async function receiveFromProduction(file,external,singer = false) {
  external.throwIfAborted();
  if (recording() || jobs.exclusive || jobs.pending.length>=32)
    throw Error("The main editor is busy. Finish its current operation and try again.");
  let committed = false, failure;
  const finished = work("Copying from Production…",async local=>{
    try {
      const signal = AbortSignal.any([external,local]);
      const rows = await readTransfer(file,signal,256-tracks.length,
        (name,n)=>updateJob(local,"Reading "+name,n));
      signal.throwIfAborted();
      if (tracks.length+rows.length>256) throw Error("A session supports up to 256 tracks.");
      const job = validateCommit(local);
      tracks.push(...rows);
      const showSinger = singer && rows.length === 1 && following(job);
      changedTracks(job,rows[0].id,true);
      committed = true;
      if (showSinger) openSinger(rows[0]);
      return "Copied "+rows.length+(rows.length===1?" track":" tracks")+" from Music production.";
    } catch (e) { failure = e; throw e; }
  },{targets:[],lane:"file",name:"Editor"});
  const entry = jobs.pending.find(j=>j.finished===finished);
  const cancel = ()=>jobs.cancel(entry);
  external.addEventListener("abort",cancel,{once:true});
  try { await finished; }
  finally { external.removeEventListener("abort",cancel); }
  if (!committed) throw failure || new DOMException("Copy cancelled.","AbortError");
}
if (window.voiceMapDesktop) window.addEventListener("message",e=>{
  if (e.source===window && e.data==="vm:receive-tracks" && e.ports.length===1)
    receiveTransfer(e.ports[0],receiveFromProduction);
});

let musicDesk, musicDialog;
async function musicProduction(local = false) {
  if (desktop && !local) return openProduction("music");
  if (recording()) throw Error("Finish your recording first.");
  transport.pause();
  comparison?.pause();
  if (!musicDesk) {
    const {createArranger} = await import("./arranger.js");
    if (musicDesk) return;
    musicDialog = document.createElement("dialog");
    musicDialog.id = "musicDesk";
    musicDialog.setAttribute("aria-label","Music production");
    const host = document.createElement("div");
    musicDialog.append(host);
    document.body.append(musicDialog);
    const close = () => {
      if (musicDesk.recording()) return;
      musicDesk.pause();
      musicDialog.close();
    };
    musicDesk = createArranger(host,{
      copy:()=>tracks, close, separate:separateChannel,
      send:async (file,signal,singer)=>{
        await receiveFromProduction(file,signal,singer);
        close();
      },
      save:(blob,name)=>download(blob,name,new AbortController().signal),
    });
    musicDialog.addEventListener("cancel",e=>{ e.preventDefault(); close(); });
  }
  if (!musicDialog.open) musicDialog.showModal();
  musicDesk.refresh();
}
for (const b of document.querySelectorAll("[data-view]"))
  b.onclick = () =>
    Promise.resolve(b.dataset.view==="music" ? musicProduction() : openProduction(b.dataset.view)).catch(showError);
$("resetView").onclick = () => openTool("channel");
$("native").onclick = () =>
  Promise.resolve(openProduction("home")).catch(showError);
$("dismiss").onclick = () => status("");
$("undo").onclick = () => restore("undo", "redo");
$("redo").onclick = () => restore("redo", "undo");
$("loop").onclick = () => {
  const resume = transport.playing;
  if (resume) transport.pause();
  transport.loop = !transport.loop;
  if (resume) transport.play().catch(showError);
  $("loop").setAttribute("aria-pressed", String(transport.loop));
};
$("audioFiles").onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  importFiles(files).catch(showError);
};
$("songFile").onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  importFiles(files, true).catch(showError);
};
$("projectFile").onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  openSession(f).catch(showError);
};
async function loadReference(t, f, microphone = false) {
  if (!f || !t) return;
  await work("Reading target recording…", async (signal) => {
    const x = await importAudio(f, () => transport.context(), signal);
    if (microphone) {
      if (duration(x) < 0.6) throw Error("Record a longer reference. Try a few seconds of clear voice.");
      const peaks = await peakEnvelope(x.blob, x.meta, signal);
      if (!peaks.some(v => v >= 0.003))
        throw Error("The reference is too quiet. Check your microphone and try again.");
    }
    validateCommit(signal);
    references.set(t.id, { ...x, name: f.name, file: true });
    mark();
    if (selected === t.id && tab === "voice") inspector();
    return "Reference ready.";
  }, {lane:"file",targets:[t]});
}
$("referenceFile").onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  loadReference(track(), f).catch(showError);
};
$("title").oninput = () => mark($("title"));
$("ruler").onclick = (e) => seek(e, $("ruler"));
function exportAlignedChannel(t) {
  // Snapshot at click time, including the duration of the entire session.
  // Subsequent fader moves and job completions cannot alter the render.
  const {blob, meta, start, gain, pan} = t;
  const source = {blob, meta, start, gain, pan, mute:false, solo:false};
  const end = endTime(tracks);
  const name = filename(t.name).slice(0, 92) + "-aligned.wav";
  return work("Exporting aligned channel…", async signal => {
    const blob = await mixdown([source], 0, end,
      n => updateJob(signal, "Exporting aligned channel…", n), signal);
    signal.throwIfAborted();
    const saved = await download(blob, name, signal);
    return "Aligned channel exported as " + saved;
  }, {lane:"file", targets:[], name:t.name});
}
function exportChannel(t) {
  t = {...t};
  const name = t.name + ".wav";
  if (!t.meta.container) return download(t.blob, name);
  return work("Writing WAV…", async (signal) => {
    const pieces = [];
    let stream;
    try {
      if (
        t.blob.size >= 128 * 1024 * 1024 &&
        window.showSaveFilePicker &&
        !window.voiceMapDesktop && !portable &&
        !(await folders.storageInfo()).exports
      ) {
        const file = await window.showSaveFilePicker({
          suggestedName: filename(t.name) + ".wav",
          types: [
            { description: "PCM WAV", accept: { "audio/wav": [".wav"] } },
          ],
        });
        if (t.blob.name === file.name && t.blob instanceof File) {
          throw Error("Choose a different file for this WAV export.");
        }
        stream = await file.createWritable();
      }
      for await (const bytes of waveChunks(t, signal, (n) =>
        updateJob(signal,"Writing WAV…", n),
      )) {
        signal.throwIfAborted();
        if (stream) await stream.write(bytes);
        else pieces.push(new Blob([bytes]));
      }
      signal.throwIfAborted();
      if (stream) await stream.close();
      else await download(new Blob(pieces, { type: "audio/wav" }), name, signal);
      return "Channel exported as WAV.";
    } catch (error) {
      if (stream) await stream.abort().catch(() => {});
      throw error;
    }
  }, {lane:"file",targets:[],name:t.name});
}
$("exportTrack").onclick = () => {
  const t = track();
  if (t && !jobs.exclusive) exportChannel(t);
};
$("add").onclick = $("choose").onclick = () => $("audioFiles").click();
$("openProject").onclick = () => $("projectFile").click();
$("saveProject").onclick = () => {
  const title=$("title").value.trim() || "Untitled session";
  const revision=journal.last;
  let snapshotFile;
  try { snapshotFile=packProject(title,tracks,references); } catch(e) { return showError(e); }
  return work("Saving project…", async signal => {
    const file=await download(snapshotFile,title+".vmap",signal);
    if (revision===journal.last) dirty=false;
    updateHistory();
    return "Saved "+file+(revision===journal.last?" with its audio.":" · newer edits are unsaved.");
  },{lane:"file",targets:[],name:title});
};
$("exportMix").onclick = () => {
  const mix=tracks.map(t=>({...t}));
  const title=$("title").value || "Session";
  return work("Exporting stereo mix…", async signal => {
    const blob = await mixdown(mix,0,endTime(mix),n=>updateJob(signal,"Exporting stereo mix…",n),signal);
    signal.throwIfAborted();
    const file=await download(blob,title+"-mix.wav",signal);
    return "Stereo mix exported as "+file;
  },{lane:"file",targets:[],name:title});
};
$("rewind").onclick = () =>
  transport.seek(transport.range?.from || 0).catch(showError);
$("play").onclick = () => {
  comparison?.pause();
  if (recording()) return;
  if (transport.playing) transport.pause();
  else transport.play().catch(showError);
};
document.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]")) return;
  const editing = e.target.isContentEditable ||
    e.target.matches?.("textarea, input:not(.trackPick), select");
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" &&
      tracks.length && !jobs.exclusive && !editing) {
    e.preventDefault();
    setChecked(trackSelection(e.shiftKey ? [] : tracks));
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    $("saveProject").click();
    return;
  }
  if (editing) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    $(e.shiftKey ? "redo" : "undo").click();
    return;
  }
  if (e.code === "Home") $("rewind").click();
  if (
    e.code === "Space" &&
    !jobs.exclusive &&
    !["INPUT", "BUTTON", "TEXTAREA", "SELECT", "SUMMARY"].includes(
      e.target.tagName,
    )
  ) {
    e.preventDefault();
    $("play").click();
  }
});
window.hasStudioChanges = () => !!(dirty || recording() || jobs.busy || musicDesk?.busy() || cover.unsaved());
window.addEventListener("beforeunload", (e) => {
  if (window.hasStudioChanges()) {
    e.preventDefault();
    e.returnValue = "";
  }
});
const drop = $("timeline");
drop.ondragover = (e) => {
  e.preventDefault();
  drop.classList.add("drop");
};
drop.ondragleave = () => drop.classList.remove("drop");
drop.ondrop = (e) => {
  e.preventDefault();
  drop.classList.remove("drop");
  if (!jobs.exclusive) importFiles([...e.dataTransfer.files]).catch(showError);
};
new ResizeObserver(() => timeline.queue()).observe($("timeline"));
async function loadSpeakerTracks() {
  if (!(await desktop.speakerCount())) return desktop.openProduction("studio");
  await work("Loading aligned speaker tracks…", async (signal) => {
    const incoming = [];
    try {
      const files = await desktop.speakerFiles();
      if (!files.length)
        throw Error("Open Conversation and separate a recording first.");
      if (files.length + tracks.length > 256)
        throw Error("A session supports up to 256 tracks.");
      for (const row of files) {
        signal.throwIfAborted();
        updateJob(signal,"Loading " + row.name + "…");
        const response = desktop.getSpeaker
          ? await desktop.getSpeaker(row.url)
          : await fetch(row.url, { signal });
        if (!response.ok) throw Error("Could not read " + row.name + ".");
        const file = await response.blob(),
          meta = await inspectWave(file);
        if (!meta) throw Error(row.name + " is not a supported WAV.");
        const t = await makeTrack(
          file,
          meta,
          row.name,
          tracks.length + incoming.length,
          signal,
        );
        t.rvc = { ...row.settings, model: row.model, mode: "rvc" };
        t.character = row.settings.character ?? 1;
        incoming.push(t);
      }
      const job=validateCommit(signal);
      if (tracks.length+incoming.length>256) throw Error("A session supports up to 256 tracks.");
      tracks.push(...incoming);
      changedTracks(job, incoming[0].id, true);
      return incoming.length + " speaker tracks loaded at time zero.";
    } finally {
      await desktop.releaseSpeakerFiles();
    }
  }, {targets:[],lane:"file"});
}
function attached() {
  voices = [];
  if (desktop) {
    desktop.onProgress((msg) => {
      const active=jobs.pending.find(j=>j.resources.includes("rvc") && j.state==="running");
      if (active) updateJob(active.controller.signal,msg);
    });
    refreshVoices().catch(showError);
  }
  inspector();
}
window.addEventListener("focus", () => {
  if (!jobs.exclusive && desktop && tab === "voice") refreshVoices().catch(showError);
});
if (
  !window.voiceMapDesktop &&
  "serviceWorker" in navigator &&
  window.isSecureContext &&
  ["http:", "https:"].includes(location.protocol)
) {
  const installGuide = $("installWebStudio");
  if (installGuide && !navigator.standalone && !matchMedia("(display-mode: standalone)").matches) {
    installGuide.hidden = false;
    window.addEventListener("appinstalled", () => { installGuide.hidden = true; });
  }
  navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
}
function pauseForRecording() {
  comparison?.pause();
  transport.pause();
}
let referenceSongId;
const trackRecording = recorder({
  pause: pauseForRecording,
  busy: () => jobs.exclusive || referenceMic.active(),
  onTake: (file) => importFiles([file]),
  report: (msg, error) => status(msg, undefined, error),
});
const referenceMic = referenceRecorder({
  beforeStart() {
    if (trackRecording() || jobs.exclusive) throw Error("Finish recording or opening the project first.");
    pauseForRecording();
    const player = $("referencePlayback");
    if (!player.dataset.monitored) {
      transport.monitor(player);
      player.dataset.monitored = "true";
    }
  },
  onTake(file) {
    if ($("coverDialog").open) return cover.acceptTake(file);
    // Background jobs can change focus while the dialog is open.
    const song = tracks.find(x => x.id === referenceSongId);
    if (!song) throw Error("The source track is no longer in this project.");
    return loadReference(song, file, true);
  },
  report: (msg, error) => status(msg, undefined, error),
});
recording = () => trackRecording() || referenceMic.active();
const cover = setupSongCover({ $, jobs, work, transport, processAudio, download, filename,
  pause: pauseForRecording, recording, record: () => referenceMic.open() });
resetHistory();
initEngine(attached, () => jobs.busy || recording() || marketBusy());
initMarket({desktop:()=>desktop, openProduction, engineSettings,
  use:({id,tool,narrator,quality})=>{
    if (jobs.exclusive) return;
    if (narrator) draft.language=narrator;
    if (tool==="speakers") conversation.mode="group";
    if (id==="whisper") useBrowserWhisper();
    const source=track();
    if (tool==="stems" && quality) setStemQuality(source,quality);
    if (!portable && id==="openvoice" && source?.rvc.mode==="rvc") {
      rememberSelection();
      settings(source,"mode","ref");
    }
    openTool(tool);
  },
});
render();
window.studioReady = true;
