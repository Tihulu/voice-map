"""Streaming local restoration, vocal separation, narration and music production."""

from contextlib import ExitStack
import json
import math
import os
from pathlib import Path
import re
import subprocess
import tempfile

import numpy as np
import soundfile as sf
from common import publish_folder
from common import digest, ffmpeg, key, paths, result, status, workspace
from studio_assets import ACE, DENOISE, TRACKS, UVR, VOICES, music_selection, music_spec, narrator_folder

THREADS = min(4, os.cpu_count() or 2)


def number(value, lower, upper, label):
    n = float(value)
    if not math.isfinite(n) or not lower <= n <= upper:
        raise ValueError(f"{label} must be between {lower} and {upper}.")
    return n


def convert(src, dest, rate, channels, filters=None):
    command = [
        ffmpeg(),
        "-nostdin",
        "-v",
        "error",
        "-y",
        "-i",
        str(src),
        "-map",
        "0:a:0",
        "-vn",
    ]
    if filters:
        command += ["-af", filters]
    subprocess.run(
        [
            *command,
            "-ar",
            str(rate),
            "-ac",
            str(channels),
            "-c:a",
            "pcm_s24le",
            str(dest),
        ],
        check=True,
    )


def context_windows(f, seconds=24, padding=1):
    rate = f.samplerate
    step, margin = round(rate * seconds), round(rate * padding)
    for start in range(0, len(f), step):
        end = min(len(f), start + step)
        l = max(0, start - margin)
        r = min(len(f), end + margin)
        f.seek(l)
        x = f.read(r - l, dtype="float32", always_2d=True)
        status(f"{start / rate:.0f}–{end / rate:.0f} s of {len(f) / rate:.0f} s")
        yield x, start - l, end - l


def _uvr_difference(model, samples, frames):
    """Return V - A, discarding only the padding used for short tails."""
    out = model.process(44100, samples)
    stems = out.stems
    if out.sample_rate != 44100 or len(stems) != 2:
        raise RuntimeError("Unexpected source separation output.")
    parts = []
    for stem in stems:
        y = np.asarray(stem.data, dtype=np.float32)
        if (
            y.ndim != 2 or y.shape[0] != 2 or y.shape[1] < frames
            or not np.isfinite(y).all()
        ):
            raise RuntimeError("Incomplete vocal separation block.")
        parts.append(y)
    if parts[0].shape != parts[1].shape:
        raise RuntimeError("Inconsistent vocal separation block lengths.")
    return (parts[0][:, :frames] - parts[1][:, :frames]).T


def _pcm24_pair(mix, vocal):
    # Project onto the line V + A = mix, within the legal range of both stems.
    # Quantize once so the residual sums back to the decoded PCM24 sample.
    if not np.isfinite(vocal).all():
        raise RuntimeError("Invalid vocal estimate.")
    scale = 2.0 ** 23
    maximum = 1 - 1 / scale
    low = np.maximum(-1, mix - maximum)
    high = np.minimum(maximum, mix + 1)
    vocal = np.rint(np.clip(vocal, low, high) * scale) / scale
    return vocal, mix - vocal


def _isolation_blocks(f, model, quality):
    if f.samplerate != 44100 or f.channels != 2 or not len(f):
        raise RuntimeError("Expected a non-empty 44.1 kHz stereo recording.")
    # Each 4 s core plus context stays under UVR's 254,976-frame batch limit.
    # Overlap the predictions by 0.5 s, retaining 0.5 s of model context
    # outside each side of the crossfade. Only a single seam needs buffering.
    half = 44100 // 4
    pending = None
    for x, left, right in context_windows(f, 4, 0.75):
        if x.ndim != 2 or x.shape[1] != 2 or len(x) < right or not np.isfinite(x).all():
            raise RuntimeError("Incomplete stereo input block.")
        if np.any(x):
            samples = np.zeros((2, max(44100 * 3, len(x))), dtype=np.float32)
            samples[:, :len(x)] = x.T
            difference = _uvr_difference(model, samples, len(x))
            if quality == "detail":
                # Restore polarity before averaging to reduce the part of the
                # estimate that is unchanged when the input sign is inverted.
                difference = (difference - _uvr_difference(model, -samples, len(x))) * 0.5
            # Share any reconstruction error equally between the estimates.
            vocal = (x + difference) * 0.5
        else:
            vocal = np.zeros_like(x)

        start = max(0, left - half)
        if pending is not None:
            # Blend estimates of the same sample with complementary weights.
            # This also drains the previous tail into a fully silent window.
            n = len(pending)
            phase = np.linspace(0, np.pi, n, dtype=np.float32)
            weight = (0.5 + 0.5 * np.cos(phase))[:, None]
            head = vocal[start:start + n]
            head += weight * (pending - head)
        stop = right if right == len(x) else right - half
        pending = vocal[stop:right + half].copy() if stop < right else None
        yield _pcm24_pair(x[start:stop], vocal[start:stop])


