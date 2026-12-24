"""Exercise the installed RVC engine with a synthetic speaker and no user recordings."""

import array
import json
import math
import os
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

binary = str(Path(sys.argv[1]).resolve())
engine = Path(sys.argv[2]).resolve()
rate = 40000


def voice(path, duration, offset=0):
    # Harmonic excitation with moving vowel formants gives the pitch extractor
    # a repeatable, artificial voiced signal without including any person's voice.
    samples = array.array("h")
    phase = 0.0
    vowels = [(720, 1240, 2450), (320, 2180, 2980), (530, 900, 2350)]
    for i in range(round(duration * rate)):
        t = i / rate
        beat = (t + offset) % 1.9
        if beat > 1.50:
            samples.append(0)
            continue
        f0 = 138 + 15 * math.sin(2.1 * t + offset) + 4 * math.sin(5.2 * t)
        phase += 2 * math.pi * f0 / rate
        vowel = vowels[int((t + offset) * 1.8) % len(vowels)]
        value = sum(
            g * math.sin(max(1, round(formant / f0)) * phase)
            for g, formant in zip((0.35, 0.20, 0.09), vowel)
        )
        envelope = min(1.0, beat * 20, max(0.0, (1.50 - beat) * 20))
        samples.append(round(24000 * (0.22 * math.sin(phase) + value) * envelope))
    with wave.open(str(path), "wb") as f:
        f.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        f.writeframes(samples.tobytes())


with tempfile.TemporaryDirectory() as home:
    home = Path(home)
    source, short = home / "training.wav", home / "test.wav"
    voice(source, 17)
    voice(short, 2.1, 0.24)
    env = {
        **os.environ,
        "VM_DATA": str(home / "data"),
        "VM_EXE": binary,
        "OMP_NUM_THREADS": "2",
        "OPENBLAS_NUM_THREADS": "1",
    }

    def job(action, **args):
        process = subprocess.Popen(
            ["/bin/bash", str(engine / "runtime.sh"), action],
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        )
        process.stdin.write(json.dumps(dict(project=str(home / "workspace"), **args)))
        process.stdin.close()
        result = None
        for line in process.stdout:
            print(line.rstrip(), flush=True)
            if line.startswith("VM_RESULT "):
                result = json.loads(line[10:])
        code = process.wait()
        if code or result is None:
            raise RuntimeError(f"{action} failed ({code})")
        return result

    model = job(
        "train", samples=[str(source)], name="Synthetic smoke voice", epochs=1, batch=1
    )
    assert Path(model["weight"]).is_file()
    ident = model["models"][0]["id"]
    tuned = {
        "path": str(short),
        "model": ident,
        "pitch": 2,
        "pitchCents": 15,
        "filterRadius": 2,
        "pitchRange": 0.9,
        "indexRate": 0.55,
        "protection": 0.65,
        "dynamics": 0.8,
        "correction": 0.15,
    }
    export = job(
        "map",
        channels=[
            tuned,
            {"path": str(short), "model": "", "pitch": 0},
            dict(tuned, method="pm", pitchCents=-15, pitchRange=1.15, character=0.8),
        ],
    )
    with wave.open(str(short)) as f:
        original = f.readframes(f.getnframes())
    for i, p in enumerate([*export["tracks"], export["mix"]]):
        with wave.open(p) as f:
            assert f.getframerate() == rate and f.getnframes() == round(2.1 * rate)
            audio = f.readframes(f.getnframes())
            assert any(audio)
            if i == 0:
                assert audio != original
    half = job("map", channels=[dict(tuned, blend=0.5)])["tracks"][0]
    bypass, source_only = job(
        "map", channels=[dict(tuned, blend=0), dict(tuned, character=0)]
    )["tracks"]

    def samples(p):
        with wave.open(str(p)) as f:
            return array.array("h", f.readframes(f.getnframes()))

    dry, wet, mixed = samples(short), samples(export["tracks"][0]), samples(half)
    assert samples(bypass) == samples(source_only) == dry
    assert samples(export["tracks"][2]) != wet
    assert len(dry) == len(wet) == len(mixed)
    assert max(abs((a + b) / 2 - c) for a, b, c in zip(dry, wet, mixed)) <= 1
    print("RVC_TRAIN_TUNING_AND_BLEND_PASSED")
