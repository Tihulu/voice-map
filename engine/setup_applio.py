"""Install the upstream RVC engine at the commit tested by this application."""

import tempfile
from pathlib import Path
from zipfile import ZipFile
from common import APPLIO, APPLIO_REV, ASSETS, fetch

if not (APPLIO / "core.py").is_file():
    ASSETS.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ASSETS) as tmp:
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
                    raise ValueError("Geçersiz kaynak arşivi.")
            z.extractall(base)
        (base / APPLIO.name).rename(APPLIO)

# CPU-only training uses one reader to avoid multiplying RAM for small datasets.
# Keep the upstream CUDA and Metal data-prefetch settings.
trainer = APPLIO / "rvc/train/train.py"
source = trainer.read_text(encoding="utf-8")
needle = 'num_workers=2 if device.type == "mps" else 4,'
if needle in source:
    adjusted = source.replace(
        needle,
        'num_workers=0 if device.type == "cpu" else (2 if device.type == "mps" else 4),',
    )
    adjusted = adjusted.replace(
        "persistent_workers=True,", 'persistent_workers=device.type != "cpu",'
    )
    adjusted = adjusted.replace(
        'prefetch_factor=2 if device.type == "mps" else 8,',
        'prefetch_factor=None if device.type == "cpu" else (2 if device.type == "mps" else 8),',
    )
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

# CPU export should not hold a full utterance of validation activations beside
# the Adam states. Mel and loss summaries are still recorded each epoch.
source = trainer.read_text(encoding="utf-8")
needle = (
    "        if epoch % save_every_epoch == 0:\n            with torch.amp.autocast("
)
if needle in source:
    new = '        if device.type != "cpu" and epoch % save_every_epoch == 0:\n            with torch.amp.autocast('
    with tempfile.NamedTemporaryFile(
        "w", dir=trainer.parent, delete=False, encoding="utf-8"
    ) as out:
        out.write(source.replace(needle, new, 1))
    Path(out.name).replace(trainer)
