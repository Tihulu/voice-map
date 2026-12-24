"""Verify workflow routing using only JSON stubs, no models, subprocesses or media."""

import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
with tempfile.TemporaryDirectory() as data, patch.dict(os.environ, VM_DATA=data):
    os.environ.pop("VM_MODEL_HOME", None)
    import studio_assets
    with patch.dict(sys.modules, {"voice_controls": SimpleNamespace(controls=None)}):
        import workflow

EDIT = "acestep-v15-base-Q6_K"
SYNTH = "acestep-v15-turbo-Q8_0"


class LayerRouting(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.failure = None
        self.empty = None
        self.send = Mock()
        for handle in (
            patch("subprocess.Popen", self.mock_worker),
            patch.object(workflow, "workspace", lambda args: Path("mock-project")),
            patch.object(workflow, "status", Mock()),
            patch.object(workflow, "result", self.send),
        ):
            handle.start()
            self.addCleanup(handle.stop)

    def mock_worker(self, command, *, env, **kwargs):
        self.assertEqual(command[-1], "music")
        worker = Mock()
        worker.wait.return_value = 0

        def response():
            row = json.loads(worker.stdin.write.call_args.args[0])
            self.calls.append((row, env))
            folder = str(row["seed"]) + "/"
            if row["mode"] == "layer":
                instrument = row["instrument"]
                if self.failure == instrument:
                    worker.wait.return_value = 1
                    yield "VM Operation failed · interrupted layer"
                    return
                folder += instrument + "/"
                files = [] if instrument == self.empty else [folder + "instrument.wav"]
                # Deliberately return an extra mix, like an older worker.
                files.append(folder + "full-mix.wav")
            else:
                files = [folder + "guide.wav"]
            yield "VM_RESULT " + json.dumps(dict(files=files))

        worker.stdout = response()
        return worker

    def execute(self, **overrides):
        args = dict(goal="music", mode="compose", outputMode="layers",
                    prompt="routing fixture", seed=3, instruments=["bass"])
        workflow.run(dict(args, **overrides))
        self.send.assert_called_once()
        return self.send.call_args.kwargs

    def test_multi_take_fanout(self):
        names = ["backing_vocals", "bass", "vocals", "guitar"]
        shared = {"bpm": 111, "key": "D minor", "meter": "3", "songLanguage": "tr",
                  "prompt": "routing fixture"}
        data = self.execute(**shared, instruments=names, layerModel=EDIT, musicModel=SYNTH,
                            steps=7, takes=2, seed=2147483647, lyrics="fixture")
        self.assertEqual(len(self.calls), 10)
        self.assertEqual(data["recipe"]["layerModel"], EDIT)
        self.assertEqual(data["recipe"]["outputMode"], "layers")
        self.assertEqual(data["recipe"]["instruments"], names)
        self.assertEqual(data["recipe"]["steps"], 7)
        self.assertEqual(len(data["takes"]), 2)
        for i, seed in enumerate((2147483647, 0)):
            take = data["takes"][i]
            guide = f"{seed}/guide.wav"
            layers = [dict(instrument=n, path=f"{seed}/{n}/instrument.wav") for n in names]
            self.assertEqual(take["audio"], guide)
            self.assertEqual(take["layers"], layers)
            self.assertEqual(take["files"], [guide, *(item["path"] for item in layers)])
            self.assertEqual(data["files"][i*5:(i+1)*5], take["files"])
            self.assertEqual(data["labels"][layers[0]["path"]], f"Take {i+1} · Backing vocals")
            (parent, env), *children = self.calls[i*5:(i+1)*5]
            self.assertEqual(env["VM_MUSIC_MODEL"], SYNTH)
            self.assertEqual(parent["steps"], 7)
            self.assertFalse({"layerModel", "instruments", "stemOnly"} & parent.keys())
            for (row, env), name in zip(children, names):
                self.assertEqual(row["mode"], "layer")
                self.assertEqual(row["source"], guide)
                self.assertEqual(row["seed"], seed)
                self.assertEqual(row["instrument"], name)
                self.assertEqual(row["steps"], studio_assets.music_spec(EDIT)[3])
                self.assertEqual(env["VM_MUSIC_MODEL"], EDIT)
                self.assertEqual(row["musicModel"], EDIT)
                self.assertIs(row["stemOnly"], True)
                self.assertEqual({k: row[k] for k in shared}, shared)
                if name in ("vocals", "backing_vocals"):
                    self.assertEqual(row["lyrics"], "fixture")
                else:
                    self.assertNotIn("lyrics", row)
        self.assertEqual(set(data["labels"]), set(data["files"]))
        self.assertFalse(any("full-mix" in path for path in data["files"]))

    def test_full_selection_default_model(self):
        data = self.execute(instruments=list(studio_assets.TRACKS))
        self.assertEqual(len(self.calls), 13)
        self.assertEqual(len(data["takes"][0]["layers"]), 12)
        self.assertEqual(data["recipe"]["layerModel"], studio_assets.DEFAULT_SYNTH["edit"])

    def test_invalid_requests_never_launch_any_worker(self):
        for bad in (None, [], ["bass"]*2, "bass", [3], [[]], ["vocals", "made-up"],
                    list(studio_assets.TRACKS) + ["bass"]):
            with self.subTest(instruments=bad), self.assertRaises(ValueError):
                self.execute(instruments=bad)
        for bad in (SYNTH, studio_assets.SONG_PLANNER, "../unknown", [], 0):
            with self.subTest(layerModel=bad), self.assertRaises(ValueError):
                self.execute(layerModel=bad)
        self.assertEqual(self.calls, [])
        self.send.assert_not_called()

    def test_failed_or_missing_channel_aborts_batch(self):
        self.failure = "bass"
        with self.assertRaisesRegex(RuntimeError, "interrupted"):
            self.execute(instruments=["strings", "bass", "drums"])
        self.assertEqual(len(self.calls), 3)
        self.failure = None
        self.empty = "bass"
        with self.assertRaisesRegex(RuntimeError, "No channel WAV"):
            self.execute()
        self.send.assert_not_called()

    def test_single_layer_keeps_original_mix(self):
        data = self.execute(mode="layer", instrument="strings", source="fixture.wav")
        self.assertEqual(len(self.calls), 1)
        self.assertNotIn("stemOnly", self.calls[0][0])
        self.assertEqual(data["takes"][0]["audio"], "3/strings/full-mix.wav")
        self.assertEqual(len(data["files"]), 2)

    def test_ordinary_compose_ignores_saved_layer_controls(self):
        data = self.execute(outputMode="pair", instruments=[], layerModel=SYNTH)
        self.assertEqual(len(self.calls), 1)
        self.assertNotIn("layers", data["takes"][0])
        self.assertEqual(data["files"], ["3/guide.wav"])


if __name__ == "__main__":
    unittest.main()
