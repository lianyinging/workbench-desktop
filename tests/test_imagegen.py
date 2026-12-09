"""Text-to-image detection + generate_image tool (mocked HTTP)."""

from __future__ import annotations

import base64
from pathlib import Path

import httpx
import pytest

from coworker.imagegen.client import ImageGenError, generate_image_bytes
from coworker.imagegen.detect import is_image_gen_model
from coworker.imagegen.tool import make_generate_image_tool
from coworker.providers.capabilities import capabilities_for


@pytest.mark.parametrize(
    "model, expect",
    [
        ("qwen:qwen-image-3.0", True),
        ("qwen:qwen3-max", False),
        ("dall-e-3", True),
        ("openai:gpt-image-1", True),
        ("flux-pro", True),
        ("anthropic:claude-sonnet-4", False),
    ],
)
def test_is_image_gen_model(model: str, expect: bool) -> None:
    assert is_image_gen_model(model) is expect


def test_capabilities_image_gen_not_tools() -> None:
    caps = capabilities_for("qwen:qwen-image-3.0")
    assert caps.image_gen is True
    assert caps.tools is False


def test_generate_image_bytes_openai_b64(monkeypatch: pytest.MonkeyPatch) -> None:
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16

    class FakeResp:
        status_code = 200
        headers = {"content-type": "application/json"}

        def json(self):
            return {"data": [{"b64_json": base64.b64encode(png).decode()}]}

        @property
        def text(self):
            return ""

    class FakeClient:
        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def post(self, url, headers=None, json=None):
            assert url.endswith("/images/generations")
            assert json["model"] == "qwen-image-3.0"
            assert json["prompt"] == "a cat"
            return FakeResp()

    monkeypatch.setattr(httpx, "Client", FakeClient)
    data, mime = generate_image_bytes(
        model="qwen:qwen-image-3.0",
        prompt="a cat",
        api_key="sk-test",
        base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
    )
    assert data.startswith(b"\x89PNG")
    assert mime == "image/png"


def test_generate_image_tool_writes_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    png = b"\x89PNG\r\n\x1a\n" + b"fake"

    def fake_bytes(**kwargs):
        return png, "image/png"

    monkeypatch.setattr(
        "coworker.imagegen.tool.generate_image_bytes",
        fake_bytes,
    )
    monkeypatch.setattr(
        "coworker.imagegen.tool.provider_creds_for_model",
        lambda model, secrets: ("qwen", "sk", "https://example.com/v1"),
    )

    tool = make_generate_image_tool(
        secrets=None,
        workspace=tmp_path,
        resolve_model=lambda: "qwen:qwen-image-3.0",
    )
    out = tool(prompt="blue sky", filename="generated/sky.png")
    assert out.get("ok") is True
    assert out["path"] == "generated/sky.png"
    assert (tmp_path / "generated/sky.png").read_bytes() == png
    assert "artifact:generated/sky.png" in out["hint"]


def test_generate_image_tool_writes_to_artifact_root(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Folder-gated sessions: workspace ≠ scratch; images must land in scratch."""
    workspace = tmp_path / "repo"
    scratch = tmp_path / "scratch"
    workspace.mkdir()
    scratch.mkdir()
    png = b"\x89PNG\r\n\x1a\n" + b"scratch-img"

    monkeypatch.setattr(
        "coworker.imagegen.tool.generate_image_bytes",
        lambda **kwargs: (png, "image/png"),
    )
    monkeypatch.setattr(
        "coworker.imagegen.tool.provider_creds_for_model",
        lambda model, secrets: ("qwen", "sk", "https://example.com/v1"),
    )

    tool = make_generate_image_tool(
        secrets=None,
        workspace=workspace,
        resolve_model=lambda: "qwen:qwen-image-3.0",
        artifact_root=scratch,
    )
    out = tool(prompt="diving cat", filename="generated/diving_cat.png")
    assert out.get("ok") is True
    assert out["path"] == "generated/diving_cat.png"
    assert (scratch / "generated/diving_cat.png").read_bytes() == png
    assert not (workspace / "generated/diving_cat.png").exists()
    assert "artifact:generated/diving_cat.png" in out["hint"]


def test_generate_image_tool_requires_model(tmp_path: Path) -> None:
    tool = make_generate_image_tool(
        secrets=None,
        workspace=tmp_path,
        resolve_model=lambda: None,
    )
    out = tool(prompt="anything")
    assert "error" in out
    assert "No text-to-image model" in out["error"]


def test_generate_image_bytes_empty_prompt() -> None:
    with pytest.raises(ImageGenError):
        generate_image_bytes(
            model="dall-e-3",
            prompt="  ",
            api_key="sk",
            base_url="https://api.openai.com/v1",
        )
