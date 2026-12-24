"""Offline native library checks. Optionally pass the built voice-map binary."""

import hashlib
import json
import os
from pathlib import Path
import pickle
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from zipfile import ZipFile

ENGINE = Path(__file__).resolve().parents[1] / "engine"
sys.path.insert(0, str(ENGINE))

# Distribution Python on older CI hosts predates the packaged 3.11+ worker.
if not hasattr(hashlib, "file_digest"):
    hashlib.file_digest = lambda stream, algorithm: hashlib.new(algorithm, stream.read())

if sys.argv[1:] == ["--worker"]:
    import catalog

    assert os.environ["VM_MODEL_ID"]
    catalog.local(json.load(sys.stdin))
    sys.exit(0)


def rejected(func, *args):
    try:
        func(*args)
    except (ValueError, OSError):
        return
    raise AssertionError(f"Unexpectedly accepted {args}")


def native(binary, home, root, weight, index, voice):
    # Exercise the actual native job and library routes with no runtime download.
    runtime = home / "engine"
    runtime.mkdir()
    (runtime / "runtime.sh").write_text('exec "$TEST_PYTHON" "$TEST_FILE" --worker\n')
    env = dict(os.environ, VM_ENGINE=str(runtime), TEST_PYTHON=sys.executable,
               TEST_FILE=str(Path(__file__).resolve()))
    proc = subprocess.Popen([binary, "--headless"], env=env, stdout=subprocess.PIPE, text=True)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        url, token = proc.stdout.readline().strip().split("#")

        def api(path, body=None):
            data = None if body is None else json.dumps(body).encode()
            request = urllib.request.Request(
                url + "api/" + path, data=data, headers={"X-Voice-Map": token}
            )
            with opener.open(request, timeout=5) as response:
                return json.load(response)

        assert api("session")["modelHome"] == str(root)
        assert api("session")["models"] == [voice]
        api("save", {"local": True})
        assert (home / "session.json").exists() and not (root / "session.json").exists()
        shutil.rmtree(root / "models" / voice["id"])
        api("job", {"action": "import", "weight": str(weight), "index": str(index)})
        for _ in range(150):
            job = api("status")
            if job["phase"] != "running":
                break
            time.sleep(0.05)
        assert job["phase"] == "done", job
        assert api("session")["models"] == [voice]
        moved = root.rename(home.parent / "removed")
        for path, body in (("session", None), ("job", {"action": "import"})):
            try:
                api(path, body)
            except urllib.error.HTTPError as error:
                assert error.code == 400 and "Reconnect" in json.load(error)["error"]
            else:
                raise AssertionError("Disconnected storage was accepted")
        assert not root.exists()
        moved.rename(root)
    finally:
        proc.terminate()
        proc.wait(timeout=10)


with tempfile.TemporaryDirectory() as work:
    base = Path(work).resolve()
    home = base / "Local"
    root = base / "External disk" / "Voice Map Models"
    home.mkdir()
    root.mkdir(parents=True)
    os.environ.update(VM_DATA=str(home), VM_MODEL_HOME=str(root))
    os.environ.pop("VM_MODEL_ID", None)
    import common
    import catalog
    import assets
    import studio_assets

    assert common.APPLIO.is_relative_to(home)
    assert studio_assets.ROOT == root / "assets" / "production"
    assert all(p.parent == root / "assets" / "sherpa" for p in assets.sherpa_paths())
    common.model_dir(studio_assets.ROOT, create=True)
    studio_assets.DENOISE.write_bytes(b"fixture")
    assert common.fetch("offline", studio_assets.DENOISE, common.digest(studio_assets.DENOISE))
    studio_assets.DENOISE.unlink()
    studio_assets.DENOISE.symlink_to(home / "missing")
    rejected(common.fetch, "offline", studio_assets.DENOISE)
    studio_assets.DENOISE.unlink()

    # A pickle header fixture for the non-executing importer, no inference.
    weight = base / "Sample.pth"
    index = base / "Sample.index"
    with ZipFile(weight, "w") as archive:
        archive.writestr("voice/data.pkl", pickle.dumps(
            {"weight": {"emb_g.weight": 0}, "config": []}, protocol=4
        ))
    index.write_bytes(b"index")
    voice = catalog.add_model(weight, index)
    ident = voice["id"]
    folder = root / "models" / ident
    assert (folder / "voice.pth").read_bytes() == weight.read_bytes()
    assert catalog.verify_model(ident) == catalog.add_model(weight, index) == voice
    assert not (home / "models").exists()
    rejected(catalog.verify_model, "../" + ident)

    entry = folder / "model.json"
    entry.write_text(json.dumps({**voice, "id": "../fake"}))
    rejected(catalog.add_model, weight, index)
    entry.write_text(json.dumps(voice))
    saved = folder / "voice.pth"
    saved.write_bytes(b"invalid")
    rejected(catalog.verify_model, ident)
    saved.unlink()
    saved.symlink_to(weight)
    rejected(catalog.verify_model, ident)
    saved.unlink()
    shutil.copyfile(weight, saved)
    (folder / "voice.index").write_bytes(b"changed")
    rejected(catalog.verify_model, ident)
    shutil.copyfile(index, folder / "voice.index")
    fake = root / "models" / ("a" * 16)
    shutil.copytree(folder, fake)
    (root / "models" / ("b" * 16)).symlink_to(folder)
    rejected(catalog.verify_model, "b" * 16)
    if len(sys.argv) > 1:
        native(str(Path(sys.argv[1]).resolve()), home, root, weight, index, voice)

    moved = root.rename(base / "unplugged")
    rejected(catalog.add_model, weight, index)
    assert not root.exists() and not (home / "models").exists()
    root.mkdir()
    rejected(catalog.add_model, weight, index)
    assert not list(root.iterdir())
    root.rmdir()
    root.symlink_to(moved)
    rejected(catalog.add_model, weight, index)
    root.unlink()
    env = dict(os.environ, PYTHONPATH=str(ENGINE))
    del env["VM_MODEL_HOME"]
    subprocess.run([sys.executable, "-c",
                    "from common import *; assert MODELS == DATA/'models' and ASSETS == DATA/'assets'"],
                   check=True, env=env)

print("Passed external voice library, cache reuse, damage and detachment checks.")
