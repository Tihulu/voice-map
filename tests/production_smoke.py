"""Exercise the local production recipes on synthetic audio and real model files."""

import array
import csv
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import wave

binary = Path(sys.argv[1]).resolve()
engine = Path(sys.argv[2]).resolve()
native = Path(sys.argv[3]).resolve()
with tempfile.TemporaryDirectory() as work:
    root = Path(work)
    project = root / "session"
    source = root / "notes.wav"
    data = array.array("h")
    rate = 22050
    for note in (60, 64, 67, 69):
        for i in range(rate):
            t = i / rate
            a = 0 if t > 0.7 else math.exp(-3 * t) * min(1, 80 * t)
            data.append(
                round(
                    10000
                    * a
                    * sum(
                        math.sin(2 * math.pi * 440 * (2 ** ((note - 69) / 12)) * j * t)
                        / j
                        for j in (1, 2, 3)
                    )
                )
            )
    with wave.open(str(source), "wb") as f:
        f.setparams((1, 2, rate, 0, "NONE", "NONE"))
        f.writeframes(data.tobytes())
    env = {
        **os.environ,
        "VM_EXE": str(binary),
        "VM_DATA": str(root / "data"),
        "VM_MUSIC_BIN": str(native),
    }

    def run(goal, **options):
        s = subprocess.run(
            ["/bin/bash", str(engine / "runtime.sh"), "recipe"],
            env=env,
            input=json.dumps(dict(project=str(project), goal=goal, **options)),
            text=True,
            stdout=subprocess.PIPE,
            check=False,
        )
        print(s.stdout, flush=True)
        s.check_returncode()
        r = json.loads(
            next(l[10:] for l in s.stdout.splitlines() if l.startswith("VM_RESULT "))
        )
        assert all(Path(p).stat().st_size > 30 for p in r["files"])
        return [Path(p) for p in r["files"]]

    narration = run(
        "narrate",
        text="Listen to the sound in the studio. We can make music here.",
        language="en",
    )[0]
    clean = run("restore", source=str(narration), mode="speech", strength=0.8)[-1]
    with wave.open(str(clean)) as f:
        assert f.getframerate() == 16000 and f.getnframes() > 16000
    midi, events = run("midi", source=str(source))
    assert midi.read_bytes()[:4] == b"MThd"
    with events.open() as f:
        assert {int(r["midi_note"]) for r in csv.DictReader(f)} == {60, 64, 67, 69}
    vocal, backing = run("vocals", source=str(narration), mode="stems")
    import struct

    def wave_format(path):
        # FFmpeg writes WAVE_FORMAT_EXTENSIBLE for 24-bit PCM on some platforms.
        blob = path.read_bytes()
        p = blob.index(b"fmt ")
        channels = struct.unpack_from("<H", blob, p + 10)[0]
        sr = struct.unpack_from("<I", blob, p + 12)[0]
        start = blob.index(b"data", p + 24)
        size = struct.unpack_from("<I", blob, start + 4)[0]
        return sr, channels, size

    assert wave_format(vocal) == wave_format(backing) and wave_format(vocal)[:2] == (
        44100,
        2,
    )

    def mean_square_pcm24(path):
        blob = path.read_bytes()
        start = blob.index(b"data", blob.index(b"fmt ") + 24) + 8
        samples = [
            int.from_bytes(blob[i : i + 3], "little", signed=True)
            for i in range(start, len(blob) - 2, 3 * 17)
        ]
        return sum(x * x for x in samples) / max(len(samples), 1)

    assert mean_square_pcm24(vocal) > 16 * mean_square_pcm24(backing)
    mastered = run("music", mode="master", source=str(vocal), lufs=-14)[0]
    assert wave_format(mastered)[:2] == (48000, 2)
    if os.environ.get("VM_TEST_MUSIC") == "1":
        song = run(
            "music",
            mode="compose",
            prompt="A warm indie folk song with piano, acoustic bass and a lead singer.",
            lyrics="[Verse]\nThe river hums beneath the bridge.",
            bpm=84,
            seed=203,
            duration=10,
            steps=4,
        )[0]
        assert json.loads(song.with_name("settings.json").read_text())[
            "audio_codes"
        ].strip()
        assert (
            wave_format(song)[:2] == (48000, 2)
            and wave_format(song)[2] == 48000 * 2 * 3 * 10
        )
    print("Production audio, model routing, MIDI and exports passed.")
