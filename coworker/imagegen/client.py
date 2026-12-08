"""Call provider image-generation APIs and return PNG/JPEG bytes.

Primary path: OpenAI-compatible `POST {base}/images/generations` (OpenAI DALL·E /
gpt-image, Qwen Image 2.1+/3.0 on DashScope compatible-mode).

Fallback for older Qwen Image (`qwen-image`, `qwen-image-plus`): DashScope
`multimodal-generation` (sync) then async `text2image/image-synthesis`.
"""

from __future__ import annotations

import base64
import time
from typing import Any, Optional
from urllib.parse import urlparse

import httpx

from .detect import bare_model_id


class ImageGenError(Exception):
    """User-facing generation failure."""


def generate_image_bytes(
    *,
    model: str,
    prompt: str,
    api_key: str,
    base_url: str,
    size: str = "1024x1024",
    timeout: float = 120.0,
) -> tuple[bytes, str]:
    """Return `(image_bytes, mime)`. Raises ImageGenError on failure."""
    prompt = (prompt or "").strip()
    if not prompt:
        raise ImageGenError("prompt is empty")
    if not api_key:
        raise ImageGenError("API key missing for the image model’s provider")
    bare = bare_model_id(model)
    base = (base_url or "").rstrip("/")
    if not base:
        raise ImageGenError("No endpoint configured for the image model’s provider")

    # 1) OpenAI-compatible images API (preferred when the vendor supports it).
    try:
        return _openai_images(
            base=base, api_key=api_key, model=bare, prompt=prompt, size=size, timeout=timeout
        )
    except ImageGenError as exc:
        openai_err = str(exc)
    except Exception as exc:  # noqa: BLE001
        openai_err = f"{exc.__class__.__name__}: {exc}"

    # 2) DashScope native routes for Qwen Image family.
    if "qwen-image" in bare.lower() or "dashscope" in base.lower():
        try:
            return _dashscope_multimodal(
                base=base, api_key=api_key, model=bare, prompt=prompt, size=size, timeout=timeout
            )
        except ImageGenError:
            pass
        try:
            return _dashscope_async_text2image(
                base=base, api_key=api_key, model=bare, prompt=prompt, size=size, timeout=timeout
            )
        except ImageGenError as exc:
            raise ImageGenError(
                f"Image generation failed. compatible-mode: {openai_err}; dashscope: {exc}"
            ) from exc

    raise ImageGenError(openai_err)


def _openai_images(
    *, base: str, api_key: str, model: str, prompt: str, size: str, timeout: float
) -> tuple[bytes, str]:
    url = base + "/images/generations"
    body: dict[str, Any] = {
        "model": model,
        "prompt": prompt,
        "n": 1,
        "size": _openai_size(size),
        "response_format": "b64_json",
    }
    # Some vendors ignore response_format and only return urls.
    with httpx.Client(timeout=timeout) as client:
        resp = client.post(
            url,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json=body,
        )
        if resp.status_code >= 400:
            # Retry without response_format (Qwen 3.x compatible-mode).
            body.pop("response_format", None)
            resp = client.post(
                url,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json=body,
            )
        if resp.status_code >= 400:
            raise ImageGenError(_http_err(resp))
        data = resp.json()
    return _bytes_from_openai_payload(data, client_timeout=timeout)


def _bytes_from_openai_payload(data: Any, *, client_timeout: float) -> tuple[bytes, str]:
    items = data.get("data") if isinstance(data, dict) else None
    if not isinstance(items, list) or not items:
        raise ImageGenError("Image API returned no data")
    item = items[0] if isinstance(items[0], dict) else {}
    b64 = item.get("b64_json") or item.get("b64")
    if b64:
        return base64.b64decode(b64), "image/png"
    url = item.get("url")
    if url:
        return _download(url, timeout=client_timeout)
    raise ImageGenError("Image API returned neither b64_json nor url")


def _dashscope_host(base: str) -> str:
    """`…/compatible-mode/v1` → `https://dashscope….aliyuncs.com`."""
    parsed = urlparse(base if "://" in base else "https://" + base)
    host = parsed.netloc or parsed.path.split("/")[0]
    if not host:
        host = "dashscope.aliyuncs.com"
    return f"{parsed.scheme or 'https'}://{host}"


def _dashscope_size(size: str) -> str:
    """OpenAI `1024x1024` → DashScope `1328*1328` (closest common square)."""
    s = (size or "").lower().replace("×", "x").replace("*", "x")
    mapping = {
        "1024x1024": "1328*1328",
        "1280x720": "1664*928",
        "720x1280": "928*1664",
        "1792x1024": "1664*928",
        "1024x1792": "928*1664",
    }
    if s in mapping:
        return mapping[s]
    if "x" in s:
        w, _, h = s.partition("x")
        if w.isdigit() and h.isdigit():
            return f"{w}*{h}"
    return "1328*1328"


def _openai_size(size: str) -> str:
    s = (size or "1024x1024").lower().replace("*", "x").replace("×", "x")
    return s if "x" in s else "1024x1024"


