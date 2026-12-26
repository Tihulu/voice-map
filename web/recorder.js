// Some browsers only settle on a container once recording starts. The actual
// chunks take precedence over a requested type or an empty initial mimeType.
export function recordedFile(name, chunks, recorder) {
  const type = chunks.find(chunk => /^(audio|video)\//i.test(chunk.type))?.type ||
    recorder.mimeType || "";
  const container = type.split(";")[0].trim().toLowerCase().split("/")[1];
  const extension = container === "mp4" || container === "x-m4a" ? "m4a"
    : container === "ogg" ? "ogg" : container === "wav" ? "wav" : "webm";
  return new File(chunks, name + "." + extension, { type });
}

export function recorder({ onTake, report, pause, busy,
  button = document.getElementById("record"),
  other = document.getElementById("recordTake"),
}) {
  let current;
  function reset() {
    const take = current;
    current = null;
    if (!take) return;
    clearInterval(take.timer);
    if (take.recorder) {
      const rec = take.recorder;
      rec.onstop = rec.onerror = rec.ondataavailable = null;
      if (rec.state !== "inactive") rec.stop();
    }
    take.stream?.getTracks().forEach((t) => t.stop());
    button.classList.remove("recording");
    button.setAttribute("aria-label", "Record microphone");
    button.title = "Record microphone";
    if (other) other.lastChild.textContent = "Record";
  }
  async function toggle() {
    if (current) {
      const rec = current.recorder;
      if (rec && rec.state !== "inactive") rec.stop();
      return;
    }
    if (busy()) return;
    const take = current = {};
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
        throw Error("This browser does not support microphone capture.");
      pause();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      // The page can leave and return from the back/forward cache while
      // permission is pending. Never start or disturb another take then.
      if (current !== take) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      take.stream = stream;
      const chunks = [];
      const recorder = take.recorder = new window.MediaRecorder(stream);
      const start = performance.now();
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = () => {
        if (current !== take) return;
        reset();
        report("The microphone stopped unexpectedly.", true);
      };
      recorder.onstop = () => {
        if (current !== take) return;
        reset();
        if (!chunks.length) {
          report("No audio was captured.", true);
          return;
        }
        const time = new Date().toLocaleTimeString("en-GB").replaceAll(":", "-");
        onTake(recordedFile("Take " + time, chunks, recorder));
      };
      recorder.start(1000);
      button.classList.add("recording");
      button.setAttribute("aria-label", "Stop recording");
      button.title = "Stop recording";
      if (other) other.lastChild.textContent = "Stop recording";
      const tick = () => {
        const s = Math.floor((performance.now() - start) / 1000);
        report(
          "Recording · " +
            Math.floor(s / 60) +
            ":" +
            String(s % 60).padStart(2, "0") +
            " · Press the red square to finish.",
        );
      };
      tick();
      take.timer = setInterval(tick, 500);
    } catch (e) {
      if (current !== take) return;
      reset();
      report(e.name === "NotAllowedError" ? "Allow microphone access or import an audio file." : e.message, true);
    }
  }
  button.onclick = toggle;
  if (other) other.onclick = toggle;
  window.addEventListener("pagehide", reset);
  return () => !!current;
}
