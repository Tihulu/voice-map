// Tone profiles change EQ and sibilance control, leaving noise, room, output
// gain and the wet/dry mix under the user's control.
export const studioProfiles = {
  Natural: { warmth: 0.29, clarity: 0.40, deEss: 0.44 },
  Bright: { warmth: 0.08, clarity: 0.84, deEss: 0.52 },
  Full: { warmth: 0.81, clarity: 0.50, deEss: 0.42 },
  Warm: { warmth: 0.65, clarity: 0.12, deEss: 0.65 },
};

export const studioDefaults = {
  mode: "studio", profile: "Natural", ...studioProfiles.Natural,
  denoise: 0.86, room: 0.46, leveling: 0.62, highpass: 72,
  compression: 0.32, gateDb: -65, gainDb: 0, mix: 1,
};

// Unity-peak bandpass in transposed direct form II. Adding a weighted band
// to the original gives a bell EQ with no delay compensation or block edges.
function band(rate, channels, hz, q) {
  const w = 2 * Math.PI * Math.min(hz / rate, 0.405);
  const a = Math.sin(w) / (2 * q);
  const b0 = a / (1 + a);
  const a1 = -2 * Math.cos(w) / (1 + a), a2 = (1 - a) / (1 + a);
  const z1 = new Float64Array(channels), z2 = new Float64Array(channels);
  return (x, c) => {
    const y = x * b0 + z1[c];
    z1[c] = z2[c] - a1 * y;
    z2[c] = -x * b0 - a2 * y;
    return y;
  };
}

const unit = x => Math.max(0, Math.min(1, x));
const gain = db => 10 ** (db / 20);

// One continuous state per render. Linked detectors control independent
// channel filters so a stereo image never shifts when a consonant peaks.
export function studioStage(rate, channels, {room, warmth, clarity, deEss, leveling}) {
  const body = band(rate, channels, 170, 0.83);
  const lowMid = band(rate, channels, 440, 0.92);
  const presence = band(rate, channels, 3120, 0.78);
  const sibilance = band(rate, channels, 6450, 0.83);
  const lift = gain(4.5 * warmth) - 1;
  const focus = gain(5 * clarity) - 1;
  const cut = 1 - gain(-3.5 * clarity);
  const brightness = new Float64Array(channels);
  const follow = t => 1 - Math.exp(-1 / (t * rate));
  const short = follow(0.007), fast = follow(0.002), smooth = follow(0.045);
  const slow = follow(0.32), up = follow(0.48), down = follow(0.068);
  const step = Math.max(1, Math.round(rate * 0.002));
  const past = new Float64Array(Math.max(1, Math.round(0.052 * rate)));
  const decay = Math.exp(-1 / (rate * 0.175));
  let cursor = 0, block = 0, speech = 0, highs = 0, mids = 0, low = 0;
  let previous = 0, mean = 0, roomGain = 1, highCut = 0, eq = 1;
  let level = 1, wanted = 1;

  return (planes, i) => {
    let peak = 0, highPeak = 0, midPeak = 0, lowPeak = 0;
    for (let c = 0; c < channels; c++) {
      const x = planes[c][i];
      const b = body(x,c), m = lowMid(x,c);
      const y = x + lift * eq * b - cut * m + focus * presence(x,c);
      brightness[c] = sibilance(y,c);
      planes[c][i] = y;
      peak = Math.max(peak, x*x);
      highPeak = Math.max(highPeak, brightness[c] * brightness[c]);
      midPeak = Math.max(midPeak, m*m);
      lowPeak = Math.max(lowPeak, b*b);
    }
    speech += short * (peak - speech);
    highs += short * (highPeak - highs);
    mids += smooth * (midPeak - mids);
    low += smooth * (lowPeak - low);

    // A close mic may already have excess bass. Back off the low boost when
    // the body of the voice consistently dominates the low midrange.
    const lowShare = low / (low + mids + 1e-8);
    eq += smooth * (1 - 0.72 * unit((lowShare - 0.58) / 0.34) - eq);
    const hiss = unit((highs / (speech + 1e-8) - 0.16) / 0.62);
    const attenuate = deEss * 0.75 * hiss;
    highCut += (attenuate > highCut ? fast : smooth) * (attenuate - highCut);

    // Estimate late room energy from delayed speech power. Preserve new
    // onsets and sustained vowels, soften just the decays between syllables.
    previous = Math.max(previous * decay, past[cursor]);
    past[cursor] = speech;
    if (++cursor === past.length) cursor = 0;
    const tail = unit((previous - 2.4 * speech) / (previous + 1e-10));
    const direct = 1 - 0.73 * room * tail;
    roomGain += (direct > roomGain ? fast : smooth) * (direct - roomGain);

    // Follow active phrases rather than lifting the noise between them.
    // The target is a moving RMS reference, not an integrated LUFS claim.
    if (speech > 1e-5 && tail < 0.7) {
      mean = mean ? mean + slow * (speech - mean) : speech;
      if (block-- <= 0) {
        const correction = Math.max(-10, Math.min(9, -20 - 10 * Math.log10(mean)));
        wanted = gain(leveling * correction);
        block = step - 1;
      }
    }
    level += (wanted < level ? down : up) * (wanted - level);
    for (let c = 0; c < channels; c++)
      planes[c][i] = (planes[c][i] - brightness[c] * highCut) * roomGain * level;
  };
}
