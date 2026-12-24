"""Integration check for Turkish narrators and the isolated production worker."""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile

engine = Path(__file__).resolve().parents[1] / "engine"
with tempfile.TemporaryDirectory() as work:
    root = Path(work).resolve()
    models = root / "External disk"
    models.mkdir()
    example = "Merhaba, bugün İstanbul'da hava çok güzel. Ege, ışığı açar mısın? Saat 15:30. Türkiye'de çiçekler açıyor."
    env = {**os.environ, "VM_DATA": str(root / "data"), "VM_MODEL_HOME": str(models)}
    for language in ("tr-cem", "tr", "tr-fahrettin"):
        args = dict(goal="narrate", project=str(root / "project"), text=example, language=language)
        def run():
            output = subprocess.run(
                ["bash", str(engine / "runtime.sh"), "recipe"], env=env,
                input=json.dumps(args), stdout=subprocess.PIPE, text=True,
            )
            print(output.stdout, flush=True)
            output.check_returncode()
            result = next(json.loads(l[10:]) for l in output.stdout.splitlines() if l.startswith("VM_RESULT "))
            return Path(result["files"][0])
        clip = run()
        assert clip.stat().st_size > 10000 and clip == run()
        data = clip.read_bytes()
        fmt = data.index(b"fmt ") + 8
        hz = int.from_bytes(data[fmt + 4:fmt + 8], "little")
        assert hz == (24000 if language == "tr-cem" else 22050), hz
        frames = data[data.index(b"data", fmt + 16) + 8:]
        assert 3 < len(frames) / (3*hz) < 35 and any(frames)
        print("PASS · Turkish narrator", language, hz, len(frames) / (3*hz))
        if len(sys.argv) > 1:
            (Path(sys.argv[1]) / (language + ".wav")).write_bytes(data)
        if language == "tr-cem":
            args["pronunciations"] = "Ege = ege"
            assert run() != clip, "Pronunciation edits must invalidate the previous render"
    assert len(list(models.rglob("*.onnx"))) == 3
