"""Long-form speaker tracks with a fixed identity reference for every block."""

import atexit
import json
import math
import multiprocessing
import os
import tempfile
import wave
from contextlib import ExitStack
from pathlib import Path

import numpy as np
from common import (
    atomic_json,
    decode,
    digest,
    key,
    paths,
    result,
    status,
    workspace,
)
from scipy.io import wavfile
from scipy.optimize import linear_sum_assignment

RATE = 16000
BLOCK = 90 * RATE
FADE = RATE // 8


def diarizer(n):
    import sherpa_onnx as sh
    from assets import sherpa_paths

    seg, emb = sherpa_paths()
    threads = min(4, os.cpu_count() or 2)
    cfg = sh.OfflineSpeakerDiarizationConfig(
        segmentation=sh.OfflineSpeakerSegmentationModelConfig(
            pyannote=sh.OfflineSpeakerSegmentationPyannoteModelConfig(model=str(seg)),
            num_threads=threads,
        ),
        embedding=sh.SpeakerEmbeddingExtractorConfig(
            model=str(emb), num_threads=threads
        ),
        clustering=sh.FastClusteringConfig(num_clusters=n),
        min_duration_on=0.15,
        min_duration_off=0.25,
    )
    if not cfg.validate():
        raise ValueError("Could not load the speaker models.")
    model = sh.OfflineSpeakerDiarization(cfg)

    def analyze(audio):
        return [
            (s.start, s.end, s.speaker)
            for s in model.process(audio).sort_by_start_time()
        ]

    return analyze


class NativeDiarizationError(RuntimeError):
    pass


def _analyze_child(pipe, n):
    try:
        analyze = diarizer(n)
        pipe.send((True, None))
        while True:
            data = pipe.recv()
            if data is None:
                break
            pipe.send((True, analyze(data)))
    except EOFError:
        pass
    except Exception as exc:
        pipe.send((False, str(exc)))
    finally:
        pipe.close()


class TurnWorker:
    """Some native builds exit on extremely short segments. Keep the project alive."""

    def __init__(self, count):
        self.count = count
        self.proc = self.pipe = None
        atexit.register(self.close)

    def close(self):
        if self.pipe is not None:
            self.pipe.close()
            self.pipe = None
        if self.proc is not None:
            self.proc.join(timeout=1)
            if self.proc.is_alive():
                self.proc.terminate()
                self.proc.join()
            self.proc.close()
            self.proc = None

    def receive(self):
        ok, value = self.pipe.recv()
        if not ok:
            self.close()
            raise RuntimeError(value)
        return value

    def __call__(self, audio):
        for pad in (0, round(0.61 * RATE)):
            try:
                if self.proc is None:
                    ctx = multiprocessing.get_context("spawn")
                    self.pipe, child = ctx.Pipe()
                    self.proc = ctx.Process(
                        target=_analyze_child, args=(child, self.count), daemon=True
                    )
                    self.proc.start()
                    child.close()
                    self.receive()
                self.pipe.send(np.pad(audio, (pad, RATE)) if pad else audio)
                turns = self.receive()
                delay, length = pad / RATE, len(audio) / RATE
                return [
                    (max(0.0, a - delay), min(length, b - delay), label)
                    for a, b, label in turns
                    if b > delay and a < length + delay
                ]
            except (EOFError, BrokenPipeError, ConnectionResetError) as exc:
                self.close()
                if pad:
                    raise NativeDiarizationError(
                        "The speaker detector stopped on a short segment."
                    ) from exc
                status("Retrying this window with additional silence…")


