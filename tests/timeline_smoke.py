"""Check music requests and exports against exact, nonmusical PCM fixtures."""

import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import soundfile as sf

engine = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(engine))
import production
import workflow


def fixture(command, work):
    path = Path(command[command.index("--request") + 1])
    req = json.loads(path.read_text())
    if Path(command[0]).name == "ace-lm":
        (work / "plan0.json").write_text(json.dumps({"audio_codes": "fixture"}))
        return
    assert req["output_format"] == "wav32"
    if req["task_type"] == "repaint":
        reference = Path(command[command.index("--src-audio") + 1])
        info = sf.info(reference)
        assert info.samplerate == 48000 and info.frames == round(
            req["duration"] * 48000
        )
        assert req["repainting_end"] > req["repainting_start"]
    length = round(req["duration"] * 48000)
    frames = np.full((length, 2), ((req["seed"] % 17) + 1) / 512, dtype="float32")
    sf.write(work / "take0.wav", frames, 48000, subtype="FLOAT")


if sys.argv[2] == "--worker":
    with patch.object(production, "native_music", fixture):
        production.run("music", json.load(sys.stdin))
else:
    source = Path(sys.argv[2]).resolve()
    project = source.parent / "timeline-fixtures"
    subprocess.run(
        [sys.executable, str(Path(__file__).with_name("headroom_native.py")), str(engine)],
        check=True,
    )

    def recorded_job(cmd, **kwargs):
        assert cmd[-1] == "music" and Path(cmd[-2]).name == "runtime.sh"
        return subprocess.Popen(
            [sys.executable, __file__, str(engine), "--worker"], **kwargs
        )

    def run(**options):
        capture = io.StringIO()
        with (
            patch.object(
                workflow,
                "subprocess",
                SimpleNamespace(Popen=recorded_job, PIPE=subprocess.PIPE),
            ),
            contextlib.redirect_stdout(capture),
        ):
            workflow.run(dict(goal="music", project=str(project), steps=4, **options))
        return json.loads(
            next(
                l[10:]
                for l in capture.getvalue().splitlines()
                if l.startswith("VM_RESULT ")
            )
        )

    args = dict(
        prompt="Test",
        lyrics="Test line",
        duration=10,
        seed=711,
        takes=2,
        lyricTemperature=0.72,
    )
    res = run(**args)
    assert [t["seed"] for t in res["takes"]] == [711, 712]
    for t in res["takes"]:
        req = json.loads(Path(t["audio"]).with_name("settings.json").read_text())
        assert (
            req["task_type"] == "text2music"
            and req["audio_codes"] == "fixture"
            and req["lm_temperature"] == 0.72
            and req["seed"] == t["seed"]
        )
        info = sf.info(t["audio"])
        assert info.frames == 480000 and info.subtype == "PCM_24"
        assert not Path(t["audio"]).with_name("take0.wav").exists()
    assert run(**args)["files"] == res["files"]
    # Distinct output paths alone are insufficient. Check the task and
    # instrument sent to the native separator for every requested channel.
    config = {**args, "takes": 1, "outputMode": "layers", "instruments": ["backing_vocals", "drums"]}
    parts = run(**config)["takes"][0]["layers"]
    assert len({p["path"] for p in parts}) == 2
    for instrument, part in zip(config["instruments"], parts):
        settings = json.loads(Path(part["path"]).with_name("settings.json").read_text())
        assert settings["task_type"] == "extract" and settings["track"] == instrument
    print("Selected instruments routed to separate extraction jobs on the same take.")
    working = project / "reference.wav"
    production.convert(source, working, 48000, 2)
    original = sf.read(working, dtype="int32")[0]
    cursor = min(2.5, len(original) / 48000)
    edit = run(
        mode="extend",
        source=str(source),
        prompt="Continue",
        continueAt=cursor,
        extension=5,
        guidance=4,
        seed=9,
    )
    mix, stem = [sf.read(p, dtype="int32")[0] for p in edit["files"]]
    cut = round(cursor * 48000)
    assert (
        len(mix) == cut + 240000
        and np.array_equal(mix[:cut], original[:cut])
        and np.array_equal(mix[cut:], stem)
    )
    req = json.loads(Path(edit["files"][0]).with_name("settings.json").read_text())
    assert (
        req["task_type"] == "repaint"
        and req["guidance_scale"] == 4
        and req["repainting_start"] == cursor - 0.2
    )
    cover = run(
        mode="restyle",
        source=str(source),
        prompt="Restyle",
        sourceInfluence=0.25,
        seed=9,
    )
    req = json.loads(Path(cover["files"][0]).with_name("settings.json").read_text())
    assert req["task_type"] == "cover" and req["audio_cover_strength"] == 0.25
    print(
        "Seeded requests, lyric planning, source influence, output length and sample-exact continuation passed."
    )
