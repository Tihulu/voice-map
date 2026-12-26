import { MIX_RATE, atRate, channelLevels, duration, endTime } from "./media.js";

// Listening level lives outside the project, undo history and render graph.
// The editor, arranger and temporary audition transports share one control.
const storageKey = "vm-master-volume";
const listeners = new Set();
const valid = v => Number.isInteger(v?.level) && v.level >= 0 && v.level <= 100 &&
  typeof v.muted === "boolean";
let master = { level: 100, muted: false };
let lastAudible = 100;
try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (valid(saved)) master = saved;
} catch {}
const bridge = globalThis.window?.voiceMapMaster;
function setMaster(value, broadcast = true) {
  if (!valid(value) || (master.level === value.level && master.muted === value.muted)) return;
  if (master.level) lastAudible = master.level;
  master = { level: value.level, muted: value.muted };
  try { localStorage.setItem(storageKey, JSON.stringify(master)); } catch {}
  for (const update of listeners) update();
  if (broadcast) bridge?.set(master);
}
if (bridge) {
  if (window.voiceMapDesktop || window.voiceMapStorage) bridge.set(master);
  bridge.listen(value => setMaster(value, false));
}
const amplitude = () => master.muted ? 0 : master.level / 100;

export function mountMaster(before) {
  const view = document.createElement("div");
  view.className = "masterVolume";
  view.setAttribute("role", "group");
  view.setAttribute("aria-label", "Master volume");
  view.innerHTML = `
    <button type="button" data-master-mute aria-label="Mute master">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 9h4l5-4v14l-5-4H3z"/>
        <path class="waves" d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9.5 9.5 0 0 1 0 13"/>
        <path class="cross" d="m16 9 6 6m-6 0 6-6"/>
      </svg>
    </button>
    <span>Master</span>
    <button type="button" data-master-reset aria-label="Reset master volume to 100%" title="Reset to 100%"></button>
    <input data-master-level type="range" min="0" max="100" step="1" aria-label="Master volume"
      title="Playback volume only. Recordings and exports keep their levels.">`;
  const mute = view.querySelector("[data-master-mute]");
  const level = view.querySelector("[data-master-level]");
  const reset = view.querySelector("[data-master-reset]");
  const update = () => {
    level.value = master.level;
    const silent = !amplitude();
    level.setAttribute("aria-valuetext", master.level + "%" + (silent ? " muted" : ""));
    mute.setAttribute("aria-pressed", String(silent));
    mute.title = silent ? "Unmute playback" : "Mute playback";
    reset.textContent = silent ? "Muted" : master.level + "%";
    view.classList.toggle("silent", silent);
  };
  level.oninput = () => setMaster({level: level.valueAsNumber, muted: false});
  mute.onclick = () => setMaster({level: master.level || lastAudible, muted: !!amplitude()});
  level.ondblclick = reset.onclick = () => setMaster({level: 100, muted: false});
  listeners.add(update);
  update();
  before.before(view);
}

// Sum all monitors in this window before the hardware output. The meters
// still show overloads upstream so the user can correct the channel mix.
let sharedContext, destination, ready;
function monitorOutput(ctx) {
  if (!ctx.audioWorklet || typeof AudioWorkletNode === "undefined") return ctx.destination;
  if (destination) return destination;
  destination = ctx.createGain();
  ready = ctx.audioWorklet.addModule(new URL("./monitor-limiter.js", import.meta.url)).then(() => {
    const limiter = new AudioWorkletNode(ctx, "vm-monitor-limiter", {
      channelCount:2, channelCountMode:"explicit", outputChannelCount:[2],
    });
    limiter.onprocessorerror = () => {
      destination.disconnect();
      destination.connect(ctx.destination);
    };
    destination.connect(limiter);
    limiter.connect(ctx.destination);
  }).catch(() => destination.connect(ctx.destination));
  return destination;
}

// Keep only the immutable source data and clip placement in the playback plan.
// Volume, pan and solo remain live controls on the channel buses.
const plan = ({id, blob, meta, start}, ready = 0) => ({id, blob, meta, start, ready});

