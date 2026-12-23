"""Long-form speaker tracks with a fixed identity reference for every block."""

import math
import os
from pathlib import Path
import tarfile
import tempfile
import wave
from contextlib import ExitStack

import numpy as np
from scipy.io import wavfile
from scipy.optimize import linear_sum_assignment
import sherpa_onnx as sh

from common import (
    ASSETS,
    atomic_json,
    decode,
    digest,
    fetch,
    key,
    paths,
    result,
    status,
    workspace,
)

RATE = 16000
BLOCK = 90 * RATE
FADE = RATE // 8
SEG_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-reverb-diarization-v1.tar.bz2"
EMB_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34.onnx"


def diarizer(n):
    folder = ASSETS / "sherpa"
    seg = folder / "reverb.onnx"
    if not seg.exists():
        archive = fetch(
            SEG_URL,
            folder / "reverb.tar.bz2",
            "615761e980be1688da0ef81618c056134d63aa55ea0a5f1494c47393b9398eab",
        )
        with (
            tarfile.open(archive, "r:bz2") as z,
            tempfile.NamedTemporaryFile(dir=folder, delete=False) as out,
        ):
            out.write(
                z.extractfile("sherpa-onnx-reverb-diarization-v1/model.onnx").read()
            )
        os.replace(out.name, seg)
    emb = fetch(
        EMB_URL,
        folder / "embed.onnx",
        "6928c40c3b5c695352998c261cb6f2250c4e52a991e324c0f63c2e10fe7c31f8",
    )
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
        raise ValueError("Konuşmacı modelleri yüklenemedi.")
    model = sh.OfflineSpeakerDiarization(cfg)

    def analyze(audio):
        return [
            (s.start, s.end, s.speaker)
            for s in model.process(audio).sort_by_start_time()
        ]

    return analyze


def seconds(s):
    fields = [float(x) for x in s.strip().replace(",", ".").split(":")]
    if (
        not 1 <= len(fields) <= 3
        or any(not math.isfinite(x) or x < 0 for x in fields)
        or any(x >= 60 for x in fields[1:])
    ):
        raise ValueError("Geçersiz zaman. Örnek: 01:23.5")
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
                    "Her kişiden kayıt içinde 1,5–15 saniyelik tek kişilik bir kesit seçin."
                )
            ret.append((a, b))
    if len(ret) != n or any(x[1] > y[0] for x, y in zip(sorted(ret), sorted(ret)[1:])):
        raise ValueError("Kişi sayısı kadar, çakışmayan zaman aralığı girin.")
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
            f"Otomatik örnek bulunan kişi sayısı {len(best)}/{n}. Kişi sayısını veya örnek zamanlarını kontrol edin."
        )
    return sorted((a, b) for _, a, b in best.values())


def make_prefix(audio, anchors):
    out, spans, pos = [], [], 0
    gap = np.zeros(RATE, dtype=np.float32)
    for a, b in anchors:
        clip = audio[a:b].astype(np.float32) / 32768
        if not np.any(clip):
            raise ValueError("Kişi örneklerinden biri sessiz.")
        out.extend((gap, clip))
        pos += RATE
        spans.append((pos / RATE, (pos + len(clip)) / RATE))
        pos += len(clip)
    return np.concatenate([*out, gap]), spans


def assignment(turns, labels, spans):
    n = len(spans)
    if len(labels) != n:
        raise ValueError(
            "Bu bölümde kişi sayısı tutmadı. Daha temiz birer örnek seçin."
        )
    scores = np.zeros((n, n))
    for a, b, label in turns:
        for i, (l, r) in enumerate(spans):
            scores[i, labels.index(label)] += max(0, min(r, b) - max(l, a)) / (r - l)
    rows, order = linear_sum_assignment(-scores)
    top = scores[rows, order]
    scores[rows, order] = -1
    return order, (
        np.flatnonzero((top < 0.45) | (top - scores.max(axis=1) < 0.15)) + 1
    ).tolist()


