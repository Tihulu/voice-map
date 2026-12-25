// One render quantum of lookahead allows a continuous gain ramp *before*
// each peak. A shared gain keeps the stereo image stable. The previous
// block is flushed even if the last source has just disconnected.
class MonitorLimiter extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = new Float32Array(128);
    this.right = new Float32Array(128);
    this.ceiling = this.gain = 1;
    this.decay = Math.exp(-1 / (0.12 * sampleRate));
  }
  process(inputs, outputs) {
    const [l, r = l] = inputs[0];
    const [outL, outR] = outputs[0], size = outL.length;
    if (size !== this.left.length) {
      this.left = new Float32Array(size);
      this.right = new Float32Array(size);
    }
    let peak = 0;
    for (let i = 0; l && i < size; i++)
      peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
    const needed = peak > 0.94 ? 0.94 / peak : 1;
    // Keep both ends of this ramp below the buffered block's ceiling.
    // Release gradually without adding makeup gain to a quiet session.
    const target = Math.min(needed, this.ceiling,
      1 - (1 - this.gain) * this.decay ** size);
    const step = (target - this.gain) / size;
    for (let i = 0; i < size; i++) {
      const gain = this.gain + i * step;
      outL[i] = this.left[i] * gain;
      outR[i] = this.right[i] * gain;
      this.left[i] = l ? l[i] : 0;
      this.right[i] = r ? r[i] : 0;
    }
    this.ceiling = needed;
    this.gain = target;
    return true;
  }
}
registerProcessor("vm-monitor-limiter", MonitorLimiter);
