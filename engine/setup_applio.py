"""Install the upstream RVC engine at the commit tested by this application."""

import tempfile
from pathlib import Path
from zipfile import ZipFile
from common import APPLIO, APPLIO_REV, fetch

if not (APPLIO / "core.py").is_file():
    APPLIO.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=APPLIO.parent) as tmp:
        base = Path(tmp)
        arc = fetch(
            f"https://codeload.github.com/IAHispano/Applio/zip/{APPLIO_REV}",
            base / "upstream.zip",
            "a9d1a4a3b4bcfae060a11da65a3405e8283dac49f2e5c97385ed083c470cc744",
        )
        with ZipFile(arc) as z:
            for info in z.infolist():
                path = Path(info.filename)
                if (
                    path.is_absolute()
                    or ".." in path.parts
                    or path.parts[0] != APPLIO.name
                ):
                    raise ValueError("Invalid source archive.")
            z.extractall(base)
        (base / APPLIO.name).rename(APPLIO)

# Host-side readers share memory with Metal. The accelerator and the trainer
# can use the unified memory that would otherwise hold two extra Python workers.
trainer = APPLIO / "rvc/train/train.py"
source = trainer.read_text(encoding="utf-8")
adjusted = source
for old in (
    'num_workers=2 if device.type == "mps" else 4,',
    'num_workers=0 if device.type == "cpu" else (2 if device.type == "mps" else 4),',
):
    adjusted = adjusted.replace(old, 'num_workers=4 if device.type == "cuda" else 0,')
for old in ("persistent_workers=True,", 'persistent_workers=device.type != "cpu",'):
    adjusted = adjusted.replace(old, 'persistent_workers=device.type == "cuda",')
for old in (
    'prefetch_factor=2 if device.type == "mps" else 8,',
    'prefetch_factor=None if device.type == "cpu" else (2 if device.type == "mps" else 8),',
):
    adjusted = adjusted.replace(
        old, 'prefetch_factor=8 if device.type == "cuda" else None,'
    )
if adjusted != source:
    with tempfile.NamedTemporaryFile(
        "w", dir=trainer.parent, delete=False, encoding="utf-8"
    ) as out:
        out.write(adjusted)
    Path(out.name).replace(trainer)

# On a single device the outer train.py already is a supervised job process.
# Running the rank directly avoids a duplicate interpreter and model imports.
source = trainer.read_text(encoding="utf-8")
needle = "        children = []\n        pid_data ="
if needle in source and "if n_gpus == 1:  # Voice Map" not in source:
    replacement = (
        "        if n_gpus == 1:  # Voice Map single-device process\n"
        "            return run(0, 1, experiment_dir, pretrainG, pretrainD, total_epoch,\n"
        "                       save_every_weights, config, device, gpus[0])\n" + needle
    )
    with tempfile.NamedTemporaryFile(
        "w", dir=trainer.parent, delete=False, encoding="utf-8"
    ) as out:
        out.write(source.replace(needle, replacement, 1))
    Path(out.name).replace(trainer)

# CPU and unified-memory trainers keep their optimizer and model in memory.
# Skip the additional TensorBoard audio pass there; mel and loss are still logged.
source = trainer.read_text(encoding="utf-8")
source = source.replace(
    'if device.type != "cpu" and epoch % save_every_epoch == 0:',
    "if epoch % save_every_epoch == 0:",
)
needle = (
    "        if epoch % save_every_epoch == 0:\n            with torch.amp.autocast("
)
if needle in source:
    new = '        if device.type == "cuda" and epoch % save_every_epoch == 0:\n            with torch.amp.autocast('
    with tempfile.NamedTemporaryFile(
        "w", dir=trainer.parent, delete=False, encoding="utf-8"
    ) as out:
        out.write(source.replace(needle, new, 1))
    Path(out.name).replace(trainer)

# The macOS wheels for FAISS and PyTorch bundle different OpenMP runtimes.
# Give the voice index its own process and transfer feature matrices over pipes.
import sys

if sys.platform == "darwin":
    pipeline = APPLIO / "rvc/infer/pipeline.py"
    source = pipeline.read_text(encoding="utf-8")
    if "import vm_faiss_proxy as faiss" not in source:
        adjusted = source.replace(
            "import faiss\n", "import vm_faiss_proxy as faiss\n"
        ).replace("big_npy = index.reconstruct_n(0, index.ntotal)", "big_npy = index")
        start = adjusted.index("        score, ix = index.search(npy, k=8)")
        end = adjusted.index("        # FAISS scores", start)
        adjusted = (
            adjusted[:start] + "        npy = index.retrieve(npy)\n" + adjusted[end:]
        )
        with tempfile.NamedTemporaryFile(
            "w", dir=pipeline.parent, delete=False, encoding="utf-8"
        ) as out:
            out.write(adjusted)
        Path(out.name).replace(pipeline)
