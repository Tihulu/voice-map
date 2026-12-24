"""Offline catalog and optional public Hugging Face model discovery.

Only IDs from the local manifest can reach a downloader. Remote results are
descriptions or links to the existing, separate RVC inspection workflow.
"""
import json
import re
import shutil
import subprocess
import unicodedata
from urllib.parse import urlencode

from assets import ensure_sherpa, sherpa_paths
from common import EXTERNAL, ASSETS, model_dir, model_file, result, status
from market_data import ACE_REPO, ACE_REV, GGUF_FILES, NARRATORS
from studio_assets import (
    ACE, DEFAULT_SYNTH, DENOISE, ROOT, SHARED, SONG_PLANNER, UVR,
    fetch_music, music_spec, prepare,
)

HUB = "https://huggingface.co/"
SHERPA = "https://github.com/k2-fsa/sherpa-onnx/releases/tag/"
CEM_REPO = "dcx514ai/piper-tr-turkish-tts-high"
KEYWORDS = {
    "planner": "lyrics lyric writer song words şarkı sözü söz yazarı",
    "narrator": "text to speech TTS narrator seslendirme",
    "denoise": "audio repair noise reduction gürültü temizleme",
    "vocals": "vocal isolation stems instrumental vocals vokal ayırma enstrüman",
    "speakers": "speakers diarization konuşmacı ayrıştırma",
    "compose": "new songs müzik",
    "edit": "editing müzik düzenleme",
}


def present(path, size=None):
    """Fast inventory only. All fresh downloads are separately SHA-256 verified."""
    model_file(path)
    if not path.is_file() or path.is_symlink():
        return False
    actual = path.stat().st_size
    return actual == size if size is not None else actual > 0


def entry(identifier, name, category, role, size, installed, description, source, **extra):
    return dict(
        id=identifier, name=name, category=category, role=role, bytes=size,
        installed=installed, description=description, source=source,
        keywords=KEYWORDS.get(role, ""),
        available=True, default=False, variant="", precision="", steps=None,
        downloadBytes=0 if installed else size,
    ) | extra


def inventory():
    missing = {
        key: 0 if present(ACE / (key + ".gguf"), size) else size
        for key, (size, _) in GGUF_FILES.items()
    }
    for key, (size, _) in GGUF_FILES.items():
        role, variant, precision, steps = music_spec(key)
        required = SHARED if role in ("compose", "edit") else ()
        download = missing[key] + sum(missing[k] for k in required)
        if role == "shared":
            title = "Audio decoder" if variant == "vae" else "Text encoder"
            description = "Shared component for all ACE-Step 1.5 models."
        elif role == "planner":
            title = "Lyric planner " + variant
            description = "Draft original lyrics locally from a topic. Also plans songs with lyrics."
        else:
            title = {
                "turbo": "Turbo", "sft": "SFT", "base": "Base",
                "turbo-continuous": "Turbo Continuous",
                "turbo-shift1": "Turbo Shift 1", "turbo-shift3": "Turbo Shift 3",
            }[variant]
            purpose = "AI Fill and audio edits" if role == "edit" else "New songs"
            description = f"{purpose} · {steps} recommended steps. Includes missing shared weights."
        yield entry(
            key, f"ACE-Step 1.5 · {title} · {precision}", "music", role,
            size, download == 0, "GGUF · " + description, HUB + ACE_REPO + "/tree/" + ACE_REV,
            variant=variant, precision=precision, steps=steps, downloadBytes=download,
            default=key in (*DEFAULT_SYNTH.values(), SONG_PLANNER), dependencies=list(required),
        )

    for key, (voice, title, size, _) in NARRATORS.items():
        folder = model_dir(ROOT / ("vits-piper-" + voice))
        ready = present(folder / (voice + ".onnx"))
        if key == "tr-cem":
            ready = ready and present(folder / (voice + ".onnx.json"))
            source = HUB + CEM_REPO
        else:
            ready = ready and present(folder / "tokens.txt") and model_dir(folder / "espeak-ng-data").is_dir()
            source = SHERPA + "tts-models"
        lang, _, quality = voice.split("-")
        locale = "Türkçe" if lang == "tr_TR" else lang
        yield entry(
            key, title, "narration", "narrator", size, ready,
            f"Piper · {locale} · {quality} · Script narration and dialogue.", source,
            variant=lang, precision=quality,
        )
    yield entry(
        "gtcrn", "GTCRN", "repair", "denoise", 535638, present(DENOISE, 535638),
        "Clean up speech and reduce noise.", SHERPA + "speech-enhancement-models",
    )
    yield entry(
        "uvr", "UVR MDX-Net", "separation", "vocals", 66762795, present(UVR, 66762795),
        "Separate lead vocals and instrumental backing.", SHERPA + "source-separation-models",
    )
    seg, emb = sherpa_paths()
    need = (0 if present(seg) else 10918585) + (0 if present(emb, 26534404) else 26534404)
    yield entry(
        "sherpa", "Reverb + WeSpeaker", "separation", "speakers", 37452989, not need,
        "Speaker segmentation and voice embeddings.", SHERPA + "speaker-segmentation-models",
        downloadBytes=need,
    )


