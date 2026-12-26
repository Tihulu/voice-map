"""One 100 Hz pitch timeline for an existing isolated vocal, shared by RVC blocks."""

import numpy as np
from voice_audio import mono as downmix

RATE = 16000
HOP = 160
FPS = RATE // HOP


def frame_at(sample, rate):
    return (int(sample) * FPS + rate // 2) // rate


def _spans(mask):
    return np.flatnonzero(np.diff(mask, prepend=False, append=False)).reshape(-1, 2)


def _praat(audio, length):
    """Align the acoustic check by measurement time, not by array length."""
    import parselmouth

    track = parselmouth.Sound(audio, sampling_frequency=RATE).to_pitch_ac(
        time_step=HOP / RATE, pitch_floor=50, pitch_ceiling=1100, voicing_threshold=0.6
    )
    selected = track.selected_array
    offset = int(round(track.x1 * FPS))
    n = min(len(selected), length - offset)
    values = np.zeros(length)
    confidence = np.zeros(length)
    if n > 0:
        values[offset:offset+n] = selected["frequency"][:n]
        confidence[offset:offset+n] = selected["strength"][:n]
    return values, confidence


def _periodicity(audio, frames, hz):
    """Normalized correlation across a proposed period in each 40 ms window."""
    scores = np.empty(len(frames))
    # Limit temporary matrices even when the trackers disagree for a whole passage.
    for i in range(0, len(frames), 128):
        span = slice(i, i + 128)
        delay = RATE / hz[span, None]
        center = frames[span, None] * HOP
        t = center + np.arange(-320, 320) - delay / 2
        # Analysis always supplies 600 ms of context. Clip the unused outer
        # edges for the first and last frames of that context.
        def sample(pos):
            pos = np.clip(pos, 0, len(audio) - 1)
            index = pos.astype(np.int64)
            level = audio[index]
            return level + (pos - index) * (audio[np.minimum(index+1, len(audio)-1)] - level)

        a, b = sample(t), sample(t + delay)
        power = np.sqrt((a*a).sum(1) * (b*b).sum(1))
        scores[span] = (a*b).sum(1) / np.maximum(power, 1e-12)
    return scores


def stabilize(primary, check, confidence, audio):
    """Preserve continuous pitch, including vibrato, with acoustic checks."""
    hz = np.asarray(primary, dtype=np.float64).copy()
    check = np.asarray(check, dtype=np.float64)
    confidence = np.asarray(confidence, dtype=np.float64)
    hz[~np.isfinite(hz) | (hz <= 0)] = 0
    valid = (hz > 0) & np.isfinite(check) & (check >= 50) & (check <= 1100)
    reliable = valid & (confidence >= 0.78)
    cents = np.zeros(len(hz))
    cents[valid] = 1200 * np.log2(check[valid] / hz[valid])

    # Refine only small disagreements, never pull a note to a musical scale.
    close = reliable & (np.abs(cents) < 70)
    supported_pitch = close.copy()
    trust = np.clip((confidence[close] - 0.78) / 0.20, 0, 1) * 0.75
    hz[close] *= np.exp2(cents[close] * trust / 1200)

    # A strong vowel can put the neural estimate on a third, fifth or
    # even higher harmonic. Check both periods against the actual samples.
    # A longer period alone is ambiguous: high voices repeat after two
    # cycles too. Require a clear advantage except for a confirmed octave up.
    candidates = np.flatnonzero(reliable & (np.abs(cents) >= 70))
    if candidates.size:
        a = _periodicity(audio, candidates, hz[candidates])
        b = _periodicity(audio, candidates, check[candidates])
        supported_pitch[candidates[(a >= 0.91) & (b < a - 0.12)]] = True
        octave_up = np.abs(cents[candidates] - 1200) < 80
        supported = (b >= 0.84) & (b > a + 0.12)
        supported |= octave_up & (b >= 0.91) & (b >= a - 0.025)
        agree = np.zeros(len(hz), dtype=bool)
        agree[candidates[supported]] = True
        for first, last in _spans(agree):
            if last - first >= 3:
                hz[first:last] = check[first:last]
                supported_pitch[first:last] = True

    # A neural dropout within a vowel can still have a clear period. Only
    # recover it if both adjacent voiced frames agree, the measured contour
    # is continuous and the waveform supports every missing estimate.
    for start, stop in _spans(hz == 0):
        if (start == 0 or stop == len(hz) or stop-start > 10 or
                not supported_pitch[start-1] or not supported_pitch[stop]):
            continue
        span = slice(start, stop)
        local = check[span]
        if not np.all((local >= 50) & (local <= 1100) & (confidence[span] >= 0.90)):
            continue
        path = np.r_[hz[start-1], local, hz[stop]]
        if np.max(np.abs(np.diff(np.log2(path)))) > 0.075:
            continue
        if np.all(_periodicity(audio, np.arange(start, stop), local) >= 0.9):
            hz[span] = local
            supported_pitch[span] = True

    # A very short octave error surrounded by continuous voicing can outlast
    # the acoustic tracker's analysis window. Keep intentional, corroborated
    # leaps. Never bridge a breath, a rest or a sustained register change.
    for begin, end in _spans(hz > 0):
        if end - begin < 5:
            continue
        log_hz = np.log2(hz[begin:end])
        jumps = np.flatnonzero(np.abs(np.diff(log_hz)) > 0.45) + 1
        for i, j in zip(jumps, jumps[1:]):
            if j - i > 10 or i < 2 or j + 2 > len(log_hz):
                continue
            start, stop = begin + i, begin + j
            if np.any(supported_pitch[start:stop]):
                continue
            edges = log_hz[[i - 2, i - 1, j, j + 1]]
            if np.ptp(edges) > 0.12:
                continue
            line = np.linspace(log_hz[i-1], log_hz[j], j-i+2)[1:-1]
            diff = log_hz[i:j] - line
            if not (np.all(diff > 0.4) or np.all(diff < -0.4)):
                continue
            # Drop a lone octave glitch. For longer islands, harmonic
            # lock-on and other jumps require evidence in the original audio.
            frames = np.arange(start, stop)
            expected = np.exp2(line)
            fit = _periodicity(audio, frames, expected)
            current = _periodicity(audio, frames, hz[start:stop])
            tiny_octave = j-i <= 3 and np.all(np.abs(np.abs(diff)-1) < 0.075)
            if tiny_octave and np.max(current) < 0.82:
                hz[start:stop] = expected
                continue
            shorter = np.all(diff < 0) and np.all(np.abs(np.exp2(-diff) - 2) < 0.12)
            supported = (fit > 0.85) & (fit > current + 0.15)
            if shorter:
                supported |= (fit > 0.94) & (fit >= current - 0.02)
            if supported.mean() >= 0.75:
                hz[start:stop] = expected
    return hz


def analyse(reader, predict, report, seconds=12, *, acoustic=True, channel=None, floor=0.0):
    """Bound waveform memory, retain only the source-aligned F0 between windows."""
    import soxr
    from scipy.signal import butter, sosfiltfilt

    rate, total = reader.samplerate, len(reader)
    frames = max(1, (total * FPS + rate - 1) // rate)
    result = np.zeros(frames)
    context = 60
    step = seconds * FPS
    highpass = butter(5, 48, btype="high", fs=RATE, output="sos")
    for first in range(0, frames, step):
        end = min(first + step, frames)
        start = max(0, first - context)
        stop = min(frames, end + context)
        left = round(start * rate / FPS)
        right = min(total, round(stop * rate / FPS))
        reader.seek(left)
        mono = downmix(reader.read(right-left, dtype="float32", always_2d=True), channel)
        report(f"Following source pitch · {end / FPS:.1f} / {total / rate:.1f} s")
        if not np.any(np.abs(mono) > floor):
            continue
        x = soxr.resample(mono, rate, RATE) if rate != RATE else mono
        before = (context - first + start) * HOP
        length = end - first + 2 * context
        after = length * HOP - before - len(x)
        if after < 0:
            x = x[:after]
        x = np.pad(x, (before, max(0, after)), mode="reflect" if x.size > 1 else "constant")
        x = sosfiltfilt(highpass, x).astype(np.float32)
        raw = np.asarray(predict(x, length)).reshape(-1)
        if abs(len(raw) - length) > 1:
            raise ValueError("The pitch tracker returned an unexpected frame count.")
        raw = np.pad(raw[:length], (0, max(0, length-len(raw))))
        if acoustic:
            check, strength = _praat(x, length)
        else:
            check = strength = np.zeros(length)
        contour = stabilize(raw, check, strength, x)
        result[first:end] = contour[context:context+end-first]
    return result


def block_pitch(guide, first, length, padding):
    """Match the reflected context in the pinned Applio pipeline exactly."""
    body = length - 2 * padding
    if first < 0 or body < 1:
        raise ValueError("Invalid source pitch position.")
    actual = guide[first:first+body]
    # Very short regions are zero-padded to the minimum inference duration.
    if len(actual) < body:
        actual = np.pad(actual, (0, body - len(actual)))
    return np.pad(actual, (padding, padding), mode="reflect")


def correct_render(samples, rate, target):
    """Check the converted vocal against its guide, leaving matching frames alone."""
    import parselmouth
    from parselmouth.praat import call
    from scipy.ndimage import uniform_filter1d
    import soxr

    size = min(len(target), int(len(samples) * FPS // rate))
    if size < 12:
        return samples
    target = target[:size]

    def measure(x):
        pcm = soxr.resample(x, rate, RATE) if rate != RATE else x
        observed, strength = _praat(pcm, size)
        valid = ((observed > 0) & (strength >= 0.70)
                 & (target >= 50) & (target <= 1100))
        drift = np.zeros(size)
        drift[valid] = 1200 * np.log2(observed[valid] / target[valid])
        return valid, drift

    valid, before = measure(samples)
    # Brief disagreements often come from timing differences at onsets.
    # Require consistent direction for most of a 90 ms window.
    # Large octave/harmonic disagreements are ambiguous. A second
    # synthesis at those ratios can introduce a metallic, doubled sound.
    off = valid & (np.abs(before) > 48) & (np.abs(before) < 350)
    direction = np.where(off, np.sign(before), 0.0)
    persistent = np.abs(uniform_filter1d(direction, 9, mode="constant")) > 0.72
    if not np.any(persistent & off):
        return samples

    # PSOLA moves existing periods of the converted voice. No dry vocal is
    # mixed back into the output. Only validated islands are used below.
    sound = parselmouth.Sound(samples, sampling_frequency=rate)
    try:
        edit = call(sound, "To Manipulation", 0.01, 50.0, 1100.0)
        tier = call(edit, "Extract pitch tier")
        call(tier, "Remove points between", 0.0, sound.duration)
        for i in np.flatnonzero(valid):
            call(tier, "Add point", float(i) / FPS, float(target[i]))
        call([tier, edit], "Replace pitch tier")
        corrected = call(edit, "Get resynthesis (overlap-add)").values[0]
    except parselmouth.PraatError:
        # Some short, noisy passages have too few reliable glottal pulses.
        return samples
    if len(corrected) != len(samples) or not np.isfinite(corrected).all():
        return samples
    post_valid, after = measure(corrected)
    improved = off & post_valid & (np.abs(after) < 60)
    improved &= np.abs(after) + 18 < np.abs(before)
    keep = np.zeros(size)
    for start, stop in _spans(improved):
        if stop - start >= 5 and persistent[start:stop].any():
            # Both fades stay inside the verified interval, including next
            # to unvoiced frames and between independent correction islands.
            keep[start+1:stop-1] = 1
            keep[start+1] = keep[stop-2] = 0.5
    if not keep.any():
        return samples
    wet = np.interp(np.arange(len(samples)), np.arange(size)*rate/FPS, keep,
                    left=0.0, right=0.0)
    return (samples + wet*(corrected - samples)).astype(samples.dtype)
