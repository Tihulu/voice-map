"""Local dialogue editing and sample-accurate voice audition excerpts."""

import csv
from contextlib import ExitStack
from pathlib import Path
import json
import math
import os
import subprocess
import tempfile

from common import publish_folder
from common import decode, digest, ffmpeg, key, paths, result, status, workspace


def parse_scene(cast, script):
    if not isinstance(cast, list) or not 1 <= len(cast) <= 8:
        raise ValueError("Choose one to eight cast members.")
    by_name = {}
    for member in cast:
        name = str(member.get("name", "")).strip()
        if (
            not name
            or len(name) > 48
            or any(c in name for c in ":\r\n")
            or name.casefold() in by_name
        ):
            raise ValueError("Give each cast member a unique name without a colon.")
        by_name[name.casefold()] = dict(member, name=name)
    if not script.strip() or len(script) > 80000:
        raise ValueError("Enter a dialogue script of up to 80,000 characters.")
    lines = []
    for line_no, line in enumerate(script.splitlines(), 1):
        if not line.strip():
            continue
        name, sep, text = line.partition(":")
        if not sep or name.strip().casefold() not in by_name or not text.strip():
            raise ValueError(
                f"Line {line_no} needs a cast name followed by a colon and its spoken text."
            )
        member = by_name[name.strip().casefold()]
        lines.append(dict(role=member["name"], text=text.strip()))
    if len(lines) > 400:
        raise ValueError("Use up to 400 dialogue lines per scene.")
    active = {line["role"] for line in lines}
    return [r for r in by_name.values() if r["name"] in active], lines


def srt_time(frames, rate):
    ms = round(frames * 1000 / rate)
    seconds, ms = divmod(ms, 1000)
    minutes, seconds = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02}:{minutes:02}:{seconds:02},{ms:03}"


def assemble(args):
    import numpy as np
    import soundfile as sf

    project = workspace(args)
    lines = args["lines"]
    files = paths([line["path"] for line in lines])
    names = args["names"]
    if (
        not 1 <= len(lines) <= 400
        or not 1 <= len(names) <= 8
        or len(set(names)) != len(names)
    ):
        raise ValueError("Invalid dialogue timeline.")
    stamp = [
        (l["role"], l["text"], l["pause"], digest(p)) for l, p in zip(lines, files)
    ]
    root = project / ("dialogue-" + key([1, names, stamp]))
    stems = [f"cast_{i + 1:02}.wav" for i in range(len(names))]
    rate = 40000
    if not root.is_dir():
        with tempfile.TemporaryDirectory(dir=project) as tmp:
            out = Path(tmp) / "scene"
            out.mkdir()
            zeros = np.zeros(32768, dtype=np.int16)
            with ExitStack() as stack:
                writers = [
                    stack.enter_context(
                        sf.SoundFile(out / n, "w", rate, 1, subtype="PCM_16")
                    )
                    for n in stems
                ]
                mix = stack.enter_context(
                    sf.SoundFile(out / "dialogue.wav", "w", rate, 1, subtype="PCM_16")
                )
                subs = stack.enter_context(
                    (out / "dialogue.srt").open("w", encoding="utf-8")
                )
                csvfile = stack.enter_context(
                    (out / "cue-sheet.csv").open("w", newline="", encoding="utf-8")
                )
                csvout = csv.writer(csvfile)
                csvout.writerow(
                    ("line", "speaker", "stem", "start_seconds", "end_seconds", "text")
                )
                cursor = 0
                for i, (l, p) in enumerate(zip(lines, files)):
                    speaker = names.index(l["role"])
                    pause = float(l["pause"])
                    if not math.isfinite(pause) or not 0 <= pause <= 5:
                        raise ValueError("Line pauses must be between 0 and 5 seconds.")
                    normalized = decode(p, Path(tmp) / f"line-{i}.wav", rate)
                    start = cursor
                    with sf.SoundFile(normalized) as f:
                        for x in f.blocks(blocksize=len(zeros), dtype="int16"):
                            mix.write(x)
                            for j, w in enumerate(writers):
                                w.write(x if j == speaker else zeros[: len(x)])
                            cursor += len(x)
                    normalized.unlink()
                    csvout.writerow(
                        (
                            i + 1,
                            l["role"],
                            stems[speaker],
                            f"{start / rate:.6f}",
                            f"{cursor / rate:.6f}",
                            l["text"],
                        )
                    )
                    subs.write(
                        f"{i + 1}\n{srt_time(start, rate)} --> {srt_time(cursor, rate)}\n{l['role']}: {l['text']}\n\n"
                    )
                    if i < len(files) - 1:
                        remaining = round(pause * rate)
                        while remaining:
                            gap = zeros[: min(remaining, len(zeros))]
                            for w in [mix, *writers]:
                                w.write(gap)
                            remaining -= len(gap)
                            cursor += len(gap)
            publish_folder(out, root)
    result(
        mix=str(root / "dialogue.wav"),
        tracks=[str(root / n) for n in stems],
        cues=[str(root / "dialogue.srt"), str(root / "cue-sheet.csv")],
        folder=str(root),
    )


