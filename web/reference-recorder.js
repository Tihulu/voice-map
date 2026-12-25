// A reference stays in this dialog until the user accepts it. Never add a take
// to the arrangement or send audio to the voice engine from the recorder.
export function referenceRecorder({ beforeStart, onTake, report }) {
  const dialog = document.createElement("dialog");
  dialog.id = "referenceRecorder";
  dialog.setAttribute("aria-labelledby", "referenceTitle");
  dialog.innerHTML = `
    <div class="dialogHead">
      <h2 id="referenceTitle">Record a reference voice</h2>
      <span id="referenceClock" role="timer"></span>
    </div>
    <div class="dialogContent">
      <p>Record your own voice or someone who has given permission.
        Speak or sing a short phrase without backing music.</p>
      <p class="hint">Recording stops after 20 seconds. Audio stays on this device.
        Saved projects include the reference you use.</p>
      <p id="referenceStatus" role="status"></p>
      <audio id="referencePlayback" aria-label="Review reference" controls hidden></audio>
      <div class="lineBtns">
        <button id="referenceStart" class="primary">Start recording</button>
        <button id="referenceStop" class="primary" hidden>Stop recording</button>
        <button id="referenceUse" class="primary" hidden>Use recording</button>
        <button id="referenceCancel">Cancel</button>
      </div>
    </div>`;
  document.body.append(dialog);
  const get = name => dialog.querySelector("#reference" + name);
  const start = get("Start"), stop = get("Stop"), use = get("Use"),
    status = get("Status"), clock = get("Clock"), player = get("Playback");
  let current;

  function release(take) {
    clearInterval(take.timer);
    if (take.recorder) {
      const rec = take.recorder;
      rec.onstop = rec.ondataavailable = rec.onerror = null;
      if (rec.state !== "inactive") rec.stop();
    }
    take.stream?.getTracks().forEach(track => track.stop());
    take.stream = take.recorder = null;
  }
  function reset() {
    const take = current;
    current = null;
    if (take) release(take);
    if (take?.url) {
      player.pause();
      player.removeAttribute("src");
      player.load();
      URL.revokeObjectURL(take.url);
    }
    clock.textContent = status.textContent = "";
    status.classList.remove("warning");
    use.hidden = stop.hidden = player.hidden = true;
    start.hidden = start.disabled = false;
    start.textContent = "Start recording";
    start.className = "primary";
  }
  function cancel() {
    reset();
    if (dialog.open) dialog.close();
  }
  function fail(take, message) {
    if (current !== take) return;
    reset();
    status.textContent = message;
    status.classList.add("warning");
    report(message, true);
  }
  stop.onclick = () => {
    const rec = current?.recorder;
    if (rec?.state !== "recording") return;
    stop.hidden = true;
    status.textContent = "Preparing recording…";
    rec.stop();
  };
  start.onclick = async () => {
    if (!dialog.open || start.disabled || start.hidden) return;
    reset();
    const take = current = {};
    start.disabled = true;
    status.textContent = "Waiting for microphone access…";
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
        throw Error("Microphone recording is unavailable. Choose a reference file instead.");
      beforeStart();
      take.stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      // Permission may arrive after Cancel or after reopening for another song.
      if (current !== take || !dialog.open) return release(take);
      const rec = take.recorder = new window.MediaRecorder(take.stream);
      const chunks = [];
      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      rec.onerror = () => fail(take, "The microphone stopped unexpectedly. Try recording again.");
      rec.onstop = () => {
        if (current !== take) return;
        release(take);
        if (!chunks.length) return fail(take, "No audio was captured. Try recording again.");
        const type = chunks[0].type || rec.mimeType;
        const ext = type.includes("mp4") ? ".m4a" : type.includes("ogg") ? ".ogg" : ".webm";
        take.file = new File(chunks, "Reference" + ext, { type });
        player.src = take.url = URL.createObjectURL(take.file);
        stop.hidden = true;
        start.disabled = start.hidden = use.hidden = player.hidden = false;
        start.textContent = "Record again";
        start.className = "";
        status.textContent = "Microphone off. Review your take before using it.";
        use.focus();
      };
      rec.start(1000);
      start.hidden = true;
      stop.hidden = false;
      stop.focus();
      status.textContent = "Recording…";
      const began = performance.now();
      function tick() {
        if (current !== take) return;
        const seconds = Math.floor((performance.now() - began) / 1000);
        clock.textContent = "0:" + String(Math.min(20, seconds)).padStart(2, "0") + " / 0:20";
        if (seconds >= 20) stop.click();
      }
      take.timer = setInterval(tick, 250);
      tick();
    } catch (e) {
      fail(take, e.name === "NotAllowedError" ? "Allow microphone access or choose a reference file." : e.message);
    }
  };
  use.onclick = async () => {
    const file = current?.file;
    if (!file || !dialog.open) return;
    cancel();
    try { await onTake(file); } catch (e) { report(e.message, true); }
  };
  get("Cancel").onclick = cancel;
  dialog.oncancel = e => { e.preventDefault(); cancel(); };
  dialog.onclose = () => { if (!dialog.open) reset(); };
  window.addEventListener("pagehide", cancel);
  return {
    open() { if (!dialog.open) dialog.showModal(); },
    active: () => dialog.open,
    cancel,
  };
}
