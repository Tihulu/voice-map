"""Build the same self-contained web shell for GitHub Pages and Electron."""

import base64
import hashlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "target/web"
CACHE = ROOT / "target/web-downloads"
OUT.mkdir(parents=True, exist_ok=True)
CACHE.mkdir(parents=True, exist_ok=True)
for path in (ROOT / "web").iterdir():
    if path.suffix in (".html", ".css", ".js", ".md", ".svg"):
        shutil.copyfile(path, OUT / path.name)
(OUT / ".nojekyll").touch()
vendor = OUT / "vendor"
vendor.mkdir(exist_ok=True)


def archive(name, version, integrity):
    path = CACHE / f"{name}-{version}.tgz"

    def valid(p):
        return (
            base64.b64encode(hashlib.sha512(p.read_bytes()).digest()).decode()
            == integrity
        )

    if not path.is_file() or not valid(path):
        with tempfile.TemporaryDirectory(dir=CACHE) as d:
            tmp = Path(d) / "archive"
            subprocess.run(
                [
                    "curl",
                    "-fsSL",
                    "--retry",
                    "3",
                    f"https://registry.npmjs.org/{name}/-/{name}-{version}.tgz",
                    "-o",
                    str(tmp),
                ],
                check=True,
            )
            if not valid(tmp):
                raise ValueError(f"Checksum failed for {name}")
            tmp.replace(path)
    return tarfile.open(path, "r:gz")


with archive(
    "onnxruntime-web",
    "1.31.1",
    "5GeH+bWQ+HxM10z7erGlsWqryrwMbSvm/1tkIsKTT48g0fI19VXVVC435t4t7VsPdSQeS7NmuZPXrQ73k82URw==",
) as t:
    for member in t.getmembers():
        name = Path(member.name).name
        if member.name.startswith("package/dist/") and (
            name in ("ort.wasm.min.mjs", "ort.webgpu.min.mjs")
            or name.startswith("ort-wasm-simd-threaded")
            and name.endswith((".wasm", ".mjs"))
        ):
            (vendor / name).write_bytes(t.extractfile(member).read())
with archive(
    "signalsmith-stretch",
    "1.3.2",
    "tJqRbwPCoWLSHXwO29UQ75u72IwPsHns3RG+TKzuOAp7OduJiJMzEtz32JEFbPFQcTR7aiKCIVc+/Kzw8bMZUw==",
) as t:
    # The published audio-worklet wrapper contains the offline WASM module factory.
    source = t.extractfile("package/SignalsmithStretch.mjs").read().decode()
    factory, marker, _ = source.partition(
        "if (typeof exports === 'object' && typeof module === 'object')"
    )
    if not marker:
        raise ValueError("Unexpected Signalsmith module layout")
    (vendor / "stretch.mjs").write_text(
        factory + "\nexport default SignalsmithStretch;\n"
    )
subprocess.run(
    [
        "rustc",
        "--edition=2021",
        "--crate-name",
        "voice_map_dsp",
        "--crate-type=cdylib",
        "--target",
        "wasm32-unknown-unknown",
        "-Copt-level=3",
        "-Cpanic=abort",
        "-Cstrip=symbols",
        str(ROOT / "web/dsp.rs"),
        "-o",
        str(vendor / "studio-dsp.wasm"),
    ],
    check=True,
)
shutil.copyfile(
    ROOT / "packaging/OPEN-SOURCE-NOTICES.txt", vendor / "OPEN-SOURCE-NOTICES.txt"
)
notice = CACHE / "ORT-NOTICES.txt"
expected = "143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3"
if not notice.exists() or hashlib.sha256(notice.read_bytes()).hexdigest() != expected:
    with tempfile.TemporaryDirectory(dir=CACHE) as d:
        tmp = Path(d) / "notices"
        subprocess.run(
            [
                "curl",
                "-fsSL",
                "--retry",
                "3",
                "https://raw.githubusercontent.com/microsoft/onnxruntime/v1.31.1/ThirdPartyNotices.txt",
                "-o",
                str(tmp),
            ],
            check=True,
        )
        if hashlib.sha256(tmp.read_bytes()).hexdigest() != expected:
            raise ValueError("ONNX Runtime notices checksum failed")
        tmp.replace(notice)
shutil.copyfile(notice, vendor / "ORT-NOTICES.txt")
print("Built web studio at", OUT)