def pixit(token):
    import torch
    from pyannote.audio import Pipeline
    from huggingface_hub import get_token

    model = Pipeline.from_pretrained(
        "pyannote/speech-separation-ami-1.0",
        use_auth_token=token or get_token() or None,
    )
    if model is None:
        raise ValueError(
            "PixIT için iki Hugging Face modelinin şartlarını kabul edip okuma tokenini girin."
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
        raise ValueError("2–8 konuşmacı seçin.")
    mode = args.get("mode", "turns")
    raw = args.get("anchors", "").strip()
    if mode not in ("turns", "pixit"):
        raise ValueError("Tanımsız ayırma yöntemi.")
    status("Kayıt okunuyor ve proje hazırlıyor…")
    project = workspace(args)
    source_id = digest(source)
    root = project / ("split-" + key([2, source_id, n, raw, mode]))
    root.mkdir(exist_ok=True)
    final = root / "tracks"

    def finish():
        import json

        report = json.loads((final / "speakers.json").read_text())
        result(
            tracks=[str(final / f"kisi_{i + 1}.wav") for i in range(n)],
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
        raise ValueError("Kayıt en az iki saniye olmalı.")
    status("Konuşmacı örnekleri belirleniyor…")
    fast = diarizer(n) if (mode == "turns" or not raw) else None
    anchors = manual(raw, n, len(audio)) if raw else automatic(audio, n, fast)
    prefix, spans = make_prefix(audio, anchors)
    separate = None
    notes = []
    peak = 0.0
    blockdir = root / "blocks"
    blockdir.mkdir(exist_ok=True)
    for start in range(0, len(audio), BLOCK):
        end = min(start + BLOCK, len(audio))
        cache = blockdir / f"{start}.npz"
        status(
            f"Ayırma · {start / RATE / 60:.1f}–{end / RATE / 60:.1f} / {len(audio) / RATE / 60:.1f} dk"
        )
        if not cache.exists():
            left, keep = max(0, start - 2 * RATE), min(len(audio), end + FADE)
            right = min(len(audio), keep + 2 * RATE)
            joined = np.concatenate(
                (prefix, audio[left:right].astype(np.float32) / 32768)
            )
            offset = len(prefix) + start - left
            size = keep - start
            if mode == "pixit":
                if separate is None:
                    separate = pixit(os.environ.get("HF_TOKEN"))
                turns, labels, stems = separate(joined, n)
            else:
                turns = fast(joined)
                labels = sorted({t[2] for t in turns})
            order, unclear = assignment(turns, labels, spans)
            if mode == "pixit":
                if (
                    stems.ndim != 2
                    or stems.shape[1] != n
                    or len(stems) < offset + size - RATE // 50
                ):
                    raise RuntimeError(
                        "PixIT beklenen kanal sayısını veya süreyi üretemedi."
                    )
                block = np.nan_to_num(
                    stems[offset : offset + size, order],
                    nan=0.0,
                    posinf=0.0,
                    neginf=0.0,
                )
                block = np.pad(block, ((0, size - len(block)), (0, 0)))
            else:
                block = np.zeros((size, n), dtype=np.float32)
                for a, b, label in turns:
                    lo = round(a * RATE) - offset
                    hi = round(b * RATE) - offset
                    l, r = max(0, lo), min(size, hi)
                    if r <= l:
                        continue
                    idx = list(order).index(labels.index(label))
                    positions = np.arange(l, r)
                    gate = np.minimum(
                        1,
                        np.minimum(positions - lo + 1, hi - positions) / (RATE * 0.005),
                    )
                    block[l:r, idx] = joined[offset + l : offset + r] * gate
            tmp = cache.with_suffix(".tmp.npz")
            np.savez(
                tmp,
                audio=block.astype(np.float32),
                peak=np.max(np.abs(block)),
                unclear=unclear,
            )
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
            stack.enter_context(wave.open(str(out / f"kisi_{i + 1}.wav"), "wb"))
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
