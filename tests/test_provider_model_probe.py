"""Settings ▸ Models: refresh list + per-model probe (P0)."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from coworker.providers.registry import get_descriptor
from coworker.server.manager import SessionManager


class _FakeSecrets:
    def __init__(self, profiles: dict | None = None):
        self._profiles = profiles or {}

    def get(self, name: str):
        return self._profiles.get(name)


def _mgr(profiles: dict | None = None) -> SessionManager:
    m = object.__new__(SessionManager)
    m.secrets = _FakeSecrets(profiles)
    return m


def test_openai_compat_list_parses_ids(monkeypatch, tmp_path):
    captured: dict = {}

    def fake_get(url, **kwargs):
        captured["url"] = url
        captured["headers"] = kwargs.get("headers")
        return SimpleNamespace(
            status_code=200,
            json=lambda: {"data": [{"id": "qwen3-max"}, {"id": "qwen-plus"}]},
        )

    monkeypatch.setattr("httpx.get", fake_get)
    mgr = _mgr({"provider:qwen": {"api_key": "sk-test", "base_url": "https://example.com/v1"}})
    d = get_descriptor("qwen")
    assert d is not None
    res = mgr._openai_compat_provider_models("qwen", d)
    assert res["alive"] is True
    assert [r["name"] for r in res["models"]] == ["qwen3-max", "qwen-plus"]
    assert res["models"][0]["model"] == "qwen:qwen3-max"
    assert captured["url"] == "https://example.com/v1/models"


def test_probe_provider_model_ok(monkeypatch):
    def fake_post(url, **kwargs):
        assert url.endswith("/chat/completions")
        assert kwargs["json"]["model"] == "qwen3-max"
        assert kwargs["json"]["max_tokens"] == 1
        return SimpleNamespace(status_code=200, json=lambda: {}, text="")

    monkeypatch.setattr("httpx.post", fake_post)
    mgr = _mgr({"provider:qwen": {"api_key": "sk-test"}})
    res = mgr.probe_provider_model("qwen", "qwen:qwen3-max")
    assert res == {"ok": True, "model": "qwen:qwen3-max"}


def test_probe_provider_model_not_found(monkeypatch):
    def fake_post(url, **kwargs):
        return SimpleNamespace(
            status_code=404,
            json=lambda: {"error": {"message": "model does not exist"}},
            text="",
        )

    monkeypatch.setattr("httpx.post", fake_post)
    mgr = _mgr({"provider:qwen": {"api_key": "sk-test"}})
    res = mgr.probe_provider_model("qwen", "qwen:nope")
    assert res["ok"] is False
    assert "model does not exist" in res["error"]


def test_local_model_facts_routes_cloud_vendor(monkeypatch):
    mgr = _mgr({"provider:qwen": {"api_key": "sk-test"}})

    def fake_list(name, d):
        return {"provider": name, "models": [{"name": "x", "model": "qwen:x"}], "alive": True}

    monkeypatch.setattr(mgr, "_openai_compat_provider_models", fake_list)
    res = mgr.local_model_facts("qwen")
    assert res["models"][0]["name"] == "x"
