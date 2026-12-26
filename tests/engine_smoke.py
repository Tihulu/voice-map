"""Run packaged workers against the upstream's public four-speaker example."""

import json
import os
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

base = Path(__file__).resolve().parents[1]
binary = str(Path(sys.argv[1]).resolve())
engine = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else base / "engine"
url = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/0-four-speakers-zh.wav"
with tempfile.TemporaryDirectory() as tmp:
    data = Path(tmp) / "data"
    project = Path(tmp) / "project"
    src = Path(tmp) / "four.wav"
    env = {**os.environ, "VM_DATA": str(data), "VM_EXE": binary}
    # Both endpoints serve the same upstream recording. A transient failure
    # on the public release redirect must not silently skip the speaker test.
    curl = ["curl", "-fsSL", "--retry", "2", "--max-time", "90", "-o", str(src)]
    if subprocess.run([*curl, url]).returncode:
        asset = "https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/assets/198099367"
        subprocess.run([*curl, "-H", "Accept: application/octet-stream", asset], check=True)
    with wave.open(str(src)) as fixture:
        assert fixture.getnchannels() == 1 and fixture.getnframes() > 0

    # Verify a real, listening local TCP endpoint is denied inside the audio worker.
    import socket

    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        probe = (
            "import socket,sys\ntry: socket.create_connection(('127.0.0.1',int(sys.argv[1])),2)\n"
            "except PermissionError: sys.exit(0)\nsys.exit(1)"
        )
        subprocess.run(
            [
                sys.executable,
                str(engine / "offline.py"),
                sys.executable,
                "-c",
                probe,
                str(listener.getsockname()[1]),
            ],
            env=env,
            check=True,
        )

    def job(action, **kwargs):
        proc = subprocess.run(
            ["/bin/bash", str(engine / "runtime.sh"), action],
            env=env,
            input=json.dumps(dict(project=str(project), **kwargs)),
            text=True,
            stdout=subprocess.PIPE,
            check=False,
        )
        print(proc.stdout, flush=True)
        proc.check_returncode()
        return json.loads(
            next(
                l.removeprefix("VM_RESULT ")
                for l in proc.stdout.splitlines()
                if l.startswith("VM_RESULT ")
            )
        )

    split = job("split", source=str(src), count=4)
    assert len(split["tracks"]) == 4
    with wave.open(str(src)) as f:
        count = f.getnframes()
        rate = f.getframerate()
    for tr in split["tracks"]:
        with wave.open(tr) as f:
            assert f.getnframes() * rate == count * f.getframerate()
            assert any(f.readframes(f.getnframes()))
    worker = next((data / "runtime").glob("v2-audio-*/bin/python"))
    subprocess.run([str(worker), str(base / "tests/speaker_routing.py")], env=env, check=True)
    subprocess.run(
        [
            str(worker),
            str(engine / "offline.py"),
            str(worker),
            str(base / "tests/partial_speakers.py"),
            str(engine),
            str(src),
            str(Path(split["folder"]) / "speakers.json"),
        ],
        env=env,
        check=True,
    )
    split2 = job("split", source=str(src), count=4)
    assert split2 == split
    silent = Path(tmp) / "silence.wav"
    with wave.open(str(silent), "wb") as w:
        w.setparams((1, 2, 16000, 0, "NONE", "NONE"))
        w.writeframes(bytes(32000))
    ds = job("collect", samples=[str(silent), split["tracks"][1]])
    assert ds["clips"] > 0
    mix = job(
        "mix", channels=[{"path": p, "model": "", "pitch": 0} for p in split["tracks"]]
    )
    with wave.open(mix["mix"]) as f:
        assert abs(f.getnframes() - round(count * 40000 / rate)) <= 1
print("Four-speaker split, cache reuse, corpus collection and aligned mix passed.")
