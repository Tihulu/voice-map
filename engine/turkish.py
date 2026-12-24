"""Turkish narration input only. Keep the saved script and subtitles unchanged."""

import re
import unicodedata

_MAX = 240000
_ONES = "sıfır bir iki üç dört beş altı yedi sekiz dokuz".split()
_TENS = ["", "on", "yirmi", "otuz", "kırk", "elli", "altmış", "yetmiş", "seksen", "doksan"]
_SCALES = ["", "bin", "milyon", "milyar"]
_TERMS = {
    "dr.": "doktor", "prof.": "profesör", "doç.": "doçent",
    "örn.": "örneğin", "vb.": "ve benzeri", "vs.": "vesaire",
    "t.c.": "türkiye cumhuriyeti", "tl": "türk lirası",
}
# Avoid partial matches in identifiers, version numbers, dates and invalid times.
_NUMBER = re.compile(
    r"(?<![\w%/])(?<![0-9][.,:+-])([+-]?)(%[ \t]*)?"
    r"([0-9]{1,2}:[0-9]{2}|[0-9]{1,12}(?:,[0-9]{1,12})?)(%?)(?![\w%/]|[.,:+-][0-9])"
)
# Join only complete Turkish endings. Keep spelling (including final
# consonants) unless the user's dictionary gives an explicit pronunciation.
_SUFFIX = re.compile(r"(?<=[a-zçğıöşüâîû]{2})['’ʼ‘]([a-zçğıöşü]{1,14})(?!\w)")
_ENDINGS = set((
    "a e ı i u ü ya ye yı yi yu yü na ne nı ni nu nü sı si su sü "
    "ın in un ün nın nin nun nün la le yla yle lı li lu lü "
    "ıncı inci uncu üncü ncı nci ncu ncü dır dir dur dür tır tir tur tür"
).split())
for _roots, _tails in (
    ("da ta nda", "yım yız sın sınız lar dır ydı ydım ydın ydık ydınız ydılar ymış ymışım ymışız ymışlar"),
    ("de te nde", "yim yiz sin siniz ler dir ydi ydim ydin ydik ydiniz ydiler ymiş ymişim ymişiz ymişler"),
):
    for _root in _roots.split():
        _ENDINGS.add(_root)
        _ENDINGS.update(_root + tail for tail in _tails.split())
        _ENDINGS.update(_root + tail for tail in "n ki kini kine kinin kiler kileri kilerin kilerden kilerle yken".split())
_QUOTES = str.maketrans({"’": "'", "ʼ": "'", "‘": "'"})


def _lower(s):
    return unicodedata.normalize("NFC", s).replace("I", "ı").replace("İ", "i").lower().replace("i\u0307", "i")


def _terms(text, dictionary):
    if not isinstance(dictionary, str) or len(dictionary) > 4000:
        raise ValueError("Use up to 4,000 characters for pronunciations.")
    terms = _TERMS.copy()
    lines = [line for line in dictionary.split("\n") if line.strip()]
    if len(lines) > 100:
        raise ValueError("Use up to 100 pronunciation entries.")
    for line in lines:
        left, _, right = _lower(line).partition("=")
        left, right = left.strip(), right.strip()
        if not (1 <= len(left) <= 80 and 1 <= len(right) <= 160):
            raise ValueError("Use word = reading on each line (up to 80 and 160 characters).")
        terms[left.translate(_QUOTES)] = right

    # Whole terms, longest first. Neither side is interpreted as a pattern
    # or a substitution expression. Never reprocess a dictionary expansion.
    groups = {}
    for key in sorted(terms, key=len, reverse=True):
        groups.setdefault(key[0], []).append(key)
    parts, last, size = [], 0, len(text)
    # Match the user's typed apostrophe against typographic variants without
    # rewriting surrounding quotes or treating a suffix as another term.
    lookup = text.translate(_QUOTES)
    for i, char in enumerate(lookup):
        if i < last or char not in groups or (i and (lookup[i-1].isalnum() or lookup[i-1] == "_")):
            continue
        if i >= 2 and lookup[i-1] == "'" and lookup[i-2].isalpha():
            continue
        for key in groups[char]:
            end = i + len(key)
            if not lookup.startswith(key, i) or (end < len(lookup) and (lookup[end].isalnum() or lookup[end] == "_")):
                continue
            size += len(terms[key]) - len(key)
            if size > _MAX:
                raise ValueError("Split this expanded script into shorter sections.")
            parts.extend((text[last:i], terms[key]))
            last = end
            break
    return "".join(parts) + text[last:]


def _integer(digits):
    if digits.startswith("0"):
        return " ".join(_ONES[int(d)] for d in digits)
    n, words = int(digits), []
    for scale in range(3, -1, -1):
        block, n = divmod(n, 1000 ** scale)
        if not block:
            continue
        if not (scale == 1 and block == 1):
            hundreds, tail = divmod(block, 100)
            if hundreds > 1:
                words.append(_ONES[hundreds])
            if hundreds:
                words.append("yüz")
            if tail >= 10:
                words.append(_TENS[tail // 10])
            if tail % 10:
                words.append(_ONES[tail % 10])
        if scale:
            words.append(_SCALES[scale])
    return " ".join(words)


def _number(match):
    sign, prefix, value, suffix = match.groups()
    if ":" in value:
        hour, minute = value.split(":")
        if sign or prefix or suffix or int(hour) > 23 or int(minute) > 59:
            return match.group()
        if int(hour) == 0 and minute == "00":
            return "sıfır sıfır"
        return _integer(str(int(hour))) + ("" if minute == "00" else " " + _integer(minute))
    if prefix and suffix:
        return match.group()
    return ({"-": "eksi ", "+": "artı ", "": ""}[sign]
            + ("yüzde " if prefix or suffix else "")
            + " virgül ".join(map(_integer, value.split(","))))


def turkish_reading(text, dictionary=""):
    if not isinstance(text, str) or len(text) > 80000:
        raise ValueError("Use a script of up to 80,000 characters.")
    text = _terms(_lower(text), dictionary)
    text = _NUMBER.sub(_number, text)
    text = _SUFFIX.sub(lambda m: m[1] if m[1] in _ENDINGS else m[0], text)
    if len(text) > _MAX:
        raise ValueError("Split this expanded script into shorter sections.")
    return text
