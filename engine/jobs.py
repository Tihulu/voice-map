import json
import sys
from common import status


def main():
    if sys.argv[1] in ("map", "train"):
        import onnxruntime

        onnxruntime.disable_telemetry_events()
    args = json.load(sys.stdin)
    act = sys.argv[1]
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
        status("İşlem tamamlanamadı · " + str(exc))
        import traceback

        traceback.print_exc()
        sys.exit(1)
