import { readFrames, resampler, pcmHeader, WaveWriter } from "./media.js";

// Reverb locates turns inside each window. WeSpeaker identifies voices across windows.
export const speakerModels = {
  Reverb: [
    "https://huggingface.co/csukuangfj/sherpa-onnx-reverb-diarization-v1/resolve/d6a516efb21b1d22cb1c7baae704acacaa3ff71a/model.onnx",
    "8249e2e323f8fb0566a387d94b40a73d0b75d54ee60d02dcd729a56a5ba8ecea",
  ],
  WeSpeaker: [
    "https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34/resolve/ff1ac5bca8ef11e90662b879aa923979e0bd277b/voxceleb_resnet34.onnx",
    "9fea6516d7ad6bf0a76c7689f5a49b65d330fad6dde96c91bb4435ffbfe056a1",
  ],
};

const rate = 16000,
  windowSize = rate * 10,
  stride = rate * 8;
const filters = new WeakMap();
export async function recording({blob, meta}, start, size) {
  // Use the same band-limited conversion for diarization, embeddings and
  // separation. Include the filter context on both sides of every block.
  if (meta.rate !== rate && !filters.has(meta))
    filters.set(meta, resampler(meta.rate, rate));
  const filter = filters.get(meta);
  const margin = filter?.radius ?? 0;
  const first = Math.floor((start * meta.rate) / rate) - margin;
  const last = Math.ceil(((start + size) * meta.rate) / rate) + margin;
  const from = Math.max(0, first);
  const channels = await readFrames(blob, meta, from, last - from);
  const x = channels[0];
  if (channels.length > 1)
    for (let i = 0; i < x.length; i++) x[i] = (x[i] + channels[1][i]) * 0.5;
  if (!filter) return x;
  let input = x;
  if (first < 0) {
    input = new Float32Array(last - first);
    input.set(x, -first);
  }
  const output = filter.convert(input, first, start, size);
  const valid = Math.round((meta.frames * rate) / meta.rate) - start;
  if (valid < size) output.fill(0, Math.max(0, valid));
  return output;
}

// Kaldi-compatible 25 ms frames, a 10 ms hop and 80 triangular log-mel filters.
// Precompute the 512-point FFT permutation and tables once for the whole recording.
function featureExtractor() {
  const n = 512,
    frame = 400,
    hop = 160,
    bands = 80;
  const cos = new Float32Array(n / 2),
    sin = new Float32Array(n / 2);
  const reverse = new Uint16Array(n),
    win = new Float32Array(frame);
  const real = new Float32Array(n),
    imag = new Float32Array(n);
  const mel = (hz) => 1127 * Math.log1p(hz / 700);
  const low = mel(20),
    width = (mel(rate / 2) - low) / (bands + 1);
  const leftBand = new Int16Array(n / 2),
    frac = new Float32Array(n / 2);
  for (let i = 0; i < n; i++)
    reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) << 8);
  for (let i = 0; i < frame; i++)
    win[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (frame - 1));
  for (let i = 0; i < n / 2; i++) {
    const angle = (-2 * Math.PI * i) / n;
    cos[i] = Math.cos(angle);
    sin[i] = Math.sin(angle);
    const bin = (mel((i * rate) / n) - low) / width - 1;
    leftBand[i] = Math.floor(bin);
    frac[i] = bin - leftBand[i];
  }
  return (samples) => {
    const frames = 1 + Math.floor((samples.length - frame) / hop);
    const features = new Float32Array(frames * bands),
      mean = new Float64Array(bands);
    for (let t = 0; t < frames; t++) {
      const offset = hop * t,
        row = t * bands;
      let dc = 0;
      for (let j = 0; j < frame; j++) dc += samples[offset + j];
      dc /= frame;
      real.fill(0);
      imag.fill(0);
      let previous = samples[offset] - dc;
      for (let j = 0; j < frame; j++) {
        const sample = samples[offset + j] - dc;
        real[reverse[j]] = (sample - 0.97 * previous) * 32768 * win[j];
        previous = sample;
      }
      for (let size = 2; size <= n; size *= 2) {
        const half = size / 2;
        for (let base = 0; base < n; base += size) {
          for (let j = 0; j < half; j++) {
            const a = base + j,
              b = a + half,
              k = (j * n) / size;
            const re = real[b] * cos[k] - imag[b] * sin[k],
              im = real[b] * sin[k] + imag[b] * cos[k];
            real[b] = real[a] - re;
            imag[b] = imag[a] - im;
            real[a] += re;
            imag[a] += im;
          }
        }
      }
      for (let j = 0; j < n / 2; j++) {
        const energy = real[j] * real[j] + imag[j] * imag[j],
          band = leftBand[j];
        if (band >= 0 && band < bands)
          features[row + band] += energy * (1 - frac[j]);
        if (band >= -1 && band < bands - 1)
          features[row + band + 1] += energy * frac[j];
      }
      for (let j = 0; j < bands; j++) {
        const v = Math.log(Math.max(1.1920929e-7, features[row + j]));
        features[row + j] = v;
        mean[j] += v;
      }
    }
    for (let j = 0; j < bands; j++) mean[j] /= frames;
    for (let i = 0; i < features.length; i++) features[i] -= mean[i % bands];
    return features;
  };
}

