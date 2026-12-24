export function recorder({ onTake, report, pause, busy,
  button = document.getElementById("record"),
  other = document.getElementById("recordTake"),
}) {
  let recorder,
    stream,
    timer,
    waiting = false;
  function reset() {
    clearInterval(timer);
    stream?.getTracks().forEach((t) => t.stop());
    recorder = null;
    stream = null;
    button.classList.remove("recording");
    button.setAttribute("aria-label", "Record microphone");
    button.title = "Record microphone";
    if (other) other.lastChild.textContent = "Record";
  }
  async function toggle() {
    if (recorder) {
      if (recorder.state === "recording") recorder.stop();
      return;
    }
    if (waiting || busy()) return;
    waiting = true;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
        throw Error("This browser does not support microphone capture.");
      pause();
      stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      const chunks = [];
      recorder = new MediaRecorder(stream);
      const start = performance.now(),
        mime = recorder.mimeType;
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = () => {
        reset();
        report("The microphone stopped unexpectedly.", true);
      };
      recorder.onstop = () => {
        reset();
        if (!chunks.length) {
          report("No audio was captured.", true);
          return;
        }
        const ext = mime.includes("mp4") ? ".m4a" : ".webm";
        onTake(
          new File(
            chunks,
            "Take " + new Date().toLocaleTimeString("en-GB") + ext,
            { type: mime },
          ),
        );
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
      timer = setInterval(tick, 500);
    } catch (e) {
      reset();
      report(e.message, true);
    } finally {
      waiting = false;
    }
  }
  button.onclick = toggle;
  if (other) other.onclick = toggle;
  window.addEventListener("pagehide", reset);
  return () => waiting || !!recorder;
}
