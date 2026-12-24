"""Pinned Applio adapter for RVC training and chunked, time-aligned conversion."""

import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf
from common import (
    APPLIO,
    APPLIO_REV,
    BINARY,
    DATA,
    MODELS,
    decode,
    digest,
    ffmpeg,
    key,
    paths,
    result,
    status,
    workspace,
)
from voice_controls import DEFAULTS, controls, neural_settings

RATE = 40000


def prepare(train=False):
    if not (APPLIO / "core.py").is_file():
        raise ValueError("The RVC engine is incomplete.")
    os.chdir(APPLIO)
    sys.path.insert(0, str(APPLIO))
    os.environ["APPLIO_CONFIG_DIR"] = str(DATA / "rvc-settings")
    os.environ.setdefault("OMP_NUM_THREADS", str(min(4, os.cpu_count() or 2)))
    if not shutil.which("ffmpeg"):
        bindir = DATA / "runtime" / "media"
        bindir.mkdir(parents=True, exist_ok=True)
        executable = bindir / "ffmpeg"
        if not executable.exists():
            executable.symlink_to(ffmpeg())
        os.environ["PATH"] = str(bindir) + os.pathsep + os.environ.get("PATH", "")
    # A training subprocess owns the GPU context. Avoid reserving memory in its parent.
    probe = (
        "import torch; print(torch.cuda.get_device_name(0) if torch.cuda.is_available() "
        "else ('Apple Metal / MPS' if torch.backends.mps.is_available() else 'CPU'))"
    )
    dev = (
        "CPU"
        if os.environ.get("VM_RVC_DEVICE") == "cpu"
        else subprocess.check_output([sys.executable, "-c", probe], text=True).strip()
    )
    status("RVC compute device · " + dev)
    return dev


def collect(args, announce=True):
    inputs = paths(args["samples"])
    if not inputs:
        raise ValueError("Choose at least one recording.")
    project = workspace(args)
    hashes = [digest(p) for p in inputs]
    out = project / ("dataset-" + key([3, hashes]))
    if not out.exists():
        with tempfile.TemporaryDirectory(dir=project) as tmp:
            staging = Path(tmp) / "clips"
            staging.mkdir()
            for i, (p, h) in enumerate(zip(inputs, hashes), 1):
                status(f"Training recordings · {i}/{len(inputs)} · {p.name}")
                pcm = decode(p, project / ".voice-map" / (h + "-40k.wav"), RATE)
                part = Path(tmp) / f"source{i}"
                capture = subprocess.run(
                    [BINARY, "--collect", str(pcm), str(part)],
                    stderr=subprocess.PIPE,
                    text=True,
                )
                if capture.returncode:
                    if "does not contain enough speech" in capture.stderr:
                        status(
                            f"No audible voice clips in {p.name}; skipping this recording."
                        )
                        continue
                    raise RuntimeError(
                        capture.stderr.strip()
                        or "Could not read the training recording."
                    )
                for clip in sorted(part.glob("*.wav")):
                    clip.rename(staging / f"{i:03}-{clip.name}")
            staging.rename(out)
    clips = sorted(out.glob("*.wav"))
    if not clips:
        raise ValueError(
            "No audible voice clips were found. Use a passage with clearly audible solo speech or singing."
        )
    duration = sum(sf.info(str(p)).duration for p in clips)
    if announce:
        result(
            dataset=str(out),
            clips=len(clips),
            seconds=round(duration, 1),
            folder=str(out),
        )
    return out, hashes


