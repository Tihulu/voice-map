"""Select a compatible device before ACE opens any recording or model."""

import os
from pathlib import Path
import re
import subprocess
import sys


def metal_route(binary):
    if sys.platform != "darwin":
        return None
    probe = Path(binary).with_name("vm-metal-check")
    try:
        result = subprocess.run(
            [str(probe)], capture_output=True, check=True, text=True, timeout=5
        )
        line = result.stdout.strip()
        if line.startswith(("CPU · ", "Metal · ")):
            return line
    except (OSError, subprocess.SubprocessError, UnicodeError):
        pass
    return "CPU · could not verify Metal support"


def cpu_run(command, tmp):
    # Prevent GGML from initializing the incompatible Metal runtime even
    # when selecting CPU by name. Never change the parent or other jobs.
    env = os.environ.copy()
    if sys.platform == "darwin":
        env["GGML_METAL_DEVICES"] = "0"
    subprocess.run([*command, "--device", "CPU"], cwd=tmp, env=env, check=True)


def run_native(command, tmp, status):
    route = metal_route(command[0])
    if route:
        status("ACE-Step · " + route)
        if route.startswith("CPU"):
            cpu_run(command, tmp)
            return
    with subprocess.Popen(
        command, cwd=tmp, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True
    ) as proc:
        backend = None
        for line in proc.stdout:
            print(line.rstrip(), flush=True)
            found = re.search(r"backend:\s*(\S+)", line, re.I)
            if line.startswith("[Load]") and found:
                backend = found[1].upper()
        code = proc.wait()
    if code and backend != "CPU":
        status("The automatic music backend stopped. Retrying locally on CPU with the same seed.")
        cpu_run(command, tmp)
    elif code:
        raise RuntimeError(f"The CPU music engine stopped with exit code {code}.")