export class Transport {
  constructor(all, onUpdate, onError) {
    this.all = all;
    this.update = onUpdate;
    this.error = onError;
    this.cursor = 0;
    this.epoch = 0;
    this.nodes = new Map();
    this.buses = new Map();
  }
  context() {
    return (this.ctx ??= sharedContext ??= new AudioContext({ sampleRate: MIX_RATE }));
  }
  masterBus() {
    if (this.output) return this.output;
    const c = this.context();
    this.output = c.createGain();
    const param = this.output.gain;
    param.value = amplitude();
    this.output.connect(monitorOutput(c));
    const splitter = c.createChannelSplitter(2);
    this.output.connect(splitter);
    this.meters = [this.meter(splitter, 0), this.meter(splitter, 1)];
    listeners.add(() => {
      param.cancelScheduledValues(c.currentTime);
      param.setTargetAtTime(amplitude(), c.currentTime, 0.008);
    });
    return this.output;
  }
  // Use Web Audio for local previews too. Element volume alone is read-only
  // in some mobile browsers and native player controls can override it.
  monitor(player) {
    const ctx = this.context();
    const bus = this.masterBus();
    const source = ctx.createMediaElementSource(player);
    const start = () => {
      source.connect(bus);
      if (ctx.state !== "running") ctx.resume().catch(this.error);
    };
    player.addEventListener("play", start);
    player.addEventListener("pause", () => source.disconnect());
    player.addEventListener("emptied", () => source.disconnect());
    return player;
  }
  get position() {
    if (!this.playing) return this.cursor;
    const pos = this.anchor + Math.max(0, this.ctx.currentTime - this.clock);
    if (this.loop && pos >= this.end)
      return this.begin + ((pos - this.begin) % (this.end - this.begin));
    return Math.min(this.end, pos);
  }
  bus(id) {
    let b = this.buses.get(id);
    if (b) return b;
    const c = this.ctx,
      split = c.createChannelSplitter(2),
      join = c.createChannelMerger(2),
      gains = [c.createGain(), c.createGain()];
    for (let i = 0; i < 2; i++) {
      split.connect(gains[i], i);
      gains[i].connect(join, 0, i);
    }
    join.connect(this.masterBus());
    const meter = this.meter(join);
    b = { input: split, gains, join, meter };
    this.buses.set(id, b);
    const tracks = this.all(), current = tracks.find(t => t.id === id);
    if (current) {
      channelLevels(current, tracks.some(t => t.solo)).forEach((value, i) => {
        gains[i].gain.value = value;
      });
    }
    return b;
  }
  meter(source, channel = 0) {
    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser, channel);
    const wave = new Float32Array(analyser.fftSize);
    return () => {
      analyser.getFloatTimeDomainData(wave);
      let peak = 0;
      for (const sample of wave) peak = Math.max(peak, Math.abs(sample));
      return peak;
    };
  }
  levels(when) {
    const ts = this.all(),
      solo = ts.some((t) => t.solo);
    for (const t of ts) {
      const bus = this.buses.get(t.id);
      if (!bus) continue;
      channelLevels(t, solo).forEach((v, i) => {
        const gain = bus.gains[i].gain;
        // A live adjustment wins over a pending background transition.
        gain.cancelScheduledValues(this.ctx.currentTime);
        gain.setTargetAtTime(v, when ?? this.ctx.currentTime, 0.008);
      });
    }
  }
  pause(rewind = false) {
    const pos = this.position;
    this.epoch++;
    this.playing = false;
    this.cursor = rewind ? 0 : pos;
    clearTimeout(this.timer);
    cancelAnimationFrame(this.frame);
    this.program = null;
    this.windows = [];
    for (const n of this.nodes.keys()) {
      try {
        n.stop();
      } catch {}
      n.disconnect();
    }
    this.nodes.clear();
    for (const b of this.buses.values()) {
      b.input.disconnect();
      b.join.disconnect();
      b.gains.forEach((g) => g.disconnect());
    }
    this.buses.clear();
    this.update();
  }
  // A background render can finish while unrelated tracks are playing.
  // Leave their scheduled buffers and the playhead clock untouched. Replace
  // only the affected lanes inside the scheduler's short lookahead window.
  syncTracks() {
    if (!this.playing) return;
    const tracks = this.all(), ticket = this.epoch;
    const end = Math.min(endTime(tracks), this.range?.to ?? Infinity);
    const max = Math.round(end * MIX_RATE);
    if (max <= this.from || (!this.loop && this.position >= end)) {
      this.pause();
      this.cursor = Math.min(this.cursor, end);
      return;
    }
    // A changed loop boundary invalidates the future wraps as well.
    if (this.loop && max !== this.max) {
      this.seek(this.position).catch(this.error);
      return;
    }
    this.max = max;
    this.end = max / MIX_RATE;
    const when = this.ctx.currentTime + 0.08;
    const next = new Map(), changed = [];
    for (const t of tracks) {
      const current = this.program.get(t.id);
      if (current && current.blob === t.blob && current.start === t.start) {
        next.set(t.id, current);
      } else {
        const lane = plan(t, when);
        next.set(t.id, lane);
        changed.push(lane);
      }
    }
    if (!changed.length && next.size === this.program.size) return;
    for (const [node, lane] of this.nodes) {
      if (this.program.get(lane.id) !== lane || next.get(lane.id) === lane) continue;
      try { node.stop(when); } catch {}
    }
    this.program = next;
    this.levels(when);
    const windows = this.windows.slice();
    const refill = async () => {
      for (const w of windows) {
        if (ticket !== this.epoch) return;
        await Promise.all(changed.map(t => this.scheduleLane(t, w, ticket)));
      }
    };
    refill().catch(e => {
      if (ticket === this.epoch) {
        this.pause();
        this.error(e);
      }
    });
  }
  async scheduleLane(t, { first, n, offset }, ticket) {
    if (ticket !== this.epoch || this.program.get(t.id) !== t) return;
    const base = Math.round(t.start * MIX_RATE),
      stop = base + Math.round(duration(t) * MIX_RATE),
      a = Math.max(first, base),
      b = Math.min(first + n, stop);
    if (b <= a) return;
    const time = this.clock + (offset + a - first) / MIX_RATE;
    const ctx = this.ctx, length = (b - a) / MIX_RATE;
    if (time + length <= Math.max(t.ready, ctx.currentTime)) return;
    let x;
    try {
      x = await atRate(t.blob, t.meta, a - base, b - a, MIX_RATE);
    } catch (e) {
      if (ticket !== this.epoch || this.program.get(t.id) !== t) return;
      throw e;
    }
    if (ticket !== this.epoch || this.program.get(t.id) !== t) return;
    const start = Math.max(time, t.ready, ctx.currentTime);
    if (start - time >= length) return;
    const buf = ctx.createBuffer(2, b - a, MIX_RATE);
    buf.copyToChannel(x[0], 0);
    buf.copyToChannel(x[1] || x[0], 1);
    const node = ctx.createBufferSource();
    node.buffer = buf;
    node.connect(this.bus(t.id).input);
    node.onended = () => {
      this.nodes.delete(node);
      node.disconnect();
    };
    this.nodes.set(node, t);
    node.start(start, start - time);
  }
  async seek(value) {
    const resume = this.playing;
    this.pause();
    this.cursor = Math.max(0, Math.min(endTime(this.all()), value));
    this.update();
    if (resume) await this.play();
  }
  async play() {
    if (this.playing || !this.all().length) return;
    const ctx = this.context();
    const resumeId = this.epoch;
    const resuming = ctx.resume();
    this.masterBus();
    await Promise.all([resuming, ready]);
    if (this.epoch !== resumeId || this.playing || !this.all().length) return;
    const total = endTime(this.all());
    const range = this.range;
    const from = Math.max(0, Math.round((range?.from || 0) * MIX_RATE));
    const max = Math.min(
      Math.round(total * MIX_RATE),
      Math.round((range?.to ?? total) * MIX_RATE),
    );
    if (max <= from) return;
    const end = (this.end = max / MIX_RATE);
    this.begin = from / MIX_RATE;
    if (this.cursor < this.begin || this.cursor >= end - 0.002)
      this.cursor = this.begin;
    this.anchor = this.cursor;
    this.clock = ctx.currentTime + 0.12;
    this.playing = true;
    this.next = Math.round(this.anchor * MIX_RATE);
    this.program = new Map(this.all().map(t => [t.id, plan(t)]));
    this.windows = [];
    this.max = max;
    this.from = from;
    // Keep an absolute sample clock across loop boundaries. Schedule the next
    // cycle before the current one ends instead of pausing and opening again.
    let queued = 0;
    const ticket = ++this.epoch;
    const schedule = async () => {
      if (ticket !== this.epoch) return;
      try {
        let blocks = 0;
        while (
          this.clock + queued / MIX_RATE < ctx.currentTime + 1.5 &&
          blocks++ < 96
        ) {
          if (this.next >= this.max) {
            if (!this.loop) break;
            this.next = from;
          }
          const first = this.next,
            n = Math.min(16384, this.max - first),
            offset = queued;
          this.next += n;
          queued += n;
          const w = { first, n, offset };
          this.windows.push(w);
          this.windows = this.windows.filter(
            part => this.clock + (part.offset + part.n) / MIX_RATE > ctx.currentTime,
          );
          await Promise.all(
            Array.from(this.program.values(), t => this.scheduleLane(t, w, ticket)),
          );
          if (ticket !== this.epoch) return;
        }
        if (!this.loop && this.position >= this.end) {
          this.pause();
          this.cursor = this.end;
          this.update();
        } else this.timer = setTimeout(schedule, 90);
      } catch (e) {
        if (ticket === this.epoch) {
          this.pause();
          this.error(e);
        }
      }
    };
    const frame = () => {
      if (ticket === this.epoch) {
        this.update();
        this.frame = requestAnimationFrame(frame);
      }
    };
    frame();
    await schedule();
  }
}