def train(args):
    from catalog import add_model

    dataset, hashes = collect(args, False)
    name = str(args.get("name", "")).strip()
    if not name or len(name) > 100:
        raise ValueError("Give the model a name of 1–100 characters.")
    epochs = int(args.get("epochs", 100))
    batch = int(args.get("batch", 4))
    if not 1 <= epochs <= 1000 or not 1 <= batch <= 16:
        raise ValueError("Epochs must be 1–1000 and batch size 1–16.")
    project = workspace(args)
    device = prepare(True)
    work = project / ".voice-map" / "training"
    work.mkdir(parents=True, exist_ok=True)
    for p in (APPLIO / "logs").iterdir():
        if p.is_dir() and (p.name.startswith("mute") or p.name == "reference"):
            link = work / p.name
            if not link.exists():
                link.symlink_to(p, target_is_directory=True)
    os.environ["APPLIO_LOGS_DIR"] = str(work)
    code = "voice_" + key([3, APPLIO_REV, name, hashes, epochs, batch])
    exp = work / code
    exp.mkdir(exist_ok=True)
    threads = str(min(4, os.cpu_count() or 1))
    scope = ["--model-name", code, "--sample-rate", str(RATE)]

    def stage(marker, opts, check):
        flag = exp / (marker + ".ok")
        if flag.exists() and check():
            return
        status(marker)
        subprocess.run([sys.executable, "core.py", *opts], cwd=APPLIO, check=True)
        if not check():
            raise RuntimeError(
                f"{marker} did not produce output. See the first error in Activity."
            )
        flag.touch()

    stage(
        "01-preprocess",
        [
            "preprocess",
            *scope,
            "--dataset-path",
            str(dataset),
            "--cpu-cores",
            threads,
            "--cut-preprocess",
            "Skip",
        ],
        lambda: any((exp / "sliced_audios").glob("*.wav")),
    )
    stage(
        "02-extract",
        [
            "extract",
            *scope,
            "--gpu",
            "0",
            "--cpu-cores",
            threads,
            "--f0-method",
            "rmvpe",
            "--embedder-model",
            "contentvec",
        ],
        lambda: (
            any((exp / "extracted").glob("*.npy")) and (exp / "filelist.txt").is_file()
        ),
    )

    def exports():
        all_files = [p for p in exp.glob("*.pth") if re.search(r"_(\d+)e_\d+s", p.name)]
        return sorted(all_files, key=lambda p: int(re.search(r"_(\d+)e_", p.name)[1]))

    def completed():
        files = exports()
        return bool(files and int(re.search(r"_(\d+)e_", files[-1].name)[1]) >= epochs)

    stage(
        "03-train",
        [
            "train",
            *scope,
            "--gpu",
            "0",
            "--batch-size",
            str(batch),
            "--total-epoch",
            str(epochs),
            "--save-every-epoch",
            str(min(10, epochs)),
            "--save-only-latest",
            "--save-every-weights",
            "--pretrained",
            *(["--checkpointing"] if device in ("CPU", "Apple Metal / MPS") else []),
        ],
        completed,
    )
    index = next(
        (x for x in exp.glob("*.index") if not x.name.startswith("trained_")), None
    )
    model = add_model(
        exports()[-1], index, name, origin="Voice Map · locally trained RVC"
    )
    result(
        models=[model],
        weight=str(MODELS / model["id"] / "voice.pth"),
        index=str(MODELS / model["id"] / "voice.index") if model["index"] else None,
        folder=str(MODELS / model["id"]),
        dataset=str(dataset),
    )


