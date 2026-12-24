"""Vocal studio output routing. All native workers are mocked."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
with tempfile.TemporaryDirectory() as data, patch.dict(os.environ, VM_DATA=data):
    os.environ.pop("VM_MODEL_HOME", None)
    import workflow


class VocalTransfer(unittest.TestCase):
    def execute(self, mode):
        def fake(command, **kwargs):
            result = {
                "isolate": dict(files=["lead.wav", "backing.wav"]),
                "polish": dict(files=["clean.wav"]),
                "map": dict(tracks=["mapped.wav"]),
                "remix": dict(files=["mix.wav"]),
            }[command[-1]]
            p = Mock()
            p.stdout = ["VM_RESULT " + json.dumps(result)]
            p.wait.return_value = 0
            return p

        with patch("subprocess.Popen", fake), patch.object(workflow, "workspace", return_value="mock"), \
                patch.object(workflow, "result") as send, patch.object(workflow, "controls", return_value={}):
            workflow.run(dict(goal="vocals", mode=mode, source="in.wav", target="fixture", gain=-4.5))
        send.assert_called_once()
        return send.call_args.kwargs

    def test_isolation(self):
        data = self.execute("stems")
        self.assertEqual(data["recipe"], dict(mode="stems", vocal="lead.wav", backing="backing.wav", gain=0))
        self.assertEqual(data["files"], ["lead.wav", "backing.wav"])

    def test_replacement(self):
        data = self.execute("replace")
        self.assertEqual(data["recipe"], dict(mode="replace", vocal="mapped.wav", backing="backing.wav", gain=-4.5))
        self.assertEqual(data["files"], ["lead.wav", "backing.wav", "clean.wav", "mapped.wav", "mix.wav"])
        self.assertEqual(set(data["labels"]), set(data["files"]))
        self.assertEqual(data["labels"]["mapped.wav"], "Mapped vocal")


if __name__ == "__main__":
    unittest.main()
