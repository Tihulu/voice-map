"""Non-audio regression checks for the singing pitch guide. No model required."""

from pathlib import Path
import sys
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
import singing_pitch as tracker
from voice_controls import controls, neural_settings


def refine(primary, check=None, reliability=1.0):
    primary = np.asarray(primary, dtype=float)
    if check is None:
        check = np.zeros_like(primary)
    return tracker.stabilize(primary, check, np.full_like(primary, reliability),
                             np.zeros(len(primary) * tracker.HOP))


# Speech, manual tracker choices and non-default singing have distinct routes.
assert "f0_method" not in neural_settings(controls({}), False)
for method in ("rmvpe", "fcpe", "pm", "crepe", "singing"):
    args = controls({"method": method, "pitchCents": -17, "speakerId": 2})
    settings = neural_settings(args, True)
    assert settings.get("f0_method", "rmvpe") == method
    assert settings["pitch"] == -0.17 and settings["sid"] == 2
try:
    controls({"method":"unsupported"})
except ValueError:
    pass
else:
    raise AssertionError("Invalid pitch tracker accepted")

# Arbitrary continuous estimates in Hz. Preserve small excursions and silence.
motion = np.array([173.31, 175.2, 177.1, 180.41, 177.2, 174.13, 171.23, 171.5])
np.testing.assert_allclose(refine(motion, motion), motion)
np.testing.assert_array_equal(refine([0, np.nan, -1, np.inf], [170]*4), 0)
np.testing.assert_array_equal(refine([171, 0, 0, 179], [171, 172, 173, 179]), [171, 0, 0, 179])
np.testing.assert_allclose(refine(motion, motion * 1.02, 0.1), motion)
small = refine(motion, motion * 1.01)
assert np.all((small > motion) & (small < motion * 1.01))

for scale in (0.5, 2):
    bad = np.full(15, 173.0)
    bad[6:9] *= scale
    np.testing.assert_allclose(refine(bad), 173)
    np.testing.assert_allclose(refine(bad, bad), bad)  # independently supported leap
    bad[9:] *= scale
    np.testing.assert_allclose(refine(bad), bad)  # sustained change
    np.testing.assert_allclose(refine([173, 173, 173*scale, 0, 173, 173]),
                               [173, 173, 173*scale, 0, 173, 173])

# Contradictory pitch estimates need strong evidence from the source period.
for wrong, score in [(2, 0.28), (0.5, 0.97), (3, .32), (5, .47), (6, .05)]:
    with patch.object(tracker, "_periodicity", side_effect=[np.full(30, score), np.full(30, 0.99)]):
        np.testing.assert_allclose(refine([173*wrong]*30, [173]*30), 173)
    with patch.object(tracker, "_periodicity", side_effect=[np.ones(30), np.full(30, .67)]):
        np.testing.assert_allclose(refine([173*wrong]*30, [173]*30), 173*wrong)
# Only a continuous, periodic vowel can corroborate missed neural frames.
hole = np.array([146., 146., 0, 0, 0, 146., 146.])
with patch.object(tracker, "_periodicity", return_value=np.full(3, .96)):
    np.testing.assert_allclose(refine(hole, [146.]*7), 146.)
    np.testing.assert_allclose(refine(hole, [146.]*7, .85), hole)
    np.testing.assert_allclose(refine(hole, [146.,146.,146.,0,146.,146.,146.]), hole)
    np.testing.assert_allclose(refine(hole, [146.,146.,146.,290.,146.,146.,146.]), hole)
np.testing.assert_allclose(refine(hole, [146.]*7), hole)
# A confirmed short leap survives the second, transient-only repair step.
excursion = np.full(11, 150.0)
excursion[4:7] *= 2
with patch.object(tracker, "_periodicity", side_effect=[np.full(3, .95), np.full(3, .99)]):
    np.testing.assert_allclose(refine([150]*11, excursion), excursion)
with patch.object(tracker, "_periodicity", side_effect=[np.full(3, .998), np.full(3, .25)]):
    np.testing.assert_allclose(refine(excursion, [150]*11), excursion)
# Verify the correlation computation on identical, decorrelated and zero arrays.
x = np.random.default_rng(42).standard_normal(4096)
np.testing.assert_allclose(tracker._periodicity(np.zeros_like(x), np.arange(25), np.full(25, 173)), 0)
assert abs(tracker._periodicity(x, np.array([10]), np.array([173]))[0]) < 0.18
np.testing.assert_allclose(tracker._periodicity(np.ones_like(x), np.arange(25), np.full(25, 173)), 1)

