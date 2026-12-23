"""A block with three diarization labels must still yield four aligned channels."""

import json
import sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile

sys.path.insert(0, sys.argv[1])
from separate import RATE, assignment, fill_turns, make_prefix, reference_matcher

rate, audio = wavfile.read(sys.argv[2])
assert rate == RATE
anchors = json.loads(Path(sys.argv[3]).read_text())["anchors"]
# Use a clean, short utterance from each real voice as a reference.
ranges = []
for a, b in anchors:
    center = round((a + b) * RATE / 2)
    half = min(RATE, round((b - a) * RATE / 2))
    ranges.append((center - half, center + half))
prefix, spans = make_prefix(audio, ranges)
labels = ["merged", "third", "fourth"]
turns = [(a, b, label) for (a, b), label in zip(spans, [labels[0], *labels])]
speaker, unclear = assignment(turns, labels, spans)
assert set(unclear) == {1, 2, 3, 4}
assert speaker["third"] == 2 and speaker["fourth"] == 3
assert assignment([], [], spans) == ({}, [1, 2, 3, 4])

# Simulate a model that merged two identities. Real voice embeddings should
# send each clean utterance back to its correct channel.
match = reference_matcher(prefix, spans)
block = np.zeros((len(prefix), 4), dtype=np.float32)
fill_turns(block, prefix, 0, turns, speaker, match)
for i, (a, b) in enumerate(spans):
    region = block[round(a * RATE) : round(b * RATE)]
    assert np.abs(region[:, i]).max() > 0.005
    assert not np.delete(region, i, axis=1).any()
print("Partial speaker clusters recovered into four aligned channels.")
