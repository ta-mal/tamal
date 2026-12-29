"""Per-ticket decision entries (TM-2039): the index and the shared-list check."""

import subprocess
from pathlib import Path

import decision_entries as de
import pytest

GOOD = """### 2026-12-29 · A thing decided

- Status: proposed
- Recorded by: PR #1, author x
- Now: 2026-12-29: in the TM-5 PR, a thing
- Links: #5
"""

TOPIC = """# POS sync

## Now

Status (2026-12-08): something.

- 2026-12-01: old bullet.

## Open questions

### 2026-12-01 · A question

## Decisions

### 2026-12-01 · Old entry

- Status: active
"""

CONTRACT = """# 03 - Tamal API contract (v0.34)

Date: 2026-12-02. Status: proposed.

## 1. Wire rules
"""


def _entry(root: Path, area: str, name: str, text: str = GOOD) -> None:
    folder = root / de.ENTRIES / area
    folder.mkdir(parents=True, exist_ok=True)
    (root / de.DECISIONS / f"{area}.md").write_text(TOPIC)
    (folder / name).write_text(text)


def test_a_good_file_is_read() -> None:
    entry = de.parse_entry("pos-sync", "TM-5.md", GOOD)
    assert isinstance(entry, de.Entry)
    assert (entry.date, entry.title, entry.ticket) == ("2026-12-29", "A thing decided", 5)
    assert entry.now == "2026-12-29: in the TM-5 PR, a thing"


@pytest.mark.parametrize(
    ("name", "text", "word"),
    [
        ("tm-5.md", GOOD, "name it"),
        ("TM-5.md", "## wrong\n- Status: x\n- Links: y\n", "first line"),
        ("TM-5.md", GOOD.replace("- Links: #5\n", ""), "Links"),
        ("TM-5.md", GOOD.replace("- Status: proposed\n", ""), "Status"),
        ("TM-5.md", "", "first line"),
    ],
)
def test_a_bad_file_says_what_is_wrong(name: str, text: str, word: str) -> None:
    result = de.parse_entry("pos-sync", name, text)
    assert isinstance(result, str)
    assert word in result


def test_the_index_lists_newest_first(tmp_path: Path) -> None:
    _entry(tmp_path, "pos-sync", "TM-9.md", GOOD)
    _entry(tmp_path, "pos-sync", "TM-10.md", GOOD)
    _entry(tmp_path, "pos-sync", "TM-3.md", GOOD.replace("2026-12-29", "2026-12-30"))
    _entry(tmp_path, "process", "TM-7.md", GOOD.replace("2026-12-29", "2026-12-01"))
    entries, problems = de.read_entries(tmp_path)
    assert problems == []
    order = [e.name for e in de.newest_first(entries)]
    assert order == ["TM-3.md", "TM-10.md", "TM-9.md", "TM-7.md"]
    only = de.render_index(entries, "process")
    assert only.count("\n") == 0
    assert "TM-7" in only
    assert "in the TM-5 PR" in de.render_index(entries, "pos-sync", now=True)


def test_problems_are_collected_not_hidden(tmp_path: Path) -> None:
    _entry(tmp_path, "pos-sync", "bad.md", "x")
    (tmp_path / de.ENTRIES / "nowhere").mkdir()
    (tmp_path / de.ENTRIES / "nowhere" / "TM-1.md").write_text(GOOD)
    (tmp_path / de.ENTRIES / "loose.md").write_text("x")
    entries, problems = de.read_entries(tmp_path)
    assert entries == []
    assert len(problems) == 3


def test_a_new_now_bullet_or_entry_is_refused() -> None:
    new = TOPIC.replace(
        "- 2026-12-01: old bullet.", "- 2026-12-01: old bullet.\n- 2026-12-29: mine."
    )
    new += "\n### 2026-12-29 · Mine\n"
    found = de.shared_list_violations("docs/decisions/pos-sync.md", TOPIC, new)
    assert len(found) == 2
    assert "Now list" in found[0]
    assert "Decisions heading" in found[1]


def test_an_append_to_the_end_of_the_real_pos_sync_file_is_refused() -> None:
    # pos-sync.md keeps dated `## ` sections after Decisions; an append lands in one of them.
    real = (Path(__file__).resolve().parents[2] / "docs/decisions/pos-sync.md").read_text()
    path = "docs/decisions/pos-sync.md"
    assert de.shared_list_violations(path, real, real) == []
    assert de.shared_list_violations(path, real, real + "\n### 2026-12-30 · Mine\n- Status: x\n")
    assert de.shared_list_violations(path, real, real + "\n## 2026-12-30: mine\n")


def test_rewording_or_moving_a_now_bullet_is_allowed() -> None:
    path = "docs/decisions/process.md"
    new = TOPIC.replace("- 2026-12-01: old bullet.", "- 2026-12-01: old bullet, now on main.")
    assert de.shared_list_violations(path, TOPIC, new) == []


def test_editing_what_is_there_and_open_questions_is_allowed() -> None:
    new = TOPIC.replace("something.", "something else.").replace(
        "- Status: active", "- Status: superseded"
    )
    new = new.replace(
        "### 2026-12-01 · A question", "### 2026-12-01 · A question\n### 2026-12-29 · Another"
    )
    assert de.shared_list_violations("docs/decisions/process.md", TOPIC, new) == []


def test_a_contract_header_line_is_refused_but_the_pointer_and_the_body_are_not() -> None:
    header = CONTRACT.replace("proposed.", "proposed. TM-9 added a field.")
    assert len(de.shared_list_violations(de.CONTRACT, CONTRACT, header)) == 1
    pointer = CONTRACT.replace("Date:", "Change log: see the notes.\n\nDate:")
    assert de.shared_list_violations(de.CONTRACT, CONTRACT, pointer) == []
    body = CONTRACT + "\nA new section 1 line.\n"
    assert de.shared_list_violations(de.CONTRACT, CONTRACT, body) == []


def _git(root: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True, timeout=60)


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    (tmp_path / "docs/decisions").mkdir(parents=True)
    (tmp_path / "docs/tamal").mkdir(parents=True)
    for name in ("pos-sync", "process"):
        (tmp_path / f"docs/decisions/{name}.md").write_text(TOPIC)
    (tmp_path / de.CONTRACT).write_text(CONTRACT)
    _git(tmp_path, "init", "-q", "-b", "main")
    _git(tmp_path, "-c", "user.name=t", "-c", "user.email=t@example.test", "add", "-A")
    _git(tmp_path, "-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "base")
    _git(tmp_path, "checkout", "-q", "-b", "pr")
    monkeypatch.setattr(de, "ROOT", tmp_path)
    return tmp_path


def test_check_passes_for_an_entry_file_and_fails_for_a_shared_edit(repo: Path) -> None:
    _entry(repo, "pos-sync", "TM-5.md")
    assert de.check("main") == 0
    topic = repo / "docs/decisions/pos-sync.md"
    topic.write_text(
        topic.read_text().replace("- 2026-12-01: old bullet.", "- 2026-12-01: old bullet.\n- new.")
    )
    assert de.check("main") == 1


def test_check_exits_2_when_the_base_is_missing(repo: Path) -> None:
    assert de.check("nonexistent-ref") == 2


def test_the_real_repo_passes_its_own_check() -> None:
    entries, problems = de.read_entries(Path(__file__).resolve().parents[2])
    assert problems == []
    assert all(e.date for e in entries)
