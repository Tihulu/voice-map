import {
  importAudio,
  WaveWriter,
  readFrames,
  inspectWave,
  peakEnvelope,
  duration,
  endTime,
  formatTime,
  mixdown,
} from "./media.js";
import { packProject, unpackProject } from "./project.js";
import { Transport } from "./transport.js";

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
import { narrators } from "./narration.js";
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
let tracks = [],
  selected,
  tab = "channel",
  task,
  voices = [],
  dirty = false;
const references = new Map();
const transport = new Transport(() => tracks, updateClock, showError);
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
  $("undo").disabled = !!task || !journal.undo.length;
  $("redo").disabled = !!task || !journal.redo.length;
  $("sessionState").textContent = dirty ? "Unsaved changes" : "";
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
function restore(from, to) {
  if (task || !journal[from].length) return;
  transport.pause();
  journal[to].push(snapshot());
  const state = journal[from].pop();
  tracks = state.tracks;
  selected = state.selected;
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
  $("zoom").disabled = full || !tracks.length;
  $("console").hidden = !full;
  $("mixRack").hidden = !!full || !tracks.length;
  $("strips").replaceChildren();
  $("console").replaceChildren();
  const rack = full ? $("console") : $("strips");
  for (const t of tracks) {
    const c = node("div", null, "strip");
    c.style.setProperty("--track", colors[t.color]);
    c.dataset.id = t.id;
    c.classList.toggle("selected", selected === t.id);
    const head = button(t.name, () => choose(t), "laneSelect");
    head.title = t.name;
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
function syncFaders(t, name) {
  if (name === "gain") {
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
    if (task || e.button !== 0) return;
    clip.setPointerCapture(e.pointerId);
    moving = {
      left: e.clientX,
      start: t.start,
      end: endTime(tracks),
      changed: false,
    };
  });
  clip.addEventListener("pointermove", (e) => {
    if (!moving || task) return;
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
    if (!moving) return;
    if (moving.changed) {
      if (e.type === "pointercancel") t.start = moving.start;
      else mark();
      transport.cursor = Math.min(transport.cursor, endTime(tracks));
      render();
    }
    moving = null;
  };
  clip.addEventListener("pointerup", finish);
  clip.addEventListener("pointercancel", finish);
}
async function clipPart(t, first, last, signal) {
  const writer = new WaveWriter(t.meta.rate, t.meta.channels);
  for (let i = first; i < last; i += 65536) {
    signal.throwIfAborted();
    writer.write(
      await readFrames(t.blob, t.meta, i, Math.min(last - i, 65536)),
    );
  }
  const blob = writer.finish();
  return { blob, meta: await inspectWave(blob) };
}
function splitClip(t) {
  return work("Splitting track…", async (signal) => {
    const cut = Math.round((transport.cursor - t.start) * t.meta.rate);
    if (cut < 1 || cut >= t.meta.frames)
      throw Error("Place the playhead inside this clip first.");
    if (tracks.length >= 256) throw Error("This session is full.");
    const parts = [];
    for (const [first, last] of [
      [0, cut],
      [cut, t.meta.frames],
    ]) {
      const part = await clipPart(t, first, last, signal);
      const row = await makeTrack(
        part.blob,
        part.meta,
        t.name + (first ? " · B" : " · A"),
        t.color,
        signal,
      );
      Object.assign(row, {
        start: t.start + first / t.meta.rate,
        pan: t.pan,
        gain: t.gain,
        mute: t.mute,
        solo: t.solo,
        character: t.character,
        rvc: { ...t.rvc },
      });
      parts.push(row);
    }
    signal.throwIfAborted();
    if (references.has(t.id)) {
      for (const part of parts) references.set(part.id, references.get(t.id));
      references.delete(t.id);
    }
    tracks.splice(tracks.indexOf(t), 1, ...parts);
    selected = parts[1].id;
    mark();
    render();
    return "Split into two aligned clips.";
  });
}
function previewSource(t, signal) {
  const length = Math.min(t.meta.frames, 6 * t.meta.rate);
  const pos = Math.max(
    0,
    Math.min(
      t.meta.frames - length,
      Math.round((transport.cursor - t.start) * t.meta.rate),
    ),
  );
  return clipPart(t, pos, pos + length, signal);
}
function audition(t, convert) {
  const container = node("div", null, "audition");
  const preview = button(
    "Preview 6 s",
    () =>
      work("Preparing a voice comparison…", async (signal) => {
        const source = await previewSource(t, signal);
        const out = await convert(source, signal);
        signal.throwIfAborted();
        clearAudition();
        preview.textContent = "Update preview";
        container.replaceChildren(preview);
        let player;
        for (const [label, blob] of [
          ["Original", source.blob],
          ["Mapped", out],
        ]) {
          const u = URL.createObjectURL(blob);
          previewURLs.push(u);
          const play = button(label, async () => {
            transport.pause();
            const pos = player?.currentTime || 0;
            const stop = player?.src === u && !player.paused;
            player?.pause();
            if (stop) {
              player = null;
              return;
            }
            player = new Audio(u);
            player.currentTime = pos >= duration(source) - 0.02 ? 0 : pos;
            comparison = player;
            player.onplay = () => play.setAttribute("aria-pressed", "true");
            player.onpause = () => play.setAttribute("aria-pressed", "false");
            player.onended = () => {
              player = null;
            };
            await player.play();
          });
          container.append(play);
        }
        return "Switch between the original and the mapped excerpt.";
      }),
    "compact",
  );
  container.append(preview);
  return container;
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
function speakers(p, t) {
  p.append(
    node("h3", "Separate a conversation"),
    textLine(
      "Create aligned tracks for each speaker in order of first appearance. Overlapping voices may share a track.",
    ),
  );
  let count = 4;
  p.append(
    select(
      "Number of speakers",
      Array.from({ length: 7 }, (_, i) => [String(i + 2), String(i + 2)]),
      "4",
      (v) => {
        count = +v;
      },
    ),
  );
  p.append(
    button(
      "Separate speakers",
      () =>
        work("Identifying voices…", async (signal) => {
          const results = await processAudio(
            { op: "speakers", track: media(t), count },
            signal,
          );
          await addResults(t, results, signal);
          return results.length + " speaker tracks aligned.";
        }),
      "primary",
    ),
    textLine(
      "Downloads about 36 MB on first use. Choose a speaker track and open Voice map to assign a different voice.",
    ),
  );
  p.append(
    tile("Long sessions and overlap", "users-round", () =>
      openProduction("studio"),
    ),
  );
  if (desktop)
    p.append(tile("Load speaker tracks", "layers", loadSpeakerTracks));
}
function repairPanel(p, t, preset = "Speech") {
  const cfg = { ...repairPresets[preset] };
  p.append(
    node("h3", "Clean up audio"),
    select(
      "Starting preset",
      Object.keys(repairPresets).map((n) => [n, n]),
      preset,
      (key) => {
        p.replaceChildren();
        repairPanel(p, t, key);
      },
    ),
    slider(
      "Noise reduction",
      cfg.denoise,
      0,
      1,
      0.01,
      (v) => (cfg.denoise = v),
      pct,
    ),
    slider(
      "High-pass filter",
      cfg.highpass,
      0,
      250,
      1,
      (v) => (cfg.highpass = v),
      (v) => (v ? v + " Hz" : "Off"),
    ),
    slider(
      "Compression",
      cfg.compression,
      0,
      1,
      0.01,
      (v) => (cfg.compression = v),
      pct,
    ),
    slider(
      "Output gain",
      cfg.gainDb,
      -24,
      18,
      0.1,
      (v) => (cfg.gainDb = v),
      (v) => v.toFixed(1) + " dB",
    ),
    button(
      "Render cleaned track",
      () =>
        work("Preparing noise profile…", async (signal) => {
          const result = await processAudio(
            { op: "repair", track: media(t), settings: cfg },
            signal,
          );
          result[0].name = t.name + " · Clean";
          await addResults(t, result, signal);
          return "Cleaned audio added.";
        }),
      "primary",
    ),
    tile("Remove backing music", "layers", () => openTool("stems")),
    tile("Advanced restoration", "wind", () => openProduction("restore")),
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
      "Transcribe track",
      () =>
        work("Detecting pitches…", async (signal) => {
          const files = await processAudio(
            { op: "midi", track: media(t), settings: cfg },
            signal,
          );
          signal.throwIfAborted();
          exportFiles.replaceChildren(
            ...files.map(({ blob, name }) =>
              button("Save " + name.split(".").at(-1).toUpperCase(), () =>
                download(blob, t.name + "-" + name),
              ),
            ),
          );
          return files[0].count + " notes detected.";
        }),
      "primary",
    ),
    exportFiles,
    tile("Open Basic Pitch", "piano", () => openProduction("midi")),
  );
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
  const script = node("textarea");
  script.value = draft.text;
  script.placeholder = "Write or paste the script…";
  script.setAttribute("aria-label", "Narration script");
  script.oninput = () => (draft.text = script.value);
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
      0.01,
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
      (v) => (draft.language = v),
    ),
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
    button(
      "Create narration",
      () =>
        work("Loading narrator…", async (signal) => {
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
          signal.throwIfAborted();
          t.start = transport.cursor;
          tracks.push(t);
          selected = t.id;
          mark();
          render();
          return "Narration added at the playhead.";
        }),
      "primary",
    ),
    textLine("The first use downloads language files and a local voice model."),
    tile("Multiple speaking roles", "users-round", () =>
      openProduction("narrate"),
    ),
  );
}