def recover_window(block, audio, identify):
    from scipy.ndimage import binary_closing, binary_dilation

    frame = RATE // 50
    frames = np.pad(audio, (0, (-len(audio)) % frame)).reshape(-1, frame)
    rms = np.sqrt(np.mean(frames * frames, axis=1))
    low, high = np.percentile(rms, (15, 90))
    threshold = max(0.0015, min(2.5 * low, 0.24 * high), 0.035 * high)
    mask = binary_closing(rms > threshold, structure=np.ones(9), border_value=0)
    mask = binary_dilation(mask, structure=np.ones(9))
    edges = np.flatnonzero(np.diff(np.r_[False, mask, False].astype(np.int8)))
    last = 0
    for first, stop in edges.reshape(-1, 2):
        if stop - first < 7:
            continue
        begin, end = first * frame, min(stop * frame, len(audio))
        for left in range(begin, end, 4 * RATE):
            right = min(left + 4 * RATE, end)
            dest = identify(
                audio[max(0, left - RATE // 4) : min(len(audio), right + RATE // 4)],
                None,
            )
            if dest is not None:
                last = dest
            ramp = np.minimum(
                np.arange(left - begin + 1, right - begin + 1),
                np.arange(end - left, end - right, -1),
            )
            block[left:right, last] = audio[left:right] * np.minimum(
                1, ramp / (RATE * 0.005)
            )


def seconds(s):
    fields = [float(x) for x in s.strip().replace(",", ".").split(":")]
    if (
        not 1 <= len(fields) <= 3
        or any(not math.isfinite(x) or x < 0 for x in fields)
        or any(x >= 60 for x in fields[1:])
    ):
        raise ValueError("Invalid time. Use a value such as 01:23.5.")
    t = 0
    for x in fields:
        t = 60 * t + x
    return t


def manual(raw, n, length):
    ret = []
    for line in raw.splitlines():
        if line.strip():
            a, b = [round(seconds(s) * RATE) for s in line.strip().split("-")]
            if a < 0 or b > length or not 1.5 * RATE <= b - a <= 15 * RATE:
                raise ValueError(
                    "Choose 1.5–15 seconds of solo speech from each person in the recording."
                )
            ret.append((a, b))
    if len(ret) != n or any(x[1] > y[0] for x, y in zip(sorted(ret), sorted(ret)[1:])):
        raise ValueError("Enter one non-overlapping interval for each speaker.")
    return ret


def automatic(audio, n, analyze):
    # Survey the whole recording without placing the entire file in memory.
    length = len(audio)
    if length <= 150 * RATE:
        windows = [(0, length)]
    else:
        width = 15 * RATE
        windows = [(int(s), int(s) + width) for s in np.linspace(0, length - width, 14)]
    pieces, mapping, pos = [], [], 0
    for left, right in windows:
        clip = audio[left:right].astype(np.float32) / 32768
        pieces.extend((clip, np.zeros(RATE, dtype=np.float32)))
        mapping.append((pos, pos + len(clip), left))
        pos += len(clip) + RATE
    turns = [
        (round(a * RATE), round(b * RATE), label)
        for a, b, label in analyze(np.concatenate(pieces))
    ]
    best = {}
    for a, b, label in turns:
        for x, y, original in mapping:
            begin, end = max(a, x), min(b, y)
            if end <= begin:
                continue
            spans = [(begin, end)]
            for p, q, other in turns:
                if label != other and q > begin and p < end:
                    spans = [
                        (c, d)
                        for l, r in spans
                        for c, d in ((l, min(r, p)), (max(l, q), r))
                        if c < d
                    ]
            for l, r in spans:
                size = r - l
                if size >= int(0.65 * RATE) and (
                    label not in best or size > best[label][0]
                ):
                    take = min(8 * RATE, size)
                    start = original + (l - x) + (size - take) // 2
                    best[label] = (size, start, start + take)
    if len(best) != n:
        raise ValueError(
            f"Found reference speech for {len(best)}/{n} speakers. Check the speaker count or enter solo reference times."
        )
    return sorted((a, b) for _, a, b in best.values())


def make_prefix(audio, anchors):
    out, spans, pos = [], [], 0
    gap = np.zeros(RATE, dtype=np.float32)
    for a, b in anchors:
        clip = audio[a:b].astype(np.float32) / 32768
        if not np.any(clip):
            raise ValueError("A speaker reference contains only silence.")
        out.extend((gap, clip))
        pos += RATE
        spans.append((pos / RATE, (pos + len(clip)) / RATE))
        pos += len(clip)
    return np.concatenate([*out, gap]), spans


def assignment(turns, labels, spans):
    # Labels can disappear when two reference clips are clustered together.
    # Match the rectangular score matrix and preserve a channel for every person.
    n = len(spans)
    if not labels:
        return {}, list(range(1, n + 1))
    column = {label: i for i, label in enumerate(labels)}
    scores = np.zeros((n, len(labels)))
    for a, b, label in turns:
        for i, (l, r) in enumerate(spans):
            scores[i, column[label]] += max(0, min(r, b) - max(l, a)) / (r - l)
    rows, cols = linear_sum_assignment(-scores)
    assigned = scores.argmax(axis=0)
    assigned[cols] = rows
    top = scores[rows, cols].copy()
    scores[rows, cols] = -1
    unclear = (
        rows[(top < 0.45) | (top - scores[rows].max(axis=1) < 0.15)] + 1
    ).tolist()
    if len(labels) != n:
        unclear = list(range(1, n + 1))
    return {label: int(assigned[i]) for i, label in enumerate(labels)}, unclear


def reference_matcher(prefix, spans):
    import sherpa_onnx as sh
    from assets import sherpa_paths

    _, path = sherpa_paths()
    extractor = sh.SpeakerEmbeddingExtractor(
        sh.SpeakerEmbeddingExtractorConfig(
            model=str(path), num_threads=min(4, os.cpu_count() or 2)
        )
    )

    def embedding(clip):
        if len(clip) < int(0.65 * RATE):
            return None
        stream = extractor.create_stream()
        stream.accept_waveform(RATE, clip)
        stream.input_finished()
        if not extractor.is_ready(stream):
            return None
        v = np.asarray(extractor.compute(stream), dtype=np.float32)
        norm = np.linalg.norm(v)
        return v / norm if np.isfinite(norm) and norm > 1e-8 else None

    references = [
        embedding(prefix[round(a * RATE) : round(b * RATE)]) for a, b in spans
    ]

    def identify(clip, fallback):
        v = embedding(clip)
        if v is None:
            return fallback
        scores = [float(ref @ v) if ref is not None else -1.0 for ref in references]
        order = np.argsort(scores)
        best, second = int(order[-1]), int(order[-2])
        return (
            best
            if fallback is None
            or (scores[best] >= 0.24 and scores[best] - scores[second] >= 0.08)
            else fallback
        )

    return identify


def fill_turns(block, joined, offset, turns, speaker, identify):
    from scipy.ndimage import uniform_filter1d

    size = len(block)
    # Diarization supplies times, not isolated waveforms. Route the shared
    # sample once, favouring the turn furthest from its uncertain edges.
    owner = np.full(size, -1, dtype=np.int16)
    depth = np.zeros(size, dtype=np.int32)
    conflicts = set()
    for a, b, label in turns:
        lo, hi = round(a * RATE) - offset, round(b * RATE) - offset
        left, right = max(0, lo), min(size, hi)
        if right <= left:
            continue
        # When a cluster contains several people, compare bounded utterances to
        # the same voice references used for the entire recording.
        step = 4 * RATE if identify else right - left
        for l in range(left, right, step):
            r = min(l + step, right)
            clip = joined[offset + l : offset + r]
            dest = identify(clip, speaker[label]) if identify else speaker[label]
            lanes = owner[l:r]
            overlap = (lanes >= 0) & (lanes != dest)
            if np.any(overlap):
                conflicts.add(int(dest) + 1)
                conflicts.update((np.unique(lanes[overlap]) + 1).tolist())
            positions = np.arange(l, r, dtype=np.int32)
            distance = np.minimum(positions - lo + 1, hi - positions)
            lanes[distance > depth[l:r]] = dest
            np.maximum(depth[l:r], distance, out=depth[l:r])

    # Fade only where speech borders silence. Adjacent or overlapping
    # speakers get a complementary crossfade with no hole in the mixture.
    fade = RATE // 200
    signal = joined[offset : offset + size].copy()
    edges = np.flatnonzero(np.diff(np.r_[False, owner >= 0, False]))
    ramp = np.arange(1, fade + 1, dtype=np.float32) / fade
    for left, right in edges.reshape(-1, 2):
        n = min(fade, right - left)
        if depth[left] == 1:
            signal[left : left + n] *= ramp[:n]
        if depth[right - 1] == 1:
            signal[right - n : right] *= ramp[:n][::-1]
    signal[owner < 0] = 0
    for lane in range(block.shape[1]):
        weights = uniform_filter1d(
            (owner == lane).astype(np.float32), size=fade + 1, mode="nearest"
        )
        block[:, lane] = signal * weights
    return conflicts


def pixit(token):
    import torch
    from huggingface_hub import get_token
    from pyannote.audio import Pipeline

    model = Pipeline.from_pretrained(
        "pyannote/speech-separation-ami-1.0",
        use_auth_token=token or get_token() or None,
    )
    if model is None:
        raise ValueError(
            "Accept the two PixIT model conditions on Hugging Face and enter a read token."
        )
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model.to(torch.device(device))
    status("PixIT · " + device)

    def apply(x, n):
        with torch.inference_mode():
            ann, sources = model(
                {"waveform": torch.from_numpy(x)[None, :], "sample_rate": RATE},
                num_speakers=n,
            )
        return (
            [(t.start, t.end, l) for t, _, l in ann.itertracks(yield_label=True)],
            ann.labels(),
            sources.data,
        )

    return apply


def run(args):
    (source,) = paths([args["source"]])
    n = int(args["count"])
    if not 2 <= n <= 8:
        raise ValueError("Choose 2–8 speakers.")
    mode = args.get("mode", "turns")
    raw = args.get("anchors", "").strip()
    if mode not in ("turns", "pixit"):
        raise ValueError("Unknown separation mode.")
    status("Reading the recording and preparing the project…")
    project = workspace(args)
    source_id = digest(source)
    revision = 4 if mode == "turns" else 3
    root = project / ("split-" + key([revision, source_id, n, raw, mode]))
    root.mkdir(exist_ok=True)
    final = root / "speaker-tracks"

    def finish():
        report = json.loads((final / "speakers.json").read_text())
        result(
            tracks=[str(final / f"speaker_{i + 1}.wav") for i in range(n)],
            folder=str(final),
            report=report,
        )

    if final.exists():
        finish()
        return
    audio = wavfile.read(
        decode(source, project / ".voice-map" / (source_id + "-16k.wav"), RATE),
        mmap=True,
    )[1]
    if len(audio) < RATE * 2:
        raise ValueError("The recording must be at least two seconds long.")
    status("Finding speaker references…")
    fast = TurnWorker(n) if (mode == "turns" or not raw) else None
    anchor_file = root / "references.json"
    if raw:
        anchors = manual(raw, n, len(audio))
    elif anchor_file.exists():
        anchors = json.loads(anchor_file.read_text())
    else:
        try:
            anchors = automatic(audio, n, fast)
        except NativeDiarizationError as exc:
            raise ValueError(
                "Enter solo reference times for each speaker to process this recording."
            ) from exc
        atomic_json(anchor_file, anchors)
    prefix, spans = make_prefix(audio, anchors)
    separate = None
    identify = None
    notes = []
    peak = 0.0
    blockdir = root / "blocks"
    blockdir.mkdir(exist_ok=True)
    for start in range(0, len(audio), BLOCK):
        end = min(start + BLOCK, len(audio))
        cache = blockdir / f"{start}.npz"
        status(
            f"Separating · {start / RATE / 60:.1f}–{end / RATE / 60:.1f} / {len(audio) / RATE / 60:.1f}min"
        )
        if not cache.exists():
            left, keep = max(0, start - 2 * RATE), min(len(audio), end + FADE)
            right = min(len(audio), keep + 2 * RATE)
            size = keep - start
            region = audio[left:right]
            block = np.zeros((size, n), dtype=np.float32)
            unclear = []
            if np.any(region):
                joined = np.concatenate((prefix, region.astype(np.float32) / 32768))
                offset = len(prefix) + start - left
                if mode == "pixit":
                    if separate is None:
                        separate = pixit(os.environ.get("HF_TOKEN"))
                    turns, labels, stems = separate(joined, n)
                    speaker, unclear = assignment(turns, labels, spans)
                    if (
                        stems.ndim != 2
                        or stems.shape[1] < len(labels)
                        or len(stems) < offset + size - RATE // 50
                    ):
                        raise RuntimeError(
                            "PixIT returned an unexpected track count or duration."
                        )
                    active = np.nan_to_num(
                        stems[offset : offset + size], nan=0.0, posinf=0.0, neginf=0.0
                    )
                    for i, label in enumerate(labels):
                        block[: len(active), speaker[label]] += active[:, i]
                else:
                    try:
                        turns = fast(joined)
                    except NativeDiarizationError:
                        unclear = list(range(1, n + 1))
                        if identify is None:
                            identify = reference_matcher(prefix, spans)
                        status(
                            "Recovering turns against the speaker references; this window is flagged for listening."
                        )
                        recover_window(block, joined[offset : offset + size], identify)
                    else:
                        labels = sorted({t[2] for t in turns})
                        speaker, unclear = assignment(turns, labels, spans)
                        verify = bool(labels and unclear)
                        if verify and identify is None:
                            identify = reference_matcher(prefix, spans)
                        conflicts = fill_turns(
                            block,
                            joined,
                            offset,
                            turns,
                            speaker,
                            identify if verify else None,
                        )
                        unclear = sorted(set(unclear) | conflicts)
            tmp = cache.with_suffix(".tmp.npz")
            writer = (
                np.savez_compressed
                if mode == "turns" or not np.any(region)
                else np.savez
            )
            writer(tmp, audio=block, peak=np.max(np.abs(block)), unclear=unclear)
            os.replace(tmp, cache)
        with np.load(cache, allow_pickle=False) as item:
            peak = max(peak, float(item["peak"]))
            if len(item["unclear"]):
                notes.append(
                    {
                        "start": start / RATE,
                        "end": end / RATE,
                        "people": item["unclear"].tolist(),
                    }
                )
    gain = min(1.0, 0.98 / peak) if peak else 1.0
    with tempfile.TemporaryDirectory(dir=root) as tmp, ExitStack() as stack:
        out = Path(tmp) / "tracks"
        out.mkdir()
        writers = [
            stack.enter_context(wave.open(str(out / f"speaker_{i + 1}.wav"), "wb"))
            for i in range(n)
        ]
        for w in writers:
            w.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        tail = None
        for start in range(0, len(audio), BLOCK):
            with np.load(blockdir / f"{start}.npz") as item:
                x = item["audio"]
            size = min(BLOCK, len(audio) - start)
            if tail is not None:
                m = min(len(tail), size)
                ramp = np.linspace(0, 1, m, dtype=np.float32)[:, None]
                x[:m] = tail[:m] * (1 - ramp) + x[:m] * ramp
            pcm = np.rint(np.clip(x[:size] * gain, -1, 32767 / 32768) * 32768).astype(
                "<i2"
            )
            for i, w in enumerate(writers):
                w.writeframesraw(pcm[:, i].tobytes())
            tail = x[size:].copy()
        stack.close()
        atomic_json(
            out / "speakers.json",
            {
                "anchors": [[a / RATE, b / RATE] for a, b in anchors],
                "review": notes,
                "mode": mode,
            },
        )
        out.rename(final)
    finish()
