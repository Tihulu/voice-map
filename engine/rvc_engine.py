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
    EXTERNAL,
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
from singing_pitch import FPS, analyse, block_pitch, correct_render, frame_at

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
                    check=False,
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


def tune_pitch(f0, radius, spread, correction, register, shift):
    """Adjust the voiced contour in log frequency, leaving breaths and rests at zero."""
    hz = np.asarray(f0, dtype=np.float64).copy()
    voiced = np.isfinite(hz) & (hz > 0)
    hz[~voiced] = 0
    if not voiced.any():
        return hz
    if radius:
        from scipy.ndimage import median_filter

        edges = np.flatnonzero(np.diff(voiced, prepend=False, append=False))
        for start, stop in edges.reshape(-1, 2):
            hz[start:stop] = median_filter(
                hz[start:stop], size=2 * radius + 1, mode="nearest"
            )
    notes = 69 + 12 * np.log2(hz[voiced] / 440)
    center = np.median(notes)
    if spread != 1:
        notes = center + spread * (notes - center)
    if register:
        # Keep the original contour, with at most an octave of register adjustment.
        target = 69 + 12 * np.log2(register / 440)
        shift += np.clip(np.round(target - center), -12, 12)
    if correction:
        notes += (np.rint(notes) - notes) * correction
    hz[voiced] = 440 * np.exp2((notes + shift - 69) / 12)
    return hz


def praat_pitch(audio, rate, count, step, floor, ceiling):
    import parselmouth

    pitch = parselmouth.Sound(audio, sampling_frequency=rate).to_pitch_ac(
        time_step=step / rate,
        voicing_threshold=0.6,
        pitch_floor=floor,
        pitch_ceiling=ceiling,
    )
    # Praat centers its first estimate inside the analysis window. Align on
    # actual timestamps rather than stretching or offsetting the performance.
    start = max(0, round(pitch.x1 * rate / step))
    estimates = pitch.selected_array["frequency"][: max(0, count - start)]
    hz = np.zeros(count)
    hz[start : start + len(estimates)] = estimates
    return hz


def load_index(file, dimension):
    # FAISS and PyTorch ship different OpenMP runtimes on macOS. Even the
    # cached path must do all index operations in the separate FAISS process.
    if sys.platform == "darwin":
        import vm_faiss_proxy as faiss
    else:
        import faiss

    advice = "Choose the matching populated .index or set index influence to zero."
    try:
        index = faiss.read_index(file)
    except RuntimeError as exc:
        raise ValueError(f"Could not open the voice index. {advice}") from exc
    if not index.is_trained or index.ntotal <= 0:
        raise ValueError(f"The index has no voice examples. {advice}")
    if index.d != dimension:
        raise ValueError(
            f"This weight uses {dimension} features but the index contains {index.d}. {advice}"
        )
    if hasattr(index, "retrieve"):
        return index, index
    try:
        return index, index.reconstruct_n(0, index.ntotal)
    except RuntimeError as exc:
        raise ValueError(f"Could not reconstruct voice features. {advice}") from exc


def retrieve_features(features, index, vectors):
    if hasattr(index, "retrieve"):
        return index.retrieve(features)
    # Sparse IVF searches can return -1 for unreachable neighbours. Exact
    # duplicates have zero distance and must not yield an infinite weight.
    distances, ids = index.search(features, k=min(8, index.ntotal))
    valid = (ids >= 0) & (ids < len(vectors)) & np.isfinite(distances)
    weights = np.zeros_like(distances, dtype=np.float64)
    np.divide(1, np.maximum(distances, 1e-12), out=weights, where=valid)
    weights **= 2
    sums = weights.sum(axis=1, keepdims=True)
    np.divide(weights, sums, out=weights, where=sums > 0)
    neighbours = vectors[np.where(valid, ids, 0)]
    result = np.einsum("nk,nkd->nd", weights, neighbours)
    missing = ~valid.any(axis=1)
    result[missing] = features[missing]
    return result.astype(np.float32)


