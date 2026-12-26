"""Offline package checks using small, synthetic archives instead of executables."""
import importlib.util
import json
import tarfile
import tempfile
import zipfile
from pathlib import Path
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("portable", root / "packaging/build-portable.py")
pkg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pkg)
assert len({pkg.pin(target)[1] for target in pkg.PLATFORMS}) == 1
assert len({pkg.pin(target)[2] for target in pkg.PLATFORMS}) == 6

with tempfile.TemporaryDirectory() as tmp:
    base = Path(tmp)
    with patch.dict(pkg.os.environ, {"VM_ELECTRON_CACHE": str(base)}):
        with patch.object(pkg.subprocess, "run") as download:
            download.side_effect = lambda cmd, **kw: Path(cmd[-1]).write_bytes(b"bad")
            try:
                pkg.runtime("win32-x64")
                raise AssertionError("Invalid archive was accepted")
            except ValueError as exc:
                assert "checksum" in str(exc)
            assert not (base / pkg.pin("win32-x64")[0]).exists()
    web = base / "web"
    web.mkdir()
    for name in ("studio.js", "manifest.webmanifest", "index.html", "icon-512.png"):
        (web / name).write_bytes((root / "web" / name).read_bytes())
    (web / "vendor").mkdir()
    (web / "private.vmap").write_bytes(b"private session")
    for name in ("studio-dsp.wasm", "ort.wasm.min.mjs", "icons.js",
                 "ort-wasm-simd-threaded.wasm", "OPEN-SOURCE-NOTICES.txt"):
        (web / "vendor" / name).write_bytes(b"fixture")
    for target in pkg.PLATFORMS:
        if target.startswith("darwin"):
            continue  # ditto, Swift and ad hoc signing run on macOS in CI.
        scratch = base / target
        scratch.mkdir()
        windows = target.startswith("win32")
        archive = scratch / pkg.pin(target)[0]
        with zipfile.ZipFile(archive, "w") as out:
            out.writestr("resources/default_app.asar", b"default")
            out.writestr("electron.exe" if windows else "electron", b"fixture")
            out.writestr("LICENSE", b"notice")
            if not windows:
                out.writestr("chrome-sandbox", b"fixture")
        bundle, resources, exe = pkg.unpack(archive, target, scratch)
        version = pkg.stage(resources, web)
        assert version and exe.is_file() and (bundle / "LICENSE").is_file()
        assert not (resources / "default_app.asar").exists()
        app = resources / "app"
        assert not (app / "web/private.vmap").exists()
        package = json.loads((app / "package.json").read_text())
        assert package["edition"] == "portable" and (app / package["main"]).is_file()
        assert {file.name for file in app.glob("*.cjs")} == {"main.cjs", "preload.cjs", "storage.cjs"}
        result = pkg.compress(bundle, target, scratch / "test")
        name = f"{pkg.NAME}/{exe.name}"
        if windows:
            with zipfile.ZipFile(result) as z:
                assert z.read(name) == b"fixture" and z.testzip() is None
        else:
            with tarfile.open(result) as t:
                assert t.getmember(name).mode == 0o755
                assert t.getmember(f"{pkg.NAME}/chrome-sandbox").mode == 0o755
        print("PASS ·", target, "archive layout, licenses and editor-only files")
