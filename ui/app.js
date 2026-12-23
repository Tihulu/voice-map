"use strict";
const $ = (id) => document.getElementById(id);
const token =
  location.hash.slice(1) || sessionStorage.getItem("voice-map-key") || "";
if (token) {
  sessionStorage.setItem("voice-map-key", token);
  history.replaceState(null, "", location.pathname);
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
let page = "studio",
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
    throw Error(
      msg || "Voice Map oturumuna erişilemedi. Uygulamayı yeniden aç.",
    );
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
  await api("save", { project, channels, report, rendered, fields, folder });
}
function go(name) {
  if (name !== page) $("msg").hidden = true;
  page = name;
  for (const p of document.querySelectorAll(".page")) p.hidden = p.id !== name;
  for (const b of document.querySelectorAll("[data-page]"))
    b.classList.toggle("selected", b.dataset.page === name);
}
function showJobs() {
  $("jobs").hidden = false;
}
function audio(p) {
  const a = el("audio", undefined, "player");
  a.controls = true;
  a.preload = "none";
  a.src =
    "/audio?key=" +
    encodeURIComponent(token) +
    "&path=" +
    encodeURIComponent(p);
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
        "Henüz model yok. Bir .pth dosyası ekle, model ara veya kendi ses modelini eğit.",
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
    row.append(title, el("span", "Yüklü", "libraryname"));
    list.append(row);
  }
}
function drawChannels() {
  const list = $("channels"),
    menu = $("sampleChannel");
  list.replaceChildren();
  menu.replaceChildren(new Option("Konuşmacı kanalını seç", ""));
  if (!channels.length)
    list.append(
      el(
        "div",
        "Ayırma tamamlandığında kanallar burada görünür. Elinde ayrı WAV dosyaları varsa aşağıdan ekleyebilirsin.",
        "empty",
      ),
    );
  channels.forEach((c, i) => {
    const row = el("div", undefined, "track"),
      title = el("strong", "Kişi " + (i + 1));
    title.append(el("small", filename(c.path)));
    title.title = c.path;
    const select = el("select");
    select.setAttribute("aria-label", "Kişi " + (i + 1) + " ses modeli");
    select.add(new Option("Orijinal sesi koru", ""));
    for (const model of library) select.add(new Option(model.name, model.id));
    select.value = c.model || "";
    select.onchange = () => {
      c.model = select.value;
      saveSoon();
    };
    const pitch = el("input");
    pitch.type = "number";
    pitch.min = "-24";
    pitch.max = "24";
    pitch.value = c.pitch || 0;
    pitch.title = "Perde (yarım ses)";
    pitch.setAttribute("aria-label", "Kişi " + (i + 1) + " perde (yarım ses)");
    pitch.onchange = () => {
      c.pitch = Number(pitch.value);
      saveSoon();
    };
    const player = el("div", undefined, "full");
    row.append(
      title,
      select,
      pitch,
      btn("Dinle", () => preview(player, c.path), "compact"),
      btn(
        "Kaldır",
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
    list.append(row);
    menu.add(new Option("Kişi " + (i + 1) + " · " + filename(c.path), c.path));
  });
  const area = $("review");
  area.replaceChildren();
  if (report?.anchors?.length) {
    const d = el("details");
    d.append(el("summary", "Kişi örnekleri ve kontrol edilecek bölümler"));
    report.anchors.forEach((a, i) =>
      d.append(
        el(
          "p",
          "Kişi " +
            (i + 1) +
            " · " +
            a.map((t) => t.toFixed(1)).join("–") +
            " sn",
        ),
      ),
    );
    if (report.review?.length) {
      for (const x of report.review)
        d.append(
          el(
            "p",
            x.start.toFixed(1) +
              "–" +
              x.end.toFixed(1) +
              " sn · Eşlemeyi dinle: kişi " +
              x.people.join(", "),
            "warn",
          ),
        );
    }
    if (folder)
      d.append(
        btn(
          "Kaynak kanalların klasörünü aç",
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
    el("h3", "Son karışım"),
    audio(rendered.mix),
    btn(
      "WAV dosyalarını göster",
      () => api("folder", { path: rendered.folder }),
      "compact",
    ),
  );
  const d = el("details");
  d.append(el("summary", "Dönüşen kanalları ayrı dinle"));
  (rendered.tracks || []).forEach((p, i) => {
    d.append(el("p", "Kişi " + (i + 1)), audio(p));
  });
  box.append(d);
  out.append(box);
}
function modeNote() {
  const isPix = $("mode").value === "pixit";
  $("privateModel").hidden = !isPix;
  $("methodNote").textContent = isPix
    ? "PixIT sesleri üst üste geldiklerinde de ayırmayı dener. Yoğun çakışmalarda kanallara başka bir ses sızabilir."
    : "Kimin ne zaman konuştuğunu bulur. Aynı anda konuşanların karışık sesi ilgili kanallarda duyulabilir.";
}
function pathList() {
  if (!samples().length)
    throw Error("Eğitim için tek kişiye ait en az bir kayıt ekle.");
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
      "Bu tarayıcı mikrofonla kaydı desteklemiyor. Bir ses dosyası ekleyebilirsin.",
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
  $("recordMic").textContent = "Kaydı bitir";
  const update = () => {
    $("micStatus").textContent =
      "Kayıtta · " + Math.floor((Date.now() - started) / 1000) + " sn";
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
        $("micStatus").textContent = "Yerel kayıt kaydediliyor…";
        const body = new Blob(chunks, { type });
        const response = await fetch("/api/microphone?ext=" + ext, {
          method: "POST",
          headers: { "X-Voice-Map": token, "Content-Type": type },
          body,
        });
        const data = await response.json();
        if (!response.ok) throw Error(data.error || "Kayıt yazılamadı.");
        uniqueSamples([data.path]);
        await save();
        preview($("micPreview"), data.path);
        $("micStatus").textContent = "Eğitim kayıtlarına eklendi";
      } finally {
        recording = null;
        savingRecording = false;
        $("recordMic").disabled = false;
        $("recordMic").textContent = "Mikrofondan örnek kaydet";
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
  if (active) throw Error("Bir işlem sürüyor. Günlükten takip edebilirsin.");
  clearTimeout(saveTimer);
  await save();
  const r = await api("job", { action, project, ...extra });
  active = r.id;
  setBusy(true);
  $("jobStatus").textContent = "Çalışıyor";
  $("log").textContent = "İşlem başlatıldı…";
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
  ])
    $(id).disabled = on;
  $("stop").hidden = !on;
  $("jobTab").classList.toggle("busy", on);
  $("jobTab").textContent = on ? "İşlem sürüyor" : "İşlem günlüğü";
}
function drawHits(rows) {
  const out = $("hits");
  out.replaceChildren();
  $("assetList").replaceChildren();
  detail = null;
  if (!rows.length) {
    out.append(
      el(
        "p",
        "Uyumlu dosya bulunamadı. Model adıyla veya RVC yazarak tekrar ara.",
      ),
    );
    return;
  }
  for (const row of rows) {
    const bar = el("div", undefined, "hit"),
      name = el("div");
    name.append(
      el("b", row.repo),
      el("small", row.license + " · " + row.downloads + " indirme"),
    );
    const barBtns = el("div", undefined, "btns");
    barBtns.append(
      link("Model kartı", row.url),
      btn("Dosyalar", () => launch("detail", { repo: row.repo }), "compact"),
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
    pane.append(el("p", "Bu depoda RVC .pth veya .zip dosyası görünmüyor."));
  } else {
    const file = el("select"),
      idx = el("select");
    file.setAttribute("aria-label", "İndirilecek ağırlık");
    idx.setAttribute("aria-label", "Aynı modelin indeksi");
    weights.forEach((x) => file.add(new Option(x, x)));
    idx.add(new Option("İndeks kullanma", ""));
    indexes.forEach((x) => idx.add(new Option(x, x)));
    pane.append(
      el("p", "Model kartındaki örnekleri ve kullanım koşullarını kontrol et."),
      file,
      idx,
      btn(
        "Seçilen modeli indir",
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
        j.logs.findLast?.((x) => x.startsWith("İşlem tamamlanamadı")) ||
          j.logs.at(-1) ||
          "İşlem başarısız.",
        true,
      );
      showJobs();
    } else if (j.phase === "cancelled") {
      note("İşlem durduruldu. Aynı girdilerle yeniden başlatabilirsin.");
    }
    return;
  }
  if (j.action === "split" || j.action === "pixit") {
    channels = r.tracks.map((path) => ({ path, model: "", pitch: 0 }));
    report = r.report;
    folder = r.folder;
    rendered = null;
    drawChannels();
    drawResult();
    note("Kişi kanalları hazır. Her kanalı dinleyip hedef modelini seç.");
    $("jobs").hidden = true;
  } else if (j.action === "map" || j.action === "mix") {
    rendered = r;
    drawResult();
    note("Kişi kanalları ve karisim.wav hazır.");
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
      el("p", r.clips + " kesit · " + r.seconds + " saniye"),
      btn(
        "Kesitleri göster",
        () => api("folder", { path: r.folder }),
        "compact",
      ),
    );
    note("Tek kişilik konuşma kesitleri hazır.");
    $("jobs").hidden = true;
  } else if (["download", "import", "train"].includes(j.action)) {
    await refresh();
    note(
      (r.models || []).map((x) => x.name).join(", ") +
        " kütüphaneye eklendi. Stüdyodaki kanal menüsünden seçebilirsin.",
    );
    if (j.action === "train")
      $("trained").replaceChildren(
        el("p", r.weight, "pathhint"),
        btn(
          "Model dosyalarını göster",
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
        idle: "Hazır",
        running: "Çalışıyor",
        done: "Tamamlandı",
        error: "Hata",
        stopping: "Durduruluyor",
        cancelled: "Durduruldu",
      }[j.phase] || j.phase;
    const log = $("log"),
      isEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    const txt = j.logs.join("\n") || "Henüz işlem yok.";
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
        note("Proje klasörü · " + p);
      }
    });
    on("pickSource", () => pickInto("source"));
    on("sourceListen", () => {
      if (!$("source").value.trim()) throw Error("Önce kaydı seç.");
      preview($("sourcePlayer"), $("source").value.trim());
    });
    on("splitDo", () => {
      if (!$("source").value.trim()) throw Error("Bir kaynak kayıt seç.");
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
        throw Error("Önce kişi kanallarını oluştur veya WAV ekle.");
      return launch(channels.some((c) => c.model) ? "map" : "mix", {
        channels,
      });
    });
    on("pickWeight", () => pickInto("weight"));
    on("pickIndex", () => pickInto("index"));
    on("importDo", () => {
      if (!$("weight").value.trim()) throw Error("Bir RVC .pth dosyası seç.");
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
      if (!$("modelName").value.trim()) throw Error("Model için bir isim yaz.");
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
        throw Error("Önce mikrofon kaydını bitir.");
      await save();
      await api("quit", {});
      clearTimeout(timer);
      document.body.replaceChildren(
        el("main", "Voice Map kapatıldı. Bu sekmeyi kapatabilirsin."),
      );
    });
    await refresh();
    await poll();
  }),
);
