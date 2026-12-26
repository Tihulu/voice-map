"""Deterministic tests for RVC analysis, activity, tail context and joins."""
from pathlib import Path
import os
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
os.environ.setdefault("VM_DATA", tempfile.gettempdir())
try:
    import soundfile
except ImportError:
    # File I/O is replaced in the adapter test. The release integration
    # test runs with the real audio runtime, trained weight and WAV files.
    sys.modules["soundfile"] = SimpleNamespace()
import rvc_engine as rvc
import singing_pitch as pitch
from voice_audio import join_blocks, source_profile, mono


class Source:
    def __init__(self, signal, rate):
        self.data = signal.astype(np.float32).reshape(len(signal), -1)
        self.samplerate = rate
        self.channels = self.data.shape[1]
        self.pos = 0

    def seek(self, start):
        self.pos = start

    def read(self, count, **options):
        start = self.pos
        self.pos += count
        return self.data[start:self.pos].copy()

    def blocks(self, blocksize, **options):
        while self.pos < len(self):
            yield self.read(blocksize)

    def __len__(self):
        return len(self.data)


def tone(rate, length, freq=200):
    return np.sin(2 * np.pi * freq * np.arange(length) / rate) * 0.4


def check_harmonics():
    with patch.object(rvc, "find_spec", return_value=None):
        assert not rvc.acoustic_check("rmvpe")
        assert rvc.acoustic_check("singing")
    with patch.object(rvc, "find_spec", return_value=object()):
        assert rvc.acoustic_check("rmvpe")
        assert all(not rvc.acoustic_check(method) for method in ("pm", "crepe", "fcpe"))
    raw = np.full(100, 200.)
    x = tone(16000, 16000)
    for scale, length in [(2, 8), (0.5, 7), (3, 6), (5, 8), (1.5, 2)]:
        raw[20:20+length] *= scale
        # Exercise one tracker error at a time.
        clean = pitch.stabilize(raw, np.zeros_like(raw), np.zeros_like(raw), x)
        np.testing.assert_allclose(clean, 200)
        raw[:] = 200
    raw[30:40] *= 1.5
    leap = x.copy()
    leap[4800:6400] = tone(16000, 1600, 300)
    np.testing.assert_equal(pitch.stabilize(raw, raw*0, raw*0, leap), raw)
    raw[20:23] = 0
    assert not pitch.stabilize(raw, raw*0, raw*0, x)[20:23].any()
    bounded = rvc.tune_pitch([0, 110, 110, 440], 0, 2, 0, 0, 24)
    np.testing.assert_allclose(bounded, [0, 440, 440, 1100])
    np.testing.assert_allclose(rvc.tune_pitch([0, 90, 180], 0, 1, 0, 0, -24), [0, 50, 50])
    print("PASS · guarded harmonic errors, intentional jump, breath and pitch limits")


def check_join():
    rate = rvc.RATE
    n = round(0.12*rate)
    reference = tone(rate, rate)
    previous = reference[:n]
    after = -reference.copy()
    ramp = np.linspace(0, 1, n)
    unaligned = previous*(1-ramp) + after[:n]*ramp
    join_blocks(previous, after, rate)
    def loss(y):
        span = slice(n//2-200, n//2+200)
        return 10*np.log10(np.mean(y[span]**2) / np.mean(previous[span]**2))
    print(f"Phase-inverted join, center 10 ms RMS · {loss(unaligned):.2f} to {loss(after):.2f} dB")
    assert loss(unaligned) < -24 and abs(loss(after)) < 0.01
    assert np.max(np.abs(np.diff(after))) < .014
    assert np.max(np.abs(after)) <= .40001
    np.testing.assert_array_equal(after[rate//2:], -reference[rate//2:])
    x = reference.copy()
    join_blocks(previous, x, rate)
    np.testing.assert_allclose(x, reference, atol=1e-8)
    for length in (0, 1, 2, 300, 1200, n):
        x = np.zeros(length, np.float32)
        join_blocks(previous, x, rate)
        assert np.isfinite(x).all() and len(x) == length


def check_source():
    rate = 16000
    x = tone(rate, rate*3).astype(np.float32)
    x[rate:2*rate] = 1/32768
    src = Source(np.column_stack([x, -x]), rate)
    channel, floor = source_profile(src)
    np.testing.assert_allclose(mono(src.data, channel), x)
    assert source_profile(Source(np.column_stack([x, x*.94]), rate))[0] is None
    out = rvc.mask(x, rate, np.ones(3*rvc.RATE), floor)
    assert out[20000] == 1 and out[-20000] == 1
    assert not out[44000:76000].any()
    assert np.max(np.abs(np.diff(out))) < 0.002
    quiet = Source(x * 1e-3, rate)
    assert source_profile(quiet)[1] < 1e-6

    # Force two analysis windows and a register change, without Praat.
    src = Source(tone(rate, rate*13), rate)
    def prediction(x, n):
        return np.full(n + 1, 130 if n > 1200 else 260)
    with patch.dict(sys.modules, soxr=SimpleNamespace()), patch.object(
        pitch, "_praat", side_effect=AssertionError("Unexpected acoustic tracker")
    ):
        raw = pitch.analyse(src, prediction, lambda msg: None, acoustic=False)
    assert len(raw) == 1300
    edited = rvc.tune_pitch(raw, 0, 1.0, 0, 190, .15)
    assert np.ptp(edited/raw) < 1e-8 and np.isclose(edited[-1]/edited[0], 2)
    print("PASS · consistent stereo downmix, floor, register and tracker selection")


def check_adapter():
    rate = rvc.RATE
    src = Source(tone(rate, 7*rate), rate)
    src.data[:int(0.537*rate)] = 0
    guide = np.linspace(125, 160, 700)
    indices = []
    def convert(*args, source_pitch, **settings):
        assert source_pitch[0] is guide
        indices.append(source_pitch[1])
    # Simulate HuBERT losing two 10 ms frames. Each input should still
    # contain sufficient tail context to return every source sample.
    class IO:
        def write(self, path, audio, sr, **opts):
            self.clip = audio
        def read(self, *args, **opts):
            return self.clip[:-800, None], rate
    with tempfile.TemporaryDirectory() as folder, patch.object(rvc, "sf", IO()), patch.dict(
        sys.modules, soxr=SimpleNamespace()
    ), patch.object(rvc, "correct_render", side_effect=AssertionError("Unexpected PSOLA")):
        scratch = Path(folder)
        engine = SimpleNamespace(convert_audio=convert)
        for a, b in [(0, 6*rate), (6*rate, 7*rate)]:
            out = rvc.convert_part(src, a, b, scratch, {}, engine, scratch, guide)
            np.testing.assert_allclose(out, src.data[a:b+4800, 0], atol=1e-7)
    assert indices == [32, 550], indices
    print("PASS · shared 20 ms content grid and complete ends of notes")


if __name__ == "__main__":
    check_harmonics()
    check_join()
    check_source()
    check_adapter()
