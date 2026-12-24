// Run in a real browser worker against the built WASM module. The only test
// signal is a single detuned calibration oscillator with a noise/silence gate.
import { tune } from "./tune.js";
import { inspectWave, readFrames, WaveWriter } from "./media.js";

function check(ok, message) {
  if (!ok) throw Error(message);
}

async function calibration(rate, channels, hz, step = 0) {
  const writer = new WaveWriter(rate, channels);
  let seed = 41;
  const left = Float32Array.from({ length: 5 * rate + 73 }, (_, i) => {
    const t = i / rate;
    if (t > 1.5 && t < 4.65 && hz)
      return 0.3 * Math.sin(2 * Math.PI * (hz * t + step * Math.max(0, t - 3)));
    // Noise in both skipped chunks and active WASM blocks must stay dry.
    if (
      hz &&
      ((t > 0.4 && t < 0.65) || (t > 1.15 && t < 1.45) || (t > 4.7 && t < 4.85))
    ) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return 0.1 * (seed / 2 ** 32 - 0.5);
    }
    return 0;
  });
  // Opposite polarity catches pitch detectors that simply sum stereo.
  writer.write(channels === 1 ? [left] : [left, left.map((x) => -x)]);
  const blob = writer.finish();
  return { blob, meta: await inspectWave(blob) };
}

function frequency(samples, rate, from, to) {
  let first = 0,
    last = 0,
    count = 0;
  for (let i = Math.floor(from * rate); i < Math.floor(to * rate); i++) {
    if (samples[i - 1] < 0 && samples[i] >= 0) {
      last = i - samples[i] / (samples[i] - samples[i - 1]);
      if (!count++) first = last;
    }
  }
  return ((count - 1) * rate) / (last - first);
}

async function measure(track, settings) {
  let previous = 0;
  const [{ blob }] = await tune(track, settings, (message, fraction) => {
    check(message && fraction >= previous && fraction <= 1, "Invalid progress");
    previous = fraction;
  });
  check(previous === 1, "Pitch correction did not finish");
  const meta = await inspectWave(blob);
  const { rate, channels, frames } = track.meta;
  check(
    meta.rate === rate && meta.channels === channels && meta.frames === frames,
    "Changed sample layout or duration",
  );
  const original = await readFrames(track.blob, track.meta, 0, frames);
  const output = await readFrames(blob, meta, 0, frames);
  for (let c = 0; c < channels; c++) {
    const x = output[c];
    check(x.every(Number.isFinite), "Non-finite samples");
    check(
      x.every(
        (v, i) => (i > 1.48 * rate && i < 4.67 * rate) || v === original[c][i],
      ),
      "Unvoiced samples or silence changed",
    );
    const onset = x.findIndex((v, i) => i > rate && Math.abs(v) > 0.05);
    check(
      Math.abs(onset - rate * 1.5) <= rate * 0.005,
      "Latency was not trimmed",
    );
  }
  if (channels === 2) {
    check(
      output[1].every((v, i) => Math.abs(v + output[0][i]) < 0.002),
      "Stereo alignment changed",
    );
  }
  const hz = (from, to) => frequency(output[0], rate, from, to);
  return {
    attack: hz(1.53, 1.61),
    stable: hz(2.4, 2.9),
    step: hz(3.03, 3.11),
    late: hz(3.8, 4.4),
    release: hz(4.53, 4.61),
  };
}

async function run() {
  const input = await calibration(44100, 2, 225.4);
  const { stable: hard } = await measure(input, { preset: "hard" });
  check(Math.abs(hard - 220) < 1, "Hard correction measured " + hard);
  const { stable: natural } = await measure(input, { preset: "natural" });
  check(
    natural > hard + 0.5 && natural < 224,
    "Natural strength measured " + natural,
  );
  const { stable: soft } = await measure(input, { preset: "soft" });
  check(
    soft > natural + 0.5 && soft < 225.4,
    "Subtle strength measured " + soft,
  );
  const mono = await calibration(48000, 1, 225.4);
  const { stable: custom } = await measure(mono, {
    preset: "hard",
    scale: "major",
    key: 3,
    referenceHz: 442,
    formants: false,
  });
  const expected = 221 * 2 ** (1 / 12);
  check(
    Math.abs(custom - expected) < 1,
    "Scale/key or A4 ignored, measured " + custom,
  );
  // Step the detuning from sharp to flat without changing the target. A
  // stale shift on a new pitch can push it further away from the target.
  const drift = await calibration(22050, 1, 225.4, -10.8);
  const fast = await measure(drift, { preset: "hard" });
  const slow = await measure(drift, { preset: "hard", retuneMs: 250 });
  const ramp = await measure(drift, {
    preset: "hard",
    attackMs: 200,
    releaseMs: 300,
  });
  check(
    Math.abs(fast.step - 220) < 1 && Math.abs(fast.late - 220) < 1,
    "Did not follow the pitch change",
  );
  check(
    slow.step > 214.6 &&
      slow.step < fast.step - 1 &&
      Math.abs(slow.late - 220) < 1,
    "Retune time did not control convergence",
  );
  check(
    ramp.attack > fast.attack + 2 &&
      ramp.release < fast.release - 2 &&
      Math.abs(ramp.stable - 220) < 1,
    "Attack or release did not shape the response",
  );
  for (const settings of [{ strength: 0 }, { minHz: 260 }, { maxHz: 180 }]) {
    const [out] = await tune(input, settings);
    check(
      out.blob === input.blob,
      "Expected exact dry bypass for " + JSON.stringify(settings),
    );
  }
  const silence = await calibration(16000, 1, 0);
  check(
    (await tune(silence))[0].blob === silence.blob,
    "Silence was processed",
  );
  let rejected = false;
  try {
    await tune(input, { minHz: 440, maxHz: 220 });
  } catch {
    rejected = true;
  }
  check(rejected, "Invalid register limits accepted");
  return (
    "PASS · 225.4 Hz input, hard " +
    hard.toFixed(2) +
    " Hz, natural " +
    natural.toFixed(2) +
    " Hz, custom " +
    custom.toFixed(2) +
    " Hz. Pitch tracking, response controls, stereo, latency, frame count, dry bypass, noise, silence and register limits verified."
  );
}
run().then(
  (result) => postMessage(result),
  (error) => postMessage("FAIL " + error.stack),
);
