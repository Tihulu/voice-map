import { stemNames, stemPlan } from "./stems.js";

const preferences = new WeakMap();
const modes = [
  ["auto", "Auto detect"],
  ["voice", "Voice only"],
  ["instrumental", "Instrumental"],
  ["custom", "Custom"],
];

export function setStemMode(track, mode) {
  preferences.set(track, { ...preferences.get(track), mode });
}

export async function removeMusic(source, signal, processAudio) {
  const [voice] = await processAudio(
    { op: "split", track: source, settings: { mode: "voice" } },
    signal,
  );
  return voice.blob;
}

export function stemPanel(panel, track, ui) {
  const {
    node, textLine, button, check, select, actionRow, colors, audition, device,
    transport, work, processAudio, effectInput, insertSeparation, clearAudition, jobFor,
  } = ui;
  const settings = {
    mode: "auto",
    selected: [...stemNames],
    combine: false,
    ...preferences.get(track),
  };
  let selectedDevice = device;
  const modeRow = actionRow(modes, settings.mode, (mode) => {
    settings.mode = mode;
    refresh();
  });
  modeRow.classList.add("stemModes");
  const parts = node("div", null, "stemlist");
  parts.setAttribute("role", "group");
  parts.setAttribute("aria-label", "Stems to keep");
  for (const [index, name] of stemNames.entries()) {
    const choice = button(name, () => {
      if (settings.mode !== "custom") {
        settings.mode = "custom";
        settings.selected = [name];
        settings.combine = false;
      } else if (settings.selected.includes(name)) {
        if (settings.selected.length === 1) return;
        settings.selected = settings.selected.filter((part) => part !== name);
      } else {
        settings.selected = [...settings.selected, name];
      }
      refresh();
    }, "stemChoice");
    choice.style.setProperty("--track", colors[index]);
    parts.append(choice);
  }
  const combine = check("Mix selected stems into one track", settings.combine, (value) => {
    settings.combine = value;
    refresh();
  });
  const description = textLine("");
  const summary = node("p", null, "stemSummary");
  summary.setAttribute("aria-live", "polite");

  const options = () => ({targets:[track],settings:{plan:settings,device:selectedDevice}});
  const run = (source, signal) =>
    processAudio(
      { op: "split", track: source, settings:jobFor(signal).settings.plan, device:jobFor(signal).settings.device },
      signal,
    );

  const preview = () => audition(track, async (source, signal) => {
    const outputs = await run(source, signal);
    const labels = outputs.map(({ name }) => name).join(", ");
    summary.textContent = "In this preview · " + labels;
    return outputs.map(({ name, blob }) => ({ previewLabel: name, blob }));
  }, "Stems", options);
  let player = preview();
  const render = button("", () =>
    work("Preparing separation…", async (signal) => {
      const source = await effectInput(track, signal);
      const outputs = await run(source, signal);
      const labels = outputs.map(({ name }) => name).join(", ");
      for (const out of outputs) out.name = track.name + " · " + out.name;
      await insertSeparation(track, outputs, signal);
      return "Added " + labels + ".";
    },options()), "primary");

  function refresh() {
    preferences.set(track, { ...settings });
    for (const [i, child] of Array.from(modeRow.children).entries()) {
      const current = modes[i][0] === settings.mode;
      child.classList.toggle("active", current);
      child.setAttribute("aria-pressed", String(current));
    }
    const plan = stemPlan(settings);
    const kept = plan.flatMap((out) => out.parts);
    const custom = settings.mode === "custom";
    for (const [i, child] of Array.from(parts.children).entries()) {
      const active = kept.includes(stemNames[i]);
      child.setAttribute("aria-pressed", String(active));
      child.disabled = custom && active && kept.length === 1;
      child.title = custom ? "Toggle " + stemNames[i] : "Choose only " + stemNames[i];
    }
    combine.hidden = !custom || kept.length < 2;
    combine.querySelector("input").checked = settings.combine;
    const auto = settings.mode === "auto";
    const fullMix = custom && settings.combine && kept.length === 4;
    description.textContent = {
      auto: "Keep stems with a clear signal. Auto can miss quiet parts or include leakage. Choose Custom to force a stem.",
      voice: "Keep vocals or speech on one track and reduce the backing music. Voices stay together.",
      instrumental: "Keep drums, bass and other instruments together on one track, with vocals reduced.",
      custom: fullMix
        ? "Combining all four stems keeps the original mix. Deselect a stem to remove it."
        : "Choose the parts to keep. Other includes instruments outside vocals, drums and bass.",
    }[settings.mode];
    const count = plan.length;
    summary.textContent = auto
      ? "Up to 4 tracks · full passage checked"
      : count === 1 ? "1 track · " + (fullMix ? "Full mix" : plan[0].name)
      : count + " aligned tracks";
    render.textContent = auto
      ? "Separate detected stems"
      : count === 1
        ? "Create " + (fullMix ? "full mix" : plan[0].name.toLowerCase()) + " track"
        : "Create " + count + " tracks";
    clearAudition?.();
    const next = preview();
    player.replaceWith(next);
    player = next;
  }

  panel.append(
    node("h3", "Separate vocals and instruments"),
    modeRow, description, parts, combine, summary,
    select("Processing device", [
      ["auto", "Automatic · WebGPU / WASM"],
      ["wasm", "WASM · CPU"],
    ], selectedDevice, (value) => { selectedDevice = value; }),
    player, render,
    textLine(transport.range
      ? "Only the selection will be replaced by aligned tracks."
      : "The source stays muted for comparison."),
    textLine("About 79 MB on first separation. All four models contribute to each result."),
  );
  refresh();
}
