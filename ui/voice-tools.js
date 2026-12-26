"use strict";
// Keep the production presets aligned with the mixer in web/studio.js.
const rvcPresets = {
  speech: { indexRate: 0.55, protection: 0.65, dynamics: 0.85 },
  singing: { method: "singing", indexRate: 0.45, protection: 0.4, dynamics: 1 },
};
const voiceParameters = [
  {
    key: "character",
    label: "Voice character · source ↔ weight",
    initial: 1,
    help: "0% keeps the source. 100% uses the selected weight at the index influence and blend set below. Words and phrasing follow the input.",
  },
  {
    key: "blend",
    label: "Converted voice",
    initial: 1,
    help: "Blend from the original recording to the converted voice.",
  },
  {
    key: "pitch",
    label: "Pitch shift",
    min: -24,
    max: 24,
    step: 1,
    unit: " st",
    initial: 0,
    help: "Move the performance up or down by whole semitones.",
  },
  {
    key: "indexRate",
    label: "Index influence",
    initial: 0.65,
    help: "Retrieve more of the target voice’s recorded features.",
  },
  {
    key: "protection",
    label: "Consonant protection",
    initial: 0.34,
    help: "Preserve more of the original breaths and unvoiced consonants.",
  },
  {
    key: "dynamics",
    label: "Original dynamics",
    initial: 0.75,
    help: "Follow the loudness changes in the original performance.",
  },
  {
    key: "correction",
    label: "Pitch correction",
    initial: 0,
    help: "Pull the detected pitch toward the nearest chromatic note.",
  },
  {
    key: "gainDb",
    label: "Output gain",
    min: -36,
    max: 12,
    step: 0.5,
    unit: " dB",
    initial: 0,
    help: "Set the level of this voice before mixing.",
  },
];
let modelDefaults = {},
  voiceInputId = 0;
