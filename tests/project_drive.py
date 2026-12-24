"""A selected output drive is never silently recreated or replaced by another volume."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))


def refused(fn):
    try:
        fn()
    except (ValueError, OSError):
        return
    raise AssertionError("A disconnected or substituted project folder was accepted")


def check_native(binary, base):
    home = base / "Local"
    env = dict(os.environ, VM_DATA=str(home))
    proc = subprocess.Popen([binary, "--headless"], env=env, stdout=subprocess.PIPE, text=True)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        url, token = proc.stdout.readline().strip().split("#")

        def post(path, body, **headers):
            if isinstance(body, dict):
                body = json.dumps(body).encode()
            request = urllib.request.Request(url + "api/" + path, data=body,
                headers={"X-Voice-Map":token, **headers})
            with opener.open(request,timeout=10) as response:
                return json.load(response)

        drive = base / "Kayıtlar SSD"
        drive.mkdir()
        target = post("project", dict(project=str(drive)))
        assert target["project"] == str(drive)
        identity = target["projectId"]
        assert str(uuid.UUID(identity)) == identity
        assert target == post("project", target)
        def save():
            return post("arrangement", b"VMSTUDIO1\nfixture", **{
                "X-Project":urllib.parse.quote(str(drive)), "X-Project-Id":identity,
                "X-Project-File":"Project.vmap"})
        assert Path(save()["path"]).parent == drive
        assert Path(save()["path"]).name == "Project (2).vmap"
        def write_text(body="İzmir — söz taslağı".encode(), name="Lyrics.txt"):
            return post("arrangement", body, **{
                "X-Project":urllib.parse.quote(str(drive)), "X-Project-Id":identity,
                "X-Project-File":name})
        assert Path(write_text()["path"]).read_text(encoding="utf-8") == "İzmir — söz taslağı"
        assert Path(write_text()["path"]).name == "Lyrics (2).txt"
        for data, name in [(b" ", "Lyrics.txt"), (b"x", "extra.txt"), (b"\xff", "Lyrics.txt"),
                           (b"a"*12001, "Lyrics.txt"), (b"A\x00", "Lyrics.txt")]:
            try:
                write_text(data, name)
            except urllib.error.HTTPError as error:
                assert error.code == 400
            else:
                raise AssertionError("Invalid text file was accepted")
        assert len(list(drive.glob("*.txt"))) == 2
        disconnected = drive.rename(base / "offline")
        for missing in (True,False):
            if not missing:
                drive.mkdir()
                (drive/".voice-map-folder-id").write_text(str(uuid.uuid4()))
            for request in (save, write_text, lambda: post("project",target),
                            lambda: post("job",dict(action="recipe",goal="vocals",**target))):
                try:
                    request()
                except urllib.error.HTTPError as error:
                    assert error.code == 400 and "Reconnect" in json.load(error)["error"]
                else:
                    raise AssertionError("Missing drive accepted by native engine")
            assert drive.exists() != missing
            assert not list(drive.glob("*.vmap"))
        assert not (home / "Projects").exists()
        assert len(list(disconnected.glob("*.vmap"))) == 2
    finally:
        proc.terminate()
        proc.wait(timeout=10)


with tempfile.TemporaryDirectory() as root:
    base = Path(root).resolve()
    drive = base / "External drive"
    drive.mkdir()
    marker = drive / ".voice-map-folder-id"
    identity = str(uuid.uuid4())
    marker.write_text(identity)
    stat = drive.stat()
    with patch.dict(os.environ, VM_DATA=str(base), VM_PROJECT_PATH=str(drive),
                    VM_PROJECT_ID=identity, VM_PROJECT_DEVICE=f"{stat.st_dev}:{stat.st_ino}"):
        from common import workspace
        args = {"project": str(drive)}
        assert workspace(args) == drive
        marker.write_text(str(uuid.uuid4()))
        refused(lambda:workspace(args))
        marker.unlink()
        (base/"impostor").write_text(identity)
        marker.symlink_to(base/"impostor")
        refused(lambda:workspace(args))
        drive.rename(base/"removed")
        refused(lambda:workspace(args))
        assert not drive.exists()
        drive.mkdir()
        marker.write_text(identity)
        refused(lambda:workspace(args))
    if sys.argv[1:]:
        check_native(sys.argv[1],base)
print("PASS · project drive identity, disconnect and same-path substitution")
