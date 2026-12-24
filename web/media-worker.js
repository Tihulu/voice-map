// One worker per long operation. Blobs are immutable handles, and only the
// final waveform array is transferred back. Termination cancels pending I/O.
import { clipPart, mixdown, peakEnvelope, renderChannel } from "./media.js";
import { patch } from "./edits.js";

self.onmessage = async ({ data }) => {
  let next = 0;
  const progress = (fraction) => {
    if (performance.now() < next && fraction < 1) return;
    next = performance.now() + 100;
    self.postMessage({ progress: fraction });
  };
  try {
    let output;
    if (data.op === "peaks") {
      output = await peakEnvelope(
        data.blob, data.meta, null, data.previous, data.section, progress,
      );
    } else if (data.op === "mix") {
      output = await mixdown(data.tracks, data.from, data.to, progress);
    } else if (data.op === "channel") {
      output = await renderChannel(data.tracks, progress);
    } else if (data.op === "clip") {
      output = await clipPart(data.track, data.first, data.last, new AbortController().signal);
    } else if (data.op === "patch") {
      output = await patch(
        data.track, data.range, data.action, new AbortController().signal,
        data.replacement, data.amount,
      );
    } else throw Error("Unknown media task.");
    self.postMessage({ output }, output instanceof Float32Array ? [output.buffer] : []);
  } catch (e) {
    self.postMessage({ error: e.message || "Media processing failed." });
  }
};
