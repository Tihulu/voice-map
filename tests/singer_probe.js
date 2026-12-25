// Exercise the complete UI without downloading models or playing audio.
// The model workers return silence. All file handling, preview, export,
// job handling and changes to the mixer use the production code.
import { pcmHeader, inspectWave } from "./media.js";

export async function checkSinger({ w, d, get, ok, until, interact, fileInput, captures }) {
  const panel = get("panel"), Worker = w.Worker;
  const count = () => d.querySelectorAll("#lanes .lane").length;
  const unchanged = () => ok(count() === 1 && !d.querySelector("#lanes .muted"), "Song changed unexpectedly");
  const button = name => [...panel.querySelectorAll("button")].find(b => b.textContent === name);
  const control = label => [...panel.querySelectorAll("label")].find(l => l.textContent === label).control;
  function adjust(label, value, event = "change") {
    const field = control(label);
    field.value = value;
    field.dispatchEvent(new w.Event(event, { bubbles: true }));
  }
  function silence(rate, channels, seconds) {
    const frames = Math.round(rate * seconds);
    return new w.Blob([pcmHeader(rate, channels, frames, 16), new Uint8Array(frames * channels * 2)]);
  }
  const picked = get("songFile");
  picked.click = () => fileInput("songFile", new w.File([silence(48000, 2, 8)], "Song.wav"));
  const calls = [];
  let expectedQuality = "detail";
  function expectCalls(...expected) {
    const actual = calls.splice(0).join(", ");
    ok(actual === expected.join(", "), "Expected " + expected.join(", ") + ", got " + actual);
  }
  async function preview(label, ...expected) {
    button(label).click();
    await interact();
    expectCalls(...expected);
    for (const name of ["Original", "New mix", "New vocal", "Backing"])
      ok(button(name) && !button(name).disabled, "Missing preview option " + name);
    ok(!captures.length, "Preview triggered a download");
    unchanged();
  }
  async function saveSong(...expected) {
    adjust("Output", "wav");
    button("Save song WAV").click();
    await interact();
    expectCalls(...expected);
    ok(captures.length === 1, "Song download");
    const [name,url] = captures.pop();
    const meta = await inspectWave(await (await fetch(url)).blob());
    ok(name === "Song-new-singer.wav" && meta.rate === 44100 && meta.channels === 2 &&
      meta.bits === 24 && meta.frames === 8 * 44100, "Stereo song WAV format");
    unchanged();
  }
  w.Worker = class {
    constructor(url, options) {
      if (!url.pathname.endsWith("/process.js")) return new Worker(url, options);
    }
    postMessage({ op, track, settings, character, reference }) {
      const seconds = track.meta.frames / track.meta.rate;
      calls.push(op === "voice" ? "voice:" + seconds + ":" + reference?.meta.rate : op + ":" + seconds);
      const done = tracks => this.onmessage({data:{type:"done",tracks}});
      const fail = message => this.onmessage({data:{type:"error",message}});
      queueMicrotask(() => {
        if (op === "split" && settings.mode === "pair" && settings.quality === expectedQuality && track.meta.channels === 2)
          done([{ name:"Vocals", blob:silence(44100, 2, seconds) },
            { name:"Instrumental", blob:silence(44100, 2, seconds) }]);
        else if (op === "voice" && character > 0 && track.meta.rate === 44100 &&
          [16000, 24000].includes(reference?.meta.rate))
          done([{blob:silence(22050, 1, seconds)}]);
        else if (op === "voice" && reference?.meta.rate === 8000) fail("Test conversion failed");
        else fail("Unexpected model request");
      });
    }
    terminate() {}
  };
  try {
    d.querySelector("#tasks [data-start=singer]").click();
    await interact();
    ok(button("Full song")?.getAttribute("aria-pressed") === "true", "Full song shortcut");
    ok(control("Output").value === "wav", "Song export default");
    fileInput("referenceFile", new w.File([silence(8000, 1, 1)], "Bad.wav"));
    await interact();
    adjust("Output", "edit");
    button("Replace singer").click();
    await until(() => get("activityText").textContent === "Test conversion failed", "conversion failure");
    expectCalls("split:8", "voice:8:8000");
    unchanged();
    fileInput("referenceFile", new w.File([silence(16000, 1, 1)], "Target.wav"));
    await interact();
    await preview("Preview 6 s", "split:6", "voice:6:16000");
    adjust("Vocal level", "-3", "input");
    await preview("Update preview", "voice:6:16000");
    // Neither a failed render nor a cached excerpt can supply full-length stems.
    await saveSong("split:8", "voice:8:16000");

    // The target changes while both the excerpt and the song stay the same.
    // Distinct sample rates let the worker detect a stale target independently.
    fileInput("referenceFile", new w.File([silence(24000, 1, 1)], "Second.wav"));
    await interact();
    await preview("Preview 6 s", "voice:6:24000");
    await saveSong("voice:8:24000");
    adjust("Vocal level", "0", "input");
    adjust("Output", "vocal");
    button("Save vocal WAV").click();
    await interact();
    expectCalls("voice:8:24000");
    ok(captures.length === 1, "Vocal download");
    const [name,url] = captures.pop();
    const meta = await inspectWave(await (await fetch(url)).blob());
    ok(name === "Song-new-vocal.wav" && meta.rate === 22050 && meta.channels === 1 &&
      meta.bits === 16 && meta.frames === 8 * 22050, "Vocal alone in native format");
    unchanged();

    // The reference and original stay the same. A quality change must
    // invalidate both caches and reach the worker on the next split.
    ok(control("Separation quality").value === "detail", "Wide default");
    expectedQuality = "strong";
    adjust("Separation quality", expectedQuality);
    await interact();
    await preview("Preview 6 s", "split:6", "voice:6:24000");
    await saveSong("split:8", "voice:8:24000");
    get("clearSingerCache").click();
    await interact();
    await preview(button("Update preview") ? "Update preview" : "Preview 6 s", "split:6", "voice:6:24000");
    await saveSong("split:8", "voice:8:24000");
    adjust("Vocal level", "-3", "input");
    adjust("Output", "edit");
    button("Replace singer").click();
    await interact();
    expectCalls("voice:8:24000");
    ok(count() === 3 && d.querySelector("#lanes .muted .laneTitle")?.textContent === "Song", "Mute source");
    const rows = [...d.querySelectorAll("#lanes .lane:not(.muted)")];
    ok(rows.length === 2 && rows[0].querySelector(".laneTitle").textContent === "Song · Vocals → Second.wav" &&
      rows[0].querySelector("small").textContent.includes("-3.0 dB") &&
      rows[1].querySelector(".laneTitle").textContent === "Song · Instrumental", "Editable song tracks");
    get("undo").click();
    unchanged();
    for (let i = 0; i < 10 && count(); i++) get("undo").click();
    ok(count() === 0, "Undo song import");
    d.querySelector("[data-tab=channel]").click();
  } finally {
    w.Worker = Worker;
    delete picked.click;
  }
}
