"""Run Spotify Basic Pitch with a verified local execution provider."""

import csv
import os
import platform
from pathlib import Path
import numpy as np
from common import status
from production import convert, number


def backend():
    import basic_pitch as bp
    from basic_pitch.inference import Model
    import onnxruntime as ort

    ort.disable_telemetry_events()
    modeldir = Path(bp.__file__).parent / "saved_models/icassp_2022"
    network = modeldir / "nmp.onnx"
    wrapped = Model.__new__(Model)
    if platform.system() == "Darwin" and platform.machine() == "arm64":
        try:
            import coremltools as ct

            wrapped.model = ct.models.MLModel(
                str(modeldir / "nmp.mlpackage"), compute_units=ct.ComputeUnit.ALL
            )
            wrapped.model_type = Model.MODEL_TYPES.COREML
            wrapped.predict(np.zeros((1, 43844, 1), np.float32))
            status(
                "Basic Pitch · Core ML · CPU, GPU and Neural Engine eligible; Core ML schedules each operation"
            )
            return wrapped
        except Exception as exc:
            status(
                "Core ML could not execute this model; trying ONNX: " + str(exc)[:180]
            )
    if Path("/dev/accel").exists():
        try:
            import openvino as ov

            core = ov.Core()
            npu = next(d for d in core.available_devices if d.split(".")[0] == "NPU")
            graph = core.read_model(str(network))
            graph.reshape({graph.input(0): [1, 43844, 1]})
            compiled = core.compile_model(graph, npu)
            names = (
                "StatefulPartitionedCall:1",
                "StatefulPartitionedCall:2",
                "StatefulPartitionedCall:0",
            )

            class OpenVinoModel(Model):
                def predict(self, x):
                    y = compiled([x])
                    return {
                        k: y[compiled.output(n)]
                        for k, n in zip(("note", "onset", "contour"), names)
                    }

            selected = OpenVinoModel.__new__(OpenVinoModel)
            selected.predict(np.zeros((1, 43844, 1), np.float32))
            status("Basic Pitch · OpenVINO · " + npu)
            return selected
        except Exception as exc:
            status(
                "NPU model was unavailable; using another execution provider: "
                + str(exc)[:180]
            )
    providers = ort.get_available_providers()
    order = ["CPUExecutionProvider"]
    if "CUDAExecutionProvider" in providers:
        try:
            if hasattr(ort, "preload_dlls"):
                ort.preload_dlls(directory="")
            order.insert(0, "CUDAExecutionProvider")
        except Exception:
            pass
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = min(4, os.cpu_count() or 2)
    wrapped.model_type = Model.MODEL_TYPES.ONNX
    try:
        wrapped.model = ort.InferenceSession(
            str(network), sess_options=opts, providers=order
        )
        wrapped.predict(np.zeros((1, 43844, 1), np.float32))
    except Exception:
        wrapped.model = ort.InferenceSession(
            str(network), sess_options=opts, providers=["CPUExecutionProvider"]
        )
    status("Basic Pitch · " + ", ".join(wrapped.model.get_providers()))
    return wrapped


def transcribe(src, tmp, args):
    from basic_pitch.inference import predict

    pcm = tmp / "decoded.wav"
    convert(src, pcm, 22050, 1)
    onset = number(args.get("sensitivity", 0.5), 0.05, 0.95, "Onset threshold")
    minimum = number(args.get("minNote", 100), 25, 1000, "Minimum note length")
    _, midi, notes = predict(
        pcm,
        backend(),
        onset_threshold=onset,
        frame_threshold=0.3,
        minimum_note_length=minimum,
    )
    program = int(number(args.get("program", 0), 0, 127, "MIDI program"))
    for instrument in midi.instruments:
        instrument.program = program
    dest = tmp / "transcription.mid"
    midi.write(str(dest))
    events = tmp / "notes.csv"
    with events.open("w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(("start_seconds", "end_seconds", "midi_note", "amplitude"))
        for a, b, n, v, _ in notes:
            writer.writerow((round(a, 5), round(b, 5), n, round(float(v), 5)))
    pcm.unlink()
    status(f"{len(notes)} note events")
    return [dest, events]
