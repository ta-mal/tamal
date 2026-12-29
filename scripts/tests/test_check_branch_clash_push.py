"""Tests for the push-to-main mode of scripts/check_branch_clash.py (throwaway git repos)."""

from pathlib import Path

import check_branch_clash as cbc
import pytest
from clash_git import (
    CONTRACT_NOTES,
    CONTRACT_SRC,
    MIGRATIONS,
    git,
    head,
    make_repo,
    push_to_main,
    run_main,
)


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    return make_repo(tmp_path, monkeypatch)


# --- push to main: CI passes --base HEAD^1, the commit before the push (#445) ----------------


def test_push_to_main_with_a_newer_migration_and_a_note_passes(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    push_to_main(
        repo,
        {
            f"{MIGRATIONS}/20261211000000_new.sql": "select 2;\n",
            CONTRACT_SRC: "x = 2\n",
            f"{CONTRACT_NOTES}/TM-1.md": "x is 2.\n",
        },
    )
    code, out = run_main(repo, capsys, base="HEAD^1")
    assert code == 0
    assert "no migration or note clash" in out


def test_push_to_main_with_an_older_migration_fails(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    push_to_main(repo, {f"{MIGRATIONS}/20261201000000_old.sql": "select 2;\n"})
    code, out = run_main(repo, capsys, base="HEAD^1")
    assert code == 1
    assert "20261201000000_old.sql" in out and "20261210170000_base.sql" in out


def test_push_to_main_with_a_contract_change_and_no_note_fails(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    push_to_main(repo, {CONTRACT_SRC: "x = 2\n"})
    code, out = run_main(repo, capsys, base="HEAD^1")
    assert code == 1
    assert "changes/contract/TM-<n>.md" in out


def test_push_to_main_that_deletes_a_note_fails(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    before = head(repo)
    push_to_main(repo, {f"{CONTRACT_NOTES}/TM-1.md": "x.\n"})
    git(repo, "rm", "-q", f"{CONTRACT_NOTES}/TM-1.md")
    git(repo, "commit", "-q", "-m", "revert that drops the note")
    code, out = run_main(repo, capsys, before=before)
    # The push as a whole adds and deletes TM-1.md: nothing is left, and no version went back.
    assert code == 0, out
    code, out = run_main(repo, capsys, base="HEAD^1")
    assert code == 1  # the last commit alone deletes a note main had
    assert "TM-1.md" in out


def test_push_of_two_commits_checks_the_first_one_too(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # CI passes `github.event.before` (the tip before the push) as `--before`, so a clash in an
    # earlier commit of a multi-commit push is not hidden behind a harmless last commit (#447).
    before = head(repo)
    push_to_main(repo, {f"{MIGRATIONS}/20261201000000_old.sql": "select 2;\n"})
    push_to_main(repo, {"docs/x.md": "hi\n"})
    code, out = run_main(repo, capsys, before=before)
    assert code == 1
    assert "20261201000000_old.sql" in out


def test_push_of_two_clean_commits_passes(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    before = head(repo)
    push_to_main(repo, {f"{MIGRATIONS}/20261211000000_new.sql": "select 2;\n"})
    push_to_main(repo, {"docs/x.md": "hi\n"})
    code, _ = run_main(repo, capsys, before=before)
    assert code == 0


def _force_push(repo: Path) -> str:
    """Main is reset to its base and gets two new commits, the first with an old migration.
    Returns the old tip."""
    push_to_main(repo, {"docs/old-tip.md": "old\n"})
    old_tip = head(repo)
    git(repo, "reset", "--hard", "HEAD^1")
    push_to_main(repo, {f"{MIGRATIONS}/20261201000000_old.sql": "select 2;\n"})
    push_to_main(repo, {"docs/x.md": "hi\n"})
    return old_tip


def test_push_after_a_force_push_checks_every_new_commit_while_the_old_tip_is_there(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # The old tip is no ancestor of the new main: the common ancestor is the base.
    old_tip = _force_push(repo)
    code, out = run_main(repo, capsys, before=old_tip)
    assert code == 1
    assert "20261201000000_old.sql" in out


def test_push_after_a_force_push_fails_loudly_when_the_checkout_lacks_the_old_tip(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # A CI checkout has no ref to the old tip: drop its objects here too. Looking at the last
    # commit alone ("docs/x.md") would pass and hide the old migration before it.
    old_tip = _force_push(repo)
    git(repo, "reflog", "expire", "--expire=now", "--all")
    git(repo, "gc", "--prune=now", "--quiet")
    code, out = run_main(repo, capsys, before=old_tip)
    assert code == 2
    assert old_tip in out and "force push" in out


@pytest.mark.parametrize("before", ["0" * 40, ""])
def test_push_with_no_old_tip_judges_the_last_commit(
    repo: Path, capsys: pytest.CaptureFixture[str], before: str
) -> None:
    # A new branch sends all zeros: there is no tip before the push.
    push_to_main(repo, {f"{MIGRATIONS}/20261201000000_old.sql": "select 2;\n"})
    code, out = run_main(repo, capsys, before=before)
    assert code == 1
    assert "20261201000000_old.sql" in out


def test_push_with_an_unknown_old_tip_is_an_error(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    push_to_main(repo, {f"{MIGRATIONS}/20261201000000_old.sql": "select 2;\n"})
    code, out = run_main(repo, capsys, before="f" * 40)
    assert code == 2
    assert "f" * 40 in out


def test_before_and_base_are_exclusive_and_one_is_required(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    for argv in ([], ["--base", "main", "--before", "main"]):
        with pytest.raises(SystemExit) as exit_info:
            cbc.main(argv)
        assert exit_info.value.code == 2
    capsys.readouterr()


def test_a_before_ref_that_looks_like_an_option_is_refused(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    code, out = run_main(repo, capsys, before="--output=x")
    assert code == 2
    assert "must not start with" in out
