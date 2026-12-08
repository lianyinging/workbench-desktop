"""Heuristics for text-to-image model ids (not chat / agent models)."""

from __future__ import annotations

# Substrings matched against the bare model id (after `provider:`).
_IMAGE_GEN_MARKERS = (
    "qwen-image",
    "dall-e",
    "dalle",
    "gpt-image",
    "flux",
    "wanx",
    "wan2.",
    "stable-diffusion",
    "sdxl",
    "imagen-",
    "imagen3",
    "imagen4",
    "midjourney",
    "ideogram",
    "recraft",
    "black-forest",
    "kolors",
)


def bare_model_id(model: str) -> str:
    model = (model or "").strip()
    if ":" in model:
        return model.split(":", 1)[1]
    return model


def is_image_gen_model(model: str) -> bool:
    """True when this id looks like a text-to-image (or image-edit) model, not a chat LLM."""
    name = bare_model_id(model).lower()
    if not name:
        return False
    return any(m in name for m in _IMAGE_GEN_MARKERS)
