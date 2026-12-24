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
    filename = name.rsplit("/", 1)[-1]
    path = CACHE / f"{filename}-{version}.tgz"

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
                    f"https://registry.npmjs.org/{name}/-/{filename}-{version}.tgz",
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
# The speech worker reuses the studio's local ONNX Runtime. No CDN code.
with archive(
    "@huggingface/transformers",
    "3.8.1",
    "tsTk4zVjImqdqjS8/AOZg2yNLd1z9S5v+7oUPpXaasDRwEDhB+xnglK1k5cad26lL5/ZIaeREgWWy0bs9y9pPA==",
) as t:
    s = t.extractfile("package/dist/transformers.web.min.js").read().decode()
    for module in ("onnxruntime-common", "onnxruntime-web"):
        specifier = f'from"{module}"'
        if specifier not in s:
            raise ValueError("Unexpected Transformers.js imports")
        s = s.replace(specifier, 'from"./ort.wasm.min.mjs"')
    (vendor / "transformers.mjs").write_text(s)
    for path in t.getnames():
        if path in ("package/LICENSE", "package/LICENSE.txt", "package/dist/transformers.web.min.js.LICENSE.txt"):
            (vendor / ("transformers-" + Path(path).name)).write_bytes(t.extractfile(path).read())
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
        # A transient raw.githubusercontent.com outage must not prevent a
        # verified build. Both endpoints serve the same pinned upstream file.
        curl = ["curl", "-fsSL", "--retry", "3", "-o", str(tmp)]
        raw = "https://raw.githubusercontent.com/microsoft/onnxruntime/v1.31.1/ThirdPartyNotices.txt"
        api = "https://api.github.com/repos/microsoft/onnxruntime/contents/ThirdPartyNotices.txt?ref=v1.31.1"
        if subprocess.run([*curl, raw]).returncode:
            subprocess.run(
                [*curl, "-H", "Accept: application/vnd.github.raw+json", api],
                check=True,
            )
        if hashlib.sha256(tmp.read_bytes()).hexdigest() != expected:
            raise ValueError("ONNX Runtime notices checksum failed")
        tmp.replace(notice)
shutil.copyfile(notice, vendor / "ORT-NOTICES.txt")


# Build the icon subset once. The browser never has to request external scripts or fonts.
with archive(
    "@fontsource-variable/inter",
    "5.2.6",
    "jks/bficUPQ9nn7GvXvHtlQIPudW7Wx8CrlZoY8bhxgeobNxlQan8DclUJuYF2loYRrGpfrhCIZZspXYysiVGg==",
) as fonts:
    (vendor / "inter.woff2").write_bytes(
        fonts.extractfile("package/files/inter-latin-wght-normal.woff2").read()
    )
    (vendor / "inter-license.txt").write_bytes(
        fonts.extractfile("package/LICENSE").read()
    )
with archive(
    "lucide",
    "0.544.0",
    "U5ORwr5z9Sx7bNTDFaW55RbjVdQEnAcT3vws9uz3vRT1G4XXJUDAhRZdxhFoIyHEvjmTkzzlEhjSLYM5n4mb5w==",
) as icons:
    glyphs = (
        "audio-lines activity file-audio-2 folder-open save download sliders-horizontal audio-waveform "
        "mic mic-vocal layers users-round wind piano library square-pen music-2 cpu circle-question-mark "
        "arrow-up-from-line upload plus play pause skip-back square repeat scissor-line-dashed "
        "undo-2 redo-2 x check chevron-down chevron-right settings-2 settings headphones monitor "
        "radio mixer-horizontal layout-panel-left panel-right panel-left file-plus-2 volume-2 "
        "arrow-right wand-sparkles sparkles cable hard-drive gauge laptop sliders-vertical "
        "rotate-ccw zoom-in zoom-out workflow signal settings-2 track-next circle-play chart-spline text-cursor move-horizontal scan arrow-right-left volume-x audio-waveform blend headset mic-2 columns-2 waves-radio arrow-down-to-line arrow-up-right list-music circle-check check-check"
    ).split()
    files = set(icons.getnames())
    parts = []
    for name in sorted(set(glyphs)):
        icon_path = f"package/dist/esm/icons/{name}.js"
        if icon_path not in files:
            continue
        src = icons.extractfile(icon_path).read().decode()
        if " = [" not in src:
            continue
        commands = src.split(" = ", 1)[1].split(";", 1)[0].strip()
        parts.append(f'"{name}":{commands}')
    (vendor / "icons.js").write_text("export default {" + ",\n".join(parts) + "};\n")
    (vendor / "lucide-license.txt").write_bytes(
        icons.extractfile("package/LICENSE").read()
    )
subprocess.run(
    [sys.executable, str(ROOT / "packaging/build-narration.py"), str(vendor)],
    check=True,
)

print("Built web studio at", OUT)
