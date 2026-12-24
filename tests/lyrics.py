"""Text-only planner contract. No inference, downloads, codes or audio."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
tmp = tempfile.TemporaryDirectory()
root = Path(tmp.name).resolve()
os.environ.update(VM_DATA=str(root), VM_MODEL_HOME=str(root))
os.environ.pop("VM_MODEL_ID", None)
import lyrics

PLANNER = "acestep-5Hz-lm-1.7B-Q8_0"


class Lyrics(unittest.TestCase):
    def test_request(self):
        for language in ("Turkish", "Türkçe", "tr", "tr-TR"):
            data = lyrics.request_for(dict(
                topic="İzmir", language=language, lm_mode="generate",
                audio_codes="must not enter request", project="unique-lyric-prompt-şğü",
                plannerModel=PLANNER, temperature=1.2,
            ))
            self.assertEqual(set(data), {"lm_mode","lm_model","lm_temperature","lm_seed","caption","vocal_language"})
            self.assertEqual(data["lm_mode"], "inspire")
            self.assertEqual(data["lm_model"], PLANNER + ".gguf")
            self.assertEqual(data["lm_temperature"], 1.2)
            self.assertEqual(data["vocal_language"], "tr")
            self.assertIn("İzmir", data["caption"])
            self.assertIn("Turkish", data["caption"])
            self.assertTrue(data["caption"].startswith("Türkçe"))

    def test_invalid_requests(self):
        for override in [
            {"topic":""}, {"topic":"\0"}, {"topic":" "}, {"topic":"<|special|>"},
            {"topic":"x" * 1501}, {"language":"../invalid"}, {"temperature":True},
            {"temperature":float("nan")}, {"plannerModel":"acestep-v15-turbo-Q4_K_M"},
            {"plannerModel":"https://example.org/model"},
        ]:
            with self.assertRaises(ValueError):
                lyrics.request_for({"topic":"Test"} | override)

    def test_unexpected_response(self):
        for override in [
            {"lm_mode":"generate"}, {"audio_codes":"unexpected"}, {"lyrics":None},
            {"lyrics":"  "}, {"lyrics":"[Instrumental]"}, {"lyrics":"<|special|>"},
            {"lyrics":"x" * 12001},
        ]:
            with self.assertRaises(ValueError):
                lyrics.text_from({"lm_mode":"inspire", "lyrics":"test"} | override)

    def test_isolated_worker(self):
        binary = root / "ace-lm"
        binary.touch()
        weight = root / (PLANNER + ".gguf")
        weight.touch()
        folders = []

        def run(cmd, **kwargs):
            self.assertEqual(Path(cmd[1]).name, "offline.py")
            self.assertEqual(cmd[2], str(binary))
            self.assertNotIn("unique-lyric-prompt-şğü", " ".join(cmd))
            folder = Path(kwargs["cwd"])
            folders.append(folder)
            self.assertEqual(list((folder / "models").iterdir()), [folder / "models" / weight.name])
            self.assertEqual((folder / "models" / weight.name).resolve(), weight)
            body = json.loads((folder / "draft.json").read_text())
            self.assertEqual(body["lm_mode"], "inspire")
            self.assertEqual(body["vocal_language"], "de")
            self.assertEqual(body["lm_model"], weight.name)
            self.assertEqual(kwargs["stderr"], subprocess.DEVNULL)
            (folder / "draft0.json").write_text(json.dumps({
                "lyrics": "  fixture text  ", "lm_mode":"inspire", "caption":"ignored",
            }))
            return subprocess.CompletedProcess(cmd, 0)

        with patch.dict(os.environ, VM_MUSIC_BIN=str(binary)), \
             patch.object(lyrics, "fetch_music", return_value=weight) as get, \
             patch.object(lyrics, "metal_route", return_value=None), \
             patch.object(lyrics, "result") as send, patch("subprocess.run", side_effect=run):
            lyrics.draft(dict(topic="unique-lyric-prompt-şğü", plannerModel=PLANNER, language="de"))
            get.assert_called_once_with(PLANNER)
            send.assert_called_once_with(lyrics="fixture text", language="de", plannerModel=PLANNER)
        self.assertEqual(len(folders), 1)
        self.assertFalse(folders[0].exists())

    def test_turkish_retry(self):
        self.assertFalse(lyrics.turkish_signals("[Chorus] The train to İzmir leaves at noon."))
        self.assertTrue(lyrics.turkish_signals("ben sen biz"))
        self.assertTrue(lyrics.turkish_signals("İzmir'de bugün yağmur yağıyor."))
        binary = root / "ace-lm"
        binary.touch()
        weight = root / (PLANNER + ".gguf")
        weight.touch()
        attempts = []
        def complete(exe, folder, context):
            req = json.loads((folder / "draft.json").read_text())
            self.assertEqual(req["vocal_language"], "tr")
            self.assertEqual(req["lm_mode"], "inspire")
            self.assertFalse((folder / "draft0.json").exists())
            attempts.append(req)
            text = "İzmir'de bugün yağmur yağıyor." if len(attempts)==2 else "Wrong language"
            (folder / "draft0.json").write_text(json.dumps({"lm_mode":"inspire", "lyrics":text}))
        with patch.dict(os.environ, VM_MUSIC_BIN=str(binary)), patch.object(lyrics,"fetch_music",return_value=weight), \
                patch.object(lyrics, "run_planner",side_effect=complete), patch.object(lyrics,"result") as send:
            lyrics.draft(dict(topic="İzmir", language="tr"))
            self.assertEqual(len(attempts),2)
            self.assertNotEqual(attempts[0]["caption"],attempts[1]["caption"])
            self.assertTrue(attempts[1]["caption"].endswith("# Languages\ntr"))
            self.assertIn("yağmur",send.call_args.kwargs["lyrics"])
            with self.assertRaisesRegex(ValueError,"Turkish"):
                lyrics.draft(dict(topic="İzmir", language="tr"))
            self.assertEqual(len(attempts),4)
            self.assertEqual(send.call_count,1)

    def test_device_routes(self):
        for platform, route, codes in [
            ("darwin","CPU · GPU lacks required Metal operations",[0]),
            ("darwin","Metal · compatible GPU family",[0]),
            ("darwin","Metal · compatible GPU family",[1,0]),
            ("linux",None,[0]), ("linux",None,[1,0]),
        ]:
            responses = [subprocess.CompletedProcess([], rc) for rc in codes]
            with patch.object(lyrics.sys, "platform", platform), \
                 patch.object(lyrics, "metal_route", return_value=route), \
                 patch("subprocess.run", side_effect=responses) as run:
                lyrics.run_planner(root / "ace-lm", root, 4096)
                self.assertEqual(run.call_count, len(codes))
                last = run.call_args.args[0]
                cpu = len(codes) == 2 or (route or "").startswith("CPU")
                self.assertEqual(last[-2:] == ["--device", "CPU"], cpu)
                if cpu and platform == "darwin":
                    self.assertEqual(run.call_args.kwargs["env"]["GGML_METAL_DEVICES"], "0")


if __name__ == "__main__":
    try:
        unittest.main()
    finally:
        tmp.cleanup()
