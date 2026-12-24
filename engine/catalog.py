"""Public Hugging Face model search and local, revision-pinned model imports."""

import json
import pickletools
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tempfile
from urllib.parse import quote, urlencode
from zipfile import ZipFile

from common import (
    EXTERNAL,
    MODELS,
    atomic_json,
    digest,
    fetch,
    key,
    model_dir,
    model_file,
    paths,
    result,
    status,
)

HUB = "https://huggingface.co"
LIMIT = 2 * 1024**3


def hub_json(path):
    body = subprocess.check_output(
        [
            "curl",
            "-fsSL",
            "--retry",
            "2",
            "--max-time",
            "60",
            "--max-filesize",
            "12582912",
            HUB + path,
        ]
    )
    return json.loads(body)


def rvc_file(filename):
    p = PurePosixPath(filename)
    return (
        not p.is_absolute()
        and ".." not in p.parts
        and p.suffix.lower() in (".pth", ".zip", ".index")
        and not p.name.lower().startswith(("g_", "d_", "trained_"))
    )


def repo_name(value):
    if (
        not re.fullmatch(
            r"[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*)?", value
        )
        or ".." in value
    ):
        raise ValueError("Invalid Hugging Face repository.")
    return value


def search(args):
    q = args.get("query", "").strip() or "RVC"
    if len(q) > 180:
        raise ValueError("Enter a shorter search term.")
    hits = hub_json(
        "/api/models?"
        + urlencode(
            {
                "search": q,
                "limit": 35,
                "sort": "downloads",
                "direction": -1,
                "full": "true",
            }
        )
    )
    rows = []
    for hit in hits:
        rid = hit["id"]
        filenames = [x["rfilename"] for x in hit.get("siblings", [])]
        if filenames and not any(
            rvc_file(x) and not x.lower().endswith(".index") for x in filenames
        ):
            continue
        lic = next(
            (t[8:] for t in hit.get("tags", []) if t.startswith("license:")), None
        )
        rows.append(
            {
                "repo": rid,
                "downloads": hit.get("downloads", 0),
                "license": lic or "See model card",
                "url": HUB + "/" + rid,
            }
        )
    result(hits=rows)


def detail(args):
    rid = repo_name(args["repo"])
    obj = hub_json("/api/models/" + rid)
    files = sorted(
        x["rfilename"] for x in obj.get("siblings", []) if rvc_file(x["rfilename"])
    )
    result(repo=rid, revision=obj["sha"], files=files, url=HUB + "/" + rid)


def check_checkpoint(path):
    # Inspect pickle metadata as instructions without executing/deserializing it.
    # Torch rechecks the full object using weights_only=True at actual inference.
    required = {"weight", "config", "emb_g.weight"}
    found = set()

    def scan(stream):
        for op, value, _ in pickletools.genops(stream):
            if isinstance(value, str) and value in required:
                found.add(value)

    try:
        from zipfile import is_zipfile

        if is_zipfile(path):
            with ZipFile(path) as archive:
                metadata = [
                    m
                    for m in archive.infolist()
                    if PurePosixPath(m.filename).name == "data.pkl"
                ]
                if len(metadata) != 1 or metadata[0].file_size > 32 * 1024**2:
                    raise ValueError("RVC model header not found.")
                scan(archive.read(metadata[0]))
        else:
            import io

            with path.open("rb") as source:
                header = io.BytesIO(source.read(32 * 1024**2))
            for _ in range(4):
                scan(header)
                if found == required:
                    break
    except (ValueError, EOFError, IndexError, UnicodeError) as error:
        raise ValueError(
            "This file does not contain a readable RVC inference weight."
        ) from error
    if not required.issubset(found):
        raise ValueError(
            "The file has no RVC speaker weights or inference configuration."
        )


def verify_model(ident):
    """Rebuild the library entry from fixed, content-addressed paths on disk."""
    if not isinstance(ident, str) or not re.fullmatch("[0-9a-f]{16}", ident):
        raise ValueError("Invalid voice ID.")
    folder = MODELS / ident
    meta = model_file(folder / "model.json")
    weight = model_file(folder / "voice.pth")
    index = model_file(folder / "voice.index")
    has_index = index.exists()
    if (
        not 0 < meta.stat().st_size <= 32768
        or not 0 < weight.stat().st_size <= LIMIT
        or (has_index and not 0 < index.stat().st_size <= LIMIT)
    ):
        raise ValueError("Invalid voice library file size.")
    data = json.loads(meta.read_text(encoding="utf-8"))
    if (
        not isinstance(data, dict)
        or data.get("id") != ident
        or data.get("type") != "RVC"
        or data.get("index") is not has_index
        or not isinstance(data.get("name"), str)
        or not data["name"].strip()
        or len(data["name"]) > 100
        or not isinstance(data.get("origin"), str)
        or len(data["origin"]) > 1024
    ):
        raise ValueError("Invalid voice library entry.")
    check_checkpoint(weight)
    if key([digest(weight), digest(index) if has_index else None]) != ident:
        raise ValueError("Voice files have changed. Import the original model again.")
    return {k: data[k] for k in ("id", "name", "type", "index", "origin")}


