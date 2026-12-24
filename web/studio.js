import {
  importAudio,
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
const desktop = window.voiceMapDesktop;
const colors = [
  "#8cddc4",
  "#f2a872",
  "#9fb7f5",
  "#d7a3d8",
  "#dfcf87",
  "#85cbd9",
  "#ec9b96",
  "#b6c980",
];
const rvcDefaults = {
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
  Object.assign(i, options);
  i.value = value;
  i.onchange = () => {
    if (i.reportValidity())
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
    cb(s.valueAsNumber);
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
function mark() {
  dirty = true;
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
    "speakerImport",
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
}
async function work(label, fn, done) {
  if (task) return;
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
    w.postMessage(data);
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
    render();
    return "Project opened.";
  });
}
function updateClock() {
  const t = transport.position,
    all = endTime(tracks);
  $("clock").textContent = formatTime(t);
  $("end").textContent = formatTime(all);
  $("play").textContent = transport.playing ? "Ⅱ" : "▶";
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
  $("laneContent").style.width = +$("zoom").value * 100 + "%";
  $("empty").hidden = !!tracks.length;
  $("trackCount").textContent =
    tracks.length + " track" + (tracks.length === 1 ? "" : "s");
  $("ruler").replaceChildren();
  for (let i = 0; i < 8; i++) {
    const tick = node("span", formatTime((dur * i) / 8).split(".")[0], "tick");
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
    head.append(name, buttons);
    const body = node("div", null, "laneBody"),
      clip = node("div", null, "clip"),
      canvas = node("canvas");
    canvas.setAttribute("aria-label", "Waveform of " + t.name);
    clip.style.left = (t.start / dur) * 100 + "%";
    clip.style.width = (duration(t) / dur) * 100 + "%";
    clip.append(canvas);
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
  for (const l of $("lanes").children)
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
      (v) => {
        t.gain = v;
        mark();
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
      (v) => {
        t.pan = v;
        mark();
        transport.levels();
      },
      (v) =>
        v === 0
          ? "Center"
          : Math.round(Math.abs(v) * 100) + (v < 0 ? " L" : " R"),
    ),
  );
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
  let device = "auto";
  p.append(
    select(
      "Processing device",
      [
        ["auto", "Automatic · WebGPU / WASM"],
        ["wasm", "WASM · CPU"],
      ],
      device,
      (v) => {
        device = v;
      },
    ),
    button(
      "Separate into four tracks",
      () =>
        work("Preparing separation…", async (signal) => {
          const result = await processAudio(
            { op: "split", track: media(t), device },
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
function settings(t, k, v) {
  t.rvc[k] = v;
  mark();
}
function voice(p, t) {
  const mode = t.rvc.mode === "rvc" && desktop ? "rvc" : "ref";
  p.append(
    node("h3", "Map a voice"),
    textLine(
      "The source supplies the words, phrasing and melody. Voice character controls the influence of the target voice.",
    ),
  );
  if (desktop)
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
      (v) => {
        t.character = v;
        mark();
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
          inspector();
        },
      ),
    );
  const b = button(
    "Render mapped track",
    () =>
      work("Preparing reference voice…", async (signal) => {
        const target = references.get(t.id);
        if (!target && t.character > 0)
          throw Error("Choose a target recording or track.");
        const [res] = await processAudio(
          {
            op: "voice",
            track: media(t),
            reference: target && media(target),
            character: t.character,
          },
          signal,
        );
        res.name = t.name + " → " + (target?.name || "Source");
        await addResults(t, [res], signal);
        return "Mapped voice added on its own channel.";
      }),
    "primary",
  );
  p.append(b, textLine("OpenVoice downloads about 34 MB on first use."));
  if (!desktop) {
    const a = node("a", "Use an RVC .pth weight in the desktop app");
    a.href = $("desktopLink").href;
    a.target = "_blank";
    a.rel = "noreferrer";
    p.append(a);
  }
}
function nativeVoice(p, t) {
  const v = { ...rvcDefaults, ...t.rvc };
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
      button("Model library", () => desktop.openProduction("models")),
      button("Train a voice", () => desktop.openProduction("training")),
      button("Refresh voices", refreshVoices),
    ),
  );
  const details = node("details", null, "advanced");
  details.append(node("summary", "RVC settings"));
  const rs = (name, label, min, max, step, fmt, help) =>
    details.append(
      slider(
        label,
        v[name],
        min,
        max,
        step,
        (x) => settings(t, name, x),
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
  rs("correction", "Pitch correction", 0, 1, 0.01, pct);
  rs("gainDb", "Output gain", -36, 12, 0.1, (x) => x.toFixed(1) + " dB");
  details.append(
    select(
      "Pitch tracker",
      [
        ["rmvpe", "RMVPE"],
        ["fcpe", "FCPE"],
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
  p.append(details);
  const run = button(
    "Render RVC track",
    () =>
      work("Starting the local RVC engine…", async (signal) => {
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
          for (let pos = 0; pos < t.blob.size; pos += chunk) {
            signal.throwIfAborted();
            await desktop.appendMap(
              id,
              new Uint8Array(
                await t.blob.slice(pos, pos + chunk).arrayBuffer(),
              ),
            );
            status(
              "Preparing channel…",
              Math.min(1, (pos + chunk) / t.blob.size),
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
          await addResults(
            t,
            [
              {
                name: t.name + " → " + model.name,
                blob: new Blob(pieces, { type: "audio/wav" }),
              },
            ],
            signal,
          );
          return "RVC render added on its own channel.";
        } finally {
          if (id) await desktop.closeMap(id);
          signal.removeEventListener("abort", cancel);
        }
      }),
    "primary",
  );
  run.disabled = !voices.some((x) => x.id === v.model);
  p.append(run);
}
async function refreshVoices() {
  voices = await desktop.listVoices();
  inspector();
}
function inspector() {
  const p = $("panel"),
    t = track();
  p.replaceChildren();
  $("selectedLabel").textContent = t ? t.name : "No track selected";
  for (const b of document.querySelectorAll("[data-tab]"))
    b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  if (!t) {
    p.append(
      node(
        "h3",
        {
          channel: "Channel controls",
          stems: "Separate a mix",
          voice: "Map a performance",
        }[tab],
      ),
      textLine(
        {
          channel:
            "Import a recording to edit its level, pan, pitch and position.",
          stems:
            "Import a recording, then separate vocals, drums, bass and other instruments.",
          voice:
            "Import the performance you want to convert, then choose the target voice.",
        }[tab],
      ),
    );
    if (desktop)
      p.append(
        button("Open production tools", () => desktop.openProduction("home")),
      );
    return;
  }
  ({ channel, stems, voice })[tab](p, t);
}
for (const b of document.querySelectorAll("[data-tab]"))
  b.onclick = () => {
    tab = b.dataset.tab;
    inspector();
    if (tab === "voice" && desktop) refreshVoices().catch(showError);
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
    inspector();
    return "Reference ready.";
  });
};
$("title").oninput = mark;
$("ruler").onclick = (e) => seek(e, $("ruler"));
$("zoom").onchange = renderLanes;
$("add").onclick = $("choose").onclick = () => $("audioFiles").click();
$("openProject").onclick = () => $("projectFile").click();
$("saveProject").onclick = () => {
  const title = $("title").value.trim() || "Untitled session";
  download(packProject(title, tracks, references), title + ".vmap");
  dirty = false;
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
  if (transport.playing) transport.pause();
  else transport.play().catch(showError);
};
document.addEventListener("keydown", (e) => {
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
        const response = await fetch(row.url, { signal });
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
if (desktop) {
  $("platform").textContent = "Desktop studio";
  $("speakerImport").hidden = false;
  $("speakerImport").onclick = () => loadSpeakerTracks().catch(showError);
  const refreshSpeakers = () =>
    desktop
      .speakerCount()
      .then((n) => {
        $("speakerImport").textContent = n
          ? "Load " + n + " speaker tracks"
          : "Separate speakers";
      })
      .catch(() => {});
  window.addEventListener("focus", refreshSpeakers);
  refreshSpeakers();
  $("desktopLink").hidden = true;
  $("native").hidden = false;
  $("native").onclick = () => desktop.openProduction("home").catch(showError);
  desktop.onProgress((msg) => {
    if (task) status(msg);
  });
} else if ("serviceWorker" in navigator && location.protocol === "https:")
  navigator.serviceWorker.register("./sw.js").catch(() => {});
render();
window.studioReady = true;
