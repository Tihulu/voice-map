"""Validate voice character and the RVC controls at every mapping entry point."""

import math

DEFAULTS = {
    "character": 1.0,
    "pitch": 0,
    "pitchCents": 0,
    "pitchRange": 1.0,
    "filterRadius": 0,
    "indexRate": 0.65,
    "protection": 0.34,
    "dynamics": 0.75,
    "correction": 0.0,
    "blend": 1.0,
    "gainDb": 0.0,
    "method": "rmvpe",
    "speakerId": 0,
    "registerHz": 0,
    "formantTone": 1.0,
    "formantQuefrency": 1.0,
}
BOUNDS = {
    "pitch": (-24, 24),
    "pitchCents": (-100, 100),
    "pitchRange": (0, 2),
    "filterRadius": (0, 7),
    "gainDb": (-36, 12),
    "speakerId": (0, 65535),
    "registerHz": (0, 440),
    "formantTone": (0.5, 2.0),
    "formantQuefrency": (0.5, 2.0),
}


def controls(row):
    values = {}
    for name, default in DEFAULTS.items():
        if name == "method":
            value = row.get(name, default)
            if value not in ("rmvpe", "pm", "fcpe", "crepe", "singing"):
                raise ValueError("Choose an available pitch tracker.")
        else:
            try:
                value = float(row.get(name, default))
            except (TypeError, ValueError, OverflowError) as exc:
                raise ValueError(f"{name} must be a number.") from exc
            low, high = BOUNDS.get(name, (0, 1))
            if not math.isfinite(value) or not low <= value <= high:
                raise ValueError(f"{name} must be between {low} and {high}.")
            if name in ("pitch", "pitchCents", "filterRadius", "speakerId"):
                if not value.is_integer():
                    raise ValueError(f"{name} must be a whole number.")
                value = int(value)
            if name == "registerHz" and 0 < value < 65:
                raise ValueError(
                    "Choose 65–440 Hz for register matching, or 0 to keep the input register."
                )
        values[name] = value
    return values


def neural_settings(params, has_index):
    retrieval = params["indexRate"] * params["character"] if has_index else 0.0
    protection = params["protection"] if retrieval else DEFAULTS["protection"]
    settings = {
        "pitch": params["pitch"],
        "index_rate": retrieval,
        "protect": round(0.5 * (1 - protection), 7),
        "volume_envelope": round(1 - params["dynamics"], 7),
        "f0_autotune": params["correction"] > 0,
        "f0_autotune_strength": params["correction"],
    }
    # Omit unchanged switches so previous model-feature caches stay compatible.
    if params["pitchCents"]:
        settings["pitch"] += params["pitchCents"] / 100
    if params["filterRadius"]:
        settings["filter_radius"] = params["filterRadius"]
    if params["pitchRange"] != 1:
        settings["pitch_range"] = params["pitchRange"]
    if params["method"] != "rmvpe":
        settings["f0_method"] = params["method"]
    if params["speakerId"]:
        settings["sid"] = params["speakerId"]
    if params["registerHz"]:
        settings.update(
            proposed_pitch=True, proposed_pitch_threshold=params["registerHz"]
        )
    if params["formantTone"] != 1 or params["formantQuefrency"] != 1:
        settings.update(
            formant_shifting=True,
            formant_timbre=params["formantTone"],
            formant_qfrency=params["formantQuefrency"],
        )
    return settings
