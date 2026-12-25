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
  w.Worker = class {
    constructor(url, options) {
      if (!url.pathname.endsWith("/process.js")) return new Worker(url, options);
    }
    postMessage({ op, track, settings, character, reference }) {
      const seconds = track.meta.frames / track.meta.rate;
      calls.push([op, seconds]);
      const done = tracks => this.onmessage({data:{type:"done",tracks}});
      const fail = message => this.onmessage({data:{type:"error",message}});
      queueMicrotask(() => {
        if (op === "split" && settings.mode === "pair" && track.meta.channels === 2)
          done([{ name:"Vocals", blob:silence(44100, 2, seconds) },
            { name:"Instrumental", blob:silence(44100, 2, seconds) }]);
        else if (op === "voice" && character > 0 && track.meta.rate === 44100 && reference?.meta.rate === 16000)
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
    unchanged();
    fileInput("referenceFile", new w.File([silence(16000, 1, 1)], "Target.wav"));
    await interact();
    adjust("Output", "wav");
    adjust("Vocal level", "-3", "input");
    button("Preview 6 s").click();
    await interact();
    ok(button("Original") && button("New mix") && !captures.length, "A/B controls");
    unchanged();
    button("Save song WAV").click();
    await interact();
    ok(captures.length === 1, "Song download");
    const [name,url] = captures.pop();
    const meta = await inspectWave(await (await fetch(url)).blob());
    ok(name === "Song-new-singer.wav" && meta.rate === 44100 && meta.channels === 2 &&
      meta.bits === 24 && meta.frames === 8 * 44100, "Stereo song WAV format");
    unchanged();
    adjust("Output", "edit");
    button("Replace singer").click();
    await interact();
    ok(count() === 3 && d.querySelector("#lanes .muted .laneTitle")?.textContent === "Song", "Mute source");
    const rows = [...d.querySelectorAll("#lanes .lane:not(.muted)")];
    ok(rows.length === 2 && rows[0].querySelector(".laneTitle").textContent === "Song · Vocals → Target.wav" &&
      rows[0].querySelector("small").textContent.includes("-3.0 dB") &&
      rows[1].querySelector(".laneTitle").textContent === "Song · Instrumental", "Editable song tracks");
    ok(calls.map(x => x.join(":")).join() === "split:8,voice:8,split:6,voice:6,split:8,voice:8,split:8,voice:8",
      "Each conversion must separate once and only map the vocal");
    get("undo").click();
    unchanged();
    for (let i = 0; i < 5 && count(); i++) get("undo").click();
    ok(count() === 0, "Undo song import");
    d.querySelector("[data-tab=channel]").click();
  } finally {
    w.Worker = Worker;
    delete picked.click;
  }
}
