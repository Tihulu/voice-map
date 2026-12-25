"""Coordinate recipes. Only the network-isolated workers open the source media."""

import json
import os
import secrets
from pathlib import Path
import subprocess
import sys
from common import result, status, workspace
from scenes import parse_scene
from voice_controls import controls


def layer_plan(args):
    """Validate all channel requests before starting the first guide."""
    from studio_assets import TRACKS, music_selection, music_spec

    names = args.get("instruments")
    if (
        not isinstance(names, list)
        or not 1 <= len(names) <= len(TRACKS)
        or any(not isinstance(name, str) or name not in TRACKS for name in names)
        or len(set(names)) != len(names)
    ):
        raise ValueError(f"Choose 1–{len(TRACKS)} distinct available instruments.")
    model = args.get("layerModel")
    if model is not None and not isinstance(model, str):
        raise ValueError("Choose an edit model from AI Market.")
    edit, _ = music_selection("layer", model)
    return list(names), edit, music_spec(edit)[3]


def collect_layers(job, take, recipe, steps):
    """Keep the original mix as each part's only reference."""
    names = recipe["instruments"]
    extract = recipe.get("partMode", "extract") == "extract"
    options = {
        key: recipe[key]
        for key in ("prompt", "bpm", "key", "meter", "songLanguage")
        if key in recipe
    }
    layers = []
    for pos, name in enumerate(names, 1):
        status(f"Take {take['number']} · Layer {pos}/{len(names)} · {name.replace('_', ' ')}")
        # UVR separates the complete vocal bus. Use per-part extraction when
        # backing singers have their own track to avoid including them twice.
        if extract and name == "vocals" and "backing_vocals" not in names:
            outputs = job(
                "isolate", source=take["audio"], isolationQuality="detail", vocalLayer=True
            )["files"]
            filename = "vocals.wav"
        else:
            params = dict(
                options, mode="layer", instrument=name, source=take["audio"],
                musicModel=recipe["layerModel"], steps=steps, seed=take["seed"],
                stemOnly=True, extractStem=extract,
            )
            if name in ("vocals", "backing_vocals") and "lyrics" in recipe:
                params["lyrics"] = recipe["lyrics"]
            outputs = job("music", **params)["files"]
            filename = "instrument.wav"
        # Older workers may also return a reference mix. Never append that
        # mix as a channel or use it as the next instrument's guide.
        candidates = [p for p in outputs if Path(p).name == filename]
        if len(candidates) != 1 or candidates[0] == take["audio"] or any(
            part["path"] == candidates[0] for part in layers
        ):
            raise RuntimeError(f"No distinct instrument file was returned for {name}.")
        path = candidates[0]
        layers.append(dict(instrument=name, path=path))
    return layers


