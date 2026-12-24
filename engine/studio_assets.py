"""Download only the fixed public weights required by the selected studio task."""

import os
import shutil
import tarfile
import tempfile
from pathlib import Path
from common import ASSETS, EXTERNAL, fetch, model_dir, model_file, status

ROOT = ASSETS / "production"
ACE = model_dir(ROOT / "ace-step")
SONG_PLANNER = "acestep-5Hz-lm-0.6B-Q8_0"
SHERPA = "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
CEM_URL = (
    "https://huggingface.co/dcx514ai/piper-tr-turkish-tts-high/resolve/"
    "3e5aedb158846c9fd8f1f0f11d160b800e90328f/"
)
VOICES = {
    "tr-cem": (
        "tr_TR-cem-high",
        "c4090e21a40edddb604eb7bc1083231970a90f24cbee5b0c75c819934c5fd7f4",
    ),
    "en-amy": (
        "en_US-amy-medium",
        "9a5d1fc497f85e8022b785bff5f8105203b1e33099ee6265203efc70b0cb0264",
    ),
    "tr-fahrettin": (
        "tr_TR-fahrettin-medium",
        "2ee3c18b5dc0a5faf913f995b027163befa6e7a6ad2f5c6b8a2e99fe1aad8b6d",
    ),
    "en": (
        "en_US-lessac-medium",
        "9e3febfacf0abf4270172d2958bcec246032b7e88efc2720840cc80c93de334e",
    ),
    "de": (
        "de_DE-thorsten-medium",
        "50487d9c95fdf2191f31d2588569381063ba1591dcd4c7d4bdd30f12b2191714",
    ),
    "tr": (
        "tr_TR-fettah-medium",
        "314a9910616fb17be882c77f0bcf76796a1914d4d606f3c984f9094cb9abf1e5",
    ),
}
GGUF = {
    SONG_PLANNER: "bdaf9e292d4470f31c19cafeaca1b74936a114667e3a85e5d33b65247e9908ec",
    "Qwen3-Embedding-0.6B-Q8_0": "972f23255e46adfe744a0eb9a0039f3c63988f65753b0968d776e8b27168c321",
    "vae-BF16": "0599862ac5d15cd308e1d2e368373aea6c02e25ebd1737ad4a4562a0901b0ef8",
    "acestep-v15-turbo-Q4_K_M": "55b4d8514850f3d0f82536f37e99673aaf48df802b5ae5b153eea32a2e2daa5e",
    "acestep-v15-base-Q4_K_M": "942ec6a7bc11a40809af5f337063f2af2acc63e4fcd4a92b0cb42dc2bc7c41e8",
}
DENOISE = model_file(ROOT / "gtcrn.onnx")
UVR = model_file(ROOT / "uvr.onnx")


def narrator_folder(voice):
    folder = model_dir(ROOT / ("vits-piper-" + voice))
    if EXTERNAL and folder.is_dir():
        for item in folder.rglob("*"):
            if item.is_symlink() or not (item.is_dir() or item.is_file()):
                raise ValueError("Invalid entry in the narration model folder.")
    return folder


def prepare(action):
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
        voice, sha = VOICES[os.environ.get("VM_NARRATOR", "en")]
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
            sha,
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
        for name in (
            "Qwen3-Embedding-0.6B-Q8_0",
            "vae-BF16",
            f"acestep-v15-{variant}-Q4_K_M",
            *((SONG_PLANNER,) if os.environ.get("VM_MUSIC_LYRICS") == "1" else ()),
        ):
            namefile = name + ".gguf"
            status("Preparing " + name)
            fetch(
                "https://huggingface.co/Serveurperso/ACE-Step-1.5-GGUF/resolve/666ac70204440867d8c01ba4b119cc79c95b370a/"
                + namefile,
                ACE / namefile,
                GGUF[name],
            )
