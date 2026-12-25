import { stemNames, stemPlan } from "./stems.js";
import { stemQualities, stemQualityHint } from "./channel-stems.js";

const preferences = new WeakMap();
let defaultQuality = "detail";
// A channel action starts on the entire source. Keep a previously drawn
// range available for playback and let a new selection opt back into edits.
const ignoredRange = new WeakMap();
const modes = [
  ["pair", "Vocals + instrumental"],
  ["auto", "Auto detect"],
  ["voice", "Voice only"],
  ["instrumental", "Instrumental"],
  ["custom", "Custom"],
];

export function stemQuality(track) {
  return preferences.get(track)?.quality ?? defaultQuality;
}

export function setStemQuality(track, quality) {
  // AI Market can open the splitter before the first track is loaded.
  if (!track) defaultQuality = quality;
  else preferences.set(track, { ...preferences.get(track), quality });
}

export function stemQualityField(track, { node, select }, onChange) {
  const quality = stemQuality(track);
  const hint = node("small", stemQualityHint(quality));
  hint.setAttribute("aria-live", "polite");
  const field = select("Separation quality", stemQualities, quality, (value) => {
    setStemQuality(track, value);
    hint.textContent = stemQualityHint(value);
    onChange(value);
  });
  field.querySelector("select").dataset.stemQuality = "";
  field.append(hint);
  return field;
}

export function setStemMode(track, mode, range = null) {
  const previous = mode === "pair" ? { quality: stemQuality(track) } : preferences.get(track);
  preferences.set(track, { ...previous, mode });
  if (range) ignoredRange.set(track, range);
  else ignoredRange.delete(track);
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
    quality: stemQuality(track),
    ...preferences.get(track),
  };
  let selectedDevice = device;
  const modeRow = actionRow(modes, settings.mode, (mode) => {
    settings.mode = mode;
    if (mode === "pair") {
      settings.selected = [...stemNames];
      settings.combine = false;
    }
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

  const range = transport.range;
  let useRange = !!range && ignoredRange.get(track) !== range;
  const scope = check("Only split the selected range", useRange, (checked) => {
    useRange = checked;
    if (checked) ignoredRange.delete(track);
    else ignoredRange.set(track, range);
    refresh();
  });
  const hint = textLine("");
  const options = () => ({
    targets: [track],
    wholeTrack: !useRange,
    settings: { plan: settings, device: selectedDevice },
  });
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
      child.dataset.stemMode = modes[i][0];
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
      pair: "One vocal track and one backing track. Choose Custom to split drums, bass and other instruments separately.",
      auto: "Keep stems with a clear signal. Auto can miss quiet parts or include leakage. Choose Custom to force a stem.",
      voice: "Keep vocals or speech on one track and reduce the backing music. Voices stay together.",
      instrumental: "Keep drums, bass and other instruments together on one track, with vocals reduced.",
      custom: fullMix
        ? "Combining all four stems keeps the original mix. Deselect a stem to remove it."
        : "Choose the parts to keep. Other includes instruments outside vocals, drums and bass.",
    }[settings.mode];
    hint.textContent = useRange
      ? "Only the selected passage will be replaced by aligned tracks."
      : "Entire track. The original stays muted for comparison.";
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
    ...(range ? [scope] : []),
    hint,
    stemQualityField(track, ui, (value) => { settings.quality = value; refresh(); }),
    select("Processing device", [
      ["auto", "Automatic · WebGPU / WASM"],
      ["wasm", "WASM · CPU"],
    ], selectedDevice, (value) => { selectedDevice = value; }),
    player, render,
    textLine("About 79 MB per pack on first use. All four models contribute to each result."),
  );
  refresh();
}
