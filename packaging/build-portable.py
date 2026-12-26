"""Package the on-device mixer with Electron. No production service is installed."""

import argparse
import hashlib
import json
import os
import platform
import plistlib
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME = "Voice Map Portable"
PLATFORMS = ("win32-x64", "win32-arm64", "linux-x64", "linux-arm64",
             "darwin-x64", "darwin-arm64")


def host():
    cpu = platform.machine().lower()
    arch = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64",
            "aarch64": "arm64"}.get(cpu, cpu)
    return sys.platform + "-" + arch


def pin(target):
    rows = (ROOT / "packaging/electron.sha256").read_text("ascii").splitlines()
    entries = [line.split() for line in rows if line.endswith("-" + target + ".zip")]
    if len(entries) != 1:
        raise ValueError(f"Expected one runtime pin for {target}")
    checksum, name = entries[0]
    match = re.fullmatch(r"electron-(v\d+\.\d+\.\d+)-" + re.escape(target) + r"\.zip", name)
    if not match or not re.fullmatch("[0-9a-f]{64}", checksum):
        raise ValueError("Invalid runtime pin")
    return name, match[1], checksum


def runtime(target):
    name, tag, digest = pin(target)
    cache = Path(os.environ.get("VM_ELECTRON_CACHE", ROOT / "target/electron-cache"))
    cache.mkdir(parents=True, exist_ok=True)
    file = cache / name

    def valid(path):
        h = hashlib.sha256()
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                h.update(chunk)
        return h.hexdigest() == digest

    if not file.is_file() or not valid(file):
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            archive = Path(tmp) / name
            subprocess.run(["curl", "-fsSL", "--retry", "3",
                            f"https://github.com/electron/electron/releases/download/{tag}/{name}",
                            "-o", str(archive)], check=True)
            if not valid(archive):
                raise ValueError(f"Invalid Electron checksum for {name}")
            archive.replace(file)
    return file


def stage(resource_dir, web):
    for asset in ("index.html", "manifest.webmanifest", "icon-512.png", "studio.js",
                  "vendor/studio-dsp.wasm", "vendor/ort.wasm.min.mjs", "vendor/icons.js",
                  "vendor/ort-wasm-simd-threaded.wasm", "vendor/OPEN-SOURCE-NOTICES.txt"):
        if not (web / asset).is_file():
            raise FileNotFoundError(f"Missing {web / asset}. Run packaging/build-web.py first.")
    (resource_dir / "default_app.asar").unlink(missing_ok=True)
    app = resource_dir / "app"
    app.mkdir()
    package = json.loads((ROOT / "desktop/package.json").read_text("utf-8"))
    package.update(name="voice-map-portable", productName=NAME, edition="portable")
    (app / "package.json").write_text(json.dumps(package, indent=2) + "\n", encoding="utf-8")
    for item in ("main.cjs", "storage.cjs", "preload.cjs"):
        shutil.copyfile(ROOT / "desktop" / item, app / item)
    # Include the static site and vendor files only. A user's recordings or
    # projects may be alongside a local build and must stay outside the archive.
    site = app / "web"
    site.mkdir()
    for file in web.iterdir():
        if file.suffix in (".html", ".js", ".css", ".svg", ".png", ".webmanifest") and file.is_file():
            shutil.copyfile(file, site / file.name)
    shutil.copytree(web / "vendor", site / "vendor", ignore=shutil.ignore_patterns(
        "*.wav", "*.vmap", "*.mp3", "*.flac", "*.m4a", "*.aiff", "*.ogg", "*.webm", "*.part"))
    return package["version"]


