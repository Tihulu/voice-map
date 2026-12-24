"""Stage the pinned Piper phonemizer, dictionaries and notices for offline use."""

import hashlib
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

vendor = Path(sys.argv[1]).resolve()
vendor.mkdir(parents=True, exist_ok=True)
cache = Path(__file__).resolve().parents[1] / "target/web-downloads"
cache.mkdir(parents=True, exist_ok=True)


def asset(name, url, digest):
    dest = cache / name
    if not dest.is_file() or hashlib.sha256(dest.read_bytes()).hexdigest() != digest:
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            src = Path(tmp) / name
            subprocess.run(
                ["curl", "-fsSL", "--retry", "3", url, "-o", str(src)], check=True
            )
            if hashlib.sha256(src.read_bytes()).hexdigest() != digest:
                raise ValueError(f"Checksum failed for {name}")
            src.replace(dest)
    return dest


piper = asset(
    "piper-wasm-1.0.0.tgz",
    "https://registry.npmjs.org/@diffusionstudio/piper-wasm/-/piper-wasm-1.0.0.tgz",
    "e5be7f15b3ec42b09fca3616db2ce3e2cf83faacc9c291c400ccf48a9d85c803",
)
with tarfile.open(piper, "r:gz") as pkg:
    for suffix in ("wasm", "data", "js"):
        name = f"piper_phonemize.{suffix}"
        data = pkg.extractfile("package/build/" + name).read()
        if suffix == "js":
            name = "piper_phonemize.mjs"
            data += b"\nexport default createPiperPhonemize;\n"
        (vendor / name).write_bytes(data)
    instructions = pkg.extractfile("package/README.md").read().decode()


def notice(name, digest):
    # Ship the exact, digest-checked license texts even during upstream outages.
    path = Path(__file__).parent / "notices" / name
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Checksum failed for {name}")
    return path


mit = notice(
    "piper-phonemize-license.txt",
    "13746d509d74e55ea2265fbef204bb7cdbf84a8315b0207e988326cb54387028",
)
gpl = notice(
    "espeak-ng-license.txt",
    "8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903",
)
(vendor / "PIPER-NOTICES.txt").write_text(
    """Piper voice files and model cards
https://huggingface.co/diffusionstudio/piper-voices/tree/840e38a7e26d813bd6221b78cfbaefa3585b3f71

Cem · https://huggingface.co/dcx514ai/piper-tr-turkish-tts-high/tree/3e5aedb158846c9fd8f1f0f11d160b800e90328f

@diffusionstudio/piper-wasm 1.0.0 · Konstantin Paulus · MIT
https://www.npmjs.com/package/@diffusionstudio/piper-wasm/v/1.0.0
Voice Map appends an ES module export to the JavaScript wrapper.

Piper phonemization · https://github.com/wide-video/piper-phonemize
"""
    + mit.read_text()
    + "\n"
    + instructions
    + "\neSpeak NG · https://github.com/rhasspy/espeak-ng\n"
    + gpl.read_text()
)
