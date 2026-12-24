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
_SUFFIX = re.compile(
    r"(?<=[a-zçğıöşüâîû])['’ʼ](?=(?:[yns]?[aeıiuü]|n?[ıiuü]n|n?[dt][ae](?:n|ki|y[ıi][mz])?"
    r"|y?l[ae]|l[ıiuü]|[ıiuü]nc[ıiuü]|[dt][ıiuü]r)(?!\w))"
)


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
        terms[left] = right

    # Whole terms, longest first. Neither side is interpreted as a pattern
    # or a substitution expression. Never reprocess a dictionary expansion.
    groups = {}
    for key in sorted(terms, key=len, reverse=True):
        groups.setdefault(key[0], []).append(key)
    parts, last, size = [], 0, len(text)
    for i, char in enumerate(text):
        if i < last or char not in groups or (i and (text[i-1].isalnum() or text[i-1] == "_")):
            continue
        for key in groups[char]:
            end = i + len(key)
            if not text.startswith(key, i) or (end < len(text) and (text[end].isalnum() or text[end] == "_")):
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
    text = _SUFFIX.sub("", _NUMBER.sub(_number, text))
    if len(text) > _MAX:
        raise ValueError("Split this expanded script into shorter sections.")
    return text
