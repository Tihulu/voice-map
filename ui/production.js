"use strict";
const studioWorkflows = {
  restore: [
    "Audio repair",
    "Clean dialogue or preserve the full bandwidth of a singing voice.",
    "Export cleaned audio",
  ],
  narrate: [
    "Script narration",
    "Read a script with a local neural voice. Optionally route the performance through an installed RVC model.",
    "Render narration",
  ],
  vocals: [
    "Vocal studio",
    "Start with a finished song. Voice Map separates the lead from the backing before replacing or learning the singer.",
    "Process vocal",
  ],
  music: [
    "Music production",
    "Generate original audio from a direction and lyrics, or work on an existing mix.",
    "Render music",
  ],
  midi: [
    "Audio to MIDI",
    "Transcribe pitched notes to a MIDI file and an editable timing table. A single instrument or solo vocal gives the clearest results.",
    "Transcribe notes",
  ],
};
let goal = "restore",
  productionDrafts = {},
  productionResults = {};
function productionSnapshot() {
  return {
    drafts: productionDrafts,
    results: productionResults,
    lastGoal: goal,
  };
}
function restoreProduction(saved) {
  if (!saved) return;
  productionDrafts = saved.drafts || {};
  productionResults = saved.results || {};
  if (studioWorkflows[saved.lastGoal]) goal = saved.lastGoal;
  drawRecent();
}
function field(label, id, kind, defaults, options, help) {
  const row = el("div", null, "formRow"),
    l = el("label", label);
  l.htmlFor = "p_" + id;
  row.append(l);
  let input;
  if (kind === "select") {
    input = el("select");
    for (const [v, t] of options) input.add(new Option(t, v));
  } else if (kind === "textarea") {
    input = el("textarea");
    input.rows = id === "text" || id === "lyrics" ? 5 : 3;
  } else {
    input = el("input");
    input.type = kind === "filePath" ? "text" : kind;
    if (kind === "number" && options) {
      [input.min, input.max, input.step] = options;
    }
  }
  input.id = "p_" + id;
  input.value = productionDrafts[goal][id] ?? defaults ?? "";
  if (kind === "filePath") {
    const wrap = el("div", null, "path");
    wrap.append(
      input,
      btn("Choose file", async () => {
        const [p] = await pick("file");
        if (p) {
          input.value = p;
          record();
        }
      }),
    );
    row.append(wrap);
  } else row.append(input);
  function record() {
    productionDrafts[goal][id] = input.value;
    saveSoon();
  }
  input.addEventListener("input", record);
  input.addEventListener("change", () => {
    record();
    if (id === "mode") drawProduction();
  });
  if (help) row.append(el("p", help, "hint"));
  return row;
}
function toggleField(label, id, initial = false) {
  const row = el("label", null, "checkLine"),
    i = el("input");
  i.type = "checkbox";
  i.id = "p_" + id;
  i.checked = productionDrafts[goal][id] ?? initial;
  i.onchange = () => {
    productionDrafts[goal][id] = i.checked;
    saveSoon();
  };
  row.append(i, document.createTextNode(label));
  return row;
}
function group(...elements) {
  const r = el("div", null, "formGrid");
  r.append(...elements);
  return r;
}
function advanced(...elements) {
  const d = el("details");
  d.append(el("summary", "Production settings"), ...elements);
  return d;
}
function sourceField() {
  return field("Source audio or video", "source", "filePath", "");
}
function targetField(required = false) {
  return field(
    "Output voice",
    "target",
    "select",
    "",
    [
      [
        "",
        required
          ? "Choose a voice from your library"
          : "Use the narrator’s own voice",
      ],
      ...library.map((m) => [m.id, m.name]),
    ],
    library.length
      ? ""
      : "Import a weight or train a voice in the Model library.",
  );
}
function enterGoal(name) {
  if (!studioWorkflows[name]) return;
  goal = name;
  go("production");
  drawProduction();
}
function drawProduction() {
  const cfg = studioWorkflows[goal],
    d = (productionDrafts[goal] ??= {});
  $("prodTitle").textContent = cfg[0];
  $("prodIntro").textContent = cfg[1];
  $("prodRun").textContent = cfg[2];
  const box = $("prodControls");
  box.replaceChildren();
  let fields = [];
  const choice = (items, def) => field("Task", "mode", "select", def, items);
  if (goal === "restore") {
    fields = [
      choice(
        [
          ["speech", "Reduce speech noise"],
          ["polish", "Polish a full-bandwidth vocal"],
        ],
        "speech",
      ),
      sourceField(),
      toggleField("Separate background music first", "removeMusic"),
      field("Noise reduction (0–1)", "strength", "number", 0.8, [0, 1, 0.05]),
    ];
  } else if (goal === "narrate") {
    fields = [
      field(
        "Script",
        "text",
        "textarea",
        "",
        null,
        "Punctuation and paragraph breaks guide the reading.",
      ),
      group(
        field("Narrator", "language", "select", "en", [
          ["en", "English · Lessac"],
          ["de", "German · Thorsten"],
          ["tr", "Turkish · Fettah"],
        ]),
        field("Reading speed", "speed", "number", 1, [0.6, 1.6, 0.05]),
      ),
      targetField(),
    ];
  } else if (goal === "vocals") {
    const mode = d.mode || "stems";
    fields = [
      choice(
        [
          ["stems", "Export lead vocal and backing"],
          ["replace", "Replace singer and rebuild the mix"],
          ["learn", "Train an RVC voice from the isolated singer"],
        ],
        "stems",
      ),
      sourceField(),
    ];
    if (mode === "replace")
      fields.push(
        targetField(true),
        advanced(
          group(
            field("Pitch (semitones)", "pitch", "number", 0, [-24, 24, 1]),
            field("Vocal gain (dB)", "gain", "number", 0, [-36, 12, 0.5]),
            field(
              "Vocal noise reduction",
              "strength",
              "number",
              0.55,
              [0, 1, 0.05],
            ),
          ),
        ),
      );
    if (mode === "learn")
      fields.push(
        field("New voice name", "name", "text", ""),
        advanced(
          group(
            field("Epochs", "epochs", "number", 100, [1, 1000, 1]),
            field("Batch size", "batch", "number", 4, [1, 16, 1]),
            field(
              "Vocal noise reduction",
              "strength",
              "number",
              0.55,
              [0, 1, 0.05],
            ),
          ),
        ),
      );
  } else if (goal === "music") {
    const mode = d.mode || "compose";
    fields = [
      choice(
        [
          ["compose", "Generate a new song"],
          ["layer", "Add an instrument track"],
          ["rework", "Revise a time range"],
          ["restyle", "Restyle a recording"],
          ["master", "Master a mix"],
        ],
        "compose",
      ),
    ];
    if (mode !== "compose") fields.push(sourceField());
    if (mode === "master") {
      fields.push(
        field(
          "Target loudness (LUFS)",
          "lufs",
          "number",
          -14,
          [-24, -8, 1],
          "Two-pass loudness measurement with a −1.2 dBTP ceiling.",
        ),
      );
    } else {
      fields.push(
        field(
          "Musical direction",
          "prompt",
          "textarea",
          "",
          null,
          "Describe the arrangement, genre, texture, and mood.",
        ),
      );
      if (mode === "layer")
        fields.push(
          field(
            "Instrument to add",
            "instrument",
            "select",
            "guitar",
            [
              "guitar",
              "bass",
              "drums",
              "keyboard",
              "strings",
              "percussion",
              "synth",
              "brass",
              "woodwinds",
              "vocals",
              "backing_vocals",
              "fx",
            ].map((x) => [x, x.replaceAll("_", " ")]),
          ),
        );
      if (mode === "rework")
        fields.push(
          group(
            field("Start (seconds)", "start", "number", 0, [0, 600, 0.1]),
            field("End (seconds)", "end", "number", 10, [0.1, 600, 0.1]),
          ),
        );
      if (mode === "compose" || mode === "restyle")
        fields.push(
          field(
            "Lyrics (optional)",
            "lyrics",
            "textarea",
            "",
            null,
            "Use [Verse] and [Chorus] for structure. Leave blank for instrumental music.",
          ),
        );
      const primary = [
        field("Tempo (BPM)", "bpm", "number", 100, [30, 300, 1]),
        field("Key", "key", "text", "C major"),
      ];
      if (mode === "compose")
        primary.push(
          field("Length (seconds)", "duration", "number", 30, [10, 600, 1]),
        );
      fields.push(group(...primary));
      const stepId = mode === "compose" ? "stepsTurbo" : "stepsBase";
      const adv = [
        field("Meter", "meter", "select", "4", [
          ["2", "2/4"],
          ["3", "3/4"],
          ["4", "4/4"],
          ["6", "6/8"],
        ]),
        field("Song language", "songLanguage", "text", "en"),
        field(
          "Sampling steps",
          stepId,
          "number",
          mode === "compose" ? 8 : 50,
          [1, 100, 1],
        ),
        field(
          "Seed (−1 for a new take)",
          "seed",
          "number",
          -1,
          [-1, 2147483647, 1],
        ),
      ];
      if (mode === "layer")
        adv.push(
          field("Layer gain (dB)", "gain", "number", -3, [-36, 12, 0.5]),
        );
      fields.push(advanced(group(...adv)));
    }
  } else {
    fields = [
      sourceField(),
      toggleField("Transcribe the isolated vocal melody", "removeMusic"),
      advanced(
        group(
          field(
            "Onset threshold",
            "sensitivity",
            "number",
            0.5,
            [0.05, 0.95, 0.05],
          ),
          field("Minimum note (ms)", "minNote", "number", 100, [25, 1000, 5]),
          field("MIDI program (0–127)", "program", "number", 0, [0, 127, 1]),
        ),
      ),
    ];
  }
  box.append(...fields);
  drawProductionOutputs();
  for (const b of document.querySelectorAll("nav [data-goal]"))
    b.classList.toggle(
      "selected",
      page === "production" && b.dataset.goal === goal,
    );
}
function currentRecipe() {
  const args = { goal };
  for (const input of $("prodControls").querySelectorAll(
    "input,select,textarea",
  )) {
    const k = input.id.slice(2);
    args[k] =
      input.type === "checkbox"
        ? input.checked
        : input.type === "number"
          ? Number(input.value)
          : input.value.trim();
  }
  if (args.stepsTurbo !== undefined || args.stepsBase !== undefined)
    args.steps = args.stepsTurbo ?? args.stepsBase;
  return args;
}
function outputRows(files) {
  const box = el("div");
  for (const path of files) {
    const row = el("div", null, "assetLine");
    row.append(el("strong", filename(path)));
    if (/\.wav$/i.test(path)) {
      row.append(
        audio(path),
        btn(
          "Use in conversation",
          () => {
            go("studio");
            $("source").value = path;
            saveSoon();
          },
          "compact",
        ),
        btn(
          "Add to training",
          () => {
            go("training");
            uniqueSamples([path]);
          },
          "compact",
        ),
      );
    }
    row.append(
      btn(
        "Show in folder",
        () => api("folder", { path: path.slice(0, path.lastIndexOf("/")) }),
        "compact",
      ),
    );
    box.append(row);
  }
  return box;
}
function drawProductionOutputs() {
  const b = $("prodOutput");
  b.replaceChildren();
  const r = productionResults[goal];
  if (r?.files?.length) {
    const card = el("article");
    card.append(el("h2", "Exports"), outputRows(r.files));
    b.append(card);
  }
}
function drawRecent() {
  const b = $("recentHome");
  b.replaceChildren();
  const recent = Object.entries(productionResults).sort(
    (a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0),
  )[0];
  if (recent) {
    const card = el("article");
    card.className = "recent";
    card.append(
      el("h2", "Last production"),
      btn(
        studioWorkflows[recent[0]][0] +
          " · " +
          filename(recent[1].files.at(-1)),
        () => enterGoal(recent[0]),
        "quiet",
      ),
    );
    b.append(card);
  }
}
function productionDone(result) {
  productionResults[result.goal] = { ...result, savedAt: Date.now() };
  drawRecent();
  drawProductionOutputs();
  note("Export complete. Use Show in folder to open each file’s location.");
  $("jobs").hidden = true;
}
async function showCompute() {
  const data = await api("compute");
  const panel = $("computePanel");
  panel.replaceChildren(el("h2", "This computer"));
  for (const [title, description] of Object.entries(data)) {
    const row = el("div", null, "deviceRow");
    row.append(el("strong", title), el("span", description));
    panel.append(row);
  }
}
window.addEventListener("DOMContentLoaded", () => {
  for (const b of document.querySelectorAll("[data-goal]"))
    b.onclick = () => enterGoal(b.dataset.goal);
  $("homeBrand").onclick = (e) => {
    e.preventDefault();
    go("home");
  };
  $("prodForm").onsubmit = (e) => {
    e.preventDefault();
    guard(() => launch("recipe", currentRecipe()));
  };
});
