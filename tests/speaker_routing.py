"""Native turn routing tests. No diarization model or audio fixtures required."""

import os
import sys
from pathlib import Path

import numpy as np

root = Path(__file__).resolve().parents[1]
os.environ.setdefault("VM_DATA", str(root))
sys.path.insert(0, str(root / "engine"))
from separate import RATE, fill_turns


def test_overlap():
    # Include a reference prefix and a clipped first turn, as in a later block.
    offset = RATE
    signal = np.full(3 * RATE, 0.25, dtype=np.float32)
    signal[:offset] = -0.5
    turns = [(0.8, 2.25, "a"), (1.75, 2.75, "b")]
    block = np.zeros((2 * RATE, 3), dtype=np.float32)
    conflicts = fill_turns(block, signal, offset, turns, {"a": 0, "b": 1}, None)
    assert conflicts == {1, 2}
    np.testing.assert_allclose(block[: RATE // 2, 0], 0.25)
    np.testing.assert_allclose(block[3 * RATE // 2, 1], 0.25)
    np.testing.assert_allclose(block[: 3 * RATE // 2].sum(axis=1), 0.25)
    assert not block[:, 2].any()
    assert not block[7 * RATE // 4 :].any()
    assert np.max(np.abs(np.diff(block, axis=0))) < 0.005


def test_adjacent_turns():
    signal = np.full(RATE, 0.25, dtype=np.float32)
    block = np.zeros((RATE, 2), dtype=np.float32)
    turns = [(0, 0.5, 0), (0.5, 1, 1)]
    assert not fill_turns(block, signal, 0, turns, {0: 0, 1: 1}, None)
    np.testing.assert_allclose(block[RATE // 4 : -RATE // 4].sum(axis=1), 0.25)
    assert np.max(np.abs(np.diff(block, axis=0))) < 0.005


def test_merged_cluster():
    # A partial cluster can switch identities at a 4-second analysis boundary.
    signal = np.full(5 * RATE, 0.25, dtype=np.float32)
    block = np.zeros((len(signal), 2), dtype=np.float32)

    def identify(clip, fallback):
        return int(len(clip) < 4 * RATE)

    assert not fill_turns(block, signal, 0, [(0, 5, 1)], {1: 0}, identify)
    assert block[RATE, 0] == block[-RATE // 2, 1] == 0.25
    np.testing.assert_allclose(block[RATE:-RATE // 2].sum(axis=1), 0.25)
    assert np.max(np.abs(np.diff(block, axis=0))) < 0.005


if __name__ == "__main__":
    test_overlap()
    test_adjacent_turns()
    test_merged_cluster()
    print("Passed native overlap and merged-cluster turn routing.")