def unpack(archive, target, scratch):
    if target.startswith("darwin-"):
        if sys.platform != "darwin":
            raise ValueError("macOS packaging needs ditto, iconutil and codesign on a Mac.")
        extracted = scratch / "electron"
        subprocess.run(["ditto", "-x", "-k", archive, extracted], check=True)
        bundle = scratch / (NAME + ".app")
        (extracted / "Electron.app").rename(bundle)
        resources = bundle / "Contents/Resources"
        for license_file in ("LICENSE", "LICENSES.chromium.html"):
            if (extracted / license_file).is_file():
                shutil.copyfile(extracted / license_file, resources / license_file)
        return bundle, resources, bundle / "Contents/MacOS/Electron"

    windows = target.startswith("win32-")
    bundle = scratch / NAME
    with zipfile.ZipFile(archive) as source:
        for info in source.infolist():
            file = Path(source.extract(info, bundle))
            if not windows and not info.is_dir():
                # Python ZIP extraction drops execute bits. Never propagate setuid.
                file.chmod(0o755 if (info.external_attr >> 16) & 0o111 else 0o644)
    exe = bundle / ("Voice Map Portable.exe" if windows else "voice-map-portable")
    (bundle / ("electron.exe" if windows else "electron")).rename(exe)
    if not windows:
        exe.chmod(0o755)
        (bundle / "chrome-sandbox").chmod(0o755)
    return bundle, bundle / "resources", exe


def sign_mac(bundle, version):
    plist = bundle / "Contents/Info.plist"
    data = plistlib.loads(plist.read_bytes())
    data.update(CFBundleName=NAME, CFBundleDisplayName=NAME,
                CFBundleIdentifier="io.github.tihulu.voicemap.portable",
                CFBundleVersion=version, CFBundleShortVersionString=version,
                CFBundleIconFile="VoiceMap.icns", LSMinimumSystemVersion="14.0",
                NSMicrophoneUsageDescription="Record a local take for voice mapping and narration.")
    plist.write_bytes(plistlib.dumps(data))
    icons = bundle.parent / "VoiceMap.iconset"
    icons.mkdir()
    subprocess.run(["xcrun", "swift", ROOT / "packaging/icon.swift", icons], check=True)
    subprocess.run(["iconutil", "-c", "icns", icons, "-o",
                    bundle / "Contents/Resources/VoiceMap.icns"], check=True)
    subprocess.run(["codesign", "--force", "--deep", "--sign", "-", bundle], check=True)
    subprocess.run(["codesign", "--verify", "--deep", "--strict", bundle], check=True)


def compress(bundle, target, base):
    if target.startswith("darwin-"):
        result = Path(str(base) + ".zip")
        subprocess.run(["ditto", "-c", "-k", "--keepParent", bundle, result], check=True)
    elif target.startswith("win32-"):
        result = Path(shutil.make_archive(str(base), "zip", str(bundle.parent), bundle.name))
    else:
        result = Path(str(base) + ".tar.gz")
        with tarfile.open(result, "w:gz", compresslevel=5) as tar:
            tar.add(bundle, arcname=bundle.name)
    return result


def build(target, web, smoke=False):
    if smoke and target != host():
        raise ValueError("Run a smoke test on a matching OS and CPU.")
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    archive = runtime(target)
    with tempfile.TemporaryDirectory(dir=dist) as temp:
        scratch = Path(temp)
        bundle, resources, exe = unpack(archive, target, scratch)
        version = stage(resources, web)
        if target.startswith("darwin-"):
            sign_mac(bundle, version)
        if smoke:
            args = [exe, "--studio-smoke-test", "--user-data-dir=" + str(scratch / "profile")]
            if sys.platform == "linux" and os.environ.get("GITHUB_ACTIONS") == "true":
                args = ["xvfb-run", "-a", *args, "--no-sandbox"]
            subprocess.run(args, timeout=100, check=True)
        label = target.replace("win32", "windows").replace("darwin", "macos")
        result = compress(bundle, target, scratch / f"Voice-Map-Portable-{version}-{label}")
        return result.replace(dist / result.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", choices=PLATFORMS, default=host())
    parser.add_argument("--web", type=Path, default=ROOT / "target/web")
    parser.add_argument("--smoke", action="store_true", help="Launch the staged mixer before packaging.")
    options = parser.parse_args()
    print(build(options.target, options.web.resolve(), options.smoke))