def at(frame, sr):
    return (int(frame) * RATE + sr // 2) // sr


def mask(audio, sr, converted):
    width = max(1, round(0.02 * sr))
    pad = np.pad(audio, (0, (-len(audio)) % width))
    activity = np.max(np.abs(pad.reshape(-1, width)), axis=1) > 0
    active = (
        np.convolve(np.pad(activity.astype(float), 3), np.ones(7), mode="valid") > 0
    )
    centers = (np.arange(len(active)) + 0.5) * width * RATE / sr
    return converted * np.interp(
        np.arange(len(converted)), centers, active.astype(float)
    )


def convert_part(reader, start, end, model, settings, engine, tmp):
    import soxr

    sr = reader.samplerate
    keep = min(len(reader), end + round(0.12 * sr))
    left = max(0, start - sr // 2)
    right = min(len(reader), keep + sr // 2)
    reader.seek(left)
    audio = reader.read(right - left, dtype="float32", always_2d=True).mean(axis=1)
    needed = at(keep, sr) - at(start, sr)
    active = np.flatnonzero(audio)
    if active.size == 0:
        return np.zeros(needed, np.float32)
    # Trim digital silence at either end before neural inference. Keep consonant
    # context and restore the cropped coordinates on the original timeline.
    margin = sr // 5
    lo = max(0, int(active[0]) - margin)
    hi = min(len(audio), int(active[-1]) + 1 + margin)
    clip = audio[lo:hi]
    padded = np.pad(clip, (0, max(0, sr - len(clip))))
    src = tmp / "in.wav"
    dest = tmp / "out.wav"
    sf.write(src, padded, sr, subtype="PCM_16")
    dest.unlink(missing_ok=True)
    index = model / "voice.index"
    engine.convert_audio(
        str(src),
        str(dest),
        str(model / "voice.pth"),
        str(index) if index.exists() else "",
        **settings,
        inference_engine="torch",
    )
    converted, rate = sf.read(dest, dtype="float32", always_2d=True)
    new = converted.mean(axis=1)
    if rate != RATE:
        new = soxr.resample(new, rate, RATE)
    expected = at(len(padded), sr)
    if abs(len(new) - expected) > int(0.35 * RATE) or not np.isfinite(new).all():
        raise ValueError("The converted block has an invalid length or level.")
    new = np.pad(new, (0, max(0, expected + 2 - len(new))))
    new = mask(padded, sr, new)
    restored = np.zeros(at(len(audio), sr) + 2, dtype=np.float32)
    insert = at(lo, sr)
    amount = min(at(hi, sr) - insert, len(new))
    restored[insert : insert + amount] = new[:amount]
    offset = at(start, sr) - at(left, sr)
    return restored[offset : offset + needed]


def write_track(src, model, settings, engine, cache, dest):
    seconds = 12 if str(engine.config.device).startswith("cuda") else 6
    if seconds != 12:
        cache = cache / f"blocks-{seconds}s"
    cache.mkdir(parents=True, exist_ok=True)
    with sf.SoundFile(src) as f, tempfile.TemporaryDirectory(dir=cache) as tmpdir:
        tmp = Path(tmpdir)
        step = f.samplerate * seconds
        total = len(f)
        peak = 0.0
        for start in range(0, total, step):
            end = min(start + step, total)
            part = cache / f"{start}.npy"
            if not part.is_file():
                data = convert_part(f, start, end, model, settings, engine, tmp)
                pending = tmp / "part.npy"
                np.save(pending, data, allow_pickle=False)
                os.replace(pending, part)
            peak = max(peak, float(np.max(np.abs(np.load(part, mmap_mode="r")))))
            status(
                f"{src.name} · {end / f.samplerate / 60:.1f} / {total / f.samplerate / 60:.1f}min"
            )
        pending = tmp / "track.wav"
        with sf.SoundFile(
            pending, "w", samplerate=RATE, channels=1, subtype="PCM_16"
        ) as out:
            tail = None
            gain = min(1.0, 0.98 / peak) if peak else 1.0
            for start in range(0, total, step):
                size = at(min(start + step, total), f.samplerate) - at(
                    start, f.samplerate
                )
                x = np.load(cache / f"{start}.npy", allow_pickle=False)
                if tail is not None:
                    n = min(size, len(tail))
                    ramp = np.linspace(0, 1, n)
                    x[:n] = tail[:n] * (1 - ramp) + x[:n] * ramp
                out.write(x[:size] * gain)
                tail = x[size:].copy()
        os.replace(pending, dest)


def save_voice(dry, wet, blend, gain, dest):
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        pending = Path(tmp) / "voice.wav"
        if gain == 0 and (blend in (0, 1) or dry == wet):
            source = wet if blend == 1 else dry
            try:
                os.link(source, pending)
            except OSError:
                shutil.copyfile(source, pending)
        else:
            subprocess.run(
                [
                    BINARY,
                    "--voice-blend",
                    str(dry),
                    str(wet),
                    str(blend),
                    str(gain),
                    str(pending),
                ],
                check=True,
            )
        os.replace(pending, dest)


def render(args):

    project = workspace(args)
    rows = args["channels"]
    if not 1 <= len(rows) <= 16:
        raise ValueError("Choose 1–16 aligned tracks.")
    sources = paths([r["path"] for r in rows])
    hashes = [digest(p) for p in sources]
    mapping = []
    for r in rows:
        ident = r.get("model", "")
        params = controls(r)
        if ident and (
            not re.fullmatch("[0-9a-f]{16}", ident)
            or not (MODELS / ident / "voice.pth").is_file()
        ):
            raise ValueError("The selected voice was not found in your library.")
        mapping.append((ident, params))
    infos = [sf.info(str(p)) for p in sources]
    if (
        min(i.frames for i in infos) == 0
        or len({at(i.frames, i.samplerate) for i in infos}) != 1
    ):
        raise ValueError(
            "Tracks must be aligned WAVs of equal duration. Keep their leading and trailing silence."
        )
    legacy = all(
        all(v == DEFAULTS[k] for k, v in p.items() if k != "pitch") for _, p in mapping
    )
    route = (
        [4, APPLIO_REV, hashes, [(m, p["pitch"]) for m, p in mapping]]
        if legacy
        else [5, APPLIO_REV, hashes, mapping]
    )
    root = project / ("render-" + key(route))
    root.mkdir(exist_ok=True)
    engine = None
    tracks = []
    try:
        for i, (src, h, (identifier, params)) in enumerate(
            zip(sources, hashes, mapping), 1
        ):
            dest = root / f"voice_{i}.wav"
            tracks.append(dest)
            if dest.exists():
                continue
            status(
                f"Track {i}/{len(rows)} · "
                + ("RVC" if identifier else "Original voice")
            )

            def original():
                return decode(src, project / ".voice-map" / (h + "-40k.wav"), RATE)

            wet_amount = params["blend"] * params["character"]
            if not identifier or wet_amount == 0:
                dry = original()
                save_voice(dry, dry, 0, params["gainDb"], dest)
                continue
            has_index = (MODELS / identifier / "voice.index").is_file()
            settings = neural_settings(params, has_index)
            standard = neural_settings(dict(DEFAULTS, pitch=params["pitch"]), has_index)
            identity = (
                [3, APPLIO_REV, h, identifier, params["pitch"]]
                if settings == standard
                else [4, APPLIO_REV, h, identifier, settings]
            )
            local = project / ".voice-map" / ("vc-" + key(identity))
            local.mkdir(parents=True, exist_ok=True)
            baked = local / "complete.wav"
            if not baked.exists():
                if engine is None:
                    prepare()
                    from rvc.infer.infer import VoiceConverter

                    class ResidentConverter(VoiceConverter):
                        # Upstream releases the model after every file. This job keeps it for adjacent blocks.
                        def cleanup_model(self):
                            pass

                    from rvc.configs.config import inference_config

                    configuration = inference_config()
                    if os.environ.get("VM_RVC_DEVICE") == "cpu":
                        import torch

                        torch.set_num_threads(min(3, os.cpu_count() or 2))
                        configuration.device = "cpu"
                        configuration.gpu_name = None
                        (
                            configuration.x_pad,
                            configuration.x_query,
                            configuration.x_center,
                            configuration.x_max,
                        ) = configuration.device_config()
                    engine = ResidentConverter(config=configuration)
                if params["speakerId"]:
                    import torch

                    checkpoint = torch.load(
                        MODELS / identifier / "voice.pth",
                        map_location="cpu",
                        weights_only=True,
                    )
                    available = checkpoint["weight"]["emb_g.weight"].shape[0]
                    del checkpoint
                    if params["speakerId"] >= available:
                        raise ValueError(
                            f"This weight contains speaker IDs 0–{available - 1}."
                        )
                write_track(src, MODELS / identifier, settings, engine, local, baked)
            dry = original() if wet_amount < 1 else baked
            save_voice(dry, baked, wet_amount, params["gainDb"], dest)
    finally:
        if engine is not None:
            from rvc.infer.infer import VoiceConverter

            VoiceConverter.cleanup_model(engine)
    out = root / "mix.wav"
    if not out.exists():
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            pending = Path(tmp) / "mix.wav"
            subprocess.run(
                [BINARY, "--mix", str(pending), *map(str, tracks)], check=True
            )
            os.replace(pending, out)
    result(tracks=[str(p) for p in tracks], mix=str(out), folder=str(root))