function filename(s) {
  return (
    String(s || "Session")
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, "-")
      .trim()
      .slice(0, 100) || "Session"
  );
}
function download(blob, name) {
  const a = node("a");
  a.download =
    filename(name.split(".").slice(0, -1).join(".")) +
    "." +
    name.split(".").at(-1);
  a.href = URL.createObjectURL(blob);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
function status(message, frac, error = false) {
  $("activity").hidden = !message;
  $("activity").classList.toggle("error", error);
  $("activityText").textContent = message || "";
  $("progress").hidden = !task;
  if (Number.isFinite(frac))
    $("progress").value = Math.min(1, Math.max(0, frac));
  else $("progress").removeAttribute("value");
  $("cancel").hidden = !task;
  $("dismiss").hidden = !!task;
}
function showError(e) {
  status(
    e?.name === "AbortError" ? "Cancelled." : e?.message || String(e),
    undefined,
    e?.name !== "AbortError",
  );
}
function lock() {
  for (const id of [
    "add",
    "choose",
    "record",
    "recordTake",
    "loop",
    "openProject",
    "saveProject",
    "exportMix",
    "play",
    "rewind",
    "title",
  ])
    $(id).disabled =
      !!task ||
      (["play", "rewind", "exportMix", "saveProject"].includes(id) &&
        !tracks.length);
  $("panel").inert = !!task;
  $("lanes").inert = !!task;
  for (const id of ["console", "strips", "tasks", "rail"]) $(id).inert = !!task;
  updateHistory();
}
async function work(label, fn, done) {
  if (task) return;
  if (recording())
    return status(
      "Finish recording before starting a new operation.",
      undefined,
      true,
    );
  comparison?.pause();
  transport.pause();
  const ac = new AbortController();
  task = ac;
  lock();
  status(label);
  let msg, err;
  try {
    msg = await fn(ac.signal);
    ac.signal.throwIfAborted();
    if (done) done(msg);
  } catch (e) {
    err = e;
  } finally {
    task = null;
    lock();
    if (err) showError(err);
    else status(typeof msg === "string" ? msg : "Ready.");
  }
}
$("cancel").onclick = () =>
  task?.abort(new DOMException("Cancelled.", "AbortError"));
async function processAudio(data, signal) {
  signal.throwIfAborted();
  return new Promise((ok, no) => {
    const w = new Worker(new URL("./process.js", import.meta.url), {
      type: "module",
    });
    function close() {
      w.terminate();
      signal.removeEventListener("abort", cancel);
    }
    function cancel() {
      close();
      no(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
    w.onmessage = ({ data: r }) => {
      if (r.type === "progress") status(r.message, r.fraction);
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
    w.postMessage({ device, ...data });
  });
}
const media = (t) => ({ blob: t.blob, meta: t.meta });
async function makeTrack(blob, meta, name, index, signal) {
  return {
    id: crypto.randomUUID(),
    name,
    color: index % colors.length,
    original: blob,
    originalMeta: meta,
    blob,
    meta,
    peaks: await peakEnvelope(blob, meta, signal),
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
async function importFiles(files) {
  if (!files.length) return;
  if (files.length === 1 && files[0].name.toLowerCase().endsWith(".vmap"))
    return openSession(files[0]);
  await work("Reading audio…", async (signal) => {
    if (tracks.length + files.length > 256)
      throw Error("A session supports up to 256 tracks.");
    const incoming = [];
    for (const f of files) {
      signal.throwIfAborted();
      status("Reading " + f.name);
      const { blob, meta } = await importAudio(f, transport.context());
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
    signal.throwIfAborted();
    tracks.push(...incoming);
    selected = incoming[0].id;
    mark();
    render();
    return (
      incoming.length +
      " track" +
      (incoming.length === 1 ? "" : "s") +
      " imported."
    );
  });
}
async function openSession(file) {
  if (!file || task) return;
  if (
    dirty &&
    !window.confirm(
      "Replace this session? Save your project first to keep its changes.",
    )
  )
    return;
  await work("Opening project…", async (signal) => {
    const p = await unpackProject(file);
    for (const t of p.tracks) {
      signal.throwIfAborted();
      t.peaks = await peakEnvelope(t.blob, t.meta, signal);
    }
    signal.throwIfAborted();
    references.clear();
    for (const t of p.tracks)
      if (t.reference) {
        references.set(t.id, t.reference);
        delete t.reference;
      }
    tracks = p.tracks;
    selected = tracks[0]?.id;
    $("title").value = p.title;
    transport.cursor = 0;
    dirty = false;
    resetHistory();
    render();
    return "Project opened.";
  });
}
function updateClock() {
  const t = transport.position,
    all = endTime(tracks);
  $("clock").textContent = formatTime(t);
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
  if (task || !tracks.length) return;
  const rect = el.getBoundingClientRect();
  transport
    .seek(((e.clientX - rect.left) / rect.width) * endTime(tracks))
    .catch(showError);
}
function draw(c, peaks, color) {
  const rect = c.getBoundingClientRect();
  if (!rect.width) return;
  const d = Math.min(2, window.devicePixelRatio || 1);
  c.width = Math.max(1, Math.min(4096, Math.round(rect.width * d)));
  c.height = Math.max(1, Math.round(rect.height * d));
  const g = c.getContext("2d"),
    mid = c.height / 2;
  g.fillStyle = color;
  for (let i = 0; i < c.width; i++) {
    const a = Math.floor((i * peaks.length) / c.width),
      b = Math.max(a + 1, Math.ceil(((i + 1) * peaks.length) / c.width));
    let peak = 0;
    for (let j = a; j < b; j++) peak = Math.max(peak, peaks[j] || 0);
    const h = Math.max(1, peak * mid * 0.95);
    g.fillRect(i, mid - h, 1, 2 * h);
  }
}
function drawAll() {
  for (const t of tracks) {
    const c = $("lanes").querySelector('[data-id="' + t.id + '"] canvas');
    if (c) draw(c, t.peaks, colors[t.color]);
  }
  updateClock();
}
function renderLanes() {
  const lanes = $("lanes");
  lanes.replaceChildren();
  const dur = endTime(tracks),
    anySolo = tracks.some((t) => t.solo);
  renderMixer();
  $("laneContent").style.width =
    (tracks.length ? +$("zoom").value : 1) * 100 + "%";
  $("empty").hidden = !!tracks.length;
  $("trackCount").textContent =
    tracks.length + " track" + (tracks.length === 1 ? "" : "s");
  $("ruler").replaceChildren();
  for (let i = 0; i < 8; i++) {
    const seconds = ((dur || 60) * i) / 8;
    const tick = node(
      "span",
      dur > 0 && dur < 10
        ? formatTime(seconds)
        : formatTime(seconds).split(".")[0],
      "tick",
    );
    tick.style.left = i * 12.5 + "%";
    $("ruler").append(tick);
  }
  for (const t of tracks) {
    const lane = node("div", null, "lane");
    lane.dataset.id = t.id;
    lane.style.setProperty("--track", colors[t.color]);
    lane.classList.toggle("selected", t.id === selected);
    lane.classList.toggle("muted", t.mute || (anySolo && !t.solo));
    const head = node("div", null, "laneHead"),
      name = button(t.name, () => choose(t), "laneTitle laneSelect"),
      buttons = node("div", null, "laneButtons");
    name.title = t.name;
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
      name,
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
      if (!task) {
        choose(t);
        seek(e, body);
      }
    };
    lane.append(head, body);
    lanes.append(lane);
  }
  requestAnimationFrame(drawAll);
  updateClock();
}
function choose(t) {
  if (selected === t.id) return;
  selected = t.id;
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
      (v) => {
        t.name = v.trim() || "Track";
        mark();
        render();
      },
      { maxLength: 100 },
    ),
    input(
      "Start on timeline (seconds)",
      "number",
      t.start,
      (v) => {
        transport.pause();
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
  let desired = t.pitch,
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
      "Apply transposition",
      () =>
        work("Transposing…", async (signal) => {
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
          signal.throwIfAborted();
          Object.assign(t, {
            blob: res.blob,
            meta,
            peaks,
            pitch: desired,
            formants,
          });
          mark();
          render();
          return "Transposition applied. The channel keeps its original duration.";
        }),
      "primary",
    ),
  );
  p.append(
    group(
      button("Split at playhead", () => splitClip(t)),
      button("Export channel WAV", () => download(t.blob, t.name + ".wav")),
      button(
        "Remove track",
        () => {
          if (!window.confirm("Remove " + t.name + " from this session?"))
            return;
          transport.pause();
          tracks = tracks.filter((x) => x !== t);
          references.delete(t.id);
          selected = tracks[0]?.id;
          transport.cursor = Math.min(transport.cursor, endTime(tracks));
          mark();
          render();
        },
        "remove",
      ),
    ),
  );
}
async function addResults(source, results, signal) {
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
      start: source.start,
      gain: source.gain,
      pan: source.pan,
      solo: source.solo,
      character: source.character,
      rvc: { ...source.rvc },
    });
    added.push(t);
  }
  signal.throwIfAborted();
  source.mute = true;
  source.solo = false;
  tracks.splice(tracks.indexOf(source) + 1, 0, ...added);
  selected = added[0].id;
  mark();
  render();
}
function stems(p, t) {
  p.append(
    node("h3", "Separate vocals and instruments"),
    textLine(
      "Create four aligned tracks. The source stays in the arrangement, muted for comparison.",
    ),
  );
  const tags = node("div", null, "stemlist");
  ["Vocals", "Drums", "Bass", "Other"].forEach((n, i) => {
    const label = node("span", n);
    label.style.setProperty("--track", colors[i]);
    tags.append(label);
  });
  p.append(tags);
  let selectedDevice = device;
  p.append(
    select(
      "Processing device",
      [
        ["auto", "Automatic · WebGPU / WASM"],
        ["wasm", "WASM · CPU"],
      ],
      selectedDevice,
      (v) => {
        selectedDevice = v;
      },
    ),
    button(
      "Separate into four tracks",
      () =>
        work("Preparing separation…", async (signal) => {
          const result = await processAudio(
            { op: "split", track: media(t), device: selectedDevice },
            signal,
          );
          for (const r of result) r.name = t.name + " · " + r.name;
          await addResults(t, result, signal);
          return "Four aligned stems added.";
        }),
      "primary",
    ),
    textLine(
      "The first run downloads about 79 MB of models. Other contains instruments outside the vocals, drums and bass groups.",
    ),
  );
}
function settings(t, k, v, field) {
  t.rvc[k] = v;
  mark(field);
}
function voice(p, t) {
  const mode = t.rvc.mode === "rvc" ? "rvc" : "ref";
  p.append(
    node("h3", "Map a voice"),
    textLine(
      "The source supplies the words, phrasing and melody. Voice character controls the influence of the target voice.",
    ),
  );
  p.append(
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
    nativeVoice(p, t);
    return;
  }
  const ref = references.get(t.id);
  const other = tracks.filter((x) => x !== t);
  p.append(
    button(
      ref && ref.file
        ? "Change reference recording"
        : "Choose reference recording",
      () => $("referenceFile").click(),
    ),
    textLine(
      ref?.name ||
        "Choose an isolated target voice. A short, clean excerpt works best.",
    ),
  );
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
    const target = references.get(t.id);
    if (!target && t.character > 0)
      throw Error("Choose a target recording or track.");
    const [result] = await processAudio(
      {
        op: "voice",
        track: source,
        reference: target && media(target),
        character: t.character,
      },
      signal,
    );
    return result.blob;
  }
  p.append(
    audition(t, convert),
    button(
      "Render mapped track",
      () =>
        work("Preparing reference voice…", async (signal) => {
          const blob = await convert(media(t), signal);
          await addResults(
            t,
            [
              {
                name: t.name + " → " + (references.get(t.id)?.name || "Source"),
                blob,
              },
            ],
            signal,
          );
          return "Mapped voice added on its own channel.";
        }),
      "primary",
    ),
    textLine("OpenVoice downloads about 34 MB on first use."),
  );
}
function nativeVoice(p, t) {
  const v = { ...rvcDefaults, ...t.rvc };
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
    t.rvc = { ...rvcDefaults, mode: "rvc", model: v.model, ...changes };
    t.character = changes.character ?? 1;
    mark();
    inspector();
  };
  p.append(
    group(
      button("Speech", () =>
        applyPreset({ dynamics: 0.9, filterRadius: 2, protection: 0.65 }),
      ),
      button("Singing", () =>
        applyPreset({ dynamics: 1, indexRate: 0.45, protection: 0.4 }),
      ),
      button("Reset", () => applyPreset({})),
    ),
  );
  p.append(
    group(
      button("Save preset", () => {
        localStorage.setItem(
          presetName,
          JSON.stringify({ ...t.rvc, character: t.character }),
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
  details.open = true;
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
        ["rmvpe", "RMVPE"],
        ["fcpe", "FCPE"],
        ["pm", "Praat · PM"],
        ["crepe", "CREPE"],
      ],
      v.method,
      (x) => settings(t, "method", x),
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
    const model = voices.find((x) => x.id === t.rvc.model);
    if (!model) throw Error("Choose an installed RVC weight.");
    const cancel = () => desktop.cancelMap().catch(() => {});
    signal.addEventListener("abort", cancel, { once: true });
    let id;
    try {
      id = await desktop.beginMap({
        model: model.id,
        settings: { ...rvcDefaults, ...t.rvc, character: t.character },
      });
      const chunk = 4 * 1024 * 1024;
      for (let pos = 0; pos < source.blob.size; pos += chunk) {
        signal.throwIfAborted();
        await desktop.appendMap(
          id,
          new Uint8Array(
            await source.blob.slice(pos, pos + chunk).arrayBuffer(),
          ),
        );
        status(
          "Preparing channel…",
          Math.min(1, (pos + chunk) / source.blob.size),
        );
      }
      signal.throwIfAborted();
      const size = await desktop.renderMap(id),
        pieces = [];
      for (let pos = 0; pos < size;) {
        signal.throwIfAborted();
        const bytes = await desktop.readMap(id, pos);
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
    p.append(
      audition(t, convert),
      button(
        "Render RVC track",
        () =>
          work("Starting the local RVC engine…", async (signal) => {
            const blob = await convert(media(t), signal);
            await addResults(
              t,
              [
                {
                  name:
                    t.name + " → " + voices.find((x) => x.id === v.model).name,
                  blob,
                },
              ],
              signal,
            );
            return "RVC render added on its own channel.";
          }),
        "primary",
      ),
    );
}
async function refreshVoices() {
  if (!desktop) return engineSettings();
  const next = await desktop.listVoices();
  if (JSON.stringify(next) !== JSON.stringify(voices)) {
    voices = next;
    if (!task) inspector();
  }
}
const titles = {
  channel: "Inspector",
  mixer: "Mixer",
  voice: "Voice map",
  speakers: "Speakers",
  stems: "Stem splitter",
  repair: "Audio repair",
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
          (t.meta.channels === 1 ? "Mono" : "Stereo"),
      ),
    );
  }
  for (const b of document.querySelectorAll("[data-tab]"))
    b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  if (tab === "narrate") return narrationPanel(p);
  if (!t) {
    if (["channel", "mixer"].includes(tab)) return overview(p);
    const hints = {
      voice:
        "Start with a solo vocal, then choose a reference recording or a local RVC weight.",
      speakers:
        "Choose a recording of 2–8 speakers to create a track for each person.",
      stems:
        "Import a mix to isolate vocals, drums, bass and other instruments.",
      repair:
        "Import a recording to reduce steady noise, remove rumble and even out loudness.",
      midi: "Import an isolated melodic instrument or vocal to export MIDI notes.",
    };
    p.append(
      node("h3", "Choose source audio"),
      textLine(hints[tab]),
      button("Import audio", () => $("audioFiles").click(), "primary"),
    );
    if (tab === "speakers") {
      p.append(
        tile("Advanced conversation tools", "users-round", () =>
          openProduction("studio"),
        ),
      );
      if (desktop)
        p.append(tile("Load speaker tracks", "layers", loadSpeakerTracks));
    }
    if (tab === "voice")
      p.append(
        tile("Voice library", "library", () => openProduction("models")),
      );
    return;
  }
  ({
    channel,
    mixer: channel,
    stems,
    voice,
    speakers,
    repair: repairPanel,
    midi: midiPanel,
  })[tab](p, t);
}
function openTool(name) {
  if (task) return;
  tab = name;
  render();
  if (tab === "voice" && desktop) refreshVoices().catch(showError);
  const el = document.querySelector("aside");
  el.scrollTop = 0;
  if (innerWidth < 781 && name !== "mixer")
    el.scrollIntoView({ block: "start", behavior: "smooth" });
}
for (const b of document.querySelectorAll("[data-tab],[data-start]"))
  b.onclick = () => openTool(b.dataset.tab || b.dataset.start);
for (const b of document.querySelectorAll("[data-view]"))
  b.onclick = () =>
    Promise.resolve(openProduction(b.dataset.view)).catch(showError);
$("resetView").onclick = () => openTool("channel");
$("native").onclick = () =>
  Promise.resolve(openProduction("home")).catch(showError);
$("dismiss").onclick = () => status("");
$("undo").onclick = () => restore("undo", "redo");
$("redo").onclick = () => restore("redo", "undo");
$("loop").onclick = () => {
  transport.loop = !transport.loop;
  $("loop").setAttribute("aria-pressed", String(transport.loop));
};
$("audioFiles").onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  importFiles(files).catch(showError);
};
$("projectFile").onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  openSession(f).catch(showError);
};
$("referenceFile").onchange = async (e) => {
  const t = track(),
    f = e.target.files[0];
  e.target.value = "";
  if (!f || !t) return;
  await work("Reading target recording…", async (signal) => {
    const x = await importAudio(f, transport.context());
    signal.throwIfAborted();
    references.set(t.id, { ...x, name: f.name, file: true });
    mark();
    inspector();
    return "Reference ready.";
  });
};
$("title").oninput = () => mark($("title"));
$("ruler").onclick = (e) => seek(e, $("ruler"));
$("zoom").onchange = renderLanes;
$("add").onclick = $("choose").onclick = () => $("audioFiles").click();
$("openProject").onclick = () => $("projectFile").click();
$("saveProject").onclick = () => {
  const title = $("title").value.trim() || "Untitled session";
  download(packProject(title, tracks, references), title + ".vmap");
  dirty = false;
  updateHistory();
  status("Portable project saved with its audio.");
};
$("exportMix").onclick = () =>
  work("Exporting stereo mix…", async (signal) => {
    const blob = await mixdown(
      tracks,
      0,
      endTime(tracks),
      (n) => status("Exporting stereo mix…", n),
      signal,
    );
    signal.throwIfAborted();
    download(blob, ($("title").value || "Session") + "-mix.wav");
    return "Stereo mix exported as 24-bit WAV.";
  });
$("rewind").onclick = () => transport.seek(0).catch(showError);
$("play").onclick = () => {
  comparison?.pause();
  if (recording()) return;
  if (transport.playing) transport.pause();
  else transport.play().catch(showError);
};
document.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]")) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    $("saveProject").click();
    return;
  }
  if (["TEXTAREA", "INPUT", "SELECT"].includes(e.target.tagName)) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    $(e.shiftKey ? "redo" : "undo").click();
    return;
  }
  if (e.code === "Home") $("rewind").click();
  if (
    e.code === "Space" &&
    !task &&
    !["INPUT", "BUTTON", "TEXTAREA", "SELECT", "SUMMARY"].includes(
      e.target.tagName,
    )
  ) {
    e.preventDefault();
    $("play").click();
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
  if (!task) importFiles([...e.dataTransfer.files]).catch(showError);
};
new ResizeObserver(drawAll).observe($("timeline"));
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
        status("Loading " + row.name + "…");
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
      signal.throwIfAborted();
      tracks.push(...incoming);
      selected = incoming[0].id;
      mark();
      render();
      return incoming.length + " speaker tracks loaded at time zero.";
    } finally {
      await desktop.releaseSpeakerFiles();
    }
  });
}
function attached() {
  voices = [];
  if (desktop) {
    desktop.onProgress((msg) => {
      if (task) status(msg);
    });
    refreshVoices().catch(showError);
  }
  inspector();
}
window.addEventListener("focus", () => {
  if (!task && desktop && tab === "voice") refreshVoices().catch(showError);
});
if (
  !window.voiceMapDesktop &&
  "serviceWorker" in navigator &&
  location.protocol === "https:"
)
  navigator.serviceWorker.register("./sw.js").catch(() => {});
recording = recorder({
  pause: () => {
    comparison?.pause();
    transport.pause();
  },
  busy: () => !!task,
  onTake: (file) => importFiles([file]),
  report: (msg, error) => status(msg, undefined, error),
});
resetHistory();
initEngine(attached, () => !!task || recording());
render();
window.studioReady = true;
