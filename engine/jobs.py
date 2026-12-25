import json
import sys
from common import status


def main():
    if sys.argv[1] == "map" and __import__("os").environ.get("VM_PROFILE_STACK") == "1":
        import faulthandler

        faulthandler.dump_traceback_later(80, repeat=False)
    if sys.argv[1] in ("map", "train"):
        import onnxruntime

        onnxruntime.disable_telemetry_events()
    args = json.load(sys.stdin)
    act = sys.argv[1]
    if act in ("market", "lyrics", "isolate"):
        import signal

        def cancel(signum, _frame):
            # Unwind TemporaryDirectory when Activity stops a transfer or split.
            raise SystemExit(128 + signum)

        signal.signal(signal.SIGTERM, cancel)
    if act in ("market", "lyrics"):
        if act == "lyrics":
            from lyrics import draft

            return draft(args)
        from market import market

        return market(args)
    if act in ("audition", "dialogue", "scene-export"):
        from scenes import audition_audio, assemble, export_scene

        return {
            "audition": audition_audio,
            "dialogue": assemble,
            "scene-export": export_scene,
        }[act](args)
    if act in (
        "isolate",
        "clean",
        "polish",
        "narrate",
        "remix",
        "master",
        "music",
        "midi",
    ):
        from production import run

        return run(act, args)
    if act in ("split", "pixit"):
        from separate import run

        args["mode"] = "pixit" if act == "pixit" else "turns"
        return run(args)
    if act in ("train", "collect", "map", "mix"):
        from rvc_engine import train, collect, render

        return {"train": train, "collect": collect, "map": render, "mix": render}[act](
            args
        )
    import catalog

    return {
        "search": catalog.search,
        "detail": catalog.detail,
        "download": catalog.install,
        "import": catalog.local,
    }[act](args)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        status("Operation failed · " + str(exc))
        import traceback

        traceback.print_exc()
        sys.exit(1)
