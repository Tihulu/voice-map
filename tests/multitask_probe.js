// The mixer is real. Only hold the DSP replies so jobs can finish out of
// order without timers or model downloads. Run from tests/web_studio.py.
import { readFrames, WaveWriter } from "./media.js";
import { packProject, unpackProject } from "./project.js";

export async function checkMultitasking({
  w, d, get, ok, until, interact, fileInput, tool, press, setTime, captures, dry,
}) {
  const rate = 44100;
  const wave = samples => {
    const writer = new WaveWriter(rate, 1);
    writer.write([samples]);
    return writer.finish();
  };
  const names = ["Amber", "Blue", "Cyan", "Desk"];
  const scale = [1, -.5, .5, -1];
  const tracks = names.map((name, i) => {
    const blob = wave(dry.map(x => x * scale[i]));
    return { name, id: name, blob, original: blob, gain: 0, pan: 0, start: 0 };
  });
  const session = packProject("Multitasking", tracks);
  fileInput("projectFile", new w.File([session], "Multitasking.vmap"));
  await interact();
  tool("studioVoice");
  const ids = [...d.querySelectorAll(".lane")].map(el => el.dataset.id);
  ok(ids.length === 4, "Multitasking project");
  const lane = i => d.querySelector('.lane[data-id="' + ids[i] + '"]');
  const job = i => d.querySelector('#jobList .jobRow[data-track="' + ids[i] + '"]');
  const state = (i, phase) => job(i)?.dataset.state === phase;
  const choose = async i => {
    const button = lane(i).querySelector(".laneTitle");
    ok(!button.closest("[inert]") && !button.disabled, "Locked lane " + names[i]);
    button.click();
    await until(() => lane(i).classList.contains("selected"), "select " + names[i]);
  };
  const save = async () => {
    ok(!get("saveProject").disabled && !get("saveProject").closest("[inert]"), "Project saving blocked");
    get("saveProject").click();
    await until(() => captures.length === 1, "multitasking project save");
    const saved = await (await fetch(captures.pop()[1])).blob();
    return (await unpackProject(saved)).tracks;
  };
  const workers = [], Worker = w.Worker;
  w.Worker = class {
    postMessage(data) {
      if (data.op === "pause") {
        this.paused = true;
        queueMicrotask(() => this.emit({type:"paused", fraction:.25}));
      } else if (data.op === "resume") {
        this.paused = false;
        queueMicrotask(() => this.emit({type:"progress", message:"Running", fraction:.5}));
      } else {
        this.request = structuredClone(data);
        workers.push(this);
        queueMicrotask(() => this.emit({type:"progress", message:"Working", fraction:.1}));
      }
    }
    emit(data) {
      if (!this.closed) this.onmessage({data});
    }
    finish(samples) {
      ok(!this.closed && !this.paused, "Wrong job stopped");
      this.emit({type:"done", tracks:[{blob:wave(samples)}]});
    }
    terminate() { this.closed = true; }
  };
  try {
    setTime("inTime", .25);
    setTime("outTime", 1.25);
    press("Apply to selection");
    await until(() => workers.length === 1 && state(0, "running"), "first job");
    ok(workers[0].request.track.meta.frames === rate, "Selected input length");
    get("clearRange").click();
    await choose(1);
    press("Enhance voice");
    await until(() => workers.length === 2 && state(1, "running"), "parallel job");
    ok(state(0, "running") && w.studioBusy(), "Jobs did not overlap");
    if (get("jobDrawer").hidden) get("jobToggle").click();
    ok(!get("jobDrawer").hidden && !job(0).querySelector(".jobPause").hidden, "Jobs drawer blocked");
    job(0).querySelector(".jobPause").click();
    await until(() => state(0, "paused"), "pause first job");
    ok(workers[0].paused && !workers[1].paused && state(1, "running"), "Wrong pause target");
    job(0).querySelector(".jobPause").click();
    await until(() => state(0, "running") && !workers[0].paused, "resume first job");

    get("jobClose").click();
    await choose(2);
    press("Enhance voice");
    await until(() => state(2, "queued"), "third job queued");
    ok(workers.length === 2, "Queued job used a worker early");
    await choose(3);
    tool("mixer");
    const gain = d.querySelector('#console [data-id="' + ids[3] + '"] [data-fader="gain"] input');
    ok(gain && !gain.disabled && !gain.closest("[inert]") && !get("console").hidden, "Mixer blocked");
    gain.value = "-7";
    gain.dispatchEvent(new w.Event("input"));
    ok(lane(3).querySelector(".laneHead small").textContent.includes("-7.0 dB"), "Gain blocked");
    // A project save runs in its own file slot and includes only committed audio.
    const snapshot = await save();
    ok(snapshot.length === 4 && snapshot[3].gain === -7, "Wrong in-flight project snapshot");
    ok(state(0, "running") && state(1, "running") && state(2, "queued"), "Save interrupted audio jobs");
    ok(!get("play").disabled && !get("play").closest("[inert]"), "Play locked");
    get("play").click();
    await until(() => get("play").getAttribute("aria-label") === "Pause", "play during processing");
    tool("channel");
    const ruler = get("ruler"), box = ruler.getBoundingClientRect();
    ruler.dispatchEvent(new w.MouseEvent("click", {clientX: box.left + box.width / 2}));
    await until(() => get("play").getAttribute("aria-label") === "Pause" &&
      get("clock").textContent.startsWith("0:01."), "seek while rendering");
    ok(!get("add").disabled && get("openProject").disabled, "Import and project replacement guards");
    fileInput("audioFiles", new w.File([wave(dry)], "Extra.wav", {type:"audio/wav"}));
    await until(() => d.querySelectorAll(".lane").length === 5, "import while rendering");
    ok(state(0, "running") && state(1, "running") && state(2, "queued"), "Import interrupted jobs");
    ok(get("play").getAttribute("aria-label") === "Pause", "Import stopped playback");
    get("play").click();
    await choose(3);
    setTime("inTime", 1.5);
    setTime("outTime", 1.8);
    if (get("jobDrawer").hidden) get("jobToggle").click();
    job(1).querySelector(".jobCancel").click();
    get("jobClose").click();
    await until(() => workers.length === 3 && state(2, "running"), "promote third job");
    ok(workers[1].closed && !workers[0].closed && state(0, "running"), "Wrong cancel target");
    ok(workers[2].request.track.meta.frames === dry.length, "Queue used a later selection");
    const {blob, meta} = workers[2].request.track;
    const [input] = await readFrames(blob, meta, 0, meta.frames);
    ok(input.every((x, i) => x === dry[i] * scale[2]), "Queue used the wrong track");
    workers[2].finish(dry);
    await until(() => d.querySelectorAll(".lane").length === 6, "third job committed");
    ok(w.studioBusy() && lane(3).classList.contains("selected"), "Job stole selection");
    workers[0].finish(new Float32Array(rate));
    await interact();
    ok(lane(3).classList.contains("selected") && get("toolTitle").textContent === "Inspector", "Inspector changed");
    ok(+get("inTime").value === 1.5 && +get("outTime").value === 1.8, "Current selection changed");

    ok(w.hasStudioChanges(), "Later renders marked as saved by an earlier snapshot");
    const out = await save();
    await interact();
    ok(out.map(t => t.name).join("|") === "Amber|Blue|Cyan|Cyan · Studio|Desk|Extra", "Misplaced or cancelled result");
    ok(out[4].gain === -7 && out[2].mute && !out[1].mute, "Edits or mute state lost");
    const [a] = await readFrames(out[0].blob, out[0].meta, 0, dry.length);
    ok(a.every((x, i) => i >= .25*rate && i < 1.25*rate || x === dry[i]), "Edited outside captured range");
    ok(a.slice(.3*rate, 1.2*rate).every(x => x === 0), "Original selection was not patched");
    for (const [index, factor] of [[1, -.5], [2, .5], [3, 1], [4, -1], [5, 1]]) {
      const t = out[index], [samples] = await readFrames(t.blob, t.meta, 0, dry.length);
      ok(samples.every((x, i) => x === dry[i]*factor), "Wrong output on " + t.name);
    }
  } finally { w.Worker = Worker; }
}