def isolate(src, tmp, quality="standard", *, vocal_layer=False):
    import sherpa_onnx as sh

    if vocal_layer:
        guide = sf.info(src)
        if guide.samplerate != 48000 or guide.channels != 2 or not guide.frames:
            raise RuntimeError("Expected a 48 kHz stereo guide for the vocal layer.")
    cfg = sh.OfflineSourceSeparationModelConfig(
        uvr=sh.OfflineSourceSeparationUvrModelConfig(model=str(UVR)),
        num_threads=THREADS,
    )
    model = sh.OfflineSourceSeparation(sh.OfflineSourceSeparationConfig(model=cfg))
    route = "dual polarity" if quality == "detail" else "single pass"
    status(f"UVR MDX-Net · CPU · stereo vocal / accompaniment · {route}")
    pcm = tmp / "decoded.wav"
    convert(src, pcm, 44100, 2)
    outputs = (
        [tmp / "vocals-44k.wav"]
        if vocal_layer
        else [tmp / "vocals.wav", tmp / "accompaniment.wav"]
    )
    with sf.SoundFile(pcm) as f, ExitStack() as stack:
        writers = [
            stack.enter_context(sf.SoundFile(p, "w", 44100, 2, subtype="PCM_24"))
            for p in outputs
        ]
        for pair in _isolation_blocks(f, model, quality):
            for writer, part in zip(writers, pair):
                writer.write(part)
        if any(writer.tell() != len(f) for writer in writers):
            raise RuntimeError("Vocal separation changed the recording length.")
    pcm.unlink()
    if vocal_layer:
        # Match the generated guide on the 48 kHz timeline. Resampling twice
        # can round a fractional duration up by one or two frames.
        vocal = tmp / "vocals.wav"
        count = guide.frames
        convert(
            outputs[0], vocal, 48000, 2,
            f"aresample=48000,apad=whole_len={count},atrim=end_sample={count}",
        )
        if sf.info(vocal).frames != count:
            raise RuntimeError("Vocal layer length differs from its guide.")
        outputs[0].unlink()
        return [vocal]
    return outputs


def clean(src, tmp, args):
    import sherpa_onnx as sh

    cfg = sh.OfflineSpeechDenoiserModelConfig(
        gtcrn=sh.OfflineSpeechDenoiserGtcrnModelConfig(model=str(DENOISE)),
        num_threads=THREADS,
    )
    model = sh.OfflineSpeechDenoiser(sh.OfflineSpeechDenoiserConfig(model=cfg))
    rate = model.sample_rate
    strength = number(args.get("strength", 0.8), 0, 1, "Noise reduction")
    pcm = tmp / "decoded.wav"
    convert(src, pcm, rate, 1)
    out = tmp / "clean-speech.wav"
    status("GTCRN · CPU · neural speech noise reduction")
    with sf.SoundFile(pcm) as f, sf.SoundFile(out, "w", rate, 1, subtype="PCM_24") as w:
        for x, l, r in context_windows(f, 30, 1):
            dry = x[:, 0]
            processed = model.run(dry, rate)
            y = np.asarray(processed.samples, dtype=np.float32)
            if not np.isfinite(y).all():
                raise RuntimeError("Invalid denoiser output.")
            y = np.pad(y, (0, max(0, len(dry) - len(y))))[: len(dry)]
            w.write((dry * (1 - strength) + y * strength)[l:r])
    pcm.unlink()
    return [out]


