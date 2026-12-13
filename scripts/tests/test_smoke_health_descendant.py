"""The staging wait passes on the wanted commit or a later one that contains it (TM-649, #649).

Two merges minutes apart: the first run wants commit A, Render already runs B (A's child). Real
throwaway git repos prove the ancestry rule; the HTTP answers are faked. No network, no database.
"""

import os
import subprocess
from pathlib import Path

import pytest
import smoke_health

GIT_ENV = {
    **{key: value for key, value in os.environ.items() if not key.startswith("GIT_")},
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_SYSTEM": os.devnull,
    "GIT_AUTHOR_NAME": "t",
    "GIT_AUTHOR_EMAIL": "t@example.invalid",
    "GIT_COMMITTER_NAME": "t",
    "GIT_COMMITTER_EMAIL": "t@example.invalid",
}
VERSION_PATH = "packages/api-contracts/src/tamal_contracts/__init__.py"


def git(repo: Path, *args: str) -> str:
    done = subprocess.run(
        ["git", *args], cwd=repo, env=GIT_ENV, check=True, capture_output=True, text=True
    )
    return done.stdout.strip()


def commit(repo: Path, version: str, note: str) -> str:
    target = repo / VERSION_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(f'API_VERSION = "{version}"\n# {note}\n')
    git(repo, "add", "-A")
    git(repo, "commit", "-m", note)
    return git(repo, "rev-parse", "HEAD")


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    git(tmp_path, "init", "-q", "-b", "main")
    return tmp_path


def fake_health(monkeypatch: pytest.MonkeyPatch, commit_seen: str, version_seen: str) -> None:
    answers = {"/health": commit_seen, "/v1/health": version_seen}
    monkeypatch.setattr(smoke_health, "_get", lambda _url, path, _field: answers[path])


def test_a_later_commit_that_contains_the_wanted_one_passes(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    wanted = commit(repo, "1.0.0", "first merge")
    seen = commit(repo, "1.0.0", "second merge, minutes later")
    fake_health(monkeypatch, seen, "1.0.0")

    ok, said = smoke_health.live("https://x", wanted, "1.0.0", repo=repo)

    assert ok is True, said
    assert "later" in said


def test_a_later_commit_is_checked_against_its_own_api_version(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    wanted = commit(repo, "1.0.0", "first merge")
    seen = commit(repo, "1.1.0", "second merge bumps the contract")

    fake_health(monkeypatch, seen, "1.1.0")
    assert smoke_health.live("https://x", wanted, "1.0.0", repo=repo)[0] is True
    fake_health(monkeypatch, seen, "1.0.0")  # still the old build answering /v1/health
    assert smoke_health.live("https://x", wanted, "1.0.0", repo=repo)[0] is False


def test_an_older_commit_does_not_pass(repo: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    older = commit(repo, "1.0.0", "older")
    wanted = commit(repo, "1.0.0", "wanted")
    fake_health(monkeypatch, older, "1.0.0")

    assert smoke_health.live("https://x", wanted, "1.0.0", repo=repo)[0] is False


def test_an_unrelated_commit_does_not_pass(repo: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    base = commit(repo, "1.0.0", "base")
    git(repo, "checkout", "-q", "-b", "other")
    other = commit(repo, "1.0.0", "other branch")
    git(repo, "checkout", "-q", "main")
    wanted = commit(repo, "1.0.0", "wanted")
    assert base != other != wanted
    fake_health(monkeypatch, other, "1.0.0")

    assert smoke_health.live("https://x", wanted, "1.0.0", repo=repo)[0] is False


def test_the_exact_commit_still_passes_without_any_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_health(monkeypatch, "abc123", "1.0.0")

    assert smoke_health.live("https://x", "abc123", "1.0.0", repo=tmp_path)[0] is True


@pytest.mark.parametrize("seen", ["None", "", "not-a-sha", "--upload-pack=x"])
def test_an_answer_that_is_not_a_commit_never_reaches_git(
    repo: Path, monkeypatch: pytest.MonkeyPatch, seen: str
) -> None:
    wanted = commit(repo, "1.0.0", "wanted")
    fake_health(monkeypatch, seen, "1.0.0")

    assert smoke_health.live("https://x", wanted, "1.0.0", repo=repo)[0] is False


def test_a_commit_git_cannot_find_does_not_pass(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    wanted = commit(repo, "1.0.0", "wanted")
    fake_health(monkeypatch, "f" * 40, "1.0.0")  # not in the repo, and there is no remote to fetch

    assert smoke_health.live("https://x", wanted, "1.0.0", repo=repo)[0] is False
