import { importAudio, duration, peakEnvelope } from "./media.js";
import { createSingerCache, replaceSinger, singerMix } from "./song-voice.js";
import { stemQualities, stemQualityHint } from "./channel-stems.js";
import { mountMaster } from "./transport.js";

// A scratch render outside the project. Changing the reference keeps the
// decoded song and its separation, never a project track or a saved voice.
export function setupSongCover({ $, jobs, work, transport, processAudio, download, filename,
  pause, recording, record }) {
  const box = $("coverDialog"), player = $("coverPlayer"), run = $("coverRun");
  const progress = $("coverProgress"), status = $("coverStatus");
  const cache = createSingerCache(), initial = status.textContent;
  let song, reference, source, output, running, bound = false;
  $("coverClose").parentElement.classList.add("song-head");
  mountMaster($("coverClose"));
  const fileControls = ["coverSong","coverReference","coverRecord","coverClear","coverQuality"];
  const quality = $("coverQuality");
  for (const [value, label] of stemQualities) quality.append(new Option(label, value));
  quality.onchange = () => {
    $("coverQualityHint").textContent = stemQualityHint(quality.value);
    if (output) report("Your current cover is unchanged. Choose Make cover to apply this setting.");
  };
  quality.onchange();
  function refresh() {
    run.disabled = !!running || !song || !reference;
    for (const id of fileControls) $(id).disabled = !!running;
    $("coverCancel").hidden = progress.hidden = !running;
    $("directSinger").classList.toggle("coverReady", !!output);
    $("coverResult").hidden = !output;
    $("coverSource").textContent = song?.name || "Drop a full mix here or browse";
    $("coverTarget").textContent = reference?.name || "Drop a clean voice sample or browse";
  }
  function report(message, amount, error = false) {
    status.textContent = message;
    status.classList.toggle("warning", error);
    if (Number.isFinite(amount)) progress.value = amount;
    else progress.removeAttribute("value");
  }
  function clearOutput() {
    if (!output) return;
    player.pause();
    player.removeAttribute("src");
    player.load();
    URL.revokeObjectURL(output.mixURL);
    URL.revokeObjectURL(output.vocalURL);
    output = null;
  }
  function pick(file, isSong) {
    if (running || !file) return;
    clearOutput();
    if (isSong) {
      cache.clear();
      song = file;
      source = undefined;
    } else reference = file;
    report(song && reference ? "Ready. You can listen before saving the WAV." : initial);
    refresh();
  }
  for (const id of ["coverSong","coverReference"]) {
    const input = $(id), target = input.parentElement;
    input.onchange = () => {
      pick(input.files[0],id === "coverSong");
      input.value = "";
    };
    target.ondragover = e => { e.preventDefault(); target.classList.add("over"); };
    target.ondragleave = () => target.classList.remove("over");
    target.ondrop = e => {
      e.preventDefault();
      target.classList.remove("over");
      pick(e.dataTransfer.files[0],id === "coverSong");
    };
  }
  function reset() {
    clearOutput();
    cache.clear();
    song = source = reference = undefined;
    report(initial);
    refresh();
  }
  function listen(vocal) {
    if (!output) return;
    const url = vocal ? output.vocalURL : output.mixURL;
    if (url === player.src) return;
    const time = player.currentTime, resume = !player.paused;
    player.src = url;
    player.currentTime = time;
    $("coverMixListen").setAttribute("aria-pressed", String(!vocal));
    $("coverVocalListen").setAttribute("aria-pressed", String(vocal));
    if (resume) player.play().catch(e=>report(e.message, null, true));
  }
  $("coverMixListen").onclick = () => listen(false);
  $("coverVocalListen").onclick = () => listen(true);
  $("coverRecord").onclick = () => {
    player.pause();
    record();
  };
  $("directSinger").onclick = () => {
    if (jobs.exclusive || recording()) return;
    pause();
    if (!bound) {
      transport.monitor(player);
      bound = true;
    }
    box.showModal();
  };
  $("coverClose").onclick = () => box.close();
  box.onclose = () => player.pause();
  $("coverClear").onclick = reset;
  $("coverCancel").onclick = () => {
    const job = jobs.pending.find(j=>j.resources.includes("song-cover"));
    if (job) jobs.cancel(job);
  };
  window.addEventListener("pagehide", () => {
    if (running) $("coverCancel").click();
    reset();
  });
  run.onclick = async () => {
    if (running || !song || !reference) return;
    const name = filename(song.name.replace(/\.[^.]+$/, "")).slice(0,84);
    if (jobs.exclusive || jobs.pending.length >= 32)
      return report("Wait for a free job slot and try again.", null, true);
    clearOutput();
    report("Queued…");
    running = true;
    refresh();
    try {
      await work("Making a song cover…", async (signal, job) => {
        job.report = report;
        try {
          report("Reading the reference recording…");
          const target = await importAudio(reference, () => transport.context(), signal);
          if (duration(target) < 0.6 || !(await peakEnvelope(target.blob,target.meta,signal)).some(v=>v>=.003))
            throw Error("Use a longer, clearly audible sample of one voice without music.");
          report("Reading the song…");
          const decoded = source ?? await importAudio(song, () => transport.context(), signal);
          signal.throwIfAborted();
          source = decoded;
          const parts = await replaceSinger(source, signal, {
            target:{...target,name:reference.name}, character:1, quality:quality.value,
          }, processAudio, async vocals => {
            const [result] = await processAudio({op:"voice", track:vocals, reference:target, character:1},signal);
            return result.blob;
          }, {cache,device:job.device,onReuse:()=>report("Using the separated backing…")});
          const mix = await singerMix(parts, source, signal, n=>report("Mixing the cover…",n));
          signal.throwIfAborted();
          const vocal = parts[0].blob;
          output = {mix,vocal,name,mixURL:URL.createObjectURL(mix),vocalURL:URL.createObjectURL(vocal)};
          listen(false);
          report("Cover ready. Listen to the full song or just the converted voice.");
          return "Your cover is ready in Song cover.";
        } catch (e) {
          if (!signal.aborted) report(e.message, null, true);
          throw e;
        }
      }, {targets:[],name,wholeTrack:true,resources:["song-cover"]});
      if (!output && !status.classList.contains("warning")) report("Cancelled.");
    } finally {
      running = false;
      refresh();
    }
  };
  function save(vocal) {
    if (!output) return;
    const current = output;
    const file = current.name + (vocal ? "-cover-vocal.wav" : "-cover.wav");
    return work("Saving cover…",async signal => {
      try {
        const path = await download(vocal ? current.vocal : current.mix, file, signal);
        current.saved = true;
        if (output === current) report("Saved " + path);
        return "Saved " + path;
      } catch (e) {
        if (output === current) report(e.message, null, true);
        throw e;
      }
    }, {lane:"file",targets:[],name:file});
  }
  $("coverSave").onclick = () => save(false);
  $("coverSolo").onclick = () => save(true);
  refresh();
  return {
    acceptTake: file => pick(file,false),
    unsaved: () => !!output && !output.saved,
  };
}
