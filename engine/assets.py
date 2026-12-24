"""Provision official model files before opening any user audio."""

import os
import sys
import tarfile
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from common import APPLIO, ASSETS, fetch, model_file, status

BASE = "https://huggingface.co/IAHispano/Applio/resolve/fa013c74c160d5d9964da9b128b0485f3312a105/Resources/"
RESOURCES = [
    ("embedders/contentvec/config.json", "embedders/contentvec/config.json", None),
    (
        "embedders/contentvec/pytorch_model.bin",
        "embedders/contentvec/pytorch_model.bin",
        "d8dd400e054ddf4e6be75dab5a2549db748cc99e756a097c496c099f65a4854e",
    ),
    (
        "predictors/rmvpe.pt",
        "predictors/rmvpe.pt",
        "6d62215f4306e3ca278246188607209f09af3dc77ed4232efdd069798c4ec193",
    ),
    (
        "pretrained_v2/f0D40k.pth",
        "pretraineds/hifi-gan/f0D40k.pth",
        "6b6ab091e70801b28e3f41f335f2fc5f3f35c75b39ae2628d419644ec2b0fa09",
    ),
    (
        "pretrained_v2/f0G40k.pth",
        "pretraineds/hifi-gan/f0G40k.pth",
        "3b2c44035e782c4b14ddc0bede9e2f4a724d025cd073f736d4f43708453adfcb",
    ),
]


SEG_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-reverb-diarization-v1.tar.bz2"
EMB_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34.onnx"


def ensure_rvc(training):
    status("Preparing the RVC speech and pitch models…")

    def get(row):
        src, dest, sha = row
        fetch(BASE + src, APPLIO / "rvc" / "models" / dest, sha)

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(get, RESOURCES if training else RESOURCES[:3]))

    # FCPE ships its trained predictor in its pinned wheel. Applio expects it in this directory.
    import shutil
    from importlib.util import find_spec

    fcpe = APPLIO / "rvc/models/predictors/fcpe.pt"
    if not fcpe.is_file():
        bundled = Path(find_spec("torchfcpe").origin).parent / "assets/fcpe_c_v001.pt"
        with tempfile.TemporaryDirectory(dir=fcpe.parent) as tmp:
            copy = Path(tmp) / "fcpe.pt"
            shutil.copyfile(bundled, copy)
            os.replace(copy, fcpe)


def ensure_sherpa():
    folder = ASSETS / "sherpa"
    seg = model_file(folder / "reverb.onnx")
    if not seg.exists():
        archive = fetch(
            SEG_URL,
            folder / "reverb.tar.bz2",
            "615761e980be1688da0ef81618c056134d63aa55ea0a5f1494c47393b9398eab",
        )
        with (
            tarfile.open(archive, "r:bz2") as z,
            tempfile.NamedTemporaryFile(dir=folder, delete=False) as out,
        ):
            out.write(
                z.extractfile("sherpa-onnx-reverb-diarization-v1/model.onnx").read()
            )
        os.replace(out.name, model_file(seg))
    emb = fetch(
        EMB_URL,
        folder / "embed.onnx",
        "6928c40c3b5c695352998c261cb6f2250c4e52a991e324c0f63c2e10fe7c31f8",
    )
    return seg, emb


def sherpa_paths():
    return (
        model_file(ASSETS / "sherpa/reverb.onnx"),
        model_file(ASSETS / "sherpa/embed.onnx"),
    )


def provision(action):
    if action in ("isolate", "clean", "narrate", "music"):
        from studio_assets import prepare

        prepare(action)
    if action in ("train", "map"):
        ensure_rvc(action == "train")
    if action in ("split", "pixit"):
        ensure_sherpa()
    if action == "pixit":
        from common import DATA
        from separate import pixit

        marker = DATA / "runtime" / "pixit-ami-models-v1.ready"
        if not marker.exists():
            status("Preparing the official PixIT models for first use…")
            pixit(os.environ.get("HF_TOKEN"))
            marker.touch()


if __name__ == "__main__":
    provision(sys.argv[1])