# Crossfading 6 and 12 second renders must request identical guide positions
# through the 120 ms overlap even after a leading silence trim.
guide = np.linspace(153.7, 217.1, 1900)
for rate in (16000, 22050, 40000, 44100, 48000, 96000):
    for seconds in (6, 12):
        edge = tracker.frame_at(rate * seconds, rate)
        previous = tracker.block_pitch(guide, 19, edge - 19 + 62 + 400, 200)
        current = tracker.block_pitch(guide, edge - 50, 760 + 400, 200)
        np.testing.assert_equal(previous[200+edge-19:200+edge-19+12], current[250:262])
        np.testing.assert_equal(current[250:262], guide[edge:edge+12])
padded = tracker.block_pitch(guide, len(guide)-4, 500, 200)
assert len(padded) == 500
np.testing.assert_equal(padded[200:204], guide[-4:])
np.testing.assert_equal(padded[204:300], 0)
print("PASS · RVC tracker routing, octave checks, continuous pitch, rests and overlapping blocks")

if len(sys.argv) > 1:
    # Exercise analysis on the pre-existing 17 s test speaker across actual
    # read, resampling, analysis and render boundaries in the RVC environment.
    import soundfile as sf
    from rvc_engine import tune_pitch

    calls = []
    reference = []
    damaged = []

    def fixture_estimate(x, length):
        # Use the same acoustic measurement as a clean reference and inject
        # several short octave errors without modifying the input recording.
        calls.append(length)
        hz, strength = tracker._praat(x, length)
        reference.append(hz[60:-60].copy())
        # Choose reliable, locally steady frames at least 100 ms apart.
        # Natural speech rarely stays stationary for a whole vowel.
        ok = (hz > 0) & (strength >= 0.78)
        candidates = np.flatnonzero(np.convolve(ok.astype(int), np.ones(5), mode="same") == 5)
        candidates = candidates[(candidates > 63) & (candidates < length - 63)]
        if candidates.size:
            stable = hz[candidates[:,None] + np.arange(-2,3)]
            same = np.ptp(np.log2(stable),axis=1) < 0.045
            last = -10
            for frame in candidates[same]:
                if frame - last >= 10:
                    hz[frame] *= 2
                    last = frame
        damaged.append(hz[60:-60].copy())
        return np.pad(hz, (0, 1))  # RMVPE can include the rightmost endpoint.

    source = sys.argv[1]
    with sf.SoundFile(source) as reader:
        contour = tracker.analyse(reader, fixture_estimate, print)
        assert len(contour) == tracker.frame_at(len(reader), reader.samplerate)
    assert calls == [1320, 620], calls
    expected, altered = np.concatenate(reference), np.concatenate(damaged)
    probes = altered != expected
    assert probes.sum() >= 3, f"Only {probes.sum()} probe positions"
    assert np.isfinite(contour).all()
    errors = 1200 * np.abs(np.log2(contour[probes] / expected[probes]))
    assert np.max(errors) < 60, errors
    assert not contour[expected == 0].any()
    print(f"Corrected {len(errors)} injected octave errors, max residual {max(errors):.1f} cents")
    keep = tune_pitch(contour, 0, 1.0, 0, 0, 0)
    np.testing.assert_allclose(keep, contour)
    shifted = tune_pitch(contour, 0, 1.0, 0, 185, -0.17)
    assert not shifted[contour == 0].any()
    # A register adjustment is a single shift throughout the take.
    delta = 1200 * np.log2(shifted[contour>0]/contour[contour>0])
    assert np.ptp(delta) < 1e-6
    print("PASS · multi-window source tracking, single register and silence")

    # Compare against a controlled detuning of the reference pitch on the
    # already available test recording. No new audio files are created.
    import soxr
    samples, sr = sf.read(source, dtype="float32", always_2d=True)
    samples = samples.mean(axis=1)
    def measure(x):
        pcm = soxr.resample(x, sr, tracker.RATE) if sr != tracker.RATE else x
        return tracker._praat(pcm, len(contour))

    reference_hz, confidence = measure(samples)
    for target in (np.zeros_like(contour), reference_hz):
        np.testing.assert_array_equal(tracker.correct_render(samples, sr, target), samples)
    for factor in (1.08, 1 / 1.08):
        target = reference_hz * factor
        corrected = tracker.correct_render(samples, sr, target)
        assert np.isfinite(corrected).all() and corrected.shape == samples.shape
        result_hz, reliability = measure(corrected)
        good = ((confidence > .78) & (reference_hz > 0) &
                (reliability > .70) & (result_hz > 0))
        residual = np.abs(1200 * np.log2(result_hz[good] / target[good]))
        recovered = int(np.count_nonzero(residual < 60))
        print(f"Output check · factor {factor:.3f} · {recovered}/{len(residual)} frames within 60 cents")
        assert recovered >= max(5, 0.65 * np.count_nonzero((confidence > .78) & (reference_hz > 0)))
