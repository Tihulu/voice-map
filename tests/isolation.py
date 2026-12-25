"""Numerical UVR routing tests. Set VM_UVR_INTEGRATION=1 to also check the pinned model."""

import os
from pathlib import Path
import shutil
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
with tempfile.TemporaryDirectory() as data, patch.dict(os.environ, VM_DATA=data):
    os.environ.pop("VM_MODEL_HOME", None)
    import production as p

RATE = 44100
STEP = 4 * RATE
HALF = RATE // 4
LSB = 2 ** -23


class Matrix:
    """Small seekable array fixture for the streaming reader."""

    samplerate = RATE
    channels = 2

    def __init__(self, rows):
        self.data = np.zeros((rows, 2), dtype=np.float32)

    def __len__(self):
        return len(self.data)

    def seek(self, pos):
        self.pos = pos

    def read(self, count, **kwargs):
        return self.data[self.pos:self.pos + count].copy()


def output(*estimates, rate=RATE):
    return SimpleNamespace(
        stems=[SimpleNamespace(data=value) for value in estimates], sample_rate=rate
    )


def split(source, model, quality="standard"):
    blocks = p._isolation_blocks(source, model, quality)
    result = [np.concatenate(part) for part in zip(*blocks)]
    for stem in result:
        assert stem.shape == source.data.shape
        assert np.isfinite(stem).all()
        assert stem.min() >= -1 and stem.max() <= 1 - LSB
    np.testing.assert_array_equal(result[0] + result[1], source.data)
    return result