def first_sound(source):
    import numpy as np

    # Streaming decode works for both long, mostly silent stems and video containers.
    cmd = [
        ffmpeg(),
        "-nostdin",
        "-v",
        "error",
        "-i",
        str(source),
        "-map",
        "0:a:0",
        "-vn",
        "-ac",
        "1",
        "-ar",
        "8000",
        "-f",
        "s16le",
        "-",
    ]
    with subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
    ) as proc:
        cursor = 0
        try:
            while buf := proc.stdout.read(16000):
                x = np.frombuffer(buf, dtype="<i2").astype(np.float32)
                padded = np.pad(x, (0, (-len(x)) % 160)).reshape(-1, 160)
                matches = np.flatnonzero(np.mean(padded * padded, axis=1) > 65**2)
                if len(matches):
                    return max(0, (cursor + int(matches[0]) * 160) / 8000 - 0.18)
                cursor += len(x)
        finally:
            proc.stdout.close()
            if proc.poll() is None:
                proc.terminate()
    raise ValueError("No audible passage found. Enter a manual preview start time.")


def audition_audio(args):
    import soundfile as sf

    (source,) = paths([args["source"]])
    project = workspace(args)
    if args.get("whole"):
        dest = decode(
            source, project / ".voice-map" / (digest(source) + "-40k.wav"), 40000
        )
        result(files=[str(dest)], start=0, duration=sf.info(dest).duration)
        return
    start = float(args.get("start", -1))
    length = float(args.get("length", 6))
    if (
        start != -1 and not (math.isfinite(start) and start >= 0)
    ) or not 1 <= length <= 15:
        raise ValueError(
            "Use an audible start or −1 for automatic, and 1–15 seconds of preview."
        )
    st = source.stat()
    stamp = [
        str(source),
        st.st_dev,
        st.st_ino,
        st.st_size,
        st.st_mtime_ns,
        st.st_ctime_ns,
        start,
        length,
    ]
    root = project / ".voice-map" / "auditions" / key(stamp)
    root.parent.mkdir(parents=True, exist_ok=True)
    if not root.is_dir():
        if start == -1:
            start = first_sound(source)
        with tempfile.TemporaryDirectory(dir=root.parent) as tmp:
            out = Path(tmp) / "clip"
            out.mkdir()
            wav = out / "original.wav"
            subprocess.run(
                [
                    ffmpeg(),
                    "-nostdin",
                    "-v",
                    "error",
                    "-ss",
                    f"{start:.6f}",
                    "-i",
                    str(source),
                    "-map",
                    "0:a:0",
                    "-vn",
                    "-t",
                    str(length),
                    "-ar",
                    "40000",
                    "-ac",
                    "1",
                    "-c:a",
                    "pcm_s16le",
                    str(wav),
                ],
                check=True,
            )
            duration = sf.info(wav).duration
            if duration <= 0:
                raise ValueError(
                    "The chosen preview starts after the end of the recording."
                )
            (out / "region.json").write_text(
                json.dumps(dict(start=start, duration=duration))
            )
            publish_folder(out, root)
    result(
        files=[str(root / "original.wav")],
        **json.loads((root / "region.json").read_text()),
    )


def export_scene(args):
    import shutil

    project = workspace(args)
    (mix,) = paths([args["mix"]])
    tracks = paths(args["tracks"])
    cues = paths(args["cues"])
    if not 1 <= len(tracks) <= 8 or len(cues) != 2:
        raise ValueError("Invalid cast export.")
    names = [
        "dialogue.wav",
        *[f"cast_{i + 1:02}.wav" for i in range(len(tracks))],
        "dialogue.srt",
        "cue-sheet.csv",
    ]
    files = [mix, *tracks, *cues]
    root = project / (
        "dialogue-mapped-" + key([1, args["names"], [str(p) for p in files]])
    )
    if not root.is_dir():
        with tempfile.TemporaryDirectory(dir=project) as tmp:
            out = Path(tmp) / "scene"
            out.mkdir()
            for src, name in zip(files, names):
                try:
                    os.link(src, out / name)
                except OSError:
                    shutil.copyfile(src, out / name)
            publish_folder(out, root)
    result(
        mix=str(root / names[0]),
        tracks=[str(root / n) for n in names[1:-2]],
        cues=[str(root / n) for n in names[-2:]],
        folder=str(root),
    )
