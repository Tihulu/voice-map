"""Retry a stalled Metal conversion on CPU and reuse atomically completed blocks."""

import os
import queue
from pathlib import Path
import subprocess
import sys
import threading


def attempt(body, cpu):
    env = {**os.environ, "VM_RVC_DEVICE": "cpu" if cpu else "auto"}
    child = subprocess.Popen(
        [sys.executable, str(Path(__file__).with_name("jobs.py")), "map"],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    child.stdin.write(body)
    child.stdin.close()
    events = queue.Queue()

    def read():
        for line in child.stdout:
            events.put(line)
        events.put(None)

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    try:
        while True:
            try:
                line = events.get(timeout=130 if not cpu else 300)
            except queue.Empty:
                return False
            if line is None:
                break
            print(line, end="", flush=True)
        return child.wait() == 0
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        reader.join(timeout=3)


if __name__ == "__main__":
    body = sys.stdin.read()
    if attempt(body, False):
        sys.exit(0)
    print(
        "VM Metal conversion did not finish a block. Retrying locally on CPU with the same weights and cached tracks.",
        flush=True,
    )
    sys.exit(0 if attempt(body, True) else 1)
