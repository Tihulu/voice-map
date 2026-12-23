"""Coordinate recipes. Only the network-isolated workers open the source media."""

import json
import os
from pathlib import Path
import subprocess
import sys
from common import result, status, workspace


def run(args):
    project = str(workspace(args))
    source = args.get("source", "")
    goal = args.get("goal")
    files = []

    def job(action, **params):
        env = dict(os.environ)
        if action == "narrate":
            env["VM_NARRATOR"] = params.get("language", "en")
        if action == "music":
            env["VM_MUSIC_VARIANT"] = (
                "turbo" if params.get("mode") == "compose" else "base"
            )
            lyrics = params.get("lyrics", "").strip()
            env["VM_MUSIC_LYRICS"] = (
                "1"
                if params.get("mode") == "compose"
                and lyrics
                and lyrics.casefold() != "[instrumental]"
                else "0"
            )
        proc = subprocess.Popen(
            ["/bin/bash", str(Path(__file__).with_name("runtime.sh")), action],
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        )
        proc.stdin.write(json.dumps(dict(params, project=project)))
        proc.stdin.close()
        data = None
        issue = ""
        for line in proc.stdout:
            if line.startswith("VM_RESULT "):
                data = json.loads(line[10:])
            else:
                print(line.rstrip(), flush=True)
                if line.startswith("VM Operation failed · "):
                    issue = line.removeprefix("VM Operation failed · ").strip()
        if proc.wait() != 0 or data is None:
            raise RuntimeError(
                issue or f"The {action} stage failed. See the activity log."
            )
        return data

    def audio(action, **params):
        data = job(action, **params)
        files.extend(data["files"])
        return data["files"]

    def convert_voice(wav, target):
        data = job(
            "map", channels=[dict(path=wav, model=target, pitch=args.get("pitch", 0))]
        )
        files.append(data["tracks"][0])
        return data["tracks"][0]

    if goal not in ("restore", "narrate", "vocals", "music", "midi"):
        raise ValueError("Choose a production workflow.")
    if goal in ("restore", "vocals", "midi") and not source:
        raise ValueError("Choose a source file.")
    if goal == "vocals" and args.get("mode") == "replace" and not args.get("target"):
        raise ValueError("Select a target RVC voice in the model library.")
    if (
        goal == "vocals"
        and args.get("mode") == "learn"
        and not str(args.get("name", "")).strip()
    ):
        raise ValueError("Enter a name for the new voice.")
    if goal == "restore":
        if args.get("removeMusic"):
            source = audio("isolate", source=source)[0]
        audio(
            "polish" if args.get("mode") == "polish" else "clean",
            source=source,
            strength=args.get("strength", 0.8),
        )
    elif goal == "narrate":
        wav = audio(
            "narrate",
            text=args.get("text", ""),
            speed=args.get("speed", 1),
            language=args.get("language", "en"),
        )[0]
        if args.get("target"):
            convert_voice(wav, args["target"])
    elif goal == "vocals":
        vocal, backing = audio("isolate", source=source)
        if args.get("mode") in ("learn", "replace"):
            vocal = audio("polish", source=vocal, strength=args.get("strength", 0.55))[
                0
            ]
            if args["mode"] == "learn":
                data = job(
                    "train",
                    samples=[vocal],
                    name=args.get("name"),
                    epochs=args.get("epochs", 100),
                    batch=args.get("batch", 4),
                )
                files.append(data["weight"])
                if data.get("index"):
                    files.append(data["index"])
            else:
                voice = convert_voice(vocal, args["target"])
                audio("remix", source=backing, layer=voice, gain=args.get("gain", 0))
    elif goal == "music":
        mode = args.get("mode", "compose")
        if mode != "compose" and not source:
            raise ValueError("Choose the music you want to edit.")
        if mode == "master":
            audio("master", source=source, lufs=args.get("lufs", -14))
        else:
            settings = {
                k: args[k]
                for k in (
                    "mode",
                    "prompt",
                    "lyrics",
                    "bpm",
                    "key",
                    "meter",
                    "steps",
                    "seed",
                    "duration",
                    "instrument",
                    "gain",
                    "start",
                    "end",
                    "songLanguage",
                )
                if k in args
            }
            audio("music", source=source if mode != "compose" else "", **settings)
    else:
        if args.get("removeMusic"):
            source = audio("isolate", source=source)[0]
        audio(
            "midi",
            source=source,
            sensitivity=args.get("sensitivity", 0.5),
            minNote=args.get("minNote", 100),
            program=args.get("program", 0),
        )
    result(files=files, folder=str(Path(files[-1]).parent), goal=goal)


if __name__ == "__main__":
    try:
        run(json.load(sys.stdin))
    except Exception as exc:
        status("Operation failed · " + str(exc))
        sys.exit(1)