export function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}
export function normalized(v) {
  const norm = Math.sqrt(dot(v, v));
  if (!Number.isFinite(norm) || norm < 1e-10)
    throw Error("Unable to identify a voice in this passage.");
  for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

export async function infer(session, input) {
  let output;
  try {
    const result = await session.run({ [session.inputNames[0]]: input });
    output = result[session.outputNames[0]];
    return output.data.slice();
  } finally {
    input.dispose();
    output?.dispose();
  }
}

// The seven classes describe silence, three single speakers and three overlapping pairs.
// Assign simultaneous speech once, staying with the prior voice where possible.
function turnRegions(logits, overlapping) {
  const masks = [0, 1, 2, 4, 3, 5, 6],
    shift = 270,
    firstEdge = Math.round((991 - shift) / 2);
  const regions = [];
  let previous = 0;
  for (let t = 0; t < logits.length / 7; t++) {
    const base = 7 * t;
    let label = 0;
    for (let i = 1; i < 7; i++)
      if (logits[base + i] > logits[base + label]) label = i;
    const mask = masks[label];
    if (!mask) continue;
    const voice = previous & mask ? previous : mask & -mask;
    previous = voice;
    const start = firstEdge + t * shift,
      end = start + shift;
    if (label > 3) {
      const prior = overlapping.at(-1);
      if (prior && prior.end === start) prior.end = end;
      else overlapping.push({start,end});
    }
    let last = regions.at(-1);
    if (!last || last.voice !== voice || start - last.end > 0.18 * rate) {
      last = { start, end, voice, solo: [] };
      regions.push(last);
    }
    last.end = end;
    if (label <= 3) {
      const run = last.solo.at(-1);
      if (run?.end === start) run.end = end;
      else last.solo.push({ start, end });
    }
  }
  return regions.filter((r) => r.end - r.start >= 0.09 * rate);
}

// A steady noise floor can be labelled as a single speaker over a long pause.
// Exclude low-energy frames from identity estimation without gating the export.
function activeIntervals(x) {
  const step = rate / 50;
  const energy = new Float32Array(x.length / step);
  for (let i = 0; i < energy.length; i++) {
    let power = 0;
    for (let j = i * step; j < (i + 1) * step; j++) power += x[j] * x[j];
    energy[i] = power / step;
  }
  const sorted = energy.slice().sort();
  const floor = sorted[Math.floor(energy.length * 0.2)];
  const threshold = Math.max(1e-10, Math.min(floor * 5, sorted.at(-1) * 0.025));
  const runs = [];
  for (let i = 0; i < energy.length; i++) {
    if (energy[i] < threshold) continue;
    const start = Math.max(0, i * step - 2 * step),
      end = Math.min(x.length, i * step + 3 * step);
    const prev = runs.at(-1);
    if (prev && prev.end >= start) prev.end = end;
    else runs.push({ start, end });
  }
  return runs;
}

export function speakerEncoder(ort, identify) {
  const features = featureExtractor();
  return async (samples) => {
    const data = features(samples);
    return normalized(
      await infer(
        identify,
        new ort.Tensor("float32", data, [1, data.length / 80, 80]),
      ),
    );
  };
}

// A single diarization label can cover consecutive people. Use a sustained
// acoustic pause inside a long region as another opportunity to identify them.
function pauseBoundaries(regions,active) {
  const regionsOut=[];
  for(const region of regions) {
    let a=region.start;
    const emit=b=>{
      const solo=region.solo.map(r=>({start:Math.max(a,r.start),end:Math.min(b,r.end)}))
        .filter(r=>r.end>r.start);
      regionsOut.push({...region,start:a,end:b,solo});
      a=b;
    };
    for(let i=1;i<active.length;i++) {
      const prev=active[i-1].end, next=active[i].start;
      if(next-prev < .12*rate || prev-a<.9*rate || region.end-next<.9*rate) continue;
      emit(Math.round((prev+next)/2));
    }
    emit(region.end);
  }
  return regionsOut;
}
async function detectTurns(track, length, ort, segment, encode, progress, checkpoint, group) {
  const turns = [], overlaps=[];
  for (let pos = 0; pos < length; pos += stride) {
    await checkpoint?.(0.03 + (0.7 * pos) / length);
    progress(
      "WASM · finding speakers · " + Math.floor(pos / rate / 60) + " min",
      0.03 + (0.7 * pos) / length,
    );
    const offset = pos - rate,
      start = Math.max(0, offset),
      end = Math.min(length, offset + windowSize);
    const x = new Float32Array(windowSize);
    x.set(await recording(track, start, end - start), start - offset);
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    if (peak < 1e-5) continue;
    const scores = await infer(
      segment,
      new ort.Tensor("float32", x, [1, 1, windowSize]),
    );
    const localOverlap=[];
    const regions = turnRegions(scores,localOverlap),
      active = activeIntervals(x);
    for(const run of localOverlap) {
      const from=Math.max(pos,run.start+offset), to=Math.min(length,pos+stride,run.end+offset);
      if(to<=from) continue;
      const previous=overlaps.at(-1);
      if(previous && from-previous.end<=rate*0.09) previous.end=to;
      else overlaps.push({start:from,end:to});
    }
    for (const region of (group?pauseBoundaries(regions,active):regions)) {
      const a = Math.max(pos, region.start + offset),
        b = Math.min(length, pos + stride, region.end + offset);
      if (b <= a) continue;
      // Use both margins when identifying a turn but place only its central portion.
      const clean = [];
      for (const solo of region.solo)
        for (const run of active) {
          const from = Math.max(solo.start, run.start),
            to = Math.min(solo.end, run.end);
          if (to > from) clean.push({ start: from, end: to });
        }
      const duration = clean.reduce(
        (total, run) => total + run.end - run.start,
        0,
      );
      let vector = null;
      if (duration >= 0.35 * rate) {
        const excerpt = new Float32Array(Math.min(duration, rate * 3));
        let n = 0;
        for (const run of clean) {
          const take = Math.min(run.end - run.start, excerpt.length - n);
          excerpt.set(x.subarray(run.start, run.start + take), n);
          n += take;
          if (n === excerpt.length) break;
        }
        vector = await encode(excerpt);
      }
      turns.push({
        start: a,
        end: b,
        localVoice: pos + ":" + region.voice,
        vector,
        weight: Math.min(1, duration / (2 * rate)),
      });
    }
  }
  return {turns, overlaps:overlaps.filter(r=>r.end-r.start>=0.1*rate)};
}

// Ambient noise can be a strong outlier in a quiet section. A seed with at
// least one similar turn is preferable to a lone, unrelated embedding.
function seedSupport(sample) {
  const best = new Float32Array(sample.length);
  for (let i = 0; i < sample.length; i++)
    for (let j = 0; j < i; j++) {
      const similarity = dot(sample[i].vector, sample[j].vector);
      best[i] = Math.max(best[i], similarity);
      best[j] = Math.max(best[j], similarity);
    }
  return best.map((value) => Math.min(1, (value + 0.1) / 0.6));
}
function clusterSeeds(usable, count, first, support) {
  const seeds = [first];
  const distances = new Float32Array(usable.length).fill(2);
  while (seeds.length < count) {
    let best = -1,
      choice;
    for (let i = 0; i < usable.length; i++) {
      const t = usable[i];
      distances[i] = Math.min(
        distances[i],
        1 - dot(t.vector, seeds.at(-1).vector),
      );
      const score = distances[i] * Math.sqrt(t.weight) * (support?.[i] ?? 1);
      if (score > best) {
        best = score;
        choice = t;
      }
    }
    if (best < 1e-4) return null;
    seeds.push(choice);
  }
  return seeds.map((t) => t.vector);
}

// Weighted spherical k-means. A long solo excerpt is more reliable than an interjection.
function refine(turns, centers) {
  let score = 0;
  for (let iteration = 0; iteration < 12; iteration++) {
    const sums = centers.map((v) => new Float32Array(v.length));
    let changed = false;
    score = 0;
    for (const t of turns) {
      let nearest = 0,
        best = -Infinity;
      for (let i = 0; i < centers.length; i++) {
        const similarity = dot(t.vector, centers[i]);
        if (similarity > best) {
          nearest = i;
          best = similarity;
        }
      }
      score += best * t.weight;
      if (t.cluster !== nearest) changed = true;
      t.cluster = nearest;
      const sum = sums[nearest];
      for (let j = 0; j < sum.length; j++) sum[j] += t.vector[j] * t.weight;
    }
    if (!changed && iteration > 0) break;
    if (sums.some((v) => dot(v, v) < 1e-10)) return null;
    centers = sums.map(normalized);
  }
  return { score, centers };
}

// Group a bounded, evenly spaced sample by average cosine similarity. Short
// uncorroborated sounds do not count as additional people. All turns are
// subsequently assigned using the full recording, including short replies.
function sampleTurns(turns, limit) {
  if (turns.length <= limit) return turns;
  // Vary the position within each bin. A constant stride can keep choosing
  // the same person in a conversation with a regular round-robin pattern.
  return Array.from({length:limit},(_,i) => {
    const fraction = (i * 0.61803398875) % 1;
    return turns[Math.floor((i+fraction)*turns.length/limit)];
  });
}

export function estimateCount(usable) {
  if (!usable.length) return 0;
  const sample=sampleTurns(usable,256);
  const n=sample.length;
  const weights=sample.map(t=>t.weight);
  const scores=Array.from({length:n},()=>new Float32Array(n));
  for(let i=0;i<n;i++) for(let j=0;j<i;j++)
    scores[i][j]=scores[j][i]=dot(sample[i].vector,sample[j].vector);
  while(true) {
    let a=-1,b=-1,best=0.36;
    for(let i=0;i<n;i++) if(weights[i])
      for(let j=0;j<i;j++) if(weights[j] && scores[i][j]>best) {
        best=scores[i][j];a=i;b=j;
      }
    if(a<0)break;
    const total=weights[a]+weights[b];
    for(let j=0;j<n;j++)if(weights[j]&&j!==a&&j!==b)
      scores[j][a]=scores[a][j]=(scores[j][a]*weights[a]+scores[j][b]*weights[b])/total;
    weights[a]=total;weights[b]=0;
  }
  const minimum = n<10 ? 0.39 : Math.min(1.7,0.65+n/160);
  const clusters=weights.filter(x=>x>=minimum);
  return Math.max(1,Math.min(8,clusters.length));
}

class SpeakerCountError extends Error {}
export function identifyTurns(turns, count) {
  const usable = turns.filter((t) => t.vector);
  if (usable.length < count)
    throw Error(
      "Too few clear speech turns. Choose fewer speakers or use a longer conversation.",
    );
  // Evaluate several starts on a bounded sample, then refine once on every turn.
  const sample = sampleTurns(usable,384);
  const candidates = sample
    .slice()
    .sort((a, b) => b.weight - a.weight || b.end - b.start - (a.end - a.start));
  const support = seedSupport(sample);
  let best;
  for (const first of candidates.slice(0, 8)) {
    const seeds = clusterSeeds(sample, count, first, support);
    if (!seeds) continue;
    const result = refine(sample, seeds);
    if (result && (!best || result.score > best.score)) best = result;
  }
  const centers = best?.centers || clusterSeeds(usable, count, usable[0]);
  const fit = centers && refine(usable, centers);
  if (!fit)
    throw new SpeakerCountError(
      "Unable to find that many distinct voices. Try a smaller speaker count.",
    );
  // An isolated noisy observation can straddle a window seam. Follow the
  // adjacent continuous turn only when the embedding gives no clear match.
  for (let i = 0; i < usable.length; i++) {
    const t = usable[i];
    if (dot(t.vector, fit.centers[t.cluster]) > 0.3) continue;
    const before = usable[i - 1],
      after = usable[i + 1];
    if (before && before.end === t.start) t.cluster = before.cluster;
    else if (after && after.start === t.end) t.cluster = after.cluster;
  }
  const order = [...new Set(usable.map((t) => t.cluster))];
  if (order.length < count)
    throw new SpeakerCountError("Choose fewer speakers or use a longer conversation.");
  // Short interjections lack enough clean speech for an embedding. Reverb's
  // speaker labels remain meaningful inside one window, but can change at
  // its boundary. Trust a label only when longer solo turns agree on it.
  const votes = new Map();
  for (const t of usable) {
    if (t.localVoice == null || dot(t.vector, fit.centers[t.cluster]) < 0.35)
      continue;
    if (!votes.has(t.localVoice)) votes.set(t.localVoice, new Float32Array(count));
    votes.get(t.localVoice)[t.cluster] += t.weight;
  }
  const local = new Map();
  for (const [key, scores] of votes) {
    const top = Math.max(...scores), cluster = scores.indexOf(top);
    scores[cluster] = 0;
    if (top >= 0.24 && top - Math.max(...scores) >= 0.15)
      local.set(key, cluster);
  }
  let next = 0;
  for (const t of turns) {
    while (next < usable.length && usable[next].end <= t.start) next++;
    if (!t.vector) {
      const before = usable[next - 1],
        after = usable[next];
      const closest =
        before && (!after || t.start - before.end < after.start - t.end)
          ? before
          : after;
      t.cluster = local.get(t.localVoice) ?? closest.cluster;
    }
    t.channel = order.indexOf(t.cluster);
  }
  return order.map(c=>fit.centers[c]);
}

// Extend speech edges into nearby pauses without ever duplicating the input.
function paddedTurns(turns, length) {
  const merged = [];
  for (const t of turns) {
    const previous = merged.at(-1);
    if (
      previous &&
      previous.channel === t.channel &&
      t.start - previous.end <= 0.35 * rate
    )
      previous.end = t.end;
    else merged.push({ channel: t.channel, start: t.start, end: t.end });
  }
  for (let i = 0; i < merged.length; i++) {
    const t = merged[i],
      after = merged[i + 1];
    if (i === 0) t.start = Math.max(0, t.start - 0.12 * rate);
    if (after) {
      const midpoint = Math.round((t.end + after.start) / 2);
      t.end = Math.min(midpoint, t.end + 0.12 * rate);
      after.start = Math.max(midpoint, after.start - 0.12 * rate);
    } else t.end = Math.min(length, t.end + 0.12 * rate);
  }
  return merged;
}

// Reuse one immutable silence blob across channels. A multi-hour conversation
// only needs to store speech PCM once, with bounded blocks during encoding.
export function speakerName(i,count) {
  return count === 1 ? "Speaker" : "Speaker " + (i+1) + " of " + count;
}

export async function exportSpeakers(track, count, turns, length, progress, checkpoint) {
  const block = 8 * rate,
    fade = Math.round(0.005 * rate);
  const silence = new Blob([new Uint8Array(block * 3)]),
    head = pcmHeader(rate, 1, length);
  const channels = Array.from({ length: count }, () => ({
    cursor: 0,
    parts: [head],
  }));
  function pad(channel, end) {
    while (channel.cursor < end) {
      const n = Math.min(end - channel.cursor, block);
      channel.parts.push(n === block ? silence : silence.slice(0, n * 3));
      channel.cursor += n;
    }
  }
  for (const { start, end, channel } of turns) {
    const out = channels[channel];
    pad(out, start);
    for (let p = start; p < end; p += block) {
      await checkpoint?.(0.74 + (0.26 * p) / length);
      progress("Writing aligned speaker tracks", 0.74 + (0.26 * p) / length);
      const samples = await recording(track, p, Math.min(end - p, block));
      for (let j = 0; j < samples.length; j++)
        samples[j] *= Math.min(
          1,
          (p + j - start) / fade,
          (end - p - j - 1) / fade,
        );
      const writer = new WaveWriter(rate, 1);
      writer.write([samples]);
      out.parts.push(writer.finish().slice(44));
      out.cursor += samples.length;
    }
  }
  return channels.map((channel, i) => {
    pad(channel, length);
    return {
      name: speakerName(i,count),
      blob: new Blob(channel.parts, { type: "audio/wav" }),
    };
  });
}

export async function speechPlan(track, requested, progress, weights, checkpoint, group=false) {
  const count = requested == null || requested === "auto" ? 0 : Number(requested);
  if (!Number.isInteger(count) || count < 0 || count > 8)
    throw Error("Choose Auto or 1–8 speakers.");
  const length = Math.round((track.meta.frames * rate) / track.meta.rate);
  if (length < (group ? 0.4 : Math.max(1,count)*0.35) * rate)
    throw Error("Choose a longer conversation.");
  const ort = await import("./vendor/ort.wasm.min.mjs");
  ort.env.wasm.numThreads = globalThis.crossOriginIsolated
    ? Math.min(4, navigator.hardwareConcurrency || 1)
    : 1;
  ort.env.wasm.wasmPaths = new URL("./vendor/", import.meta.url).href;
  ort.env.logLevel = "error";
  async function load(name) {
    progress("Preparing " + name);
    return ort.InferenceSession.create(await weights(name, progress, speakerModels[name]), {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "basic",
      enableCpuMemArena: false,
      enableMemPattern: false,
    });
  }
  let segment, identify, result;
  try {
    segment = await load("Reverb");
    identify = await load("WeSpeaker");
    result = await detectTurns(
      track,
      length,
      ort,
      segment,
      speakerEncoder(ort, identify),
      progress,
      checkpoint,
      group,
    );
  } finally {
    await segment?.release();
    await identify?.release();
  }
  progress("Matching speakers across the recording", 0.73);
  const {turns,overlaps}=result;
  const usable=turns.filter(t=>t.vector);
  const estimated=estimateCount(usable);
  if (!group && !usable.length)
    throw Error("No clear speech turns found. Try group separation for overlapping voices.");
  const number=group && count > usable.length ? estimated : count || estimated;
  let profiles=[];
  if (number) {
    for(let n=number; n>=1; n--) {
      try { profiles=identifyTurns(turns,n); break; }
      catch(e) {
        if(!(e instanceof SpeakerCountError) || (!group && count) || n===1) throw e;
        n=Math.min(n,estimated+1);
      }
    }
  }
  return {turns:paddedTurns(turns,length), overlaps, profiles, length, requested:count};
}

export async function separateSpeakers(track,count,progress,weights,checkpoint) {
  const {turns,profiles,length}=await speechPlan(track,count,progress,weights,checkpoint);
  return exportSpeakers(track,profiles.length,turns,length,progress,checkpoint);
}
