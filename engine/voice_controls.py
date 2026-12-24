"""Validated, normalized controls shared by every voice-mapping entry point."""

import math

DEFAULTS = dict(
    pitch=0,
    indexRate=0.65,
    protection=0.34,
    dynamics=0.75,
    correction=0.0,
    blend=1.0,
    gainDb=0.0,
)


def controls(row):
    bounds = {"pitch": (-24, 24), "gainDb": (-36, 12)}
    values = {}
    for name, default in DEFAULTS.items():
        value = float(row.get(name, default))
        low, high = bounds.get(name, (0, 1))
        if not math.isfinite(value) or not low <= value <= high:
            raise ValueError(f"{name} must be between {low} and {high}.")
        if name == "pitch" and not value.is_integer():
            raise ValueError("Pitch must be a whole number of semitones.")
        values[name] = int(value) if name == "pitch" else value
    return values


def neural_settings(params, has_index):
    retrieval = params["indexRate"] if has_index else 0.0
    protection = params["protection"] if retrieval else DEFAULTS["protection"]
    return dict(
        pitch=params["pitch"],
        index_rate=retrieval,
        protect=round(0.5 * (1 - protection), 7),
        volume_envelope=round(1 - params["dynamics"], 7),
        f0_autotune=params["correction"] > 0,
        f0_autotune_strength=params["correction"],
    )