def install(item):
    key = item["id"]
    root = model_dir(ASSETS, create=True)
    required = item["downloadBytes"] or 0
    if item["role"] == "narrator":
        required *= 3  # Archive, unpacked model and pronunciation data.
    if required > shutil.disk_usage(root).free:
        raise ValueError("Not enough free space in the selected model folder.")
    status("Installing " + item["name"])
    if key in GGUF_FILES:
        for name in (*item["dependencies"], key):
            fetch_music(name)
    elif key in NARRATORS:
        prepare("narrate", key)
    elif key == "sherpa":
        ensure_sherpa()
    else:
        prepare({"uvr": "isolate", "gtcrn": "clean"}[key])


def discover(query):
    url = HUB + "api/models?" + urlencode({
        "search": query, "limit": 20, "sort": "downloads", "direction": -1,
    })
    payload = subprocess.check_output([
        "curl", "-q", "-fsS", "--max-time", "12", "--max-filesize", "2097152", url,
    ])
    hits = json.loads(payload)
    if not isinstance(hits, list):
        raise ValueError("Unexpected search response.")
    seen = {ACE_REPO.casefold(), CEM_REPO.casefold()}
    for hit in hits[:20]:
        if not isinstance(hit, dict) or hit.get("private"):
            continue
        repo = hit.get("id", hit.get("modelId"))
        if (not isinstance(repo, str) or not 1 <= len(repo) <= 180 or repo.casefold() in seen
                or ".." in repo or not re.fullmatch(r"[\w-][\w.-]*(?:/[\w-][\w.-]*)?", repo, re.ASCII)):
            continue
        seen.add(repo.casefold())
        parts = re.split("[/_.-]+", repo.lower())
        tags = hit.get("tags", [])
        rvc = "rvc" in parts or (isinstance(tags, list) and "rvc" in tags)
        yield entry(
            "hub:" + repo, repo, "community", "rvc" if rvc else "candidate",
            None, False,
            "Check available RVC files and license in Voice library." if rvc else
            "Community model. Compatibility with the installed engines is unverified.",
            HUB + repo, available=False, repo=repo,
        )


def words(text):
    folded = unicodedata.normalize("NFKD", text.casefold()).replace("ı", "i")
    return re.findall(r"[a-z0-9]+", "".join(c for c in folded if not unicodedata.combining(c)))


def matches(item, query):
    # A pasted publisher or repository name should lead to the verified card
    # even when the network is down or the upstream ID is deduplicated.
    source = item["source"].split("/tree/")[0]
    text = " ".join(item[k] for k in ("id", "name", "category", "role", "description", "variant", "keywords")) + " " + source
    parts = words(query)
    searchable = " ".join(words(text))
    return all(word in searchable for word in parts) if parts else not query


def market(args):
    mode = args.get("mode", "list")
    if mode not in ("list", "search", "install"):
        raise ValueError("Choose list, search or install.")
    items = list(inventory())
    extra = {}
    scope = "catalog"
    if mode == "install":
        target = next((r for r in items if r["id"] == args.get("modelId")), None)
        if not target:
            raise ValueError("Only supported models from the verified catalog can be installed.")
        install(target)
        items = list(inventory())
        if not any(r["id"] == target["id"] and r["installed"] for r in items):
            raise ValueError("The installed model is incomplete. Check your model folder.")
        extra["installedId"] = target["id"]
    elif mode == "search":
        query = args.get("query", "")
        if not isinstance(query, str) or len(query) > 180:
            raise ValueError("Use a search term of up to 180 characters.")
        query = query.strip()
        if query:
            items = [r for r in items if matches(r, query)]
            try:
                status("Searching public models on Hugging Face…")
                remote = list(discover(query))
            except (OSError, ValueError, subprocess.SubprocessError):
                extra["warning"] = "Could not reach Hugging Face. Showing catalog matches only."
            else:
                items.extend(remote)
                scope = "online"
    result(items=items, scope=scope, external=EXTERNAL, **extra)
