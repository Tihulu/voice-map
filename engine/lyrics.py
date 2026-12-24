"""Private, text-only drafts using the bundled planner's inspire mode."""
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile

from common import ROOT, result, status
from music_device import metal_route
from studio_assets import SONG_PLANNER, fetch_music, music_spec

LANGUAGES = {
    "tr": "Turkish", "en": "English", "de": "German", "fr": "French",
    "it": "Italian", "es": "Spanish", "pt": "Portuguese", "ru": "Russian",
    "ar": "Arabic", "fa": "Persian", "hi": "Hindi", "nl": "Dutch",
    "ja": "Japanese", "ko": "Korean", "zh": "Chinese", "pl": "Polish",
    "el": "Greek", "uk": "Ukrainian", "sv": "Swedish", "az": "Azerbaijani",
}
ALIASES = {name.casefold(): code for code, name in LANGUAGES.items()}
ALIASES.update({"türkçe": "tr", "turkce": "tr", "deutsch": "de", "english": "en"})


def request_for(args):
    topic = args.get("topic")
    if (not isinstance(topic, str) or not 1 <= len(topic.strip()) <= 1500
            or "\0" in topic or "<|" in topic):
        raise ValueError("Enter a topic of 1–1,500 characters without special control tokens.")
    lang = args.get("language", "en")
    if not isinstance(lang, str):
        raise ValueError("Select a language for the lyrics.")
    lang = lang.strip().casefold()
    code = ALIASES.get(lang, lang)
    if not re.fullmatch(r"[a-z]{2,3}(?:[-_][a-z]{2})?", code):
        raise ValueError("Use a language code such as tr, en or de.")
    code = re.split("[-_]", code)[0]
    name = LANGUAGES.get(code, code)
    planner = args.get("plannerModel") or SONG_PLANNER
    if music_spec(planner)[0] != "planner":
        raise ValueError("Choose a lyric planner in AI Market.")
    temperature = args.get("temperature", 0.85)
    if type(temperature) not in (int, float) or not 0.1 <= temperature <= 1.5:
        raise ValueError("Choose a variation value from 0.1 to 1.5.")
    # Construct from scratch. No caller-supplied mode, codes, model path,
    # project metadata or other unrelated editor fields reach the planner.
    return dict(
        lm_mode="inspire", lm_model=planner + ".gguf",
        lm_temperature=temperature, lm_seed=secrets.randbelow(2**31),
        caption=(f"Türkçe şarkı (Turkish). Konu: {topic.strip()}\n"
                 "Kıtaları ve nakaratı yalnızca Türkçe olan özgün şarkı sözleri yaz."
                 if code == "tr" else f"Write original lyrics in {name} about: {topic.strip()}"),
        vocal_language=code,
    )


def text_from(data):
    if (not isinstance(data, dict) or data.get("lm_mode") != "inspire"
            or data.get("audio_codes") not in (None, "")):
        raise ValueError("The planner returned an unexpected response. No draft was applied.")
    text = data.get("lyrics")
    if (not isinstance(text, str) or not text.strip() or len(text.strip()) > 12000
            or text.strip().casefold() == "[instrumental]" or "<|" in text or "\0" in text):
        raise ValueError("No usable lyrics returned. Try a more specific topic or another planner.")
    return text.strip()


def run_planner(binary, folder, context):
    # Use the same offline OS sandbox as the production workers. Do not pipe
    # native diagnostics into Activity because they may echo the user's text.
    command = [
        sys.executable, str(ROOT / "offline.py"), str(binary),
        "--models", "models", "--request", "draft.json", "--max-seq", str(context),
    ]
    route = metal_route(binary)
    if route:
        status(route)
    cpu = bool(route and route.startswith("CPU"))
    env = os.environ.copy()
    while True:
        if cpu and sys.platform == "darwin":
            env["GGML_METAL_DEVICES"] = "0"
        try:
            proc = subprocess.run(
                command + (["--device", "CPU"] if cpu else []),
                env=env, cwd=folder, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL, timeout=600,
            )
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("The lyric planner timed out. Try a smaller planner.") from exc
        if not proc.returncode:
            return
        if cpu:
            raise RuntimeError("The local planner stopped. Try a smaller lyric model in AI Market.")
        status("Retrying the text draft on CPU.")
        cpu = True


def turkish_signals(text):
    """Retry obvious language mismatches without requiring accents on every line."""
    body = re.sub(r"\[[^\]\n]*\]", " ", text).replace("İ", "i").lower()
    words = re.findall(r"[^\W\d_]+", body)
    accented = sum(any(c in word for c in "çğıöşü") for word in words)
    common = set(words) & {
        "ben", "sen", "o", "biz", "seni", "beni", "benim", "senin", "bana", "sana",
        "bir", "bu", "ve", "de", "da", "ne", "gibi", "hep", "var", "yok", "ile",
        "kalbim", "gece", "her", "zaman", "yine", "yol", "ama", "bile", "kadar",
    }
    return accented >= max(2, len(words) // 25) or len(common) >= 3


def draft(args):
    request = request_for(args)
    planner = request["lm_model"].removesuffix(".gguf")
    binary = Path(os.getenv("VM_MUSIC_BIN", ROOT / "ace-lm")).absolute().with_name("ace-lm")
    if not binary.is_file():
        raise ValueError("The bundled lyric planner is missing. Reinstall Voice Map.")
    weight = fetch_music(planner)
    status("Drafting lyrics locally · text only")
    with tempfile.TemporaryDirectory(prefix="voice-map-lyrics-") as directory:
        folder = Path(directory)
        # Expose just this verified planner in the registry. No user audio,
        # render model or decoder is needed for an inspire request.
        (folder / "models").mkdir()
        (folder / "models" / request["lm_model"]).symlink_to(weight.absolute())
        out = folder / "draft0.json"
        for attempt in range(2):
            (folder / "draft.json").write_text(json.dumps(request, ensure_ascii=False), encoding="utf-8")
            context = min(8192, max(4096, 2560 + len(request["caption"].encode())))
            run_planner(binary, folder, context)
            if not out.is_file() or out.stat().st_size > 512 * 1024:
                raise ValueError("The local planner returned no readable lyric draft.")
            lyrics = text_from(json.loads(out.read_text(encoding="utf-8")))
            if request["vocal_language"] != "tr" or turkish_signals(lyrics):
                break
            if attempt:
                raise ValueError("The draft may not be in Turkish. Try a topic in Turkish or select a larger lyric planner in AI Market.")
            status("The draft may be in another language. Retrying once in Turkish.")
            out.unlink()
            request.update(
                caption=f"{args['topic'].strip()} hakkında bir Türkçe şarkı. "
                        "Şarkının dili Türkçe. Sözler günlük Türkçeyle yazılmış, "
                        "duygulu, şiirsel ve akıcı.\n# Languages\ntr",
                lm_seed=secrets.randbelow(2**31), lm_temperature=min(request["lm_temperature"], 0.7),
            )
    result(lyrics=lyrics, language=request["vocal_language"], plannerModel=planner)
