"""Keep the macOS FAISS OpenMP runtime out of the PyTorch/Metal process."""

import atexit
import io
from pathlib import Path
import struct
import subprocess
import sys

import numpy as np


def send(stream, array):
    buffer = io.BytesIO()
    np.save(buffer, array, allow_pickle=False)
    data = buffer.getvalue()
    stream.write(struct.pack("<Q", len(data)))
    stream.write(data)
    stream.flush()


def receive(stream):
    size = stream.read(8)
    if not size:
        return None
    if len(size) != 8:
        raise EOFError("Incomplete retrieval frame.")
    count = struct.unpack("<Q", size)[0]
    if count > 96 * 1024**2:
        raise ValueError("Retrieval frame is too large.")
    data = stream.read(count)
    if len(data) != count:
        raise EOFError("Retrieval worker stopped early.")
    return np.load(io.BytesIO(data), allow_pickle=False)


def serve(path):
    import faiss

    faiss.omp_set_num_threads(1)
    index = faiss.read_index(path)
    total = index.ntotal
    if total < 1:
        raise ValueError("The retrieval index is empty.")
    vectors = index.reconstruct_n(0, total)
    send(sys.stdout.buffer, np.array([total], dtype=np.int64))
    while True:
        x = receive(sys.stdin.buffer)
        if x is None:
            return
        distances, ids = index.search(
            np.ascontiguousarray(x, dtype=np.float32), min(8, total)
        )
        weights = np.where(ids >= 0, np.square(1.0 / np.maximum(distances, 1e-6)), 0.0)
        weights /= np.maximum(weights.sum(axis=1, keepdims=True), 1e-12)
        answer = (vectors[np.maximum(ids, 0)] * weights[:, :, None]).sum(axis=1)
        send(sys.stdout.buffer, answer.astype(np.float32))


class RemoteIndex:
    def __init__(self, path):
        self.path = path
        self.proc = subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), path],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
        )
        ready = receive(self.proc.stdout)
        if ready is None:
            self.close()
            raise RuntimeError(
                "The local voice-index reader could not open this index."
            )
        self.ntotal = int(ready[0])

    def retrieve(self, features):
        send(self.proc.stdin, features)
        v = receive(self.proc.stdout)
        if v is None or v.shape != features.shape:
            raise RuntimeError(
                "The local index worker returned an incomplete feature matrix."
            )
        return v

    def close(self):
        self.proc.stdin.close()
        try:
            self.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
        self.proc.stdout.close()


cached = None


def close():
    global cached
    if cached is not None:
        cached.close()
        cached = None


def read_index(path):
    global cached
    if cached is None or cached.path != path or cached.proc.poll() is not None:
        close()
        cached = RemoteIndex(path)
    return cached


if __name__ == "__main__":
    serve(sys.argv[1])
else:
    atexit.register(close)