class Isolation(unittest.TestCase):
    def setUp(self):
        quiet = patch.object(p, "status", Mock())
        quiet.start()
        self.addCleanup(quiet.stop)

    def test_alignment_context_and_tail_padding(self):
        for size in (1, STEP - 1, STEP, STEP + 1, STEP + HALF, 3 * STEP + 9):
            with self.subTest(size=size):
                src = Matrix(size)
                # Constant offsets and sparse labels expose channel swaps,
                # dropped samples and off-by-one errors at both seam edges.
                src.data[:] = [0.125, -0.25]
                for pos in (0, STEP - HALF, STEP - 1, STEP, STEP + HALF, size - 1):
                    if pos < size:
                        src.data[pos] = [-0.75, 0.0625]
                sizes = []

                def predict(rate, samples):
                    self.assertEqual(rate, RATE)
                    self.assertTrue(samples.flags.c_contiguous)
                    self.assertEqual(samples.dtype, np.float32)
                    self.assertEqual(samples.shape[0], 2)
                    self.assertLessEqual(samples.shape[1], 254976)
                    self.assertGreaterEqual(samples.shape[1], 3 * RATE)
                    sizes.append(samples.shape[1])
                    if size == 1:
                        self.assertFalse(samples[:, 1:].any())
                    return output(samples * 0.75, samples * 0.25)

                vocal, _ = split(src, SimpleNamespace(process=predict))
                np.testing.assert_array_equal(vocal, src.data * 0.75)
                self.assertEqual(len(sizes), (size + STEP - 1) // STEP)

    def test_complementary_seam_into_silence(self):
        src = Matrix(2 * STEP)
        src.data[0] = [0.125, -0.125]
        model = Mock()

        def predict(rate, samples):
            offset = np.full_like(samples, 0.25)
            return output(samples / 2 + offset, samples / 2 - offset)

        model.process.side_effect = predict
        vocal, _ = split(src, model)
        self.assertEqual(model.process.call_count, 1)
        ramp = vocal[STEP - HALF:STEP + HALF]
        self.assertTrue(np.all(ramp[0] == 0.25))
        self.assertTrue(np.all(ramp[-1] == 0))
        self.assertLess(np.abs(np.diff(ramp[:, 0])).max(), 0.00002)
        self.assertFalse(vocal[STEP + HALF:].any())

    def test_detail_cancels_polarity_independent_bias(self):
        src = Matrix(13)
        src.data[:] = [0.5, -0.25]
        model = Mock()

        def predict(rate, samples):
            # Two independent estimates with both common and differential error.
            return output(0.75 * samples + 0.0625, 0.25 * samples - 0.03125)

        model.process.side_effect = predict
        single, _ = split(src, model)
        self.assertEqual(model.process.call_count, 1)
        detailed, _ = split(src, model, "detail")
        self.assertEqual(model.process.call_count, 3)
        np.testing.assert_array_equal(detailed, 0.75 * src.data)
        np.testing.assert_array_equal(single - detailed, 0.046875)

    def test_pcm24_projection_handles_both_polarities(self):
        mix = np.array([[-1, 1 - LSB], [LSB, -LSB], [0.25, -0.125]], dtype=np.float32)
        estimate = np.array([[8, -8], [-15, 15], [0.13, -0.1]], dtype=np.float32)
        vocal, backing = p._pcm24_pair(mix, estimate)
        np.testing.assert_array_equal(vocal + backing, mix)
        for part in (vocal, backing):
            self.assertTrue(np.all((part >= -1) & (part <= 1 - LSB)))
            np.testing.assert_array_equal(part / LSB, np.rint(part / LSB))

    def test_reject_incomplete_or_nonfinite_output(self):
        full = np.zeros((2, 10), dtype=np.float32)
        for bad in (
            output(full, full, rate=48000), output(full),
            output(full, full[:1]), output(full[:, :-1], full),
            output(full[0], full), output(full, full.T),
            output(full, np.zeros((2, 11), dtype=np.float32)),
            output(full, np.full_like(full, np.nan)),
        ):
            with self.assertRaises(RuntimeError):
                p._uvr_difference(Mock(process=Mock(return_value=bad)), full, 10)
        with self.assertRaises(RuntimeError):
            split(Matrix(0), Mock())
        src = Matrix(1)
        src.data[0, 0] = np.inf
        with self.assertRaises(RuntimeError):
            split(src, Mock())

    @unittest.skipUnless(shutil.which("ffmpeg"), "Requires local FFmpeg")
    def test_vocal_layer_matches_fractional_guide_length(self):
        with tempfile.TemporaryDirectory() as folder:
            project = Path(folder)
            source = project / "guide.wav"
            frames = 48001
            sf.write(source, np.zeros((frames, 2)), 48000, subtype="PCM_24")
            sherpa = Mock()
            with (
                patch.dict(sys.modules, {"sherpa_onnx": sherpa}),
                patch.object(p, "result") as result,
            ):
                p.run("isolate", dict(project=folder, source=str(source),
                                      isolationQuality="detail", vocalLayer=True))
            [vocal] = [Path(path) for path in result.call_args.kwargs["files"]]
            self.assertEqual(vocal.name, "vocals.wav")
            self.assertEqual(set(vocal.parent.glob("*.wav")), {vocal})
            info = sf.info(vocal)
            self.assertEqual((info.frames, info.samplerate, info.channels, info.subtype),
                             (frames, 48000, 2, "PCM_24"))
            self.assertFalse(sf.read(vocal)[0].any())
            sherpa.OfflineSourceSeparation.return_value.process.assert_not_called()

    @unittest.skipUnless(os.environ.get("VM_UVR_INTEGRATION") == "1", "Optional UVR weights")
    def test_pinned_stereo_model(self):
        # Numerical markers flank an inference boundary with a short tail.
        # This checks the actual backend's shape, polarity and summation.
        from studio_assets import SHERPA
        with tempfile.TemporaryDirectory() as folder:
            model = Path(folder) / "uvr.onnx"
            from common import fetch
            fetch(SHERPA + "source-separation-models/UVR-MDX-NET-Voc_FT.onnx", model,
                  "e411182ce2c53541fefdcc99a8f46f2fe03978eb22038b9497c1d9d95a00fad4")
            x = np.zeros((STEP + 37, 2), dtype=np.float32)
            x[[0, STEP - 1, STEP + 1, -1]] = [0.125, -0.25]
            def decode(src, dest, rate, channels):
                sf.write(dest, x, rate, subtype="PCM_24")
            with patch.object(p, "UVR", model), patch.object(p, "convert", side_effect=decode):
                files = p.isolate(None, Path(folder), "detail")
            v, a = (sf.read(path, dtype="float32")[0] for path in files)
            np.testing.assert_array_equal(v + a, x)
            self.assertTrue(np.isfinite(v).all() and np.isfinite(a).all())

    def test_silence_cache_and_cancel(self):
        with tempfile.TemporaryDirectory() as folder:
            project = Path(folder)
            source = project / "input.txt"
            source.write_text("test")
            args = dict(project=folder, source=str(source))
            # The decoder stub produces only digital silence. Exercise the
            # actual 24-bit file writers and atomic result publication.
            def decode(src, dest, rate, channels):
                sf.write(dest, np.zeros((39, channels)), rate, subtype="PCM_24")

            def interrupted(f, model, quality):
                yield (np.zeros((1, 2)), np.zeros((1, 2)))
                raise SystemExit(143)

            sherpa = Mock()
            old = project / ("isolate-" + p.key([1, {}, [p.digest(source)]]))
            old.mkdir()
            (old / "outputs.json").write_text("[]")
            with (
                patch.dict(sys.modules, {"sherpa_onnx": sherpa}),
                patch.object(p, "convert", side_effect=decode) as decoder,
                patch.object(p, "result") as result,
            ):
                p.run("isolate", args)
                files = list(map(Path, result.call_args.kwargs["files"]))
                self.assertEqual([x.name for x in files], ["vocals.wav", "accompaniment.wav"])
                for path in files:
                    info = sf.info(path)
                    self.assertEqual((info.frames, info.channels, info.samplerate, info.subtype),
                                     (39, 2, RATE, "PCM_24"))
                    self.assertFalse(sf.read(path)[0].any())
                p.run("isolate", dict(args, isolationQuality="standard"))
                self.assertEqual(decoder.call_count, 1)
                before = set(project.iterdir())
                with patch.object(p, "_isolation_blocks", interrupted), self.assertRaises(SystemExit):
                    p.run("isolate", dict(args, isolationQuality="detail"))
                self.assertEqual(set(project.iterdir()), before)
                self.assertEqual(result.call_count, 2)
                p.run("isolate", dict(args, isolationQuality="detail"))
                self.assertNotEqual(result.call_args.kwargs["files"][0], str(files[0]))
                self.assertEqual(decoder.call_count, 3)
                sherpa.OfflineSourceSeparation.return_value.process.assert_not_called()


if __name__ == "__main__":
    unittest.main()
