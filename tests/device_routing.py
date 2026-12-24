"""Regression tests for CPU-only, virtual Metal, full Metal and Linux paths."""
from pathlib import Path
import os
import sys
import subprocess
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
import music_device as device

for platform, probe, backend, rc in [
    ("darwin", "CPU · no Metal device", "", 0),
    ("darwin", "CPU · GPU lacks required Metal operations", "", 0),
    ("darwin", "invalid", "", 0),
    ("darwin", OSError("missing"), "", 0),
    ("darwin", subprocess.TimeoutExpired("probe", 5), "", 0),
    ("darwin", "Metal · compatible GPU family", "MTL0", 0),
    ("darwin", "Metal · compatible GPU family", "MTL0", 1),
    ("linux", None, "Vulkan0", 0),
    ("linux", None, "Vulkan0", 1),
    ("linux", None, "CPU", 1),
]:
    for tool in ("ace-lm", "ace-synth"):
        env = os.environ.copy()
        request = ["/app/" + tool, "--request", "job.json"]
        commands = []

        def run(cmd, **kwargs):
            if cmd == ["/app/vm-metal-check"]:
                assert platform == "darwin" and kwargs["timeout"] <= 5
                if isinstance(probe, Exception):
                    raise probe
                return SimpleNamespace(stdout=probe)
            commands.append("CPU")
            assert cmd == [*request, "--device", "CPU"] and kwargs["check"]
            assert kwargs["cwd"] == "/job"
            if platform == "darwin":
                assert kwargs["env"]["GGML_METAL_DEVICES"] == "0"
            else:
                assert kwargs["env"] == env

        with patch.object(device.sys, "platform", platform), \
             patch.object(device.subprocess, "run", run), \
             patch.object(device.subprocess, "Popen") as spawn:
            child = spawn.return_value.__enter__.return_value
            child.stdout = [f"[Load] TextEncoder backend: {backend} (shared)"]
            child.wait.return_value = rc
            try:
                device.run_native(request, "/job", lambda message: None)
                assert backend != "CPU"
            except RuntimeError as err:
                assert backend == "CPU" and "exit code 1" in str(err)
            assert spawn.call_count == int(bool(backend))
            if backend:
                assert spawn.call_args.args[0] == request
            assert len(commands) == int(not backend or (rc and backend != "CPU"))
            assert env == os.environ
print("PASS · Both helpers preflight Metal, skip unsupported GPUs and preserve single CPU retry")