def run(args):
    project = str(workspace(args))
    source = args.get("source", "")
    goal = args.get("goal")
    files = []
    labels = {}
    takes = []
    recipe = {}

    def job(action, **params):
        env = dict(os.environ)
        if action == "narrate":
            env["VM_NARRATOR"] = params.get("language", "en")
        if action == "music":
            from studio_assets import music_selection

            env["VM_MUSIC_MODEL"], env["VM_MUSIC_PLANNER"] = music_selection(
                params.get("mode", "compose"), params.get("musicModel"), params.get("plannerModel")
            )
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

    def isolate(wav):
        return audio(
            "isolate", source=wav, isolationQuality=args.get("isolationQuality", "standard")
        )

    def convert_voice(wav, target, options):
        data = job("map", channels=[dict(path=wav, model=target, **controls(options))])
        files.append(data["tracks"][0])
        return data["tracks"][0]

    def narration_settings(opts):
        return {
            k: opts[k]
            for k in (
                "language",
                "speed",
                "sentencePause",
                "pronunciations",
                "timbreVariation",
                "rhythmVariation",
            )
            if k in opts
        }

    if goal not in (
        "restore",
        "narrate",
        "vocals",
        "music",
        "midi",
        "voice",
        "preview",
    ):
        raise ValueError("Choose a production workflow.")
    if goal in ("voice", "preview"):
        if not source or not args.get("target"):
            raise ValueError("Choose a source recording and an installed target voice.")
        controls(args)
        clip = job(
            "audition",
            source=source,
            whole=goal == "voice",
            start=args.get("previewStart", -1),
            length=args.get("previewLength", 6),
        )
        original = clip["files"][0]
        changed = convert_voice(original, args["target"], args)
        if goal == "preview":
            result(
                goal=goal,
                slot=str(args.get("slot", "")),
                signature=str(args.get("signature", "")),
                original=original,
                mapped=changed,
                start=clip["start"],
                duration=clip["duration"],
            )
        else:
            result(
                goal=goal,
                files=[changed],
                labels={changed: "Converted recording"},
                folder=str(Path(changed).parent),
            )
        return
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
            source = isolate(source)[0]
        audio(
            "polish" if args.get("mode") == "polish" else "clean",
            source=source,
            strength=args.get("strength", 0.8),
        )
    elif goal == "narrate":
        if args.get("mode") == "dialogue":
            cast, lines = parse_scene(args.get("cast"), str(args.get("script", "")))
            for role in cast:
                controls(role)
                if not 0 <= float(role.get("pause", 0.30)) <= 5:
                    raise ValueError("Use a line pause between 0 and 5 seconds.")
                own = [l for l in lines if l["role"] == role["name"]]
                rendered = job(
                    "narrate",
                    entries=[l["text"] for l in own],
                    **narration_settings(role),
                )["files"]
                if len(rendered) != len(own):
                    raise RuntimeError(
                        "The narrator did not finish all dialogue lines."
                    )
                for l, path in zip(own, rendered):
                    l.update(path=path, pause=role.get("pause", 0.30))
            names = [r["name"] for r in cast]
            scene = job("dialogue", names=names, lines=lines)
            rows = [
                dict(path=wav, model=r.get("target", ""), **controls(r))
                for r, wav in zip(cast, scene["tracks"])
            ]
            if any(row["model"] or row["gainDb"] for row in rows):
                route = job(
                    "map" if any(row["model"] for row in rows) else "mix", channels=rows
                )
                scene = job(
                    "scene-export",
                    names=names,
                    tracks=route["tracks"],
                    mix=route["mix"],
                    cues=scene["cues"],
                )
            files.extend([scene["mix"], *scene["tracks"], *scene["cues"]])
            labels.update(
                {
                    scene["mix"]: "Full dialogue mix",
                    **{
                        p: n + " · aligned voice"
                        for p, n in zip(scene["tracks"], names)
                    },
                }
            )
        else:
            wav = audio(
                "narrate", text=args.get("text", ""), **narration_settings(args)
            )[0]
            labels[wav] = "Original narration"
            if args.get("target"):
                changed = convert_voice(wav, args["target"], args)
                labels[changed] = "Mapped narration"
    elif goal == "vocals":
        vocal, backing = isolate(source)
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
                voice = convert_voice(vocal, args["target"], args)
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
                    "musicModel",
                    "plannerModel",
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
                    "guidance",
                    "sourceInfluence",
                    "lyricTemperature",
                    "continueAt",
                    "extension",
                )
                if k in args
            }
            settings["mode"] = mode
            recipe = dict(settings, source=source if mode != "compose" else "")
            layered = mode == "compose" and args.get("outputMode") == "layers"
            if layered:
                instruments, edit, steps = layer_plan(args)
                part_mode = args.get("partMode", "extract")
                if part_mode not in ("extract", "perform"):
                    raise ValueError("Choose how to prepare the instrument tracks.")
                recipe.update(outputMode="layers", instruments=instruments, layerModel=edit,
                              partMode=part_mode)
            count = int(args.get("takes", 1))
            if not 1 <= count <= 4:
                raise ValueError("Choose 1–4 takes.")
            seed = int(args.get("seed", -1))
            if not -1 <= seed <= 2147483647:
                raise ValueError("Choose a valid seed or −1 for a new set.")
            if seed == -1:
                seed = secrets.randbelow(2147483648)
            for i in range(count):
                current = (seed + i) % 2147483648
                status(f"Take {i + 1}/{count} · seed {current}")
                rendered = audio(
                    "music",
                    source=source if mode != "compose" else "",
                    **dict(settings, seed=current),
                )
                primary = rendered[-1] if mode == "layer" else rendered[0]
                take = dict(number=i + 1, seed=current, files=rendered, audio=primary)
                takes.append(take)
                for f in rendered:
                    labels[f] = f"Take {i + 1} · " + Path(f).name
                if layered:
                    take["layers"] = collect_layers(job, take, recipe, steps)
                    for layer in take["layers"]:
                        path = layer["path"]
                        files.append(path)
                        take["files"].append(path)
                        name = layer["instrument"].replace("_", " ").capitalize()
                        labels[path] = f"Take {i + 1} · {name}"

    else:
        if args.get("removeMusic"):
            source = isolate(source)[0]
        audio(
            "midi",
            source=source,
            sensitivity=args.get("sensitivity", 0.5),
            minNote=args.get("minNote", 100),
            program=args.get("program", 0),
        )
    result(
        files=files,
        folder=str(Path(files[-1]).parent),
        goal=goal,
        labels=labels,
        takes=takes,
        recipe=recipe,
    )


if __name__ == "__main__":
    try:
        run(json.load(sys.stdin))
    except Exception as exc:
        status("Operation failed · " + str(exc))
        sys.exit(1)
