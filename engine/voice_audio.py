"""Shared RVC input analysis and sample-aligned block joins."""
import numpy as np


def mono(data, channel=None):
    return data.mean(axis=1) if channel is None else data[:, channel]


def source_profile(reader):
    """Use one downmix and noise floor throughout analysis and inference."""
    power = np.zeros(reader.channels, np.float64)
    peak = mixed = 0.0
    reader.seek(0)
    for data in reader.blocks(blocksize=reader.samplerate * 4, dtype="float32", always_2d=True):
        if not np.isfinite(data).all():
            raise ValueError("The source has non-finite samples.")
        peak = max(peak, float(np.max(np.abs(data))))
        if reader.channels == 2:
            power += np.sum(data * data, axis=0, dtype=np.float64)
            mixed += np.sum(mono(data)**2, dtype=np.float64)
    # Use the stronger channel only when near-inverted stereo would null the
    # vocal. Switching the downmix within a take introduces phase jumps.
    channel = int(np.argmax(power)) if mixed < 0.04 * power.max() else None
    # At most -74 dBFS and always at least 66 dB below this take's peak.
    # Never impose a fixed threshold on an intentionally quiet recording.
    return channel, min(0.0002, peak * 0.0005)


def join_blocks(tail, incoming, rate):
    """Match a periodic overlap, then gently return to the exact sample clock."""
    n = min(len(tail), len(incoming))
    if n < 2:
        return
    # Center the comparison well inside the common context. Delay is bounded
    # by 4 ms, with at least 160 ms to release it (<4% peak speed change).
    margin = round(0.004 * rate)
    lo, hi = n // 3, 2 * n // 3
    if n < rate * 0.06 or len(incoming) < hi + round(0.16 * rate) + margin:
        lo, hi = 0, n
    elif np.any(tail[lo:hi]) and np.any(incoming[lo:hi]):
        a = np.asarray(tail[lo:hi], dtype=np.float64)
        b = np.asarray(incoming[lo-margin:hi+margin], dtype=np.float64)
        energies = np.r_[0.0, np.cumsum(b*b)]
        norms = np.sqrt((a @ a) * np.maximum(0, energies[len(a):] - energies[:-len(a)]))
        corr = np.correlate(b, a, "valid") / np.maximum(norms, 1e-12)
        offsets = np.arange(-margin, margin+1)
        best = int(np.argmax(corr - 0.04 * np.abs(offsets) / margin))
        lag = int(offsets[best])
        # Unrelated noise, isolated clicks and already aligned takes keep
        # their timing. Only apply an offset to a stable periodic match.
        if lag and corr[best] > 0.72 and corr[best] > corr[margin] + 0.16:
            split = len(a) // 2
            matched = b[best:best+len(a)]
            def coherent(x, y):
                return (x @ y) > 0.55 * np.sqrt((x @ x) * (y @ y))
            if coherent(a[:split], matched[:split]) and coherent(a[split:], matched[split:]):
                end = min(len(incoming) - margin, hi + round(0.28 * rate))
                time = np.arange(lo, end)
                phase = np.clip((time - hi) / (end - hi), 0, 1)
                position = time + lag * (0.5 + 0.5 * np.cos(np.pi * phase))
                left = np.floor(position).astype(np.int64)
                incoming[lo:end] = incoming[left] + (position-left) * (
                    incoming[left+1] - incoming[left]
                )
    ramp = 0.5 - 0.5 * np.cos(np.linspace(0, np.pi, hi-lo))
    incoming[:lo] = tail[:lo]
    incoming[lo:hi] = tail[lo:hi] * (1-ramp) + incoming[lo:hi] * ramp