def create_converter():
    """Load inference libraries only inside the local, network-isolated RVC job."""
    import torch
    from rvc.configs.config import inference_config
    from rvc.infer.infer import VoiceConverter
    from rvc.infer.pipeline import Pipeline

    class StudioPipeline(Pipeline):
        retrieval = None
        source_pitch = None

        def source_f0(self, x, length):
            if "rmvpe" not in self.f0_models:
                self.f0_models.clear()
            return super().get_f0(x, length, "rmvpe")[1]

        def get_f0(
            self,
            x,
            p_len,
            f0_method,
            pitch,
            f0_autotune,
            f0_autotune_strength,
            proposed_pitch,
            proposed_pitch_threshold,
        ):
            if f0_method == "singing":
                if self.source_pitch is None:
                    raise ValueError("The source pitch timeline is missing.")
                guide, first = self.source_pitch
                hz = block_pitch(guide, first, p_len, self.t_pad // self.window)
                return self.pitch_bins(hz)
            # Keep a single tracker resident even if different tracks use the
            # same target voice with different F0 methods.
            if f0_method not in self.f0_models:
                self.f0_models.clear()
            if f0_method == "pm":
                raw = praat_pitch(
                    x, self.sample_rate, p_len, self.window, self.f0_min, self.f0_max
                )
            elif not (self.radius or self.spread != 1 or f0_autotune):
                return super().get_f0(
                    x,
                    p_len,
                    f0_method,
                    pitch,
                    False,
                    0,
                    proposed_pitch,
                    proposed_pitch_threshold,
                )
            else:
                _, raw = super().get_f0(x, p_len, f0_method)
            hz = tune_pitch(
                raw,
                self.radius,
                self.spread,
                f0_autotune_strength if f0_autotune else 0,
                proposed_pitch_threshold if proposed_pitch else 0,
                pitch,
            )
            return self.pitch_bins(hz)

        def pitch_bins(self, hz):
            # RVC expects a continuous F0 and its 255-bin mel representation.
            mel = 1127 * np.log1p(hz / 700)
            scale = 254 / (self.f0_mel_max - self.f0_mel_min)
            bins = np.rint(1 + (mel - self.f0_mel_min) * scale)
            return np.clip(bins, 1, 255).astype(np.int64), hz

        def pipeline(self, *, file_index, index_rate, version, **params):
            # A model owns its index. Reuse it across all six/twelve-second
            # blocks instead of reconstructing every example at every boundary.
            if not params["pitch_guidance"] and (
                params["pitch"]
                or params["f0_method"] == "singing"
                or params["f0_autotune"]
                or params["proposed_pitch"]
                or self.radius
                or self.spread != 1
            ):
                raise ValueError(
                    "This weight has no F0 guidance. Reset pitch adjustments or choose a pitch-guided weight."
                )
            if file_index and index_rate and self.retrieval is None:
                self.retrieval = load_index(file_index, 768 if version == "v2" else 256)
            return super().pipeline(
                file_index="", index_rate=index_rate, version=version, **params
            )

        def voice_conversion(
            self,
            model,
            net_g,
            sid,
            audio0,
            pitch,
            pitchf,
            index,
            big_npy,
            index_rate,
            version,
            protect,
        ):
            if index_rate and self.retrieval is not None:
                index, big_npy = self.retrieval
            return super().voice_conversion(
                model,
                net_g,
                sid,
                audio0,
                pitch,
                pitchf,
                index,
                big_npy,
                index_rate,
                version,
                protect,
            )

        def _retrieve_speaker_embeddings(self, feats, index, big_npy, index_rate):
            found = retrieve_features(feats[0].cpu().numpy(), index, big_npy)
            return torch.lerp(
                feats, torch.from_numpy(found).unsqueeze(0).to(feats), index_rate
            )

    class ResidentConverter(VoiceConverter):
        radius = 0
        spread = 1.0
        source_pitch = None

        def cleanup_model(self):
            # Keep the active model for adjacent blocks. Release once at job end.
            pass

        def get_vc(self, weight_root, sid, inference_engine, onnx_precision="auto"):
            super().get_vc(weight_root, sid, inference_engine, onnx_precision)
            count = self.cpt["weight"]["emb_g.weight"].shape[0]
            if not isinstance(self.vc, StudioPipeline):
                self.vc = StudioPipeline(self.tgt_sr, self.config)
                guidance = "F0 guided" if self.use_f0 else "no F0 guidance"
                speakers = "1 speaker" if count == 1 else f"{count} speakers"
                status(
                    f"RVC {self.version} · {self.tgt_sr} Hz · {guidance} · {speakers}"
                )
            self.vc.radius = self.radius
            self.vc.spread = self.spread
            self.vc.source_pitch = self.source_pitch
            if not 0 <= sid < count:
                raise ValueError(f"This weight contains speaker IDs 0–{count - 1}.")

        def singing_guide(self, reader, model, settings):
            self.get_vc(str(model / "voice.pth"), settings.get("sid", 0), "torch")
            if not self.use_f0:
                raise ValueError(
                    "Singing needs an F0-guided .pth. Choose a pitch-guided weight "
                    "or use RMVPE with pitch adjustments off for this voice."
                )
            # Transposition, register and expression apply once to the entire
            # take. Crossfading blocks then share the same pitch at every hop.
            raw = analyse(reader, self.vc.source_f0, status)
            return tune_pitch(
                raw, settings.get("filter_radius", 0), settings.get("pitch_range", 1.0),
                settings.get("f0_autotune_strength", 0),
                settings.get("proposed_pitch_threshold", 0), settings["pitch"],
            )

        def convert_audio(self, *args, filter_radius=0, pitch_range=1.0, source_pitch=None, **kwargs):
            self.radius = filter_radius
            self.spread = pitch_range
            self.source_pitch = source_pitch
            try:
                return super().convert_audio(*args, **kwargs)
            finally:
                self.source_pitch = None
                if isinstance(self.vc, StudioPipeline):
                    self.vc.source_pitch = None

        def close(self):
            super().cleanup_model()

    configuration = inference_config()
    if os.environ.get("VM_RVC_DEVICE") == "cpu":
        torch.set_num_threads(min(3, os.cpu_count() or 2))
        configuration.device = "cpu"
        configuration.gpu_name = None
        (
            configuration.x_pad,
            configuration.x_query,
            configuration.x_center,
            configuration.x_max,
        ) = configuration.device_config()
    return ResidentConverter(config=configuration)


def convert_part(reader, start, end, model, settings, engine, tmp, guide=None):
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
    if guide is not None:
        # A leading trim must not move this block off the shared 10 ms grid.
        first = (left + lo) * FPS // sr
        lo = max(0, round(first * sr / FPS) - left)
        settings = {**settings, "source_pitch": (guide, frame_at(left + lo, sr))}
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
    if guide is not None:
        new = correct_render(new, RATE, guide[settings["source_pitch"][1]:])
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
        guide = None
        for start in range(0, total, step):
            end = min(start + step, total)
            part = cache / f"{start}.npy"
            if not part.is_file():
                if settings.get("f0_method") == "singing" and guide is None:
                    guide = engine.singing_guide(f, model, settings)
                data = convert_part(f, start, end, model, settings, engine, tmp, guide)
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
    checked = set()
    for r in rows:
        ident = r.get("model", "")
        params = controls(r)
        if ident and EXTERNAL and ident not in checked:
            from catalog import verify_model

            verify_model(ident)
            checked.add(ident)
        elif ident and not EXTERNAL and (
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
        else [6, APPLIO_REV, hashes, mapping]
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
                + (
                    "RVC"
                    if identifier and params["blend"] * params["character"]
                    else "Original voice"
                )
            )

            def original(src=src, h=h):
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
                else [5, APPLIO_REV, h, identifier, settings]
            )
            local = project / ".voice-map" / ("vc-" + key(identity))
            local.mkdir(parents=True, exist_ok=True)
            baked = local / "complete.wav"
            if not baked.exists():
                if engine is None:
                    prepare()
                    engine = create_converter()
                write_track(src, MODELS / identifier, settings, engine, local, baked)
            dry = original() if wet_amount < 1 else baked
            save_voice(dry, baked, wet_amount, params["gainDb"], dest)
    finally:
        if engine is not None:
            engine.close()
    out = root / "mix.wav"
    if not out.exists():
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            pending = Path(tmp) / "mix.wav"
            subprocess.run(
                [BINARY, "--mix", str(pending), *map(str, tracks)], check=True
            )
            os.replace(pending, out)
    result(tracks=[str(p) for p in tracks], mix=str(out), folder=str(root))
