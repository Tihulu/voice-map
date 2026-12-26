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


def pitch_summary(source, singing, baseline):
    """Compare the same voiced frames with an independent, local Praat pass."""
    import numpy as np
    import parselmouth

    def contour(path):
        pitch = parselmouth.Sound(path).to_pitch_ac(
            time_step=0.01, pitch_floor=60, pitch_ceiling=500
        )
        selected = pitch.selected_array
        hz = selected["frequency"]
        return np.where((selected["strength"] >= 0.65) & (hz > 0), hz, 0)

    # All three files have the same rate and duration. Use the same analysis
    # grid and discard unreliable frames from both sides of the comparison.
    dry, guarded, regular = map(contour, (source, singing, baseline))
    common = (dry > 0) & (guarded > 0) & (regular > 0)
    count = int(common.sum())
    print(f"RVC pitch check · {count} shared frames of {np.count_nonzero(dry)} voiced")
    # This specific synthetic fixture is rich in upper harmonics. Failing
    # to track a large part of it must not make the comparison look better.
    assert count >= max(40, 0.60 * np.count_nonzero(dry)), "Lost voiced frames"
    for label, wet in (("Singing", guarded), ("RMVPE", regular)):
        error = 1200 * np.abs(np.log2(wet[common] / dry[common]))
        median, p90 = np.percentile(error, [50, 90])
        print(f"{label} · absolute pitch error in cents · median {median:.1f} · p90 {p90:.1f}")
        assert median < 80 and p90 < 600, f"{label} lost the synthetic speaker's pitch"


if sys.argv[1:2] == ["--pitch-summary"]:
    pitch_summary(*sys.argv[2:])
    sys.exit(0)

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
    neutral = {"path": str(short), "model": ident, "pitch": 0}
    original = short.read_bytes()
    export = job(
        "map",
        channels=[
            tuned,
            {"path": str(short), "model": "", "pitch": 0},
            dict(tuned, method="pm", pitchCents=-15, pitchRange=1.15, character=0.8),
            dict(neutral, method="singing"),
            dict(neutral, method="rmvpe"),
        ],
    )
    assert short.read_bytes() == original
    assert len(export["tracks"]) == 5
    # An unchanged source and voice can legitimately yield identical contours.
    # Nonetheless each tracker must execute with its own cached wet audio.
    cache = home / "workspace" / ".voice-map"
    assert len(list(cache.glob("vc-*/complete.wav"))) == 4, "RVC settings shared a render"
    with wave.open(str(short)) as f:
        original = f.readframes(f.getnframes())
    for i, p in enumerate([*export["tracks"], export["mix"]]):
        with wave.open(p) as f:
            assert f.getframerate() == rate and f.getnframes() == round(2.1 * rate)
            audio = f.readframes(f.getnframes())
            assert any(audio)
            if i in (0, 3, 4):
                assert f.getnchannels() == 1 and f.getsampwidth() == 2
                assert audio != original
    # The isolated RVC runtime already includes Praat and NumPy.
    python = next((home / "data" / "runtime").glob("v2-rvc-*/bin/python"))
    subprocess.run([str(python), str(Path(__file__).with_name("voice_quality.py"))], env=env, check=True)
    subprocess.run(
        [str(python), str(Path(__file__).with_name("check_singing.py")), str(source)],
        env=env,
        check=True,
    )
    subprocess.run(
        [str(python), __file__, "--pitch-summary", str(short), *export["tracks"][3:]],
        env=env,
        check=True,
    )
    print("RVC_SINGING_AND_TRACKER_SWITCH_PASSED")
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

    # Exercise actual 6 s joins and track-wide register/pitch range with
    # a pitch-guided weight. The final word ends in nonzero audio.
    long_path = home / "across-blocks.wav"
    voice(long_path, 7.0, 0.1)
    aligned = job("map", channels=[
        dict(neutral, path=str(long_path), registerHz=164, pitchRange=1.12),
        dict(neutral, path=str(long_path), method="singing"),
    ])["tracks"]
    for path in aligned:
        rendered = samples(path)
        assert len(rendered) == rate * 7
        assert max(map(abs, rendered)) <= round(0.981 * 32768)
        for edge in (6, 7):
            assert any(rendered[rate*edge-rate//20:rate*edge])
    print("RVC_MULTI_BLOCK_ALIGNMENT_PASSED")
