"use strict";
const $ = (id) => document.getElementById(id);
const token =
  location.hash.slice(1) || sessionStorage.getItem("voice-map-key") || "";
if (token) {
  sessionStorage.setItem("voice-map-key", token);
  history.replaceState(null, "", location.pathname + location.search);
}
const formIds = [
  "source",
  "count",
  "mode",
  "anchors",
  "samples",
  "modelName",
  "epochs",
  "batch",
  "query",
];
let project = "",
  channels = [],
  library = [],
  report = null,
  rendered = null,
  handled = -1,
  active = 0,
  saveTimer,
  folder = "",
  detail = null;
let page = "home",
  timer = null;
function el(tag, txt, cls) {
  const node = document.createElement(tag);
  if (txt !== undefined) node.textContent = txt;
  if (cls) node.className = cls;
  return node;
}
function btn(text, fn, cls = "") {
  const b = el("button", text, cls);
  b.type = "button";
  b.onclick = () => guard(fn);
  return b;
}
function link(text, url) {
  const a = el("a", text);
  a.href = url;
  a.target = "_blank";
  a.rel = "noreferrer";
  return a;
}
function guard(fn) {
  Promise.resolve()
    .then(fn)
    .catch((e) => note(e.message || String(e), true));
}
function note(text, error = false) {
  const n = $("msg");
  n.hidden = false;
  n.className = error ? "error" : "";
  n.textContent = text;
}
async function api(url, data) {
  const options = { headers: { "X-Voice-Map": token } };
  if (data !== undefined) {
    options.method = "POST";
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(data);
  }
  const response = await fetch("/api/" + url, options);
  if (!response.ok) {
    let msg;
    try {
      msg = (await response.json()).error;
    } catch {}
    throw Error(msg || "Cannot reach this Voice Map session. Reopen the app.");
  }
  return response.json();
}
function filename(p) {
  return p.split("/").filter(Boolean).pop() || p;
}
function samples() {
  return $("samples")
    .value.split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
}
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => guard(save), 350);
}
async function save() {
  const fields = {};
  for (const id of formIds) fields[id] = $(id).value;
  await api("save", {
    project,
    channels,
    report,
    rendered,
    fields,
    folder,
    production: productionSnapshot(),
  });
}
function go(name) {
  if (name !== page) $("msg").hidden = true;
  page = name;
  for (const b of document.querySelectorAll("nav [data-goal]"))
    b.classList.remove("selected");
  if (name === "hardware") guard(showCompute);
  for (const p of document.querySelectorAll(".page")) p.hidden = p.id !== name;
  for (const b of document.querySelectorAll("[data-page]"))
    b.classList.toggle("selected", b.dataset.page === name);
}
function showJobs() {
  $("jobs").hidden = false;
}
function audioURL(path) {
  return (
    "/audio?key=" +
    encodeURIComponent(token) +
    "&path=" +
    encodeURIComponent(path)
  );
}
function audio(p) {
  const a = el("audio", undefined, "player");
  a.controls = true;
  a.preload = "none";
  a.src = audioURL(p);
  return a;
}
function preview(where, path) {
  where.replaceChildren(audio(path));
}
async function pick(kind) {
  return (await api("pick", { kind })).paths;
}
async function pickInto(id) {
  const [p] = await pick("file");
  if (p) {
    $(id).value = p;
    saveSoon();
  }
}
async function refresh() {
  const s = await api("session");
  library = s.models || [];
  $("platform").textContent =
    "Voice Map " +
    s.version +
    " · " +
    (s.platform === "macos" ? "macOS" : "Linux") +
    " " +
    s.arch;
  if (!project) {
    const prev = s.saved || {};
    restoreProduction(prev.production);
    project = prev.project || s.project;
    channels = prev.channels || [];
    report = prev.report || null;
    rendered = prev.rendered || null;
    folder = prev.folder || "";
    for (const [id, v] of Object.entries(prev.fields || {})) {
      if (formIds.includes(id)) $(id).value = v;
    }
  }
  $("chooseProject").title = project;
  drawLibrary();
  drawChannels();
  drawResult();
  modeNote();
}
function drawLibrary() {
  const list = $("modelList");
  list.replaceChildren();
  if (!library.length) {
    list.append(
      el(
        "div",
        "Import an RVC weight, search the catalog, or train your first voice.",
        "empty",
      ),
    );
    return;
  }
  for (const m of library) {
    const row = el("div", undefined, "model"),
      title = el("div");
    title.append(
      el("b", m.name),
      el(
        "small",
        (m.index ? "RVC · .pth + .index" : "RVC · .pth") + " · " + m.origin,
      ),
    );
    row.append(title, el("span", "Installed", "libraryname"));
    list.append(row);
  }
}
function drawChannels() {
  const list = $("channels"),
    menu = $("sampleChannel");
  list.replaceChildren();
  menu.replaceChildren(new Option("Choose a speaker track", ""));
  if (!channels.length)
    list.append(
      el(
        "div",
        "Separate a recording or add aligned WAVs to assign a different voice to each speaker.",
        "empty",
      ),
    );
  channels.forEach((c, i) => {
    const row = el("div", undefined, "track"),
      title = el("strong", "Speaker " + (i + 1));
    title.append(el("small", filename(c.path)));
    title.title = c.path;
    const select = el("select");
    select.setAttribute("aria-label", "Speaker " + (i + 1) + " voice model");
    select.add(new Option("Keep original voice", ""));
    for (const model of library) select.add(new Option(model.name, model.id));
    select.value = c.model || "";
    select.onchange = () => {
      c.model = select.value;
      saveSoon();
      drawChannels();
    };
    const player = el("div", undefined, "full");
    row.append(
      title,
      select,
      btn("Listen", () => preview(player, c.path), "compact"),
      btn(
        "Remove",
        () => {
          channels.splice(i, 1);
          report = null;
          drawChannels();
          saveSoon();
        },
        "compact",
      ),
      player,
    );
    if (c.model) {
      const audition = auditionControls(
        c,
        () => c.path,
        () => c.model,
        "track:" + c.path,
      );
      const tuning = voiceTuner(c, c.model, () => {
        saveSoon();
        audition.updateStatus();
      });
      const tools = el("div", null, "full trackTools");
      tools.append(tuning, audition);
      row.append(tools);
    }
    list.append(row);
    menu.add(
      new Option("Speaker " + (i + 1) + " · " + filename(c.path), c.path),
    );
  });
  const area = $("review");
  area.replaceChildren();
  if (report?.anchors?.length) {
    const d = el("details");
    d.append(el("summary", "Reference voices and sections to review"));
    const ranges = el("select"),
      player = el("div", undefined, "reviewPlayer");
    ranges.id = "reviewRange";
    const label = el("label", "Passage to audition");
    label.htmlFor = ranges.id;
    const sections = [];
    function clock(seconds) {
      const t = Math.floor(seconds);
      return [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60]
        .map((v, i) => (i ? String(v).padStart(2, "0") : String(v)))
        .join(":");
    }
    function add(group, speaker, start, end) {
      if (!channels[speaker - 1]) return;
      const title =
        "Speaker " + speaker + " · " + clock(start) + "–" + clock(end);
      group.append(new Option(title, String(sections.length)));
      sections.push({ path: channels[speaker - 1].path, start, end });
    }
    const refs = el("optgroup");
    refs.label = "Reference passages";
    report.anchors.forEach(([a, b], i) => add(refs, i + 1, a, b));
    ranges.append(refs);
    if (report.review?.length) {
      d.append(
        el(
          "p",
          report.review.length +
            (report.review.length === 1
              ? " time range needs"
              : " time ranges need") +
            " a listening check.",
          "warn",
        ),
      );
      const flagged = el("optgroup");
      flagged.label = "Ranges to review";
      for (const x of report.review)
        for (const speaker of x.people) add(flagged, speaker, x.start, x.end);
      ranges.append(flagged);
    }
    const controls = el("div", undefined, "path");
    controls.append(
      ranges,
      btn(
        "Play passage",
        () => {
          const clip = sections[Number(ranges.value)];
          if (!clip) return;
          const a = audio(clip.path);
          a.preload = "metadata";
          a.src += "#t=" + clip.start + "," + clip.end;
          a.addEventListener("timeupdate", () => {
            if (a.currentTime >= clip.end && !a.paused) a.pause();
          });
          player.replaceChildren(a);
          a.play().catch(() =>
            note("Use the audio player to listen to this passage."),
          );
        },
        "compact",
      ),
    );
    d.append(label, controls, player);
    if (folder)
      d.append(
        btn(
          "Show original tracks",
          () => api("folder", { path: folder }),
          "compact",
        ),
      );
    area.append(d);
  }
}
function drawResult() {
  const out = $("outputs");
  out.replaceChildren();
  if (!rendered?.mix) return;
  const box = el("div", undefined, "result");
  box.append(
    el("h3", "Final mix"),
    audio(rendered.mix),
    btn(
      "Show exported WAVs",
      () => api("folder", { path: rendered.folder }),
      "compact",
    ),
  );
  const d = el("details");
  d.append(el("summary", "Audition individual tracks"));
  (rendered.tracks || []).forEach((p, i) => {
    d.append(el("p", "Speaker " + (i + 1)), audio(p));
  });
  box.append(d);
  out.append(box);
}
function modeNote() {
  const isPix = $("mode").value === "pixit";
  $("privateModel").hidden = !isPix;
  $("methodNote").textContent = isPix
    ? "Separates overlapping talkers acoustically. Dense overlap can leave bleed between tracks."
    : "Detects speaker turns. Simultaneous voices may appear together on the active tracks.";
}
function pathList() {
  if (!samples().length)
    throw Error("Add at least one recording of the same speaker.");
  return samples();
}
let recording = null;
let savingRecording = false;
async function toggleMic() {
  if (savingRecording) return;
  if (recording && recording.state !== "inactive") {
    recording.stop();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
    throw Error(
      "This browser cannot record from the microphone. Add an audio file instead.",
    );
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mime = [
    "audio/webm;codecs=opus",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ].find((x) => MediaRecorder.isTypeSupported(x));
  const chunks = [];
  let recorder;
  try {
    recorder = mime
      ? new MediaRecorder(stream, { mimeType: mime })
      : new MediaRecorder(stream);
  } catch (e) {
    stream.getTracks().forEach((x) => x.stop());
    throw e;
  }
  recording = recorder;
  const started = Date.now();
  $("recordMic").textContent = "Finish recording";
  const update = () => {
    $("micStatus").textContent =
      "Recording · " + Math.floor((Date.now() - started) / 1000) + " s";
  };
  update();
  const timer = setInterval(update, 500);
  recorder.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data);
  };
  recorder.onstop = () =>
    guard(async () => {
      savingRecording = true;
      clearInterval(timer);
      stream.getTracks().forEach((x) => x.stop());
      $("recordMic").disabled = true;
      try {
        const type = recorder.mimeType || mime || "audio/webm";
        const ext = type.includes("mp4")
          ? "m4a"
          : type.includes("ogg")
            ? "ogg"
            : type.includes("wav")
              ? "wav"
              : "webm";
        $("micStatus").textContent = "Saving the local recording…";
        const body = new Blob(chunks, { type });
        const response = await fetch("/api/microphone?ext=" + ext, {
          method: "POST",
          headers: { "X-Voice-Map": token, "Content-Type": type },
          body,
        });
        const data = await response.json();
        if (!response.ok)
          throw Error(data.error || "Could not save this take.");
        uniqueSamples([data.path]);
        await save();
        preview($("micPreview"), data.path);
        $("micStatus").textContent = "Added to training recordings";
      } finally {
        recording = null;
        savingRecording = false;
        $("recordMic").disabled = false;
        $("recordMic").textContent = "Record microphone";
      }
    });
  recorder.start(1000);
}
window.addEventListener("beforeunload", (event) => {
  if (recording || savingRecording) {
    event.preventDefault();
    event.returnValue = "";
  }
});
function uniqueSamples(add) {
  $("samples").value = [...new Set([...samples(), ...add])].join("\n");
  saveSoon();
}
async function launch(action, extra = {}) {
  if (active)
    throw Error("Another job is running. Open Activity for progress.");
  clearTimeout(saveTimer);
  await save();
  const r = await api("job", { action, project, ...extra });
  active = r.id;
  setBusy(true);
  $("jobStatus").textContent = "Running";
  $("log").textContent = "Starting job…";
  if (!["search", "detail"].includes(action)) showJobs();
  await poll();
}
function setBusy(on) {
  for (const id of [
    "splitDo",
    "render",
    "searchDo",
    "trainDo",
    "importDo",
    "collectDo",
    "prodRun",
  ])
    $(id).disabled = on;
  $("stop").hidden = !on;
  $("jobTab").classList.toggle("busy", on);
  $("jobTab").textContent = on ? "Working" : "Activity";
}
function drawHits(rows) {
  const out = $("hits");
  out.replaceChildren();
  $("assetList").replaceChildren();
  detail = null;
  if (!rows.length) {
    out.append(
      el("p", "No compatible files found. Try a model name or search for RVC."),
    );
    return;
  }
  for (const row of rows) {
    const bar = el("div", undefined, "hit"),
      name = el("div");
    name.append(
      el("b", row.repo),
      el("small", row.license + " · " + row.downloads + " downloads"),
    );
    const barBtns = el("div", undefined, "btns");
    barBtns.append(
      link("Model card", row.url),
      btn("Files", () => launch("detail", { repo: row.repo }), "compact"),
    );
    bar.append(name, barBtns);
    out.append(bar);
  }
}
function drawAssets(v) {
  detail = v;
  const area = $("assetList");
  area.replaceChildren();
  const pane = el("div", undefined, "inset");
  pane.append(el("h3", v.repo));
  const weights = v.files.filter((x) => /\.(pth|zip)$/i.test(x)),
    indexes = v.files.filter((x) => /\.index$/i.test(x));
  if (!weights.length) {
    pane.append(
      el(
        "p",
        "No RVC weight or compatible archive is listed in this repository.",
      ),
    );
  } else {
    const file = el("select"),
      idx = el("select");
    file.setAttribute("aria-label", "Weight to download");
    idx.setAttribute("aria-label", "Matching retrieval index");
    weights.forEach((x) => file.add(new Option(x, x)));
    idx.add(new Option("No index", ""));
    indexes.forEach((x) => idx.add(new Option(x, x)));
    pane.append(
      el("p", "Review the examples and usage terms on the model card."),
      file,
      idx,
      btn(
        "Download selected model",
        () =>
          launch("download", {
            repo: v.repo,
            revision: v.revision,
            file: file.value,
            index: idx.value,
          }),
        "primary",
      ),
    );
  }
  area.append(pane);
  area.scrollIntoView({ block: "center" });
}
async function complete(j) {
  const r = j.result || {};
  if (j.phase !== "done") {
    if (j.phase === "error") {
      note(
        j.logs.findLast?.((x) => x.startsWith("Operation failed")) ||
          j.logs.at(-1) ||
          "The job failed.",
        true,
      );
      showJobs();
    } else if (j.phase === "cancelled") {
      note(
        "Job stopped. Run it again with the same inputs to reuse completed work.",
      );
    }
    return;
  }
  if (j.action === "recipe") {
    if (r.goal === "preview") {
      showVoicePreview(r);
      $("jobs").hidden = true;
    } else {
      productionDone(r);
      await refresh();
    }
  } else if (j.action === "split" || j.action === "pixit") {
    channels = r.tracks.map((path) => ({ path, model: "", pitch: 0 }));
    report = r.report;
    folder = r.folder;
    rendered = null;
    drawChannels();
    drawResult();
    note(
      "Speaker tracks are ready. Audition each one and choose its target voice.",
    );
    $("jobs").hidden = true;
  } else if (j.action === "map" || j.action === "mix") {
    rendered = r;
    drawResult();
    note("Your individual WAVs and final mix are ready.");
    $("jobs").hidden = true;
  } else if (j.action === "search") {
    drawHits(r.hits);
    $("jobs").hidden = true;
  } else if (j.action === "detail") {
    drawAssets(r);
    $("jobs").hidden = true;
  } else if (j.action === "collect") {
    const box = $("dataset");
    box.replaceChildren(
      el("p", r.clips + " clips · " + r.seconds + " seconds"),
      btn("Show clips", () => api("folder", { path: r.folder }), "compact"),
    );
    note("Training clips are ready.");
    $("jobs").hidden = true;
  } else if (["download", "import", "train"].includes(j.action)) {
    await refresh();
    note(
      (r.models || []).map((x) => x.name).join(", ") +
        " added to your library. It is now available in the track voice menus.",
    );
    if (j.action === "train")
      $("trained").replaceChildren(
        el("p", r.weight, "pathhint"),
        btn(
          "Show model files",
          () => api("folder", { path: r.folder }),
          "compact",
        ),
      );
    $("jobs").hidden = true;
  }
  await save();
}
async function poll() {
  clearTimeout(timer);
  try {
    const j = await api("status");
    const running = ["running", "stopping"].includes(j.phase);
    active = running ? j.id : 0;
    setBusy(running);
    $("jobStatus").textContent =
      {
        idle: "Ready",
        running: "Running",
        done: "Complete",
        error: "Error",
        stopping: "Stopping",
        cancelled: "Stopped",
      }[j.phase] || j.phase;
    const log = $("log"),
      isEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    const txt = j.logs.join("\n") || "No activity yet.";
    if (log.textContent !== txt) {
      log.textContent = txt;
      if (isEnd) log.scrollTop = log.scrollHeight;
    }
    if (!running && j.id && handled !== j.id) {
      handled = j.id;
      await complete(j);
    }
  } catch (e) {
    if (!$("appOffline")) note(e.message, true);
  } finally {
    timer = setTimeout(() => guard(poll), active ? 850 : 2400);
  }
}
function on(id, fn) {
  $(id).onclick = () => guard(fn);
}
window.addEventListener("DOMContentLoaded", () =>
  guard(async () => {
    for (const b of document.querySelectorAll("[data-page]"))
      b.onclick = () => go(b.dataset.page);
    for (const id of formIds) $(id).addEventListener("input", saveSoon);
    $("mode").addEventListener("change", modeNote);
    on("chooseProject", async () => {
      const [p] = await pick("folder");
      if (p) {
        project = p;
        $("chooseProject").title = p;
        await save();
        note("Project folder · " + p);
      }
    });
    on("pickSource", () => pickInto("source"));
    on("sourceListen", () => {
      if (!$("source").value.trim()) throw Error("Choose a recording first.");
      preview($("sourcePlayer"), $("source").value.trim());
    });
    on("splitDo", () => {
      if (!$("source").value.trim()) throw Error("Choose a source recording.");
      return launch($("mode").value, {
        source: $("source").value.trim(),
        count: Number($("count").value),
        anchors: $("anchors").value,
        token: $("token").value,
      });
    });
    on("addTracks", async () => {
      for (const path of await pick("files")) {
        if (!channels.some((c) => c.path === path))
          channels.push({ path, model: "", pitch: 0 });
      }
      drawChannels();
      saveSoon();
    });
    on("render", () => {
      if (!channels.length)
        throw Error("Separate speakers or add aligned WAVs first.");
      return launch(channels.some((c) => c.model) ? "map" : "mix", {
        channels,
      });
    });
    on("pickWeight", () => pickInto("weight"));
    on("pickIndex", () => pickInto("index"));
    on("importDo", () => {
      if (!$("weight").value.trim()) throw Error("Choose an RVC .pth file.");
      return launch("import", {
        weight: $("weight").value.trim(),
        index: $("index").value.trim(),
      });
    });
    on("searchDo", () => launch("search", { query: $("query").value }));
    $("query").onkeydown = (e) => {
      if (e.key === "Enter" && !active)
        guard(() => launch("search", { query: $("query").value }));
    };
    on("recordMic", toggleMic);
    on("pickSamples", async () => uniqueSamples(await pick("files")));
    on("useChannel", () => {
      if ($("sampleChannel").value) uniqueSamples([$("sampleChannel").value]);
    });
    on("collectDo", () => launch("collect", { samples: pathList() }));
    on("trainDo", () => {
      if (!$("modelName").value.trim()) throw Error("Enter a model name.");
      return launch("train", {
        samples: pathList(),
        name: $("modelName").value.trim(),
        epochs: Number($("epochs").value),
        batch: Number($("batch").value),
      });
    });
    on("jobTab", showJobs);
    on("closeJobs", () => {
      $("jobs").hidden = true;
    });
    on("stop", () => api("stop", {}));
    on("quit", async () => {
      if (recording || savingRecording)
        throw Error("Finish the microphone recording first.");
      await save();
      await api("quit", {});
      clearTimeout(timer);
      document.body.replaceChildren(
        el("main", "Voice Map has closed. You can close this tab."),
      );
    });
    await refresh();
    const view = new URLSearchParams(location.search).get("view");
    if (["voice", "restore", "narrate", "vocals", "music", "midi"].includes(view)) enterGoal(view);
    else if (["home", "studio", "training", "models", "hardware"].includes(view)) go(view);
    await poll();
  }),
);
