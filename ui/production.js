"use strict";
const studioWorkflows = {
  voice: [
    "Voice changer",
    "Map a speech or singing recording to a voice in your library. Audition a passage before rendering the whole file.",
    "Convert full recording",
  ],
  restore: [
    "Audio repair",
    "Clean dialogue or preserve the full bandwidth of a singing voice.",
    "Export cleaned audio",
  ],
  narrate: [
    "Script narration",
    "Choose a narrator or direct a cast. Set each voice’s pace and export the dialogue for editing in your DAW.",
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
    modelDefaults,
    marketSelections,
  };
}
function restoreProduction(saved) {
  if (!saved) return;
  modelDefaults = saved.modelDefaults || {};
  restoreMarket(saved.marketSelections);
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
    if (id === "source")
      for (const p of $("prodControls").querySelectorAll("[data-preview-slot]"))
        p.updateStatus();
    saveSoon();
  }
  input.addEventListener("input", record);
  input.addEventListener("change", () => {
    record();
    if (id === "mode" || id === "target" || id === "language") drawProduction();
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
const narrators = [
  ["en", "English · Lessac"],
  ["en-amy", "English · Amy"],
  ["de", "German · Thorsten"],
  ["tr-cem", "Turkish · Cem"],
  ["tr", "Turkish · Fettah"],
  ["tr-fahrettin", "Turkish · Fahrettin"],
];
const deliveryParameters = [
  ["Sentence pause (s)", "sentencePause", 0.14, [0, 3, 0.01]],
  ["Voice variation", "timbreVariation", 0.667, [0, 1.4, 0.001]],
  ["Rhythm variation", "rhythmVariation", 0.8, [0, 1.4, 0.01]],
];
const dryTakes = new Map();
function speechPresets(controls) {
  const group = el("div", null, "speechPresets");
  for (const [key,label] of [["steady","Steady reading"],["standard","Standard reading"]]) {
    const choice = btn(label, async () => {
      const {delivery} = await import("/narrator-tools.js");
      if (!group.isConnected) return;
      for (const [field,value] of Object.entries(delivery[key])) {
        const input = controls(field);
        input.value = value;
        input.dispatchEvent(new Event("input", {bubbles:true}));
      }
      note(label + " · Speed and voice variations updated.");
    }, "compact");
    choice.dataset.delivery = key;
    group.append(choice);
  }
  return group;
}
function narratorCheck(d) {
  const fieldset = el("section", null, "narratorCheck");
  const host = el("div", null, "dryAudition");
  const language = d.language || "en";
  const label = narrators.find(([id]) => id === language)?.[1] || language;
  const draw = () => {
    host.replaceChildren();
    const last = dryTakes.get(language);
    if (last) {
      host.append(el("small",label + " · Last preview without conversion"),
        el("span",last.reading,"previewReading"), audio(last.path));
    }
  };
  const button = btn("Preview narrator", async () => {
    const args = currentRecipe();
    const input = $("p_text");
    const selection = {value:input.value, selectionStart:input.selectionStart, selectionEnd:input.selectionEnd};
    delete args.target;
    button.disabled = true;
    try {
      const {excerpt} = await import("/narrator-tools.js");
      if (!host.isConnected) return;
      const {text,reading} = excerpt(selection,args);
      args.text = text;
      host.querySelector("audio")?.pause();
      const result = await new Promise((resolve,reject) => {
        launch("recipe", args, {resolve, reject, name:"Narrator preview · " + label,
          ready:"Narrator preview ready in Script narration."});
      });
      if (!result.files?.[0]) throw Error("Narrator preview unavailable.");
      dryTakes.set(language, {path:result.files[0],reading});
      // Another setting may have re-rendered the form while queued.
      const current = document.querySelector(".dryAudition");
      if (current?.dataset.voice === language) current.refresh();
    } finally { button.disabled = false; }
  }, "compact");
  host.dataset.voice = language;
  host.refresh = draw;
  fieldset.append(button, el("span","Select words in the script or preview the first sentence. Saves up to 240 characters before conversion.", "hint"), host);
  draw();
  return fieldset;
}
function dialogueCast(d) {
  const roles = (d.cast ??= [
    { name: "Alex", language: "en" },
    { name: "Sam", language: "en-amy" },
  ]);
  const block = el("div", null, "castEditor"),
    heading = el("div", null, "castHeading"),
    list = el("div", null, "castList");
  const add = btn(
    "Add a speaker",
    () => {
      if (roles.length >= 8) return;
      let n = 1;
      while (roles.some((r) => r.name === `Voice ${n}`)) n++;
      roles.push({ name: `Voice ${n}`, language: "en" });
      draw();
      saveSoon();
    },
    "compact",
  );
  heading.append(el("h3", "Cast"), add);
  block.append(heading, list);
  function draw() {
    list.replaceChildren();
    add.disabled = roles.length >= 8;
    roles.forEach((role, i) => {
      const card = el("div", null, "castMember");
      function edit(label, key, kind, initial, options) {
        const box = el("div", null, "formRow"),
          name = el("label", label),
          input = el(kind === "select" ? "select" : "input");
        if (kind === "select")
          for (const [v, t] of options) input.add(new Option(t, v));
        else {
          input.type = kind;
          if (options) [input.min, input.max, input.step] = options;
        }
        input.id = "cast-" + ++voiceInputId;
        name.htmlFor = input.id;
        input.dataset.roleSetting = key;
        input.value = role[key] ?? initial;
        if (key === "name") {
          input.maxLength = 48;
          input.required = true;
        }
        const write = () => {
          role[key] = kind === "number" ? Number(input.value) : input.value;
          saveSoon();
        };
        input.oninput = write;
        input.onchange = () => {
          write();
          if (key === "target" || key === "language") draw();
        };
        box.append(name, input);
        return box;
      }
      const top = el("div", null, "castTop"),
        rm = btn(
          "Remove",
          () => {
            roles.splice(i, 1);
            draw();
            saveSoon();
          },
          "compact",
        );
      rm.disabled = roles.length === 1;
      top.append(
        edit("Script name", "name", "text", ""),
        edit("Narrator", "language", "select", "en", narrators),
        rm,
      );
      const performance = el("details", null, "roleDelivery");
      performance.append(
        el("summary", "Delivery and output voice"),
        group(
          edit("Reading speed", "speed", "number", 1, [0.6, 1.6, 0.05]),
          edit("Pause after line (s)", "pause", "number", 0.3, [0, 5, 0.05]),
          ...deliveryParameters.map(([lab, key, initial, bounds]) =>
            edit(lab, key, "number", initial, bounds),
          ),
        ),
        edit("Output voice", "target", "select", "", [
          ["", "Use the narrator’s own voice"],
          ...library.map((m) => [m.id, m.name]),
        ]),
      );
      if (role.language?.startsWith("tr")) {
        performance.append(speechPresets(key => performance.querySelector('[data-role-setting="'+key+'"]')));
        const label = el("label","Turkish pronunciation");
        const entry = el("textarea");
        entry.id = label.htmlFor = "cast-" + ++voiceInputId;
        entry.rows = 2;
        entry.placeholder = "Cagil = Çağıl";
        entry.maxLength = 4000;
        entry.value = role.pronunciations || "";
        entry.oninput = () => { role.pronunciations = entry.value; saveSoon(); };
        performance.append(label,entry);
      }
      if (role.target) {
        performance.open = true;
        performance.append(voiceTuner(role, role.target));
      }
      card.append(top, performance);
      list.append(card);
    });
  }
  draw();
  return block;
}

let musicDesk, musicLoading;
async function saveMusic(blob, name) {
  const response = await fetch("/api/arrangement", {
    method:"POST", body:blob,
    headers:{"X-Voice-Map":token, "X-Project":encodeURIComponent(project),
      "X-Project-File":encodeURIComponent(name)},
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Could not save this arrangement.");
  return result.path;
}
function showMusicTools(open) {
  if (open) musicDesk.closeFill();
  $("prodForm").hidden = !open;
  $("musicDrawer").hidden = !open;
  musicDesk.toolsButton.setAttribute("aria-expanded",String(open));
  musicDesk.toolsButton.setAttribute("aria-pressed",String(open));
  if (open) {
    refreshTakeButtons();
    $("musicDrawer").scrollTop = 0;
  } else for (const player of $("prodOutput").querySelectorAll("audio")) player.pause();
}
function mountMusic() {
  if (musicDesk) return Promise.resolve(musicDesk);
  if (!musicLoading) musicLoading = import("/arranger.js").then(({createArranger})=>{
    const host = el("div"), drawer = el("div",null,"daw-drawer");
    host.id = "musicEditor";
    drawer.id = "musicDrawer";
    const head = el("div",null,"daw-drawer-title");
    head.append(el("h2","Production tools"),btn("Close",()=>showMusicTools(false),"compact"));
    const takes = btn("Latest takes",showLatestMusic,"compact");
    takes.id = "musicTakes";
    head.insertBefore(takes,head.lastChild);
    drawer.append(head);
    $("production").append(host,drawer);
    musicDesk = createArranger(host,{
      save:saveMusic,
      ...productionTransfers(),
      separate:window.voiceMapStemPort ? desktopStems : nativeStems,
      fullStems:!!window.voiceMapStemPort,
      fill:requestRegionEdit,
      beforeFill:()=>showMusicTools(false),
      tools:()=>showMusicTools(drawer.hidden),
      blockKeys:()=>!$("jobs").hidden || !drawer.hidden,
    });
    musicDesk.toolsButton.setAttribute("aria-controls",drawer.id);
    document.addEventListener("keydown",event=>{
      if (event.key==="Escape" && !drawer.hidden && !$("production").hidden) showMusicTools(false);
    });
    drawer.hidden = true;
    if (goal === "music") layoutMusic(true);
    else host.hidden = true;
    return musicDesk;
  }).catch(error=>{musicLoading=null;throw error;});
  return musicLoading;
}
function layoutMusic(active) {
  const host = $("musicEditor"), drawer = $("musicDrawer");
  $("production").classList.toggle("music-open",active);
  host.hidden = !active;
  if (active) {
    drawer.append($("prodForm"),$("prodOutput"));
    showMusicTools(false);
    $("musicTakes").hidden = !productionResults.music?.files?.length;
    musicDesk.refresh();
  } else {
    drawer.hidden = true;
    $("prodForm").hidden = false;
    $("production").append($("prodForm"),$("prodOutput"));
  }
}
async function showLatestMusic() {
  await mountMusic();
  if (page !== "production" || goal !== "music") return;
  showMusicTools(true);
  $("musicDrawer").scrollTop = $("prodOutput").offsetTop - 60;
}
async function readOutput(path, signal) {
  const response = await fetch(audioURL(path),{signal});
  if (!response.ok) throw Error("Could not read the exported take. Check the project drive.");
  return new File([await response.blob()],filename(path),{type:"audio/wav"});
}
async function arrangeOutput(path, take) {
  if (take) {
    enterGoal("music");
    const desk = await mountMusic();
    if (desk.hasTake(take.key || path) && !take.layers?.some(part=>!desk.hasTake(part.path))) return;
    return placeTakes([take], project, desk.sessionId());
  }
  const file = await readOutput(path);
  enterGoal("music");
  await (await mountMusic()).addFiles([file]);
}
// A layer also exports the complete mix, and an extension also exports
// the continuation. Only one of each pair belongs on the timeline.
const instrumentChoices=["vocals","backing_vocals","drums","bass","guitar","keyboard","percussion","strings","synth","brass","woodwinds","fx"];
function partTitle(name) {
  return name==="fx"?"FX":name[0].toUpperCase()+name.slice(1).replaceAll("_"," ");
}
function splitQualityChoices() {
  return window.voiceMapStemPort
    ? [["detail","Detailed · wide"],["strong","Strong · two passes"],["fast","Fast · standard"]]
    : [["detail","Detailed · two passes"],["fast","Fast · one pass"]];
}
function splitQuality(value) {
  return splitQualityChoices().some(([key])=>key===value) ? value : "detail";
}
function splitQualityHint() {
  return window.voiceMapStemPort
    ? "Detailed and Strong use the wide pack. Strong can reduce bleed but may suppress quiet parts. Fast uses a separate standard pack."
    : "Detailed runs UVR twice to reduce backing in the vocals.";
}
function outputControls(mode,draft) {
  const box=el("div");
  const layout=field("Channels after rendering","outputMode","select","mix",[
    ["mix","Stereo mix"],
    ...(mode==="compose" ? [["layers","Selected instrument tracks"]] : []),
    ["pair","Split mix · vocals + instrumental"],
    ...(window.voiceMapStemPort ? [["four","Split mix · vocals, drums, bass, other"]] : []),
  ]);
  const select=layout.querySelector("select");
  if (select.selectedIndex<0) select.value="mix";
  const quality=field("Separation quality","stemQuality","select","detail",splitQualityChoices(),splitQualityHint());
  quality.querySelector("select").value=splitQuality(draft.stemQuality);
  const tip=el("p","","hint");
  const group=el("fieldset",null,"layerChoices");
  const method=field("Source of each part","partMode","select","extract",[
    ["extract","Isolate from this mix"],
    ["perform","New performance using this mix"],
  ]);
  const partMode=method.querySelector("select");
  const choices=el("div",null,"instruments");
  const parts=draft.instruments || ["vocals","drums","bass","guitar"];
  const count=el("p","","hint");
  function summary() {
    const selected=Array.from(choices.querySelectorAll("input:checked"),c=>c.value);
    const vocal=partMode.value==="extract" && selected.includes("vocals") && !selected.includes("backing_vocals");
    const others=selected.length-Number(vocal);
    const models=[];
    if (vocal) models.push("UVR for all vocals together (two passes)");
    if (others) models.push((marketSelections.edit?.name || "ACE-Step 1.5 Base")+" for "+others+(others===1?" part":" parts"));
    count.textContent=models.length ? "Per take · 1 mix + "+models.join(" + ")+". First use downloads missing models." : "Choose at least one instrument.";
  }
  for (const part of instrumentChoices) {
    const label=el("label",null,"checkLine"), input=el("input");
    input.type="checkbox";
    input.value=part;
    input.checked=parts.includes(part);
    input.onchange=()=>{
      draft.instruments=Array.from(choices.querySelectorAll(":checked"),c=>c.value);
      summary();
      saveSoon();
    };
    label.append(input,document.createTextNode(partTitle(part)));
    choices.append(label);
  }
  group.append(el("legend","Parts to include"),method,choices,count);
  function refresh() {
    group.hidden=select.value!=="layers";
    quality.hidden=!["pair","four"].includes(select.value);
    tip.textContent=select.value==="layers"
      ? partMode.value==="extract"
        ? "Isolate the selected sounds from the finished mix. Choose parts you can hear. Some bleed or silence is possible. Use headphones on each track to check it."
        : "Each part is a new performance based on the same muted guide. It may differ from the mix. Add lyrics for sung words."
      : select.value==="mix" ? "One track per take. Alternative takes start muted."
      : "Separate the finished mix. The source stays muted for comparison. Some sounds may overlap.";
    summary();
  }
  box.append(layout,tip,quality,group);
  select.addEventListener("change",refresh);
  partMode.addEventListener("change",refresh);
  refresh();
  return box;
}
function musicTake(take, recipe) {
  const mode = recipe?.mode;
  const layer = mode === "layer";
  const path = layer ? take.files[0] : take.audio;
  const title = layer ? (recipe.instrument || "Instrument").replaceAll("_", " ")
    : ({extend:"Extended song",restyle:"Restyled",rework:"Revised"})[mode] || "Song";
  const name = title[0].toUpperCase()+title.slice(1)+" · Take "+take.number;
  const gain = layer ? recipe.gain ?? -3 : 0;
  const outputMode = layer ? "mix" : recipe?.outputMode || "mix";
  const layers=outputMode==="layers" ? take.layers?.map(part=>({
    name:partTitle(part.instrument)+" · Take "+take.number,
    path:part.path, gain:-3, outputMode:"mix", load:signal=>readOutput(part.path,signal),
  })) : undefined;
  // Keep each split editable when trying another quality on the same take.
  const stemQuality=splitQuality(recipe?.stemQuality);
  const key=["pair","four"].includes(outputMode) ? outputMode+":"+stemQuality+":"+path : path;
  return {path,key,name,gain,outputMode,stemQuality,layers,load:signal=>readOutput(path,signal)};
}
function refreshTakeButtons() {
  for (const button of $("prodOutput").querySelectorAll("[data-take-path]"))
    button.textContent = musicDesk?.hasTake(button.dataset.takePath)
      ? "View arrangement" : "Add to arrangement";
}
async function placeTakes(takes, folder, session) {
  const valid = () => project === folder && musicDesk?.sessionId() === session;
  if (!valid()) {
    note("The arrangement changed. Open Activity for the exported music files.");
    return;
  }
  note("Music ready. Adding tracks to the arrangement…");
  try {
    const count = await musicDesk.addTakes(takes,valid);
    note(!count ? "Music already in the arrangement."
      : takes.some(t=>t.outputMode!=="mix") ? "Added "+count+" tracks including muted reference mixes. Undo removes the batch."
      : count === 1 ? "Added a music track. Use Undo to remove it."
      : "Added "+count+" music tracks. Alternative takes start muted.");
    if (goal === "music" && page === "production" && !$("musicDrawer").hidden)
      $("msg").append(" ",btn("View arrangement",()=>enterGoal("music"),"compact"));
  } catch (error) {
    note("Music exported. "+error.message+" Open Activity for the files.",true);
  } finally {
    refreshTakeButtons();
  }
}
function enterGoal(name) {
  if (!studioWorkflows[name]) return;
  if (musicDesk?.recording() && name !== "music") {
    note("Finish the recording in Music production before switching tools.",true);
    return;
  }
  goal = name;
  go("production");
  if (musicDesk) layoutMusic(goal === "music");
  else if (goal === "music") guard(mountMusic);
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
  if (goal === "voice") {
    fields = [sourceField(), targetField(true)];
    if (d.target) {
      const audition = auditionControls(
        d,
        () => $("p_source")?.value ?? d.source ?? "",
        () => d.target,
        "direct",
      );
      fields.push(
        voiceTuner(d, d.target, () => {
          saveSoon();
          audition.updateStatus();
        }),
        audition,
      );
    }
  } else if (goal === "restore") {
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
    const mode = d.mode || "single";
    fields = [
      choice(
        [
          ["single", "Single narrator"],
          ["dialogue", "Multi-speaker dialogue"],
        ],
        "single",
      ),
    ];
    if (mode === "dialogue") {
      fields.push(
        dialogueCast(d),
        field(
          "Dialogue script",
          "script",
          "textarea",
          "",
          null,
          "Write one line per turn, beginning with a cast member’s name and a colon. Each speaker gets an aligned WAV alongside the mix, subtitles and cue sheet.",
        ),
      );
      const script = fields.at(-1).querySelector("textarea");
      script.rows = 7;
      script.placeholder =
        (d.cast[0]?.name || "Alex") +
        ": Ready to record?\n" +
        (d.cast[1]?.name || d.cast[0]?.name || "Sam") +
        ": Let’s start.";
    } else {
      fields.push(
        field(
          "Script",
          "text",
          "textarea",
          "",
          null,
          "Punctuation and paragraph breaks guide the reading.",
        ),
        group(
          field("Narrator", "language", "select", "en", narrators),
          field("Reading speed", "speed", "number", 1, [0.6, 1.6, 0.05]),
        ),
        ...(d.language?.startsWith("tr") ? [
          field("Turkish pronunciation", "pronunciations", "textarea", "", null,
            "Use one spelling = reading per line. You can also specify a name with its suffix, such as Ahmet’i = ahmedi."),
          speechPresets(key => $("p_" + key)),
        ] : []),
        narratorCheck(d),
        advanced(
          group(
            ...deliveryParameters.map(([l, k, v, b]) =>
              field(l, k, "number", v, b),
            ),
          ),
        ),
        targetField(),
      );
      if (d.language?.startsWith("tr")) {
        const input = fields.find(f => f.querySelector("#p_pronunciations")).querySelector("textarea");
        input.maxLength = 4000;
        input.rows = 2;
        input.placeholder = "Cagil = Çağıl";
      }
      if (d.target) fields.push(voiceTuner(d, d.target));
    }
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
      field("Separation quality", "isolationQuality", "select", "detail", [
        ["detail", "Detailed · two passes"],
        ["standard", "Fast · one pass"],
      ]),
    ];
    if (mode === "replace")
      fields.push(
        targetField(true),
        advanced(
          group(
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
    if (mode === "replace" && d.target) {
      for (const [key, value] of Object.entries(rvcPresets.singing))
        d[key] ??= value;
      fields.push(voiceTuner(d, d.target));
    }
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
          ["extend", "Extend a song"],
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
            instrumentChoices.map(x=>[x,partTitle(x)]),
          ),
        );
      if (mode === "rework")
        fields.push(
          group(
            field("Start (seconds)", "start", "number", 0, [0, 600, 0.1]),
            field("End (seconds)", "end", "number", 10, [0.1, 600, 0.1]),
          ),
        );
      if (mode === "extend")
        fields.push(
          group(
            field(
              "Continue at (s)",
              "continueAt",
              "number",
              -1,
              [-1, 999999, 0.1],
              "Use −1 for the end, or choose a point at least 1 s into the song. Audio before that point stays in the export.",
            ),
            field(
              "New music (s)",
              "extension",
              "number",
              20,
              [5, 120, 0.1],
              "The continuation is also exported as a separate WAV.",
            ),
          ),
        );
      if (["compose", "rework", "extend", "restyle"].includes(mode))
        fields.push(
          field(
            "Lyrics (optional)",
            "lyrics",
            "textarea",
            "",
            null,
            "Use [Verse] and [Chorus] for structure. Leave blank for instrumental music.",
          ),
          lyricWriter(d),
        );
      const primary = [
        field("Tempo (BPM)", "bpm", "number", 100, [30, 300, 1]),
        field("Key", "key", "text", "C major"),
      ];
      if (mode === "compose")
        primary.push(
          field("Length (seconds)", "duration", "number", 30, [10, 600, 1]),
        );
      primary.push(
        field("Number of takes", "takes", "select", "1", [
          ["1", "1 take"],
          ["2", "2 takes"],
          ["3", "3 takes"],
          ["4", "4 takes"],
        ]),
      );
      fields.push(group(...primary));
      if (mode!=="layer") fields.push(outputControls(mode,d));
      fields.push(musicModelControls(mode));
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
          mode === "compose" ? (marketSelections.compose?.steps || 8) : 50,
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
      if (mode !== "compose")
        adv.push(
          field(
            "Style guidance",
            "guidance",
            "number",
            1,
            [1, 12, 0.1],
            "Higher values give the written direction more weight.",
          ),
        );
      if (mode === "restyle")
        adv.push(
          field(
            "Source influence",
            "sourceInfluence",
            "number",
            1,
            [0, 1, 0.05],
          ),
        );
      if (mode === "compose")
        adv.push(
          field(
            "Lyric arrangement variation",
            "lyricTemperature",
            "number",
            0.85,
            [0.1, 1.5, 0.05],
            "Applies when written lyrics are supplied.",
          ),
        );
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
    "input[id^=p_],select[id^=p_],textarea[id^=p_]",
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
  const draft = productionDrafts[goal];
  if (goal === "narrate" && args.mode === "dialogue") args.cast = draft.cast;
  if (args.target) Object.assign(args, voiceSettings(draft));
  if (args.takes !== undefined) args.takes = Number(args.takes);
  if (goal==="music" && args.mode!=="master") Object.assign(args,marketMusicArgs(args.mode));
  if (goal==="music" && args.outputMode==="layers") {
    args.instruments=Array.from($("prodControls").querySelectorAll(".instruments input:checked"),c=>c.value);
    if (!args.instruments.length) throw Error("Choose at least one part.");
    if (marketSelections.edit) args.layerModel=marketSelections.edit.id;
  }
  return args;
}
function outputRows(files, labels = {}, take) {
  const box = el("div");
  for (const path of files) {
    const row = el("div", null, "assetLine");
    row.append(el("strong", labels[path] || filename(path)));
    if (/\.wav$/i.test(path)) {
      const primary = take?.path === path ? take : take?.layers?.find(part=>part.path===path);
      const add = btn("Add to arrangement",()=>arrangeOutput(path,primary),"compact");
      if (primary) add.dataset.takePath = primary.key || path;
      row.append(
        audio(path),
        add,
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
  if ($("musicTakes")) $("musicTakes").hidden = !r?.files?.length;
  if (r?.files?.length) {
    const card = el("article");
    card.append(el("h2", r.takes?.length ? "Music takes" : "Exports"));
    if (r.takes?.length) {
      for (const take of r.takes) {
        const section = el("div", null, "take"),
          head = el("div", null, "takeHead"),
          actions = el("div", null, "takeActions");
        head.append(
          el("h3", "Take " + take.number),
          el("span", "Seed " + take.seed, "seed"),
        );
        function use(action) {
          const recipe = { ...r.recipe };
          if (recipe.steps != null)
            recipe[recipe.mode === "compose" ? "stepsTurbo" : "stepsBase"] =
              recipe.steps;
          if (action === "repeat") {
            restoreRecipeModels(recipe);
            Object.assign(recipe, { seed: take.seed, takes: 1 });
          } else
            Object.assign(recipe, {
              mode: action,
              source: take.audio,
              seed: -1,
              takes: 1,
              continueAt: -1,
            });
          Object.assign(productionDrafts.music, recipe);
          enterGoal("music");
          saveSoon();
          if (musicDesk) showMusicTools(true);
        }
        actions.append(
          btn("Reuse settings and seed", () => use("repeat"), "compact"),
          btn("Extend this take", () => use("extend"), "compact"),
          btn("Restyle this take", () => use("restyle"), "compact"),
        );
        if (r.recipe?.mode !== "layer") {
          // Re-separate an existing export without running synthesis again.
          const label=el("label","Separation quality"), quality=el("select");
          for (const [value,name] of splitQualityChoices()) quality.add(new Option(name,value));
          quality.value=splitQuality(r.recipe?.stemQuality);
          quality.dataset.takeQuality=take.number;
          label.append(quality);
          actions.append(label);
          const split = async outputMode => {
            const item = musicTake(take,{...r.recipe,outputMode,stemQuality:quality.value});
            const desk = await mountMusic();
            if (desk.hasTake(item.key)) {
              showMusicTools(false);
              return note("These stems are already in the arrangement. Use headphones to check one at a time.");
            }
            showMusicTools(false);
            await placeTakes([{...item,replaceLayout:true}], project, desk.sessionId());
          };
          actions.append(btn("Split vocals + backing", () => split("pair"), "compact"));
          if (window.voiceMapStemPort)
            actions.append(btn("Split into 4 stems", () => split("four"), "compact"));
          actions.append(el("small",splitQualityHint(),"hint"));
        }
        section.append(head, outputRows(take.files,take.layers ? r.labels : {},musicTake(take,r.recipe)), actions);
        card.append(section);
      }
    } else card.append(outputRows(r.files, r.labels));
    b.append(card);
    refreshTakeButtons();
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
        async () => {
          enterGoal(recent[0]);
          if (recent[0] === "music") await showLatestMusic();
        },
        "quiet",
      ),
    );
    b.append(card);
  }
}
function productionDone(result, item) {
  if (result.goal === "music" && item?.request.project && item.request.project !== project) {
    note("Music exported to the previous project folder. Open Activity to show the files.");
    return;
  }
  if (result.goal === "music" && item?.request.outputMode) {
    const stemQuality=splitQuality(item.request.stemQuality ?? result.recipe?.stemQuality);
    result = {...result, recipe:{...result.recipe,outputMode:item.request.outputMode,stemQuality}};
  }
  productionResults[result.goal] = { ...result, savedAt: Date.now() };
  drawRecent();
  if (goal === result.goal && page === "production") {
    drawProductionOutputs();
    if (goal === "music" && musicDesk) musicDesk.toolsButton.title = "Production tools · New take ready";
  }
  if (result.goal === "music" && result.takes?.length && item?.musicSession != null) {
    return placeTakes(result.takes.map(take=>musicTake(take,result.recipe)),
      item.request.project,item.musicSession);
  }
  note(studioWorkflows[result.goal][0] + (result.goal === "music"
    ? " export complete. Open Production tools → Latest takes to add a track."
    : " export complete. Open Activity to show the files."));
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
