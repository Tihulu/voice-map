"""Run python tests/headroom_native.py engine with the production audio runtime.

Temporary numeric PCM fixtures only. No inference, downloads or playback.
"""

import math
import os
from pathlib import Path
import sys
import tempfile

import numpy as np
import soundfile as sf


def check(production, folder):
    rate = 48000
    src, dest = folder / "test-float.wav", folder / "result.wav"

    def render(samples, wanted=None):
        if wanted is None:
            wanted = len(samples)
        sf.write(src, samples, rate, subtype="FLOAT")
        gain = production.protect_take(src, dest, wanted)
        assert math.isfinite(gain) and gain <= 0
        info = sf.info(dest)
        assert (info.frames, info.samplerate, info.channels, info.subtype) == (
            wanted, rate, 2, "PCM_24"
        )
        output = sf.read(dest, dtype="float64")[0]
        assert np.isfinite(output).all()
        assert np.max(np.abs(output)) <= 10 ** (-2 / 20)
        if wanted == len(samples):
            # One attenuation for every frame on both channels, including
            # over-range samples. A clamp before attenuation breaks this.
            scaled = samples.astype("float64") * 10 ** (gain / 20)
            np.testing.assert_allclose(output, scaled, atol=2 / 8388608, rtol=0)
        return output, gain

    def levels():
        # Measure the actual integer file after conversion. The meter rounds
        # integrated loudness in tenths of a LU.
        data = production.measure_loudness(dest, "loudnorm=I=-23:TP=-1:LRA=11")
        tp, loudness = float(data["input_tp"]), float(data["input_i"])
        assert tp <= -2.0 and loudness <= -15.9, (tp, loudness)
        return tp, loudness

    # Place an overshoot after the first 65536-frame analysis block. The two
    # centre samples have a reconstructed inter-sample peak above either one.
    transient = np.zeros((2 * rate, 2), dtype=np.float32)
    transient[100, 0] = 0.5
    transient[70000:70004, 0] = [-1.3, 1.8, 1.8, -1.3]
    transient[:, 1] = -0.5 * transient[:, 0]
    output, gain = render(transient)
    assert gain < -2 - 20 * math.log10(1.8)
    np.testing.assert_allclose(output[:, 1], -0.5 * output[:, 0], atol=2 / 8388608)
    peak, _ = levels()
    assert -2.2 <= peak <= -2.0, peak

    # Alternating signed calibration values exercise the integrated loudness
    # ceiling even though the samples themselves are below full scale.
    dense = np.full((2 * rate, 2), [0.55, -0.275], dtype=np.float32)
    dense[::2] *= -1
    _, gain = render(dense)
    assert gain < 0
    _, loud = levels()
    assert abs(loud + 16) <= 0.25, loud
    print(f"Native PCM · transient {peak:.2f} dBTP · dense fixture {loud:.2f} LUFS")

    quiet = np.full((rate, 2), [1 / 64, -1 / 128], dtype=np.float32)
    output, gain = render(quiet)
    assert gain == 0 and np.array_equal(output, quiet)
    silence = np.zeros_like(quiet)
    output, gain = render(silence)
    assert gain == 0 and not output.any()

    for wanted in (rate - 300, rate + 300):
        output, gain = render(quiet, wanted)
        edge = min(rate, wanted)
        assert gain == 0 and np.array_equal(output[:edge-720], quiet[:edge-720])
        assert np.max(np.abs(output[edge-1])) < 0.0001
        assert not output[edge:].any()

    # Reject invalid floats and legacy clipped integer takes before writing.
    dest.unlink()
    for subtype, samples, message in (
        ("FLOAT", transient, "invalid audio samples"),
        ("PCM_24", quiet, "stereo float take"),
    ):
        if subtype == "FLOAT":
            samples[70001, 1] = np.nan
        sf.write(src, samples, rate, subtype=subtype)
        try:
            production.protect_take(src, dest, len(samples))
        except RuntimeError as error:
            assert message in str(error), error
        else:
            raise AssertionError("Invalid input accepted")
        assert not dest.exists()
    print("Native headroom, stereo balance, silence, trim, padding and input validation passed.")


if __name__ == "__main__":
    sys.path.insert(0, str(Path(sys.argv[1]).resolve()))
    with tempfile.TemporaryDirectory() as root:
        os.environ["VM_DATA"] = root
        os.environ.pop("VM_MODEL_HOME", None)
        import production

        check(production, Path(root))
