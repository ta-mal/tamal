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
CHANGES = smoke_health.CHANGES_PATH


def git(repo: Path, *args: str) -> str:
    done = subprocess.run(
        ["git", *args], cwd=repo, env=GIT_ENV, check=True, capture_output=True, text=True
    )
    return done.stdout.strip()


def commit(repo: Path, version: str, note: str, notes: tuple[str, ...] = ()) -> str:
    """A commit whose counted API_VERSION is `version` (0.N.0): base N minus the notes added."""
    minor = int(version.split(".")[1]) - len(notes)
    folder = repo / CHANGES / "contract"
    folder.mkdir(parents=True, exist_ok=True)
    (repo / CHANGES / "bases.json").write_text(f'{{"contract": {minor}, "min_app": 1}}\n')
    (folder / ".gitkeep").write_text(f"{note}\n")
    for name in notes:
        (folder / name).write_text("a contract change\n")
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
    wanted = commit(repo, "0.10.0", "first merge")
    seen = commit(repo, "0.10.0", "second merge, minutes later")
    fake_health(monkeypatch, seen, "0.10.0")

    ok, said = smoke_health.live("https://x", wanted, "0.10.0", repo=repo)

    assert ok is True, said
    assert "later" in said


def test_a_file_in_the_note_folder_that_is_not_a_note_does_not_count(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    wanted = commit(repo, "0.10.0", "first merge")
    (repo / CHANGES / "contract" / "README.md").write_text("not a note\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-m", "a readme in the folder")
    seen = git(repo, "rev-parse", "HEAD")
    fake_health(monkeypatch, seen, "0.10.0")

    assert smoke_health.live("https://x", wanted, "0.10.0", repo=repo)[0] is True


@pytest.mark.parametrize(
    ("seen", "holds"),
    [
        ("0.41.0", True),
        ("0.42.0", True),
        ("1.0", True),
        ("0.40.9", False),
        ("0.1.0", False),
        (None, False),
        ("None", False),
        ("", False),
        ("latest", False),
    ],
)
def test_the_deployed_least_app_must_be_the_counted_one_or_higher(
    seen: str | None, holds: bool
) -> None:
    assert smoke_health.least_app_holds(seen, "0.41.0") is holds


@pytest.mark.parametrize(("least_seen", "code"), [("0.0.1", 1), ("99.0.0", 0)])
def test_the_wait_fails_when_the_deployed_least_app_is_below_the_counted_one(
    monkeypatch: pytest.MonkeyPatch, least_seen: str, code: int
) -> None:
    answers = {
        ("/health", "commit"): "abc123",
        ("/v1/health", "api_version"): smoke_health.expected_version(),
        ("/v1/health", "min_app_version"): least_seen,
    }
    monkeypatch.setattr(smoke_health, "_get", lambda _url, path, field: answers[(path, field)])

    assert smoke_health.main(["https://x", "--commit", "abc123", "--timeout", "5"]) == code


def test_the_wait_retries_a_least_app_it_could_not_read(monkeypatch: pytest.MonkeyPatch) -> None:
    least = smoke_health.expected_version(kind="min_app")
    reads = iter([None, "None", least])

    def fake(_url: str, path: str, field: str) -> str | None:
        if field == "min_app_version":
            return next(reads)
        return "abc123" if path == "/health" else smoke_health.expected_version()

    monkeypatch.setattr(smoke_health, "_get", fake)
    monkeypatch.setattr("smoke_health.time.sleep", lambda _s: None)

    assert smoke_health.main(["https://x", "--commit", "abc123", "--timeout", "30"]) == 0


def test_this_checkouts_version_is_counted_from_its_folder(tmp_path: Path) -> None:
    changes = tmp_path / "changes"
    (changes / "contract").mkdir(parents=True)
    (changes / "bases.json").write_text('{"contract": 223, "min_app": 41}\n')
    assert smoke_health.expected_version(changes) == "0.223.0"
    (changes / "contract" / "TM-1.md").write_text("a change\n")
    (changes / "contract" / ".gitkeep").write_text("")
    assert smoke_health.expected_version(changes) == "0.224.0"


def test_a_later_commit_is_checked_against_its_own_api_version(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    wanted = commit(repo, "0.10.0", "first merge")
    # The second merge adds a contract note (TM-1931): its version is counted, never typed.
    seen = commit(repo, "0.11.0", "second merge changes the contract", notes=("TM-2.md",))

    fake_health(monkeypatch, seen, "0.11.0")
    assert smoke_health.live("https://x", wanted, "0.10.0", repo=repo)[0] is True
    fake_health(monkeypatch, seen, "0.10.0")  # still the old build answering /v1/health
    assert smoke_health.live("https://x", wanted, "0.10.0", repo=repo)[0] is False


def test_an_older_commit_does_not_pass(repo: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    older = commit(repo, "0.10.0", "older")
    wanted = commit(repo, "0.10.0", "wanted")
    fake_health(monkeypatch, older, "0.10.0")

    assert smoke_health.live("https://x", wanted, "0.10.0", repo=repo)[0] is False


def test_an_unrelated_commit_does_not_pass(repo: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    base = commit(repo, "0.10.0", "base")
    git(repo, "checkout", "-q", "-b", "other")
    other = commit(repo, "0.10.0", "other branch")
    git(repo, "checkout", "-q", "main")
    wanted = commit(repo, "0.10.0", "wanted")
    assert base != other != wanted
    fake_health(monkeypatch, other, "0.10.0")

    assert smoke_health.live("https://x", wanted, "0.10.0", repo=repo)[0] is False


def test_the_exact_commit_still_passes_without_any_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_health(monkeypatch, "abc123", "0.10.0")

    assert smoke_health.live("https://x", "abc123", "0.10.0", repo=tmp_path)[0] is True


@pytest.mark.parametrize("seen", ["None", "", "not-a-sha", "--upload-pack=x"])
def test_an_answer_that_is_not_a_commit_never_reaches_git(
    repo: Path, monkeypatch: pytest.MonkeyPatch, seen: str
) -> None:
    wanted = commit(repo, "0.10.0", "wanted")
    fake_health(monkeypatch, seen, "0.10.0")

    assert smoke_health.live("https://x", wanted, "0.10.0", repo=repo)[0] is False


def test_a_commit_git_cannot_find_does_not_pass(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    wanted = commit(repo, "0.10.0", "wanted")
    fake_health(monkeypatch, "f" * 40, "0.10.0")  # not in the repo, and there is no remote to fetch

    assert smoke_health.live("https://x", wanted, "0.10.0", repo=repo)[0] is False
