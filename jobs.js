// Heavy jobs share a bounded pool. A separate file slot keeps simple edits,
// imports and snapshots available while both audio processors are occupied.
export class JobQueue {
  constructor(changed, limits = { audio: 2, file: 1 }) {
    this.changed = changed;
    this.limits = limits;
    this.pending = [];
    this.ids = 0;
    this.bySignal = new WeakMap();
  }
  get busy() { return this.pending.length !== 0; }
  get exclusive() { return this.pending.some(job => job.exclusive); }
  get(signal) { return this.bySignal.get(signal); }
  submit(options, run) {
    const controller = new AbortController();
    const job = {
      lane: "audio", resources: [], ...options,
      controller, id: ++this.ids, state: "queued", run,
    };
    this.bySignal.set(controller.signal, job);
    job.finished = new Promise(resolve => { job.resolve = resolve; });
    this.pending.push(job);
    this.pump();
    return job.finished;
  }
  progress(signal, message, fraction) {
    const job = this.get(signal);
    if (!job || signal.aborted) return;
    job.message = message;
    job.fraction = fraction;
    this.changed();
  }
  pump() {
    const used = new Set(), slots = {}, ready = [];
    for (const job of this.pending) {
      if (job.state === "queued") continue;
      slots[job.lane] = (slots[job.lane] || 0) + 1;
      for (const name of job.resources) used.add(name);
    }
    for (const job of this.pending) {
      if (job.state !== "queued") continue;
      const available = (slots[job.lane] || 0) < this.limits[job.lane] &&
        !job.resources.some(name => used.has(name));
      // A newer job cannot jump in front of a waiting multi-track edit.
      for (const name of job.resources) used.add(name);
      if (!available) continue;
      slots[job.lane] = (slots[job.lane] || 0) + 1;
      job.state = "running";
      job.message = job.label;
      ready.push(job);
    }
    // Reserve the entire batch before invoking any callback. A synchronous
    // source check can fail, remove a job and re-enter pump() immediately.
    for (const job of ready) this.execute(job);
    this.changed();
  }
  async execute(job) {
    const {signal} = job.controller;
    let message, error;
    try {
      signal.throwIfAborted();
      message = await job.run(signal, job);
    } catch (e) {
      error = e;
    }
    this.finish(job, message, error);
  }
  cancel(job) {
    if (!this.pending.includes(job) || job.controller.signal.aborted) return;
    job.controller.abort(new DOMException("Cancelled.", "AbortError"));
    if (job.state === "queued") this.finish(job);
    else {
      job.state = "stopping";
      this.changed();
    }
  }
  finish(job, result, error) {
    const signal = job.controller.signal;
    this.pending.splice(this.pending.indexOf(job), 1);
    this.bySignal.delete(signal);
    const cancelled = signal.aborted || error?.name === "AbortError";
    const failed = !!error && !cancelled;
    const message = error && error.name !== "AbortError" ? error.message || String(error) :
      cancelled ? "Cancelled." : typeof result === "string" ? result : "Ready.";
    this.changed({ title: job.title, message, failed, cancelled });
    job.resolve();
    this.pump();
  }
}
