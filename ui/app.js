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
  projectId = "",
  sharedProject = false,
  projectUnavailable = false,
  defaultProject = "",
  channels = [],
  library = [],
  report = null,
  rendered = null,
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
    const error = Error(msg || "Cannot reach this Voice Map session. Reopen the app.");
    error.status = response.status;
    throw error;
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
    projectId,
    sharedProject,
    channels,
    report,
    rendered,
    fields,
    folder,
    production: productionSnapshot(),
  });
}
function go(name) {
  if (name !== "production" || goal !== "music") {
    if (musicDesk?.recording()) {
      note("Finish the recording in Music production before switching tools.", true);
      return false;
    }
    musicDesk?.pause();
  }
  window.scrollTo(0,0);
  if (name !== page) $("msg").hidden = true;
  page = name;
  for (const b of document.querySelectorAll("nav [data-goal]"))
    b.classList.remove("selected");
  if (name === "hardware") guard(showCompute);
  if (name === "market") guard(openMarket);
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
function setProject(entry, shared) {
  project = entry.project;
  projectId = entry.projectId || "";
  sharedProject = shared;
  projectUnavailable = entry.available === false;
  const picker = $("chooseProject");
  picker.classList.toggle("warn", projectUnavailable);
  const label = (projectUnavailable ? "Reconnect · " : "Save to · ") + filename(project);
  picker.querySelector("span").textContent = label;
  picker.setAttribute("aria-label", "Project folder · " + label);
  picker.title = (projectUnavailable ? "Reconnect the original drive or choose another folder" :
    "Choose a drive or folder for new renders and project exports") + "\n" + project;
}
async function syncProject(choose = false) {
  const desktop = window.voiceMapProject;
  if (!defaultProject) return;
  if (desktop) {
    const entry = await (choose ? desktop.choose() : desktop.info());
    if (entry) return setProject(entry, true);
    if (sharedProject) return setProject({project:defaultProject}, false);
  }
  // An existing marker makes this a check only. Never create a marker on
  // a replacement disk while restoring a standalone Production session.
  if (projectId) {
    const previous = outputLocation();
    const available = await api("project", previous).then(() => true, () => false);
    if (project === previous.project && projectId === previous.projectId)
      setProject({...previous, available}, false);
  }
}
// Take the destination snapshot before the first await. Jobs already in the
// queue keep their original folder and marker, checked again by the engine.
function outputLocation() {
  return {project, ...(projectId ? {projectId} : {})};
}
async function verifiedProject(target = outputLocation()) {
  if (!target.project) throw Error("Choose a project folder first.");
  if (target.project === project && (target.projectId || "") === projectId) {
    await syncProject();
    if (target.project !== project || (target.projectId || "") !== projectId)
      throw Error("The output folder changed. Check Save to and try again.");
    if (projectUnavailable)
      throw Error("Reconnect the original drive or choose another output folder.");
  }
  return target;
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
  const firstOpen = !project;
  if (firstOpen) {
    const prev = s.saved || {};
    restoreProduction(prev.production);
    defaultProject = s.project;
    // Keep an older, separately chosen Production folder until the user
    // explicitly selects an export destination in either desktop window.
    setProject(prev.project && (!prev.sharedProject || !window.voiceMapProject) ? prev : {project:s.project}, false);
    await syncProject();
    channels = prev.channels || [];
    report = prev.report || null;
    rendered = prev.rendered || null;
    folder = prev.folder || "";
    for (const [id, v] of Object.entries(prev.fields || {})) {
      if (formIds.includes(id)) $(id).value = v;
    }
  }
  drawLibrary();
  if (firstOpen) {
    drawChannels();
    drawResult();
    modeNote();
  } else {
    // Installing a voice must not rebuild another workspace's audio players
    // or interrupt an edit to a routing or narration setting.
    for (const select of document.querySelectorAll(
      '#channels [data-model-picker], #p_target, select[data-role-setting="target"]',
    )) {
      const selected = select.value;
      const known = new Set(Array.from(select.options, o => o.value));
      for (const model of library)
        if (!known.has(model.id)) select.add(new Option(model.name, model.id));
      select.value = selected;
    }
  }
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
    select.dataset.modelPicker = "";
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
  if (window.productionBusy()) {
    event.preventDefault();
    event.returnValue = "";
  }
});
function uniqueSamples(add) {
  $("samples").value = [...new Set([...samples(), ...add])].join("\n");
  saveSoon();
}
// Production and the mixer share one native model process. Queue settings
// in this window only, without saving credentials or pending jobs to disk.
const waiting = [];
let current = null, polling = false, pollAgain = false, otherActive = false;
window.productionBusy = () =>
  !!(recording || savingRecording || current || waiting.length || musicDesk?.busy());
