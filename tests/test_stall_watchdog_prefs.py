"""stall_watchdog prefs: normalize + persist defaults for the GUI watchdog."""

from coworker.server.manager import SessionManager


def test_stall_watchdog_defaults(tmp_path):
    m = SessionManager(data_dir=tmp_path / "data", workspace=str(tmp_path / "ws"))
    cfg = m.stall_watchdog()
    assert cfg["enabled"] is True
    assert cfg["warn_sec"] == 90
    assert cfg["ask_sec"] == 300
    assert cfg["auto_stop"] is False
    assert cfg["auto_stop_sec"] == 900


def test_stall_watchdog_set_and_clamp(tmp_path):
    m = SessionManager(data_dir=tmp_path / "data", workspace=str(tmp_path / "ws"))
    out = m.set_stall_watchdog(
        {
            "enabled": True,
            "warn_sec": 120,
            "ask_sec": 60,  # below warn → lifted to warn
            "auto_stop": True,
            "auto_stop_sec": 30,  # below ask → lifted
        }
    )
    assert out["ok"] is True
    cfg = out["stall_watchdog"]
    assert cfg["warn_sec"] == 120
    assert cfg["ask_sec"] == 120
    assert cfg["auto_stop"] is True
    assert cfg["auto_stop_sec"] == 120
    assert m.get_settings()["stall_watchdog"]["ask_sec"] == 120
