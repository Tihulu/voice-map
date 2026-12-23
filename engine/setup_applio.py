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
    adjusted = source.replace(needle, 'num_workers=0 if device.type == "cpu" else (2 if device.type == "mps" else 4),')
    adjusted = adjusted.replace('persistent_workers=True,', 'persistent_workers=device.type != "cpu",')
    adjusted = adjusted.replace('prefetch_factor=2 if device.type == "mps" else 8,',
                                'prefetch_factor=None if device.type == "cpu" else (2 if device.type == "mps" else 8),')
    with tempfile.NamedTemporaryFile("w", dir=trainer.parent, delete=False, encoding="utf-8") as out:
        out.write(adjusted)
    Path(out.name).replace(trainer)
