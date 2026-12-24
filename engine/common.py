"""Small shared utilities for local jobs. Audio stays on the machine."""

import errno
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

DATA = Path(os.environ["VM_DATA"]).resolve()
ASSETS = DATA / "assets"
MODELS = DATA / "models"
ROOT = Path(__file__).resolve().parent
APPLIO_REV = "ae5752968286e8982dacbaeb3539915091e84ecd"
APPLIO = ASSETS / ("Applio-" + APPLIO_REV)
BINARY = os.environ.get("VM_EXE", "voice-map")


def status(message):
    print("VM " + str(message), flush=True)


def result(**values):
    print("VM_RESULT " + json.dumps(values, ensure_ascii=False), flush=True)


def digest(path):
    with open(path, "rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def key(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()[:16]


def fetch(url, dest, expected=None, limit=None):
    if dest.is_file() and (expected is None or digest(dest) == expected):
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        pending = Path(tmp) / "download"
        cmd = [
            "curl",
            "--fail",
            "--location",
            "--silent",
            "--show-error",
            "--retry",
            "2",
            "--connect-timeout",
            "20",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
        ]
        if limit:
            cmd.extend(["--max-filesize", str(limit)])
        subprocess.run([*cmd, "--output", str(pending), url], check=True)
        if expected and digest(pending) != expected:
            raise ValueError("The downloaded file failed its checksum. Please retry.")
        os.replace(pending, dest)
    return dest


def paths(items):
    return [Path(p).expanduser().resolve(strict=True) for p in items]


def workspace(args):
    p = Path(args["project"]).expanduser().resolve()
    p.mkdir(parents=True, exist_ok=True)
    return p


def publish_folder(stage, destination):
    """Publish a complete content-addressed folder; another session may finish first."""
    try:
        stage.rename(destination)
    except OSError as exc:
        if exc.errno not in (errno.EEXIST, errno.ENOTEMPTY) or not destination.is_dir():
            raise


def ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()


def decode(source, dest, rate):
    if dest.is_file():
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        pending = Path(tmp) / "sound.wav"
        subprocess.run(
            [
                ffmpeg(),
                "-nostdin",
                "-v",
                "error",
                "-i",
                str(source),
                "-map",
                "0:a:0",
                "-vn",
                "-ac",
                "1",
                "-ar",
                str(rate),
                "-c:a",
                "pcm_s16le",
                str(pending),
            ],
            check=True,
        )
        os.replace(pending, dest)
    return dest


def atomic_json(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        "w", dir=path.parent, delete=False, encoding="utf-8"
    ) as file:
        json.dump(obj, file, ensure_ascii=False, indent=2)
    os.replace(file.name, path)