def narrate(tmp, args):
    from textwrap import wrap

    entries = args.get("entries")
    texts = entries if entries is not None else [args.get("text", "")]
    if (
        not isinstance(texts, list)
        or not 1 <= len(texts) <= 400
        or not all(isinstance(t, str) and t.strip() for t in texts)
        or sum(map(len, texts)) > 80000
    ):
        raise ValueError("Enter a script of 1–80,000 characters.")
    voice = VOICES[args.get("language", "en")][0]
    p = narrator_folder(voice)
    speed = number(args.get("speed", 1), 0.6, 1.6, "Reading speed")
    pause = number(args.get("sentencePause", 0.14), 0, 3, "Sentence pause")
    if voice.startswith("tr_TR-"):
        from turkish import turkish_reading

        texts = [turkish_reading(t, args.get("pronunciations", "")) for t in texts]
        if sum(map(len, texts)) > 240000:
            raise ValueError("Split this expanded script into shorter sections.")
    timbre = number(args.get("timbreVariation", 0.667), 0, 1.4, "Timbre variation")
    rhythm = number(args.get("rhythmVariation", 0.8), 0, 1.4, "Rhythm variation")
    if args.get("language") == "tr-cem":
        import onnxruntime as ort
        from piper import PiperVoice, SynthesisConfig

        ort.disable_telemetry_events()
        tts = PiperVoice.load(p / (voice + ".onnx"))
        sample_rate = tts.config.sample_rate
        options = SynthesisConfig(
            length_scale=1 / speed, noise_scale=timbre, noise_w_scale=rhythm,
        )

        def speak(text):
            chunks = [c.audio_float_array for c in tts.synthesize(text, syn_config=options)]
            return np.concatenate(chunks) if chunks else np.empty(0)
    else:
        import sherpa_onnx as sh

        cfg = sh.OfflineTtsConfig()
        cfg.model.vits.model = str(p / (voice + ".onnx"))
        cfg.model.vits.tokens = str(p / "tokens.txt")
        cfg.model.vits.data_dir = str(p / "espeak-ng-data")
        cfg.model.vits.noise_scale = timbre
        cfg.model.vits.noise_scale_w = rhythm
        cfg.model.num_threads = THREADS
        tts = sh.OfflineTts(cfg)
        sample_rate = tts.sample_rate

        def speak(text):
            return np.asarray(tts.generate(text, sid=0, speed=speed).samples)
    status("Piper VITS · CPU · " + voice)
    files = []
    for line_no, text in enumerate(texts, 1):
        sentences = [
            p.strip() for p in re.split(r"(?<=[.!?…])\s+|\n+", text) if p.strip()
        ]
        chunks = [
            c
            for sentence in sentences
            for c in wrap(
                sentence, width=420, break_long_words=True, break_on_hyphens=False
            )
        ]
        out = tmp / ("narration.wav" if entries is None else f"line_{line_no:03}.wav")
        with sf.SoundFile(out, "w", sample_rate, 1, subtype="PCM_24") as dest:
            for i, sentence in enumerate(chunks):
                status(
                    f"Reading line {line_no}/{len(texts)} · passage {i + 1}/{len(chunks)}"
                )
                samples = speak(sentence)
                if not len(samples) or not np.isfinite(samples).all():
                    raise RuntimeError(
                        "The selected voice could not read this passage."
                    )
                if i:
                    dest.write(np.zeros(round(sample_rate * pause), np.float32))
                dest.write(samples)
        files.append(out)
    return files


