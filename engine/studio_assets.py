"""Download only the fixed public weights required by the selected studio task."""

import os
import shutil
import tarfile
import tempfile
from pathlib import Path
from market_data import ACE_REPO, ACE_REV, GGUF_FILES, NARRATORS
from common import ASSETS, EXTERNAL, fetch, model_dir, model_file, status

ROOT = ASSETS / "production"
ACE = model_dir(ROOT / "ace-step")
SONG_PLANNER = "acestep-5Hz-lm-0.6B-Q8_0"
TRACKS = (
    "vocals",
    "backing_vocals",
    "drums",
    "bass",
    "guitar",
    "keyboard",
    "percussion",
    "strings",
    "synth",
    "brass",
    "woodwinds",
    "fx",
)
SHARED = ("Qwen3-Embedding-0.6B-Q8_0", "vae-BF16")
DEFAULT_SYNTH = {"compose": "acestep-v15-turbo-Q4_K_M", "edit": "acestep-v15-base-Q4_K_M"}
SHERPA = "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
CEM_URL = (
    "https://huggingface.co/dcx514ai/piper-tr-turkish-tts-high/resolve/"
    "3e5aedb158846c9fd8f1f0f11d160b800e90328f/"
)
VOICES = {key: (voice, sha) for key, (voice, _, _, sha) in NARRATORS.items()}
DENOISE = model_file(ROOT / "gtcrn.onnx")
UVR = model_file(ROOT / "uvr.onnx")


def narrator_folder(voice):
    folder = model_dir(ROOT / ("vits-piper-" + voice))
    if EXTERNAL and folder.is_dir():
        for item in folder.rglob("*"):
            if item.is_symlink() or not (item.is_dir() or item.is_file()):
                raise ValueError("Invalid entry in the narration model folder.")
    return folder


def music_spec(name):
    """Derive the permitted use from a trusted filename, never from a UI label."""
    if not isinstance(name, str) or name not in GGUF_FILES:
        raise ValueError("Choose a supported ACE-Step model from AI Market.")
    stem, precision = name.rsplit("-", 1)
    if name in SHARED:
        return "shared", stem, precision, None
    if stem.startswith("acestep-5Hz-lm-"):
        return "planner", stem.removeprefix("acestep-5Hz-lm-"), precision, None
    variant = stem.removeprefix("acestep-v15-")
    return ("edit" if variant == "base" else "compose", variant, precision,
            50 if variant in ("base", "sft") else 8)


def music_selection(mode, synth=None, planner=None):
    """Resolve the same names for the downloader and the offline renderer."""
    role = "compose" if mode == "compose" else "edit"
    synth = synth or DEFAULT_SYNTH[role]
    planner = planner or SONG_PLANNER
    if music_spec(synth)[0] != role or music_spec(planner)[0] != "planner":
        raise ValueError("Choose a music model for this operation and a compatible lyric planner.")
    return synth, planner


def fetch_music(name):
    music_spec(name)
    size, sha = GGUF_FILES[name]
    status("Verifying " + name)
    filename = name + ".gguf"
    return fetch(
        f"https://huggingface.co/{ACE_REPO}/resolve/{ACE_REV}/{filename}",
        ACE / filename, sha, limit=size, report=True,
    )


def prepare(action, narrator=None):
    model_dir(ROOT, create=True)
    if action == "isolate":
        fetch(
            SHERPA + "source-separation-models/UVR-MDX-NET-Voc_FT.onnx",
            UVR,
            "e411182ce2c53541fefdcc99a8f46f2fe03978eb22038b9497c1d9d95a00fad4",
        )
    elif action == "clean":
        fetch(
            SHERPA + "speech-enhancement-models/gtcrn_simple.onnx",
            DENOISE,
            "e77603ac0c23dac3227dd2d7135b3a585cbee2679048aecfa886657d3ae1b534",
        )
    elif action == "narrate":
        narrator = narrator or os.environ.get("VM_NARRATOR", "en")
        voice, sha = VOICES[narrator]
        if voice == "tr_TR-cem-high":
            dest = narrator_folder(voice)
            status("Verifying Turkish · Cem")
            fetch(CEM_URL + "last.onnx.json", dest / (voice + ".onnx.json"),
                  "d08d74c70c60d35d5c9ca54d867636815909fbf974b969f320aaa66027b5eafe",
                  limit=1024 * 1024)
            fetch(CEM_URL + "last.onnx", dest / (voice + ".onnx"), sha, limit=85000000)
            return
        folder = "vits-piper-" + voice
        if (narrator_folder(voice) / (voice + ".onnx")).is_file():
            return
        archive = fetch(
            SHERPA + "tts-models/" + folder + ".tar.bz2",
            ROOT / (folder + ".tar.bz2"),
            sha, limit=NARRATORS[narrator][2],
        )
        with (
            tempfile.TemporaryDirectory(dir=ROOT) as temp,
            tarfile.open(archive, "r:bz2") as arc,
        ):
            for m in arc:
                path = Path(m.name)
                if (
                    path.is_absolute()
                    or ".." in path.parts
                    or not path.parts
                    or path.parts[0] != folder
                ):
                    raise ValueError("Invalid voice archive path.")
                out = Path(temp) / path
                if m.isdir():
                    model_dir(out, create=True)
                elif m.isfile():
                    model_dir(out.parent, create=True)
                    with arc.extractfile(m) as src, out.open("wb") as dst:
                        shutil.copyfileobj(src, dst)
            (Path(temp) / folder).rename(ROOT / folder)
    elif action == "music":
        variant = os.environ.get("VM_MUSIC_VARIANT", "turbo")
        if variant not in ("turbo", "base"):
            raise ValueError("Unknown synthesis model.")
        synth, planner = music_selection(
            "compose" if variant == "turbo" else "edit",
            os.environ.get("VM_MUSIC_MODEL"), os.environ.get("VM_MUSIC_PLANNER"),
        )
        for name in (*SHARED, synth):
            fetch_music(name)
        if os.environ.get("VM_MUSIC_LYRICS") == "1":
            fetch_music(planner)
