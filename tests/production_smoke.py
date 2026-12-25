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
    dialogue, left, right, subs, cues = run(
        "narrate",
        mode="dialogue",
        script="Alex: Ready to record?\nCan: Evet, başlayalım.",
        cast=[
            dict(name="Alex", language="en-amy", pause=0.4),
            dict(name="Can", language="tr-fahrettin", speed=1.05),
        ],
    )
    with cues.open() as f:
        lines = list(csv.DictReader(f))
    assert [l["speaker"] for l in lines] == [
        "Alex",
        "Can",
    ] and "Can: Evet" in subs.read_text()
    assert (
        abs(float(lines[1]["start_seconds"]) - float(lines[0]["end_seconds"]) - 0.4)
        < 0.00005
    )

    def pcm16(path):
        with wave.open(str(path)) as f:
            assert f.getframerate() == 40000
            return array.array("h", f.readframes(f.getnframes()))

    mix, a, b = map(pcm16, (dialogue, left, right))
    assert len(mix) == len(a) == len(b) and any(a) and any(b)
    assert all(x + y == m and not (x and y) for m, x, y in zip(mix, a, b))
    clean = run("restore", source=str(narration), mode="speech", strength=0.8)[-1]
    with wave.open(str(clean)) as f:
        assert f.getframerate() == 16000 and f.getnframes() > 16000
    midi, events = run("midi", source=str(source))
    assert midi.read_bytes()[:4] == b"MThd"
    with events.open() as f:
        assert {int(r["midi_note"]) for r in csv.DictReader(f)} == {60, 64, 67, 69}
    vocal, backing = run("vocals", source=str(narration), mode="stems", isolationQuality="detail")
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
    python = next((root / "data" / "runtime").glob("v2-audio-*/bin/python"))
    for check in ("isolation.py", "test_layers.py"):
        subprocess.run([str(python), str(Path(__file__).with_name(check))], env=env, check=True)
    subprocess.run(
        [
            str(python),
            str(Path(__file__).with_name("timeline_smoke.py")),
            str(engine),
            str(narration),
        ],
        env=env,
        check=True,
    )
    if os.environ.get("VM_TEST_AUDIO_EDIT") == "1":
        revised = run(
            "music",
            mode="rework",
            prompt="Keep the spoken reading dry and clear, with the original room tone.",
            source=str(narration),
            start=1.5,
            end=1.8,
            seed=203,
            steps=4,
        )[0]
        ref = narration.parent / "timeline-fixtures" / "reference.wav"

        def pcm24(path):
            raw = path.read_bytes()
            p = raw.index(b"data", raw.index(b"fmt ") + 24)
            size = struct.unpack_from("<I", raw, p + 4)[0]
            return raw[p + 8 : p + 8 + size]

        dry, edit = pcm24(ref), pcm24(revised)
        assert (
            len(dry) == len(edit)
            and edit[:432000] == dry[:432000]
            and edit[518400:] == dry[518400:]
        )
        assert (
            json.loads(revised.with_name("settings.json").read_text())["task_type"]
            == "repaint"
        )
        # Use the same installed Base weights to isolate the voice in an
        # existing spoken recording. No new song is required for this check.
        extracted = subprocess.run(
            ["/bin/bash", str(engine / "runtime.sh"), "music"],
            env={**env, "VM_MUSIC_VARIANT": "base", "VM_MUSIC_LYRICS": "0",
                 "VM_MUSIC_MODEL": "acestep-v15-base-Q4_K_M"},
            input=json.dumps(dict(project=str(project), mode="layer", instrument="vocals",
                                  source=str(narration), stemOnly=True, extractStem=True,
                                  prompt="vocals", steps=4, seed=203)),
            text=True, stdout=subprocess.PIPE,
        )
        print(extracted.stdout, flush=True)
        extracted.check_returncode()
        payload = json.loads(next(l[10:] for l in extracted.stdout.splitlines()
                                  if l.startswith("VM_RESULT ")))
        isolated = Path(payload["files"][0])
        assert isolated.name == "instrument.wav" and len(payload["files"]) == 1
        settings = json.loads(isolated.with_name("settings.json").read_text())
        assert settings["task_type"] == "extract" and settings["track"] == "vocals"
        assert wave_format(isolated) == wave_format(ref)
        assert any(pcm24(isolated))
        print("Native extraction on spoken audio passed with aligned stereo 24-bit output.")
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
