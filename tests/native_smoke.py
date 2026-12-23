"""Exercise the actual binary, streamed audio, API, alignment and sample collector."""

import array
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.request
import wave

binary = str(Path(sys.argv[1]).resolve())
assert "Voice Map" in subprocess.check_output([binary, "--version"], text=True)
with tempfile.TemporaryDirectory() as work:
    base = Path(work)
    rate = 16000
    for i in range(2):
        pcm = array.array(
            "h",
            (
                int(23000 * math.sin(2 * math.pi * (200 + i) * t / rate))
                if 1000 < t < rate + 1000
                else 0
                for t in range(rate * 2 + 9)
            ),
        )
        with wave.open(str(base / f"ch{i}.wav"), "wb") as w:
            w.setparams((1, 2, rate, 0, "NONE", "not compressed"))
            w.writeframes(pcm.tobytes())
    subprocess.run(
        [
            binary,
            "--mix",
            str(base / "mix.wav"),
            str(base / "ch0.wav"),
            str(base / "ch1.wav"),
        ],
        check=True,
    )
    with wave.open(str(base / "mix.wav")) as w:
        assert w.getnframes() == 2 * rate + 9
        pcm = array.array("h", w.readframes(w.getnframes()))
        assert (
            max(map(abs, pcm)) <= 32113
            and max(map(abs, pcm)) > 30000
            and not any(pcm[-200:])
        )
    subprocess.run(
        [binary, "--collect", str(base / "ch0.wav"), str(base / "clips")], check=True
    )
    assert list((base / "clips").glob("*.wav"))
    proc = subprocess.Popen(
        [binary, "--headless"],
        env={**os.environ, "VM_DATA": str(base / "studio")},
        stdout=subprocess.PIPE,
        text=True,
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        url, token = proc.stdout.readline().strip().split("#")
        assert "Production studio" in opener.open(url).read().decode()

        def api(path):
            return json.load(
                opener.open(
                    urllib.request.Request(
                        url + "api/" + path, headers={"X-Voice-Map": token}
                    )
                )
            )

        assert api("status")["phase"] == "idle" and api("session")["models"] == []
        try:
            opener.open(url + "api/session")
        except urllib.error.HTTPError as error:
            assert error.code == 403
        else:
            raise AssertionError("Session token required")
        import urllib.parse

        part = opener.open(
            urllib.request.Request(
                url
                + "audio?key="
                + token
                + "&path="
                + urllib.parse.quote(str(base / "ch0.wav")),
                headers={"Range": "bytes=0-43"},
            )
        )
        assert part.status == 206 and len(part.read()) == 44
    finally:
        proc.terminate()
        proc.wait(timeout=10)
print(
    "Native UI, range playback, mix length/headroom and training example extraction passed"
)
