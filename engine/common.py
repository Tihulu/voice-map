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
EXTERNAL = "VM_MODEL_HOME" in os.environ
MODEL_HOME = Path(os.environ["VM_MODEL_HOME"]) if EXTERNAL else DATA
ASSETS = MODEL_HOME / "assets"
MODELS = MODEL_HOME / "models"
ROOT = Path(__file__).resolve().parent
APPLIO_REV = "ae5752968286e8982dacbaeb3539915091e84ecd"
# Applio includes executable Python. Never import it from removable storage.
APPLIO = DATA / "assets" / ("Applio-" + APPLIO_REV)
BINARY = os.environ.get("VM_EXE", "voice-map")


def check_model_home(expected):
    stat = MODEL_HOME.stat()
    identity = f"{stat.st_dev}:{stat.st_ino}"
    if (
        not MODEL_HOME.is_absolute()
        or MODEL_HOME.parent == MODEL_HOME
        or MODEL_HOME.resolve(strict=True) != MODEL_HOME
        or not MODEL_HOME.is_dir()
        or not stat.st_mode & 0o222
        or not os.access(MODEL_HOME, os.R_OK | os.W_OK | os.X_OK)
        or (expected is not None and expected != identity)
    ):
        raise ValueError("Reconnect the selected model drive or choose a new folder.")
    return identity


MODEL_ID = check_model_home(os.getenv("VM_MODEL_ID")) if EXTERNAL else None


def model_dir(folder, create=False):
    """Create only descendants, never the chosen folder or a missing mount."""
    if EXTERNAL and folder.is_relative_to(MODEL_HOME):
        check_model_home(MODEL_ID)
        current = MODEL_HOME
        for part in folder.relative_to(MODEL_HOME).parts:
            current /= part
            if part == ".." or current.is_symlink():
                raise ValueError("Model folders must not contain symbolic links.")
            if create:
                current.mkdir(exist_ok=True)
            if current.exists() and not current.is_dir():
                raise ValueError("Invalid model folder.")
    elif create:
        folder.mkdir(parents=True, exist_ok=True)
    return folder


def model_file(path):
    if EXTERNAL and path.is_relative_to(MODEL_HOME):
        model_dir(path.parent)
        if path.is_symlink() or (path.exists() and not path.is_file()):
            raise ValueError("Expected a regular model file without symbolic links.")
    return path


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


def _download_with_progress(command, pending, total):
    """Report large transfers from the private staging file, not curl output."""
    process = subprocess.Popen(command)
    previous = -1
    try:
        while True:
            try:
                code = process.wait(timeout=1.5)
                if code:
                    raise subprocess.CalledProcessError(code, command)
                return
            except subprocess.TimeoutExpired:
                try:
                    count = pending.stat().st_size
                except FileNotFoundError:
                    continue
                percent = min(99, 100 * count // total)
                if percent != previous:
                    status(f"Downloading · {percent}% · {count / 1e6:.0f} of {total / 1e6:.0f} MB")
                    previous = percent
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


def fetch(url, dest, expected=None, limit=None, report=False):
    model_file(dest)
    if dest.is_file() and (expected is None or digest(dest) == expected):
        return dest
    model_dir(dest.parent, create=True)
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
        cmd += ["--output", str(pending), url]
        if report and limit and limit > 1024**2:
            _download_with_progress(cmd, pending, limit)
            status("Checking SHA-256 · " + dest.name)
        else:
            subprocess.run(cmd, check=True)
        if expected and digest(pending) != expected:
            raise ValueError("The downloaded file failed its checksum. Please retry.")
        os.replace(pending, model_file(dest))
    return dest


def paths(items):
    return [Path(p).expanduser().resolve(strict=True) for p in items]


def check_project(p):
    """Revalidate the selected drive after queueing and between native stages."""
    root = os.getenv("VM_PROJECT_PATH")
    if not root:
        return
    error = "Reconnect the selected project drive or choose a project folder again."
    try:
        info = p.stat()
        if (str(p) != root or not p.is_dir() or p.resolve(strict=True) != p
                or f"{info.st_dev}:{info.st_ino}" != os.getenv("VM_PROJECT_DEVICE")):
            raise ValueError(error)
        expected = os.getenv("VM_PROJECT_ID")
        if expected:
            marker = p / ".voice-map-folder-id"
            if marker.is_symlink() or not marker.is_file() or marker.stat().st_size != 36:
                raise ValueError(error)
            with marker.open("rb") as file:
                if file.read(37) != expected.encode("ascii"):
                    raise ValueError(error)
    except OSError as exc:
        raise ValueError(error) from exc


def workspace(args):
    p = Path(args["project"]).expanduser().resolve()
    if os.getenv("VM_PROJECT_PATH"):
        check_project(p)
    else:
        # Standalone CLI callers can still ask for a new project directory.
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
    model_dir(path.parent, create=True)
    with tempfile.NamedTemporaryFile(
        "w", dir=path.parent, delete=False, encoding="utf-8"
    ) as file:
        json.dump(obj, file, ensure_ascii=False, indent=2)
    os.replace(file.name, path)