def _dashscope_multimodal(
    *, base: str, api_key: str, model: str, prompt: str, size: str, timeout: float
) -> tuple[bytes, str]:
    host = _dashscope_host(base)
    url = f"{host}/api/v1/services/aigc/multimodal-generation/generation"
    body = {
        "model": model,
        "input": {
            "messages": [{"role": "user", "content": [{"text": prompt}]}],
        },
        "parameters": {
            "prompt_extend": True,
            "watermark": False,
            "size": _dashscope_size(size),
        },
    }
    with httpx.Client(timeout=timeout) as client:
        resp = client.post(
            url,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json=body,
        )
        if resp.status_code >= 400:
            raise ImageGenError(_http_err(resp))
        data = resp.json()
    # output.choices[0].message.content[].image  or similar
    out = data.get("output") if isinstance(data, dict) else None
    if isinstance(out, dict):
        choices = out.get("choices") or []
        if choices and isinstance(choices[0], dict):
            msg = choices[0].get("message") or {}
            content = msg.get("content") or []
            if isinstance(content, list):
                for part in content:
                    if not isinstance(part, dict):
                        continue
                    img = part.get("image") or part.get("url")
                    if img:
                        return _download(str(img), timeout=timeout)
        results = out.get("results") or []
        if results and isinstance(results[0], dict) and results[0].get("url"):
            return _download(str(results[0]["url"]), timeout=timeout)
    raise ImageGenError("DashScope multimodal response had no image url")


def _dashscope_async_text2image(
    *, base: str, api_key: str, model: str, prompt: str, size: str, timeout: float
) -> tuple[bytes, str]:
    host = _dashscope_host(base)
    create = f"{host}/api/v1/services/aigc/text2image/image-synthesis"
    body = {
        "model": model,
        "input": {"prompt": prompt},
        "parameters": {"size": _dashscope_size(size), "n": 1, "prompt_extend": True, "watermark": False},
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "X-DashScope-Async": "enable",
    }
    with httpx.Client(timeout=timeout) as client:
        resp = client.post(create, headers=headers, json=body)
        if resp.status_code >= 400:
            raise ImageGenError(_http_err(resp))
        data = resp.json()
        task_id = ((data.get("output") or {}) if isinstance(data, dict) else {}).get("task_id")
        if not task_id:
            raise ImageGenError("DashScope async create returned no task_id")
        poll = f"{host}/api/v1/tasks/{task_id}"
        deadline = time.time() + min(timeout, 180.0)
        while time.time() < deadline:
            time.sleep(1.5)
            pr = client.get(poll, headers={"Authorization": f"Bearer {api_key}"})
            if pr.status_code >= 400:
                raise ImageGenError(_http_err(pr))
            pdata = pr.json()
            out = pdata.get("output") if isinstance(pdata, dict) else {}
            status = (out or {}).get("task_status") or (out or {}).get("status")
            if status in ("SUCCEEDED", "succeeded", "SUCCESS"):
                results = (out or {}).get("results") or []
                if results and isinstance(results[0], dict) and results[0].get("url"):
                    return _download(str(results[0]["url"]), timeout=timeout)
                raise ImageGenError("DashScope task succeeded but returned no url")
            if status in ("FAILED", "failed", "CANCELED", "canceled"):
                raise ImageGenError(f"DashScope image task {status}: {(out or {}).get('message') or pdata}")
        raise ImageGenError("DashScope image task timed out")


def _download(url: str, *, timeout: float) -> tuple[bytes, str]:
    with httpx.Client(timeout=timeout, follow_redirects=True) as client:
        resp = client.get(url)
        if resp.status_code >= 400:
            raise ImageGenError(f"Could not download generated image (HTTP {resp.status_code})")
        ctype = (resp.headers.get("content-type") or "image/png").split(";")[0].strip()
        if not ctype.startswith("image/"):
            ctype = "image/png"
        return resp.content, ctype


def _http_err(resp: httpx.Response) -> str:
    try:
        body = resp.json()
        if isinstance(body, dict):
            err = body.get("error") or body.get("message") or body
            return f"HTTP {resp.status_code}: {err}"
    except Exception:
        pass
    return f"HTTP {resp.status_code}: {(resp.text or '')[:240]}"


def provider_creds_for_model(model: str, secrets: Any) -> tuple[str, str, str]:
    """Return `(provider_name, api_key, base_url)` for a full model id."""
    from ..providers.registry import get_descriptor
    from ..providers.router import DEFAULT_PROVIDER

    name = (model or "").strip()
    provider = DEFAULT_PROVIDER
    if ":" in name:
        prefix = name.split(":", 1)[0]
        if get_descriptor(prefix, secrets) is not None:
            provider = prefix
    d = get_descriptor(provider, secrets)
    if d is None:
        raise ImageGenError(f"Unknown provider for model {model!r}")
    profile = (secrets.get(f"provider:{provider}") or {}) if secrets is not None else {}
    api_key = str(profile.get("api_key") or "").strip()
    if not api_key and getattr(d, "env_key", None):
        import os

        api_key = os.environ.get(d.env_key, "").strip()
    base = str(profile.get("base_url") or "").strip().rstrip("/")
    if not base:
        base = next((str(f.default) for f in d.fields if f.key == "base_url" and f.default), "")
        base = str(base or "").rstrip("/")
    if provider == "openai" and not base:
        base = "https://api.openai.com/v1"
    return provider, api_key, base
