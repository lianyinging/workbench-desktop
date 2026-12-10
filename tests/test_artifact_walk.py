"""list_artifacts must never descend into OS application-data directories.

On macOS 14+, merely traversing ~/Library/Application Support (other apps' containers)
trips the App Data TCC protection and the user gets an alarming "OpenWorker would like to
access data from other apps" prompt. The artifacts panel refreshes after every turn, so a
home-directory workspace produced that prompt unprompted. Pruning must happen DURING the
walk (rglob descends first and filters after, which is what caused the bug).
"""

import os

from coworker.server.manager import SessionManager
from coworker.tools.search import OS_DATA_DIRS


def _ws(tmp_path):
    ws = tmp_path / "home"
    (ws / "Library" / "Application Support" / "SomeOtherApp").mkdir(parents=True)
    (ws / "Library" / "Application Support" / "SomeOtherApp" / "secrets.json").write_text("{}")
    (ws / "Library" / "notes.md").write_text("# private")
    (ws / "node_modules" / "pkg").mkdir(parents=True)
    (ws / "node_modules" / "pkg" / "readme.md").write_text("# dep")
    (ws / "report.md").write_text("# real artifact")
    return ws


def test_os_data_dirs_are_not_traversed(tmp_path, monkeypatch):
    ws = _ws(tmp_path)
    walked: list[str] = []
    real_walk = os.walk

    def spy(top, *a, **k):
        for dirpath, dirs, files in real_walk(top, *a, **k):
            walked.append(dirpath)
            yield dirpath, dirs, files

    monkeypatch.setattr("coworker.server.manager.os.walk", spy)
    m = SessionManager(data_dir=tmp_path / "data", workspace=str(ws))
    names = [a["name"] for a in m.list_artifacts("s1")]

    assert "report.md" in names
    # The private file is skipped AND its directory was never entered (the TCC trigger).
    assert "notes.md" not in names
    assert "secrets.json" not in names
    assert not any("Library" in p for p in walked), f"descended into Library: {walked}"
    assert not any("node_modules" in p for p in walked)


def test_os_data_dirs_cover_mac_and_windows():
    assert {"Library", "AppData", "Application Data"} <= OS_DATA_DIRS


def test_tool_result_spills_are_not_listed_as_artifacts(tmp_path):
    """Bounded tool-result dumps (0005-read_file-content.txt) are mid-turn
    intermediates — never "产出文件" cards / rail artifacts."""
    ws = tmp_path / "scratch"
    ws.mkdir()
    (ws / "report.html").write_text("<h1>final</h1>", encoding="utf-8")
    spill = ws / "tool-output"
    spill.mkdir()
    (spill / "0005-read_file-content.txt").write_text("huge", encoding="utf-8")
    (spill / "0006-read_file-content.txt").write_text("huge2", encoding="utf-8")
    # Same naming sometimes lands at scratch root.
    (ws / "0007-run_shell.txt").write_text("shell dump", encoding="utf-8")

    m = SessionManager(data_dir=tmp_path / "data", workspace=str(ws))
    # Orphan/temp workspace → scan root is the workspace itself.
    names = [a["name"] for a in m.list_artifacts("s1")]
    assert "report.html" in names
    assert "0005-read_file-content.txt" not in names
    assert "0006-read_file-content.txt" not in names
    assert "0007-run_shell.txt" not in names


def test_intermediate_named_dumps_are_not_listed_as_artifacts(tmp_path):
    """MCP/working dumps (*_raw*, *tmp*, cache dirs) are not final handoffs."""
    ws = tmp_path / "scratch"
    ws.mkdir()
    (ws / "tx_kline.json").write_text("{}", encoding="utf-8")
    (ws / "tx_quote.txt").write_text("ok", encoding="utf-8")
    (ws / "tx_quote_raw.txt").write_text("raw", encoding="utf-8")
    (ws / "analysis_tmp.csv").write_text("a,b\n", encoding="utf-8")
    cache = ws / "cache"
    cache.mkdir()
    (cache / "blob.json").write_text("{}", encoding="utf-8")
    (ws / "summary.md").write_text("# final", encoding="utf-8")

    m = SessionManager(data_dir=tmp_path / "data", workspace=str(ws))
    names = [a["name"] for a in m.list_artifacts("s1")]
    assert "summary.md" in names
    assert "tx_kline.json" in names
    assert "tx_quote.txt" in names
    assert "tx_quote_raw.txt" not in names
    assert "analysis_tmp.csv" not in names
    assert "blob.json" not in names


def test_process_helpers_listed_but_only_documents_marked_final(tmp_path):
    """产出文件 keeps helpers; 最终产物 is documents / declared handoffs."""
    ws = tmp_path / "scratch"
    ws.mkdir()
    (ws / "report.pdf").write_bytes(b"%PDF-1.4")
    (ws / "export_report.py").write_text("print('handoff')\n", encoding="utf-8")
    (ws / "verify_final.py").write_text("print(1)\n", encoding="utf-8")
    (ws / "check_toc_numbers.py").write_text("print(1)\n", encoding="utf-8")
    (ws / "build-docx.js").write_text("console.log(1)\n", encoding="utf-8")
    (ws / "notes.md").write_text("# draft\n", encoding="utf-8")

    m = SessionManager(data_dir=tmp_path / "data", workspace=str(ws))
    arts = m.list_artifacts("s1")
    by_name = {a["name"]: a for a in arts}
    assert "report.pdf" in by_name and by_name["report.pdf"]["final"] is True
    assert "export_report.py" in by_name and by_name["export_report.py"]["final"] is False
    assert "verify_final.py" in by_name and by_name["verify_final.py"]["final"] is False
    assert "check_toc_numbers.py" in by_name
    assert "build-docx.js" in by_name
    assert "notes.md" in by_name and by_name["notes.md"]["final"] is False
    finals = [a["name"] for a in arts if a.get("final")]
    assert finals == ["report.pdf"]