def add_model(weight, index=None, name=None, origin=None):
    if weight.suffix.lower() != ".pth" or weight.name.lower().startswith(("g_", "d_")):
        raise ValueError(
            "Choose an exported RVC inference weight. Generator and discriminator training checkpoints cannot be imported."
        )
    if not weight.stat().st_size or weight.stat().st_size > LIMIT:
        raise ValueError("Unsupported model file size.")
    if index and (
        index.suffix.lower() != ".index"
        or not index.is_file()
        or index.stat().st_size > LIMIT
        or (EXTERNAL and not index.stat().st_size)
    ):
        raise ValueError("Choose a valid companion .index file.")
    check_checkpoint(weight)
    model_id = key([digest(weight), digest(index) if index else None])
    folder = MODELS / model_id
    if not model_file(folder / "model.json").exists():
        model_dir(MODELS, create=True)
        with tempfile.TemporaryDirectory(dir=MODELS) as tmp:
            new = Path(tmp) / "item"
            new.mkdir()
            shutil.copyfile(weight, new / "voice.pth")
            if index:
                shutil.copyfile(index, new / "voice.index")
            atomic_json(
                new / "model.json",
                {
                    "id": model_id,
                    "name": (name or weight.stem)[:100],
                    "type": "RVC",
                    "index": bool(index),
                    "origin": origin or "Local file",
                },
            )
            new.rename(model_dir(folder))
    if EXTERNAL:
        return verify_model(model_id)
    return json.loads((folder / "model.json").read_text())


def local(args):
    (weight,) = paths([args["weight"]])
    index = paths([args["index"]])[0] if args.get("index") else None
    result(models=[add_model(weight, index, args.get("name"))])


def install(args):
    rid = repo_name(args["repo"])
    rev = args["revision"]
    selected = args["file"]
    if not re.fullmatch("[0-9a-f]{40}", rev):
        raise ValueError("Invalid model revision.")
    available = {
        x["rfilename"]
        for x in hub_json("/api/models/" + rid + "/revision/" + rev).get("siblings", [])
    }
    chosen = [selected]
    if args.get("index"):
        chosen.append(args["index"])
    if (
        any(x not in available or not rvc_file(x) for x in chosen)
        or PurePosixPath(selected).suffix.lower() not in (".pth", ".zip")
        or (len(chosen) > 1 and PurePosixPath(chosen[1]).suffix.lower() != ".index")
    ):
        raise ValueError("Choose a weight or archive from this model revision.")
    model_dir(MODELS, create=True)
    with tempfile.TemporaryDirectory(dir=MODELS) as tmp:
        base = Path(tmp)
        files = []
        for i, name in enumerate(chosen):
            status("Downloading model · " + name)
            dest = base / str(i) / PurePosixPath(name).name
            files.append(
                fetch(
                    f"{HUB}/{rid}/resolve/{rev}/" + quote(name, safe="/"),
                    dest,
                    limit=LIMIT,
                )
            )
        if selected.lower().endswith(".zip"):
            with ZipFile(files[0]) as z:
                members = [
                    i
                    for i in z.infolist()
                    if not i.is_dir()
                    and rvc_file(i.filename)
                    and PurePosixPath(i.filename).suffix.lower() in (".pth", ".index")
                ]
                if sum(i.file_size for i in members) > LIMIT or len(members) > 80:
                    raise ValueError("The archive is too large.")
                extracted = []
                for i, item in enumerate(members):
                    dest = (
                        base / "unpacked" / str(i) / PurePosixPath(item.filename).name
                    )
                    model_dir(dest.parent, create=True)
                    with z.open(item) as src, dest.open("wb") as out:
                        shutil.copyfileobj(src, out)
                    extracted.append(dest)
            weights = [x for x in extracted if x.suffix.lower() == ".pth"]
            indexes = [x for x in extracted if x.suffix.lower() == ".index"]
            if not weights:
                raise ValueError("No RVC inference model was found in the archive.")

            def paired(w):
                exact = [x for x in indexes if x.stem.casefold() == w.stem.casefold()]
                return (
                    exact[0]
                    if len(exact) == 1
                    else (
                        indexes[0] if len(weights) == 1 and len(indexes) == 1 else None
                    )
                )

            models = [
                add_model(w, paired(w), origin=f"{HUB}/{rid}/tree/{rev}")
                for w in weights
            ]
        else:
            models = [
                add_model(
                    files[0],
                    files[1] if len(files) > 1 else None,
                    origin=f"{HUB}/{rid}/tree/{rev}",
                )
            ]
    result(models=models)