def measure_loudness(src, filters):
    analysis = subprocess.run(
        [
            ffmpeg(),
            "-nostdin",
            "-hide_banner",
            "-nostats",
            "-i",
            str(src),
            "-map",
            "0:a:0",
            "-vn",
            "-af",
            filters + ":print_format=json",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(
        analysis.stderr[analysis.stderr.rfind("{") : analysis.stderr.rfind("}") + 1]
    )


def protect_take(src, dest, wanted):
    # Native integer output clips outliers before we can measure them. Keep
    # floating point through analysis, then use a single gain for both sides.
    # A quiet take stays quiet. No per-block normalization or limiter pumping.
    info = sf.info(src)
    if (not info.frames or info.samplerate != 48000 or info.channels != 2
            or info.subtype != "FLOAT"):
        raise RuntimeError("Expected a 48 kHz stereo float take from the music engine.")
    status("Checking loudness and leaving headroom for playback…")
    peak = 0.0
    for block in sf.blocks(src, blocksize=65536, dtype="float32"):
        if not np.isfinite(block).all():
            raise RuntimeError("The engine returned invalid audio samples. Try another take.")
        peak = max(peak, float(np.max(np.abs(block))))
    data = measure_loudness(src, "loudnorm=I=-16:TP=-2:LRA=11")
    tp, loudness = float(data["input_tp"]), float(data["input_i"])
    if any(v != -math.inf and not math.isfinite(v) for v in (tp, loudness)):
        raise RuntimeError("Unable to measure the level of this take.")
    # Also guard single-sample transients and short/silent clips where the
    # integrated meter returns -inf. Allow for meter rounding at the ceiling.
    sample_db = 20 * math.log10(peak) if peak else -math.inf
    gain = min(0.0, -2.05 - max(tp, sample_db), -16.1 - loudness)
    filters = [f"volume={gain:.8f}dB:precision=double"]
    if info.frames != wanted:
        edge = min(info.frames, wanted)
        ramp = min(edge, 720)
        filters += [f"afade=t=out:ss={edge-ramp}:ns={ramp}",
                    f"apad=whole_len={wanted}", f"atrim=end_sample={wanted}"]
    convert(src, dest, 48000, 2, ",".join(filters))
    if gain < -0.05:
        status(f"Reduced both channels by {-gain:.1f} dB before 24-bit export.")
    return gain


def master(src, out, target):
    status("FFmpeg · two-pass loudness measurement and true-peak limiting")
    desk = "highpass=f=28,acompressor=threshold=0.25:ratio=1.6:attack=18:release=180"
    ln = f"loudnorm=I={target}:TP=-1.2:LRA=11"
    data = measure_loudness(src, desk + "," + ln)
    parts = {
        a: float(data[b])
        for a, b in [
            ("measured_I", "input_i"),
            ("measured_TP", "input_tp"),
            ("measured_LRA", "input_lra"),
            ("measured_thresh", "input_thresh"),
            ("offset", "target_offset"),
        ]
    }
    if all(math.isfinite(v) for v in parts.values()):
        ln += ":linear=true" + "".join(f":{k}={v}" for k, v in parts.items())
        filters = desk + "," + ln
    else:
        filters = desk
    convert(src, out, 48000, 2, filters)


def mix_stereo(src, voice, out, gain):
    level = 10 ** (number(gain, -36, 12, "Layer gain") / 20)
    filt = f"[0:a]aresample=48000,aformat=channel_layouts=stereo[a];[1:a]aresample=48000,aformat=channel_layouts=stereo,volume={level}[b];[a][b]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.79:level=false:latency=1[out]"
    subprocess.run(
        [
            ffmpeg(),
            "-v",
            "error",
            "-nostdin",
            "-y",
            "-i",
            str(src),
            "-i",
            str(voice),
            "-filter_complex",
            filt,
            "-map",
            "[out]",
            "-c:a",
            "pcm_s24le",
            str(out),
        ],
        check=True,
    )


def native_music(command, tmp):
    from music_device import run_native

    run_native(command, tmp, status)


def extension_reference(original, tmp, args):
    with sf.SoundFile(original) as f:
        point = args.get("continueAt", -1)
        cursor = (
            len(f)
            if point in ("", None, -1, "-1")
            else round(number(point, 0, len(f) / 48000, "Continue at") * 48000)
        )
        if cursor < 48000:
            raise ValueError(
                "Keep at least one second of source audio before the extension."
            )
        added = round(
            number(args.get("extension", 15), 5, 120, "Extension length") * 48000
        )
        tail = min(cursor, 20 * 48000)
        f.seek(cursor - tail)
        ref = tmp / "extension-context.wav"
        with sf.SoundFile(ref, "w", 48000, 2, subtype="PCM_24") as dest:
            dest.write(f.read(tail, dtype="float32", always_2d=True))
            silence = np.zeros((48000, 2), np.float32)
            for at in range(0, added, 48000):
                dest.write(silence[: min(48000, added - at)])
    return ref, cursor, tail, added


def join_extension(original, generated, tmp, cursor, tail, added):
    full, part = tmp / "extended-song.wav", tmp / "continuation.wav"
    with (
        sf.SoundFile(original) as dry,
        sf.SoundFile(generated) as wet,
        sf.SoundFile(full, "w", 48000, 2, subtype="PCM_24") as mix,
        sf.SoundFile(part, "w", 48000, 2, subtype="PCM_24") as stem,
    ):
        for at in range(0, cursor, 48000):
            x = dry.read(min(48000, cursor - at), dtype="float32", always_2d=True)
            mix.write(x)
        last = x[-1].copy()
        wet.seek(tail)
        for at in range(0, added, 48000):
            count = min(48000, added - at)
            x = wet.read(count, dtype="float32", always_2d=True)
            if len(x) != count:
                raise ValueError("The continuation ended before its requested length.")
            if at == 0:
                ramp = np.linspace(0, 1, min(480, len(x)), dtype=np.float32)[:, None]
                x[: len(ramp)] = last * (1 - ramp) + x[: len(ramp)] * ramp
            mix.write(x)
            stem.write(x)
    generated.unlink()
    return [full, part]


def music(tmp, args, src):
    mode = args.get("mode", "compose")
    task = {
        "compose": "text2music",
        "layer": "lego",
        "rework": "repaint",
        "extend": "repaint",
        "restyle": "cover",
    }[mode]
    # "lego" adds a performance in context. To recover an instrument from
    # the finished take, request the engine's source-isolation task instead.
    if mode == "layer" and args.get("extractStem") is True:
        if not src or args.get("stemOnly") is not True:
            raise ValueError("Instrument isolation requires an existing mix.")
        task = "extract"
    caption = args.get("prompt", "").strip()
    lyrics = args.get("lyrics", "").strip()
    if not caption or len(caption) > 4000 or len(lyrics) > 12000:
        raise ValueError(
            "Enter a style prompt up to 4,000 characters and lyrics up to 12,000 characters."
        )
    synth, planner_model = music_selection(mode, args.get("musicModel"), args.get("plannerModel"))
    _, variant, _, default_steps = music_spec(synth)
    steps = int(number(args.get("steps", default_steps), 1, 100, "Steps"))
    length = number(args.get("duration", 30), 10, 600, "Duration")
    seed = int(number(args.get("seed", -1), -1, 2147483647, "Seed"))
    tempo = int(number(args.get("bpm", 100), 30, 300, "Tempo"))
    key_name = str(args.get("key", "C major"))[:30]
    meter = str(args.get("meter", "4"))
    if meter not in ("2", "3", "4", "6"):
        raise ValueError("Unsupported time signature.")
    req = dict(
        task_type=task,
        caption=caption,
        lyrics=lyrics or "[Instrumental]",
        vocal_language=str(args.get("songLanguage", "en"))[:16],
        bpm=tempo,
        keyscale=key_name,
        timesignature=meter,
        duration=length,
        seed=seed,
        inference_steps=steps,
        output_format="wav32",
        synth_model=synth + ".gguf",
        guidance_scale=number(args.get("guidance", 1), 1, 12, "Style guidance")
        if variant in ("base", "sft")
        else 1.0,
        shift=3.0 if variant in ("turbo", "turbo-shift3", "turbo-continuous") else 1.0,
    )
    binary = Path(
        os.environ.get(
            "VM_MUSIC_BIN", str(Path(__file__).resolve().parent / "ace-synth")
        )
    )
    if not binary.is_file():
        raise ValueError(
            "The native music engine is missing. Install the release package or run packaging/build-music.sh."
        )
    request = tmp / "take.json"
    command = [
        str(binary),
        "--models",
        str(ACE),
        "--request",
        str(request),
        "--vae-chunk",
        "64",
    ]
    original = tmp / "reference.wav"
    if src:
        convert(src, original, 48000, 2)
        reference = original
        if mode == "extend":
            reference, cursor, tail, added = extension_reference(original, tmp, args)
            length = (tail + added) / 48000
            req.update(
                repainting_start=max(0, tail / 48000 - 0.20), repainting_end=length
            )
        else:
            length = sf.info(original).duration
            if not 1 <= length <= 600:
                raise ValueError(
                    "Source-based music edits accept 1–600 seconds. Select a shorter source excerpt for this edit."
                )
        if mode == "restyle":
            req["audio_cover_strength"] = number(
                args.get("sourceInfluence", 1), 0, 1, "Source influence"
            )
        req["duration"] = length
        command += ["--src-audio", str(reference)]
        if mode == "layer":
            req["track"] = args.get("instrument", "guitar")
            if req["track"] not in TRACKS:
                raise ValueError("Choose an available instrument.")
            if task == "extract":
                req["caption"] = req["track"].replace("_", " ")
                req["lyrics"] = ""
                status("Isolating " + req["caption"] + " from the original mix…")
        elif mode == "rework":
            a = number(args.get("start", 0), 0, length, "Start")
            b = number(args.get("end", min(10, length)), 0, length, "End")
            if b <= a:
                raise ValueError("End must be after start.")
            req.update(repainting_start=a, repainting_end=b)
    if mode == "compose" and lyrics and lyrics.casefold() != "[instrumental]":
        planner = binary.with_name("ace-lm")
        plan = tmp / "plan.json"
        req["lm_model"] = planner_model + ".gguf"
        req["lm_temperature"] = number(
            args.get("lyricTemperature", 0.85), 0.1, 1.5, "Arrangement variation"
        )
        plan.write_text(json.dumps(req, ensure_ascii=False))
        status("Arranging the vocal performance from your lyrics and musical settings…")
        # Five semantic codes per second plus space for the prompt and metadata.
        tokens = (
            len(caption.encode()) + len(lyrics.encode()) + math.ceil(5 * length) + 768
        )
        context = min(8192, max(1024, math.ceil(tokens / 256) * 256))
        native_music(
            [
                str(planner),
                "--models",
                str(ACE),
                "--request",
                str(plan),
                "--max-seq",
                str(context),
            ],
            tmp,
        )
        arranged = tmp / "plan0.json"
        data = json.loads(arranged.read_text())
        codes = data.get("audio_codes")
        if not isinstance(codes, str) or not codes.strip():
            raise ValueError("The local music planner did not produce an arrangement.")
        req["audio_codes"] = codes
        plan.unlink()
        arranged.unlink()
    request.write_text(json.dumps(req, ensure_ascii=False))
    status("ACE-Step 1.5 · native GGML · selecting available GPU or CPU")
    native_music(command, tmp)
    generated = tmp / "take0.wav"
    name = {
        "compose": "song.wav",
        "layer": "instrument.wav",
        "rework": "revised.wav",
        "extend": "generated-context.wav",
        "restyle": "restyled.wav",
    }[mode]
    out = tmp / name
    protect_take(generated, out, round(length * 48000))
    generated.unlink()
    files = [out]
    if mode == "extend":
        files = join_extension(original, out, tmp, cursor, tail, added)
        reference.unlink()
    if mode == "layer" and args.get("stemOnly") is not True:
        mix = tmp / "full-mix.wav"
        mix_stereo(original, out, mix, args.get("gain", -3))
        files.append(mix)
    if mode == "rework":
        # Preserve every source sample outside the edit, including transients in the rest of the mix.
        changed = tmp / "edit.wav"
        out.rename(changed)
        with (
            sf.SoundFile(original) as dry,
            sf.SoundFile(changed) as wet,
            sf.SoundFile(out, "w", 48000, 2, subtype="PCM_24") as w,
        ):
            start, end = round(a * 48000), round(b * 48000)
            if len(wet) < end:
                raise ValueError("Generated audio ended before the selected edit.")
            while dry.tell() < len(dry):
                pos = dry.tell()
                x = dry.read(48000, dtype="float32", always_2d=True)
                l = max(pos, start)
                r = min(pos + len(x), end)
                if r > l:
                    wet.seek(l)
                    y = wet.read(r - l, dtype="float32", always_2d=True)
                    idx = np.arange(l, r)
                    ramp = np.minimum(1, np.minimum(idx - start, end - 1 - idx) / 960)[
                        :, None
                    ]
                    x[l - pos : r - pos] = x[l - pos : r - pos] * (1 - ramp) + y * ramp
                w.write(x)
        changed.unlink()
    if original.exists():
        original.unlink()
    request.rename(tmp / "settings.json")
    return files


def run(action, args):
    project = workspace(args)
    sources = paths([args["source"]]) if args.get("source") else []
    other = paths([args["layer"]]) if args.get("layer") else []
    src = sources[0] if sources else None
    inputs = {k: v for k, v in args.items() if k not in ("source", "layer", "project")}
    if action == "narrate" and str(args.get("language", "")).startswith("tr"):
        inputs["readingRevision"] = 3
    if action == "isolate":
        inputs["isolationRevision"] = 2
        inputs["isolationQuality"] = (
            "detail" if args.get("isolationQuality") == "detail" else "standard"
        )
    # Random takes are intentionally separate; fixed seeds and deterministic restoration can resume.
    if action in ("music", "remix"):
        # Older seeded results may have been clipped on their first PCM write.
        inputs["headroomRevision"] = 1
    if action == "music" and int(args.get("seed", -1)) < 0:
        import secrets

        args["seed"] = inputs["seed"] = secrets.randbelow(2147483647)
    dest = project / (
        action
        + "-"
        + key(
            [
                2
                if action == "music"
                and args.get("mode") == "compose"
                and args.get("lyrics", "").strip()
                else 1,
                inputs,
                [digest(p) for p in sources + other],
            ]
        )
    )
    if not (dest / "outputs.json").is_file():
        with tempfile.TemporaryDirectory(dir=project) as stage:
            tmp = Path(stage) / "output"
            tmp.mkdir()
            if action == "isolate":
                files = isolate(
                    src, tmp, inputs["isolationQuality"],
                    vocal_layer=args.get("vocalLayer") is True,
                )
            elif action == "clean":
                files = clean(src, tmp, args)
            elif action == "narrate":
                files = narrate(tmp, args)
            elif action == "music":
                files = music(tmp, args, src)
            elif action == "polish":
                out = tmp / "polished-vocal.wav"
                strength = number(args.get("strength", 0.65), 0, 1, "Noise reduction")
                convert(
                    src,
                    out,
                    44100,
                    2,
                    f"highpass=f=55,afftdn=nr={max(0.01, 16 * strength)}:nf=-48:tn=1,alimiter=limit=0.97:latency=1",
                )
                files = [out]
            elif action == "master":
                out = tmp / "master.wav"
                master(
                    src, out, number(args.get("lufs", -14), -24, -8, "Target loudness")
                )
                files = [out]
            elif action == "remix":
                out = tmp / "song-mix.wav"
                mix_stereo(src, other[0], out, args.get("gain", 0))
                files = [out]
            elif action == "midi":
                from midi_engine import transcribe

                files = transcribe(src, tmp, args)
            else:
                raise ValueError("Unknown production operation.")
            (tmp / "outputs.json").write_text(json.dumps([p.name for p in files]))
            publish_folder(tmp, dest)
    result(
        files=[
            str(dest / name) for name in json.loads((dest / "outputs.json").read_text())
        ],
        folder=str(dest),
    )