const recentAuditions = new Map();
const rvcAdvanced = [
  [
    "method",
    "Pitch tracker",
    "rmvpe",
    [
      ["singing", "Singing · follow source"],
      ["rmvpe", "RMVPE"],
      ["pm", "Praat · PM"],
      ["fcpe", "FCPE"],
      ["crepe", "CREPE"],
    ],
  ],
  ["pitchCents", "Fine tuning (cents)", 0, [-100, 100, 1]],
  [
    "pitchRange",
    "Pitch contour spread (1× keeps the original)",
    1,
    [0, 2, 0.05],
  ],
  ["filterRadius", "F0 median radius (10 ms frames)", 0, [0, 7, 1]],
  ["speakerId", "Weight speaker ID", 0, [0, 65535, 1]],
  ["registerHz", "Target pitch register (Hz, 0 to keep)", 0, [0, 440, 1]],
  ["formantTone", "Formant timbre", 1, [0.5, 2, 0.05]],
  ["formantQuefrency", "Formant quefrency", 1, [0.5, 2, 0.05]],
];
function voiceSettings(state) {
  return Object.fromEntries([
    ...voiceParameters.map(({ key, initial }) => [
      key,
      Number(state[key] ?? initial),
    ]),
    ...rvcAdvanced.map(([key, , initial]) => [
      key,
      key === "method"
        ? (state[key] ?? initial)
        : Number(state[key] ?? initial),
    ]),
  ]);
}
function voiceTuner(state, modelId, onEdit = saveSoon) {
  const panel = el("details", null, "voiceTune");
  const heading = el("summary", "Voice controls");
  panel.append(heading);
  const model = library.find((m) => m.id === modelId);
  const buttons = el("div", null, "tunePresets"),
    grid = el("div", null, "tuneGrid");
  const saved = btn(
    "Use model preset",
    () => apply(modelDefaults[modelId]),
    "compact",
  );
  saved.dataset.recallModel = modelId;
  saved.disabled = !modelDefaults[modelId];
  function apply(values) {
    if (!values) return;
    // A saved model preset may specify a speaker. Built-ins keep the current one.
    Object.assign(state, voiceSettings({
      ...values, speakerId: values.speakerId ?? state.speakerId,
    }));
    draw();
    onEdit();
  }
  buttons.append(
    btn("Speech preset", () => apply(rvcPresets.speech), "compact"),
    btn("Singing preset", () => apply(rvcPresets.singing), "compact"),
    btn("Reset controls", () => apply({}), "compact"),
    saved,
    btn(
      "Save model preset",
      () => {
        modelDefaults[modelId] = voiceSettings(state);
        for (const recall of document.querySelectorAll("[data-recall-model]"))
          if (recall.dataset.recallModel === modelId) recall.disabled = false;
        saveSoon();
        note("Voice preset saved for " + (model?.name || "this model") + ".");
      },
      "compact",
    ),
  );
  const advanced = el("details");
  function showTracker() {
    heading.textContent = state.method === "singing"
      ? "Voice controls · Singing"
      : "Voice controls";
  }
  function draw() {
    showTracker();
    advanced.replaceChildren(el("summary", "Pitch tracking and formants"));
    const inputs = el("div", null, "formGrid");
    for (const [key, title, initial, options] of rvcAdvanced) {
      const wrap = el("div", null, "formRow"),
        l = el("label", title),
        control = el(key === "method" ? "select" : "input");
      if (key === "method") {
        for (const [v, t] of options) control.add(new Option(t, v));
      } else {
        control.type = "number";
        [control.min, control.max, control.step] = options;
      }
      control.id = "rvc-advanced-" + ++voiceInputId;
      l.htmlFor = control.id;
      control.value = state[key] ?? initial;
      control.oninput = () => {
        state[key] = key === "method" ? control.value : Number(control.value);
        if (key === "method") showTracker();
        onEdit();
      };
      wrap.append(l, control);
      inputs.append(wrap);
    }
    advanced.append(
      inputs,
      el(
        "p",
        "Lower spread narrows the pitch range. Higher spread emphasizes inflection. Median smoothing removes brief pitch jumps within voiced passages. Try a radius of 1–3 frames or leave it at 0 to keep fast vibrato. Register matching accepts 65–440 Hz.",
        "hint",
      ),
    );
    grid.replaceChildren();
    let updateProtection = () => {};
    for (const p of voiceParameters) {
      const cell = el("div", null, "knob"),
        cap = el("div", null, "knobCap"),
        lab = el("label", p.label),
        val = el("output"),
        range = el("input");
      range.type = "range";
      range.id = "voice-control-" + ++voiceInputId;
      lab.htmlFor = range.id;
      val.htmlFor = range.id;
      range.dataset.setting = p.key;
      range.min = p.min ?? 0;
      range.max = p.max ?? 1;
      range.step = p.step ?? 0.01;
      range.value = state[p.key] ?? p.initial;
      const hint = el("small");
      hint.id = range.id + "-help";
      range.setAttribute("aria-describedby", hint.id);
      function show() {
        const n = Number(range.value);
        const needsIndex = p.key === "indexRate" || p.key === "protection";
        const noIndex = needsIndex && !model?.index;
        const noRetrieval =
          p.key === "protection" &&
          (Number(state.indexRate ?? 0.65) === 0 ||
            Number(state.character ?? 1) === 0);
        range.disabled = Boolean(noIndex || noRetrieval);
        hint.textContent = noIndex
          ? "This weight has no companion .index file."
          : noRetrieval
            ? "Raise voice character and index influence to enable protection."
            : p.help;
        val.textContent = range.disabled
          ? "Unavailable"
          : p.unit
            ? (n > 0 ? "+" : "") + n + p.unit
            : Math.round(100 * n) + "%";
        range.setAttribute("aria-valuetext", val.textContent);
      }
      if (p.key === "protection") updateProtection = show;
      range.oninput = () => {
        state[p.key] = Number(range.value);
        if (p.key === "indexRate" || p.key === "character") updateProtection();
        show();
        onEdit();
      };
      show();
      cap.append(lab, val);
      cell.append(cap, range, hint);
      grid.append(cell);
    }
  }
  draw();
  panel.append(grid, advanced, buttons, el("p",
    "The Singing preset resets pitch edits and follows the vocal with an F0-guided .pth. Check high notes for drift. Reset restores RMVPE." +
    (state.mode === "replace" ? "" : " For a mixed song, use Replace singer to isolate the vocal first."),
    "hint"));
  return panel;
}
function auditionControls(state, source, model, slot) {
  const panel = el("div", null, "audition"),
    fields = el("div", null, "auditionFields"),
    resultBox = el("div");
  function numberField(label, key, initial, min, max) {
    const wrap = el("div", null, "formRow"),
      name = el("label", label),
      input = el("input");
    input.type = "number";
    input.min = min;
    if (max !== null) input.max = max;
    input.step = 0.1;
    input.value = state[key] ?? initial;
    input.id = "audition-" + ++voiceInputId;
    name.htmlFor = input.id;
    input.oninput = () => {
      state[key] = input.value;
      saveSoon();
      panel.updateStatus();
    };
    wrap.append(name, input);
    return wrap;
  }
  const params = () => ({
    source: source().trim(),
    target: model(),
    ...voiceSettings(state),
    previewStart: Number(state.previewStart ?? -1),
    previewLength: Number(state.previewLength ?? 6),
  });
  const status = el("p", null, "hint");
  panel.dataset.previewSlot = slot;
  panel.updateStatus = () => {
    const r = recentAuditions.get(slot);
    status.textContent = r
      ? r.signature === JSON.stringify(params())
        ? "Preview matches the current settings."
        : "Settings changed. Render again to hear this version."
      : "Start at −1 to find the first audible passage automatically.";
  };
  panel.drawResult = () => {
    const r = recentAuditions.get(slot);
    resultBox.replaceChildren();
    if (r) resultBox.append(compareVoices(r));
    panel.updateStatus();
  };
  fields.append(
    numberField("Preview start (s)", "previewStart", -1, -1, null),
    numberField("Length (s)", "previewLength", 6, 1, 15),
    btn(
      "Render A/B preview",
      async () => {
        const args = params();
        if (!args.source || !args.target)
          throw Error(
            "Choose a source recording and an installed target voice.",
          );
        await launch("recipe", {
          goal: "preview",
          ...args,
          slot,
          signature: JSON.stringify(args),
        });
      },
      "compact",
    ),
  );
  panel.append(fields, status, resultBox);
  panel.drawResult();
  return panel;
}
function compareVoices(r) {
  const compare = el("div", null, "abCompare"),
    controls = el("div", null, "abButtons"),
    player = audio(r.original);
  const choices = [
    ["A · Original", r.original],
    ["B · Converted", r.mapped],
  ];
  let selected = 0,
    seek = 0,
    resume = false,
    switching = false;
  const buttons = choices.map(([label, path], i) =>
    btn(
      label,
      () => {
        if (selected === i) return;
        if (!switching) {
          seek = player.currentTime || 0;
          resume = !player.paused;
        }
        switching = true;
        selected = i;
        mark();
        player.pause();
        player.onloadedmetadata = () => {
          switching = false;
          player.currentTime = Math.min(
            seek,
            Number.isFinite(player.duration) ? player.duration : seek,
          );
          if (resume) player.play().catch(() => {});
        };
        player.src = audioURL(path);
        player.load();
      },
      "compact",
    ),
  );
  function mark() {
    buttons.forEach((b, i) =>
      b.setAttribute("aria-pressed", String(i === selected)),
    );
  }
  mark();
  controls.append(
    ...buttons,
    el(
      "span",
      `${Number(r.start).toFixed(1)}–${(Number(r.start) + Number(r.duration)).toFixed(1)} s`,
      "hint",
    ),
  );
  compare.append(controls, player);
  return compare;
}
function showVoicePreview(r) {
  recentAuditions.set(r.slot, r);
  for (const p of document.querySelectorAll("[data-preview-slot]"))
    if (p.dataset.previewSlot === r.slot) p.drawResult();
  note("Preview ready. Switch between A and B at the same playback position.");
}
