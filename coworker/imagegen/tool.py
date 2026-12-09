"""Agent tool: text model calls `generate_image`; this talks to a configured image model."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

import aisuite as ai

from .client import ImageGenError, generate_image_bytes, provider_creds_for_model
from .detect import bare_model_id, is_image_gen_model

_SCHEMA = {
    "type": "function",
    "function": {
        "name": "generate_image",
        "description": (
            "Generate an image from a detailed English or Chinese prompt using the user's "
            "configured text-to-image model (e.g. qwen-image-3.0, dall-e-3). "
            "Use this when the user asks to draw, illustrate, or generate a picture. "
            "Write a rich, concrete prompt yourself (subject, style, lighting, composition) "
            "rather than passing a vague one-liner. "
            "The file is saved under the session scratch (Artifacts panel), not the project "
            "workspace. On success, cite it with [Title](artifact:relative/path). "
            "If no image model is configured, tell the user to add one under Models & Keys "
            "(do not pretend you painted the image)."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "prompt": {
                    "type": "string",
                    "description": "Full image-generation prompt (detailed).",
                },
                "size": {
                    "type": "string",
                    "description": 'Pixel size like "1024x1024", "1280x720", or "720x1280" (optional).',
                },
                "filename": {
                    "type": "string",
                    "description": (
                        "Optional relative path under the session scratch / Artifacts folder "
                        "(default generated/…). Must end in .png/.jpg/.webp."
                    ),
                },
            },
            "required": ["prompt"],
        },
    },
}


def make_generate_image_tool(
    *,
    secrets: Any,
    workspace: Path,
    resolve_model: Callable[[], Optional[str]],
    artifact_root: Optional[Path] = None,
) -> Callable[..., Any]:
    """Build `generate_image`. `resolve_model` returns the full id to use, or None.

    Files land under `artifact_root` when set (session scratch), else `workspace`.
    That keeps deliverables in the Artifacts panel for folder-gated sessions whose
    workspace is a real project tree.
    """
    out_root = Path(artifact_root or workspace).expanduser().resolve()

    def generate_image(
        prompt: str,
        size: str = "1024x1024",
        filename: str = "",
    ) -> dict[str, Any]:
        model = None
        try:
            model = resolve_model()
        except Exception as exc:  # noqa: BLE001
            return {"error": f"Could not resolve image model: {exc}"}
        if not model:
            return {
                "error": (
                    "No text-to-image model is configured. "
                    "In Settings → Models & Keys, add an image model "
                    "(for example qwen:qwen-image-3.0 or openai:dall-e-3) and keep the provider key saved."
                )
            }
        if not is_image_gen_model(model):
            return {
                "error": (
                    f"Configured image model {model!r} does not look like a text-to-image model. "
                    "Pick a dedicated image model in Settings."
                )
            }
        try:
            _provider, api_key, base_url = provider_creds_for_model(model, secrets)
            data, mime = generate_image_bytes(
                model=model,
                prompt=prompt,
                api_key=api_key,
                base_url=base_url,
                size=size or "1024x1024",
            )
        except ImageGenError as exc:
            return {"error": str(exc), "model": model}
        except Exception as exc:  # noqa: BLE001
            return {"error": f"{exc.__class__.__name__}: {exc}", "model": model}

        rel = _safe_relpath(filename) or _default_relpath(mime)
        dest = (out_root / rel).resolve()
        try:
            dest.relative_to(out_root)
        except ValueError:
            return {"error": "filename escapes the artifacts folder"}
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        return {
            "ok": True,
            "model": model,
            "bare_model": bare_model_id(model),
            "path": rel.replace("\\", "/"),
            "bytes": len(data),
            "mime": mime,
            "hint": f"Cite as [{Path(rel).stem}](artifact:{rel.replace(chr(92), '/')})",
        }

    generate_image.__name__ = "generate_image"
    generate_image.__doc__ = _SCHEMA["function"]["description"]
    generate_image.__aisuite_tool_metadata__ = ai.ToolMetadata(
        name="generate_image",
        category="media",
        risk_level="low",
        capabilities=["image_gen"],
        requires_approval=False,
    )
    generate_image.__coworker_schema__ = _SCHEMA
    return generate_image


_SAFE_NAME = re.compile(r"[^A-Za-z0-9._/\-]+")


def _safe_relpath(filename: str) -> Optional[str]:
    raw = (filename or "").strip().lstrip("/").replace("\\", "/")
    if not raw or ".." in raw.split("/"):
        return None
    raw = _SAFE_NAME.sub("_", raw)
    lower = raw.lower()
    if not lower.endswith((".png", ".jpg", ".jpeg", ".webp")):
        raw = raw.rstrip(".") + ".png"
    return raw


def _default_relpath(mime: str) -> str:
    ext = ".jpg" if mime == "image/jpeg" else ".webp" if mime == "image/webp" else ".png"
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    return f"generated/image-{stamp}{ext}"
