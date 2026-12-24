"""Model catalog, safe downloads and native option routing without inference."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "engine"))
tmp = tempfile.TemporaryDirectory()
root = Path(tmp.name).resolve()
drive = root / "External disk"
drive.mkdir()
os.environ.update(VM_DATA=str(root / "internal"), VM_MODEL_HOME=str(drive))
os.environ.pop("VM_MODEL_ID", None)
import common
import market
import studio_assets as studio
from market_data import ACE_REV, GGUF_FILES, NARRATORS

SFT = "acestep-v15-sft-Q8_0"
PLANNER = "acestep-5Hz-lm-1.7B-Q8_0"
BASE = "acestep-v15-base-Q6_K"


def request(**args):
    with patch.object(market, "result") as send:
        market.market(args)
        send.assert_called_once()
        return send.call_args.kwargs


class Market(unittest.TestCase):
    def test_inventory(self):
        with patch("subprocess.check_output", side_effect=AssertionError("unexpected network")):
            data = request(mode="list")
        self.assertEqual(data["scope"], "catalog")
        self.assertTrue(data["external"])
        ids = [r["id"] for r in data["items"]]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertTrue(set(NARRATORS) | set(GGUF_FILES) | {"gtcrn","uvr","sherpa"} == set(ids))
        self.assertEqual(len(GGUF_FILES), 40)
        self.assertIn("tr-dfki", ids)
        for size, checksum in GGUF_FILES.values():
            self.assertGreater(size, 0)
            self.assertRegex(checksum, r"^[0-9a-f]{64}$")
        for voice, _, _, checksum in NARRATORS.values():
            self.assertRegex(voice, r"^\w+-\w+-(medium|high)$")
            self.assertRegex(checksum, r"^[0-9a-f]{64}$")

    def test_selection(self):
        self.assertEqual(studio.music_selection("compose"),
                         ("acestep-v15-turbo-Q4_K_M", "acestep-5Hz-lm-0.6B-Q8_0"))
        for mode in ("rework", "extend", "layer", "restyle"):
            self.assertEqual(studio.music_selection(mode)[0], "acestep-v15-base-Q4_K_M")
            self.assertEqual(studio.music_selection(mode, BASE)[0], BASE)
            with self.assertRaises(ValueError):
                studio.music_selection(mode, SFT)
        for key in GGUF_FILES:
            role, variant, _, steps = studio.music_spec(key)
            if role == "compose":
                self.assertEqual(studio.music_selection("compose", key, PLANNER), (key, PLANNER))
                self.assertEqual(steps, 50 if variant == "sft" else 8)
            else:
                with self.assertRaises(ValueError):
                    studio.music_selection("compose", key)
        for invalid in ("../model", "https://example.org/a", "file.gguf", PLANNER):
            with self.assertRaises(ValueError):
                studio.music_selection("compose", invalid)
        with self.assertRaises(ValueError):
            studio.music_selection("compose", SFT, SFT)

    def test_download_plan(self):
        with patch.dict(os.environ, VM_MUSIC_MODEL=SFT, VM_MUSIC_PLANNER=PLANNER,
                        VM_MUSIC_VARIANT="turbo", VM_MUSIC_LYRICS="1"):
            with patch.object(studio, "fetch") as fetch:
                studio.prepare("music")
                self.assertEqual(fetch.call_count, 4)
                for call, key in zip(fetch.call_args_list, (*studio.SHARED, SFT, PLANNER)):
                    url, dest, checksum = call.args
                    self.assertIn("/resolve/" + ACE_REV + "/", url)
                    self.assertEqual(dest, drive / "assets/production/ace-step" / (key + ".gguf"))
                    self.assertEqual((call.kwargs["limit"], checksum), GGUF_FILES[key])
            os.environ["VM_MUSIC_LYRICS"] = "0"
            with patch.object(studio, "fetch_music") as fetch:
                studio.prepare("music")
                self.assertEqual([c.args[0] for c in fetch.call_args_list], [*studio.SHARED, SFT])

    def test_request_options(self):
        # Stop at the command boundary. No model or audio file is loaded.
        with patch.dict(sys.modules, {"numpy": ModuleType("numpy"), "soundfile": ModuleType("soundfile")}):
            import production
        with patch.dict(os.environ, VM_MUSIC_BIN=sys.executable), patch.object(
            production, "native_music", side_effect=InterruptedError
        ):
            params = dict(musicModel=SFT, plannerModel=PLANNER, prompt="Routing test")
            with self.assertRaises(InterruptedError):
                production.music(root, params, None)
            req = json.loads((root / "take.json").read_text())
            self.assertEqual(req["synth_model"], SFT + ".gguf")
            self.assertEqual(req["inference_steps"], 50)
            with self.assertRaises(InterruptedError):
                production.music(root, dict(params, lyrics="test", steps=37), None)
            req = json.loads((root / "plan.json").read_text())
            self.assertEqual(req["lm_model"], PLANNER + ".gguf")
            self.assertEqual(req["inference_steps"], 37)

    def test_recipe_routes_selection(self):
        with patch.dict(sys.modules, {"voice_controls": SimpleNamespace(controls=None)}):
            import workflow
        worker = Mock(stdout=['VM_RESULT {"files":["placeholder"]}'])
        worker.wait.return_value = 0
        with patch("subprocess.Popen", return_value=worker) as spawn, patch.object(workflow, "result") as send:
            workflow.run(dict(goal="music", mode="compose", project=str(root),
                              musicModel=SFT, plannerModel=PLANNER, lyrics="test", seed=3))
        env = spawn.call_args.kwargs["env"]
        self.assertEqual((env["VM_MUSIC_MODEL"], env["VM_MUSIC_PLANNER"]), (SFT, PLANNER))
        self.assertEqual(env["VM_MUSIC_LYRICS"], "1")
        params = json.loads(worker.stdin.write.call_args.args[0])
        self.assertEqual((params["musicModel"], params["plannerModel"]), (SFT, PLANNER))
        self.assertEqual(send.call_args.kwargs["recipe"]["musicModel"], SFT)

    def test_transfer_cleanup(self):
        pending = root / "part"
        pending.write_bytes(b"partial")
        proc = Mock()
        proc.wait.side_effect = [subprocess.TimeoutExpired("curl", 1), SystemExit(143), -15]
        proc.poll.return_value = None
        with patch("subprocess.Popen", return_value=proc), patch.object(common, "status") as notify:
            with self.assertRaises(SystemExit):
                common._download_with_progress(["curl"], pending, 14)
            self.assertIn("50%", notify.call_args.args[0])
            proc.kill.assert_called_once()

    def test_verified_install(self):
        # Replace only the manifest data in memory to exercise real atomic
        # download and cache handling using three one-block test files.
        plan = (*studio.SHARED, SFT)
        fixtures = {k: (len(k), hashlib.sha256(k.encode()).hexdigest()) for k in plan}
        def download(cmd, **kwargs):
            destination = Path(cmd[cmd.index("--output") + 1])
            destination.write_bytes(Path(cmd[-1]).stem.encode())
        def entry():
            return next(row for row in market.inventory() if row["id"] == SFT)
        with patch.dict(GGUF_FILES, fixtures), patch("subprocess.run", side_effect=download) as curl:
            self.assertEqual(entry()["downloadBytes"], sum(map(len, plan)))
            self.assertEqual(request(mode="install", modelId=SFT)["installedId"], SFT)
            self.assertEqual(curl.call_count, 3)
            self.assertEqual(entry()["downloadBytes"], 0)
            request(mode="install", modelId=SFT)
            self.assertEqual(curl.call_count, 3)
            chosen = studio.ACE / (SFT + ".gguf")
            chosen.write_bytes(b"partial")
            self.assertEqual(entry()["downloadBytes"], len(SFT))
            with patch("subprocess.run", side_effect=lambda cmd, **kw:
                       Path(cmd[cmd.index("--output") + 1]).write_bytes(b"bad")):
                with self.assertRaisesRegex(ValueError, "checksum"):
                    request(mode="install", modelId=SFT)
            self.assertEqual(chosen.read_bytes(), b"partial")
            for key in plan:
                (studio.ACE / (key + ".gguf")).unlink()

    def test_external_path(self):
        studio.ACE.mkdir(parents=True, exist_ok=True)
        invalid = studio.ACE / (BASE + ".gguf")
        invalid.symlink_to(root / "other")
        try:
            with self.assertRaisesRegex(ValueError, "symbolic"):
                request(mode="install", modelId=BASE)
        finally:
            invalid.unlink()

    def test_search(self):
        hits = [{"id":"a/rvc-voice"}, {"id":"A/rvc-VOICE"}, {"modelId":"b/model"},
                {"id":"../../foo"}, {"id":"a/private", "private":True}, {"id":None}]
        with patch("subprocess.check_output", return_value=json.dumps(hits).encode()) as remote:
            data = request(mode="search", query="SFT Q8")
            self.assertEqual(data["scope"], "online")
            self.assertEqual([r["id"] for r in data["items"]], [SFT, "hub:a/rvc-voice", "hub:b/model"])
            self.assertFalse(any(row["available"] for row in data["items"][1:]))
            self.assertEqual(data["items"][1]["role"], "rvc")
            args = parse_qs(urlparse(remote.call_args.args[0][-1]).query)
            self.assertEqual(args["search"], ["SFT Q8"])
        with patch("subprocess.check_output", side_effect=OSError):
            data = request(mode="search", query="Türkçe")
            self.assertEqual(data["scope"], "catalog")
            self.assertTrue(data["warning"])
            self.assertEqual(len(data["items"]), 4)
        for key in ("../a", "hub:a/rvc-voice", "https://example.org/model"):
            with self.assertRaisesRegex(ValueError, "verified catalog"):
                request(mode="install", modelId=key)

    def test_find_verified_cards(self):
        hits = [{"id":market.CEM_REPO.upper()}, {"id":market.ACE_REPO.lower()}]
        with patch("subprocess.check_output", return_value=json.dumps(hits).encode()):
            def search(query):
                return request(mode="search", query=query)["items"]
            self.assertEqual([r["id"] for r in search(market.CEM_REPO)], ["tr-cem"])
            self.assertEqual([r["id"] for r in search("vokal ayırma")], ["uvr"])
            self.assertEqual([r["id"] for r in search("GÜRÜLTÜ TEMİZLEME")], ["gtcrn"])
            for term in ("şarkı sözü", "SARKI SOZU", "lyrics"):
                found = search(term)
                self.assertEqual({r["role"] for r in found}, {"planner"})
                self.assertIn(PLANNER, [r["id"] for r in found])
            self.assertEqual({r["id"] for r in search(market.ACE_REPO)}, set(GGUF_FILES))


if __name__ == "__main__":
    try:
        unittest.main()
    finally:
        tmp.cleanup()