function jobName(action, args = {}) {
  const name = {
    split: "Separate speakers", pixit: "Separate overlap", map: "Voice mapping",
    mix: "Mix", collect: "Prepare clips", train: "Train voice", import: "Import voice",
    market: "AI Market", lyrics: "AI lyrics",
    download: "Download voice", search: "Model search", detail: "Model files",
    recipe: args.goal === "preview" ? "Voice preview" : studioWorkflows[args.goal]?.[0],
  }[action] || "Production";
  const label = args.source || args.name || args.query || args.repo || args.weight;
  return label ? name + " · " + filename(label) : name;
}
function drawQueue() {
  const total = waiting.length + (current || otherActive ? 1 : 0);
  $("jobTab").classList.toggle("busy", !!total);
  $("jobTab").textContent = total ? "Activity · " + total : "Activity";
  $("stop").hidden = !current?.id;
  $("stop").disabled = !!current?.stopping;
  const list = $("waitingJobs");
  list.replaceChildren();
  if (waiting.length) list.append(el("h3", "Queued · " + waiting.length));
  for (const item of waiting) {
    const row = el("div", null, "jobRow");
    row.append(el("span", item.name), btn("Cancel", () => {
      const index = waiting.indexOf(item);
      if (index >= 0) {
        waiting.splice(index, 1);
        item.completion?.reject(Error(item.name + " cancelled in Activity."));
      }
      drawQueue();
    }, "compact"));
    list.append(row);
  }
}
function launch(action, extra = {}, completion = null) {
  const item = {
    completion,
    name: completion?.name || jobName(action, extra),
    request: structuredClone({ action, ...extra, ...outputLocation() }),
    // Keep the destination local to this renderer. A recovered job has
    // no trusted arrangement and must leave its files for manual import.
    musicSession: extra.goal === "music" && !completion ? musicDesk?.sessionId() : undefined,
    channels: JSON.stringify(channels),
  };
  waiting.push(item);
  drawQueue();
  if (current || otherActive || waiting.length > 1)
    note("Queued · " + item.name + ". Manage waiting jobs in Activity.");
  else note("Starting · " + item.name + ". You can keep working.");
  return poll();
}
function applySplit(r) {
  channels = r.tracks.map((path) => ({ path, model: "", pitch: 0 }));
  report = r.report;
  folder = r.folder;
  rendered = null;
  drawChannels();
  drawResult();
}
function remember(item, j, error) {
  if (item.completion) {
    if (j.phase === "done") item.completion.resolve(j.result);
    else item.completion.reject(Error(error || item.name + " stopped."));
  }
  const list = $("recentJobs"), row = el("div", null, "jobRow");
  const phase = error ? "Failed" : j.phase === "done" ? "Done" : "Stopped";
  const r = j.result;
  row.append(el("span", phase + " · " + item.name + (error ? " · " + error : "")));
  if (j.phase === "done" && r) {
    if (j.action==="lyrics" && r.lyrics) row.append(btn("Review lyrics",()=>reviewLyrics(r),"compact"));
    if (r.folder) row.append(btn("Show files", () => api("folder", {path:r.folder}), "compact"));
    if (["split", "pixit"].includes(j.action))
      row.append(btn("Use tracks", () => {
        if (channels.length && !confirm("Replace the current speaker tracks?")) return;
        applySplit(r);
        go("studio");
        $("jobs").hidden = true;
        saveSoon();
      }, "compact"));
  }
  list.prepend(row);
  while (list.childElementCount > 12) list.lastChild.remove();
  $("recentActivity").hidden = false;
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
  if (page === "models") area.scrollIntoView({ block: "nearest" });
}
async function complete(j, item) {
  const r = j.result || {};
  const error = j.phase === "error" ?
    (j.logs.findLast?.((x) => x.startsWith("Operation failed")) ||
      j.logs.at(-1) || "The job failed.") : "";
  remember(item, j, error);
  if (j.phase !== "done") {
    note(error || "Job stopped.", !!error);
    return;
  }
  if (item.completion) {
    note(item.completion.ready);
    return;
  }
  const changed = item.request.project !== project ||
    item.channels !== JSON.stringify(channels);
  if (j.action === "recipe") {
    if (r.goal === "preview") showVoicePreview(r);
    else {
      // Placing takes runs on the editor queue. Free the native slot now.
      productionDone(r, item);
      if (r.goal === "vocals" && item.request.mode === "learn") await refresh();
    }
  } else if (j.action === "split" || j.action === "pixit") {
    if (changed || item.request.source !== $("source").value.trim())
      note("Speaker tracks are ready in Activity. Your current tracks are unchanged.");
    else {
      applySplit(r);
      note("Speaker tracks are ready. Audition each one and choose its target voice.");
    }
  } else if (j.action === "map" || j.action === "mix") {
    if (changed) note("Earlier mix ready. Open Activity to show its files.");
    else {
      rendered = r;
      drawResult();
      note("Your individual WAVs and final mix are ready.");
    }
  } else if (j.action === "search") {
    drawHits(r.hits);
  } else if (j.action === "detail") {
    drawAssets(r);
  } else if (j.action === "collect") {
    const box = $("dataset");
    box.replaceChildren(
      el("p", r.clips + " clips · " + r.seconds + " seconds"),
      btn("Show clips", () => api("folder", { path: r.folder }), "compact"),
    );
    note("Training clips are ready.");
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
  }
  await save();
}
function showStatus(j) {
  const log = $("log"),
    isEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const txt = j.logs.join("\n") || "No activity yet.";
  if (log.textContent !== txt) {
    log.textContent = txt;
    if (isEnd) log.scrollTop = log.scrollHeight;
  }
  const state = {
    idle: "Ready", running: "Running", done: "Complete", error: "Error",
    stopping: "Stopping", cancelled: "Stopped",
  }[j.phase] || j.phase;
  const name = current?.name || (j.owner === "mixer" ? "Mixer render" : j.id ? jobName(j.action, j.result || {}) : "");
  const title = name ? state + " · " + name : state;
  if ($("jobStatus").textContent !== title) $("jobStatus").textContent = title;
}
async function advance() {
  // Always collect the exact job this window submitted. A mixer render
  // may already have taken over the native slot by the next poll.
  let j;
  try {
    j = await api(current?.id ? "status?id=" + current.id : "status");
  } catch (e) {
    if (e.status === 404 && current?.id) {
      remember(current, {}, e.message);
      current = null;
      drawQueue();
    }
    throw e;
  }
  const running = ["running", "stopping"].includes(j.phase);
  if (!current && running && j.owner !== "mixer") {
    // Reconnect after reopening the window. Unknown inputs cannot safely
    // replace a user's latest speaker edits.
    current = {id:j.id, name:jobName(j.action), request:{}};
  }
  const wasOther = otherActive;
  otherActive = running && !current;
  showStatus(j);
  if (running) {
    if (wasOther !== otherActive || (current && current.shownId !== j.id)) {
      if (current) current.shownId = j.id;
      drawQueue();
    }
    return;
  }
  if (current) {
    const item = current;
    try { await complete(j, item); }
    finally { current = null; drawQueue(); }
  } else if (wasOther) drawQueue();
  if (!waiting.length) return;
  const item = current = waiting.shift();
  drawQueue();
  $("jobStatus").textContent = "Starting · " + item.name;
  $("log").textContent = "Starting job…";
  try {
    clearTimeout(saveTimer);
    await save();
    if (["recipe","split","pixit","map","mix","collect","train","audition","dialogue","scene-export"].includes(item.request.action))
      await verifiedProject(item.request);
    if (item.completion?.signal?.aborted) { current = null; return; }
    const response = await api("job", item.request);
    item.id = response.id;
    if (item.completion?.signal?.aborted) $("stop").click();
    item.shownId = response.id;
    $("jobStatus").textContent = "Running · " + item.name;
  } catch (e) {
    current = null;
    // A competing native user can acquire the slot after our status check.
    if (e.message.startsWith("Another job is running") && !item.completion?.signal?.aborted) waiting.unshift(item);
    else {
      remember(item, {}, e.message);
      note(e.message, true);
      $("jobStatus").textContent = "Failed · " + item.name;
    }
  } finally { drawQueue(); }
}
async function poll() {
  if (polling) {
    pollAgain = true;
    return;
  }
  clearTimeout(timer);
  polling = true;
  try { await advance(); }
  catch (e) { note(e.message, true); }
  finally {
    polling = false;
    timer = setTimeout(poll, pollAgain ? 0 : current || otherActive || waiting.length ? 650 : 2400);
    pollAgain = false;
  }
}
window.navigateProduction = (view) => {
  if (Object.hasOwn(studioWorkflows, view)) enterGoal(view);
  else if (["home", "studio", "training", "models", "market", "hardware"].includes(view)) go(view);
};
function on(id, fn) {
  $(id).onclick = () => guard(fn);
}
window.addEventListener("DOMContentLoaded", () =>
  guard(async () => {
    for (const b of document.querySelectorAll("[data-page]"))
      b.onclick = () => go(b.dataset.page);
    for (const id of formIds) $(id).addEventListener("input", saveSoon);
    $("mode").addEventListener("change", modeNote);
    for (const event of ["focus","vm:project-change"])
      window.addEventListener(event, () => guard(() => syncProject()));
    on("chooseProject", async () => {
      if (window.voiceMapProject) await syncProject(true);
      else {
        const [p] = await pick("folder");
        if (!p) return;
        setProject(await api("project", {project:p}), false);
      }
      await save();
      await verifiedProject();
      note("New renders and exports · " + project);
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
      if (e.key === "Enter")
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
    on("stop", async () => {
      const item = current;
      if (!item?.id || item.stopping) return;
      item.stopping = true;
      $("stop").disabled = true;
      try { await api("stop", {id:item.id}); }
      catch (e) { item.stopping = false; drawQueue(); throw e; }
      finally { poll(); }
    });
    on("quit", async () => {
      if (recording || savingRecording)
        throw Error("Finish the microphone recording first.");
      if (current || waiting.length)
        throw Error("Finish or cancel the remaining jobs in Activity first.");
      await save();
      if (musicDesk?.busy())
        throw Error("Save the music arrangement and finish any recording or export first.");
      await api("quit", {});
      clearTimeout(timer);
      document.body.replaceChildren(
        el("main", "Voice Map has closed. You can close this tab."),
      );
    });
    await refresh();
    const view = new URLSearchParams(location.search).get("view");
    window.navigateProduction(view);
    await poll();
  }),
);
