"""The note rules of scripts/check_branch_clash.py end to end, in throwaway git repos (TM-1931).

A contract change adds `changes/contract/TM-<n>.md`; no PR deletes or renames a note or lowers a
base; a moving main no longer turns a PR red; and two PRs that each add a note merge in either
order with no conflict.
"""

import subprocess
from pathlib import Path

import check_branch_clash as cbc
import pytest
import smoke_health
from clash_git import (
    BASES,
    CONTRACT_NOTES,
    CONTRACT_SRC,
    GIT_ENV,
    MIN_APP_NOTES,
    commit_all,
    git,
    make_repo,
    push_to_main,
    run_main,
    write,
)

from tamal_contracts import versions

NAMES = ["TM-1.md", "TM-1900-second-pr.md", "TM-7-a2.md", ".gitkeep", "README.md", "tm-1.md"]
NAMES += ["TM-1.txt", "TM-.md", "TM-1_x.md", "TM-1-.md", "TM-1-A.md", "x.md", "TM-1.md.bak"]


@pytest.mark.parametrize("name", NAMES)
def test_the_clash_check_the_deploy_wait_and_the_package_count_the_same_names(name: str) -> None:
    counted = versions.is_note(name)
    assert cbc.is_note(name) is counted
    assert (smoke_health.NOTE.fullmatch(name) is not None) is counted


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    return make_repo(tmp_path, monkeypatch)


def _main_has_note(repo: Path, rel: str) -> None:
    push_to_main(repo, {rel: "an earlier change\n"})
    git(repo, "checkout", "-B", "pr", "main")


def test_git_contract_change_without_a_note_fails(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write(repo, CONTRACT_SRC, "x = 2\n")
    commit_all(repo, "pr")
    code, out = run_main(repo, capsys)
    assert code == 1
    assert "changes/contract/TM-<n>.md" in out


def test_git_contract_change_with_a_note_passes(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write(repo, CONTRACT_SRC, "x = 2\n")
    write(repo, f"{CONTRACT_NOTES}/TM-1.md", "x is 2; additive.\n")
    commit_all(repo, "pr")
    code, out = run_main(repo, capsys)
    assert code == 0, out
    assert "no migration or note clash" in out


def test_git_a_min_app_note_alone_passes(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    write(repo, f"{MIN_APP_NOTES}/TM-1.md", "older apps misread x.\n")
    commit_all(repo, "pr")
    code, out = run_main(repo, capsys)
    assert code == 0, out


def test_git_main_taking_other_notes_meanwhile_does_not_turn_the_pr_red(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write(repo, CONTRACT_SRC, "x = 2\n")
    write(repo, f"{CONTRACT_NOTES}/TM-1.md", "x is 2.\n")
    commit_all(repo, "pr")
    git(repo, "checkout", "main")
    write(repo, "packages/api-contracts/src/tamal_contracts/other.py", "y = 1\n")
    write(repo, f"{CONTRACT_NOTES}/TM-2.md", "y.\n")
    write(repo, f"{MIN_APP_NOTES}/TM-2.md", "y.\n")
    commit_all(repo, "main took another contract PR")
    git(repo, "checkout", "pr")
    code, out = run_main(repo, capsys)
    assert code == 0, out


@pytest.mark.parametrize("folder", [CONTRACT_NOTES, MIN_APP_NOTES])
def test_git_a_deleted_note_fails(
    repo: Path, capsys: pytest.CaptureFixture[str], folder: str
) -> None:
    _main_has_note(repo, f"{folder}/TM-1.md")
    git(repo, "rm", "-q", f"{folder}/TM-1.md")
    commit_all(repo, "pr deletes a note")
    code, out = run_main(repo, capsys)
    assert code == 1
    assert "TM-1.md" in out


def test_git_a_renamed_note_fails(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    _main_has_note(repo, f"{CONTRACT_NOTES}/TM-1.md")
    git(repo, "mv", f"{CONTRACT_NOTES}/TM-1.md", f"{CONTRACT_NOTES}/TM-1-renamed.md")
    commit_all(repo, "pr renames a note")
    code, out = run_main(repo, capsys)
    assert code == 1
    assert "TM-1.md" in out


def test_git_a_note_turned_into_a_symlink_fails(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Git calls it a type change, not a deletion; the package would no longer count it.
    _main_has_note(repo, f"{CONTRACT_NOTES}/TM-1.md")
    note = repo / CONTRACT_NOTES / "TM-1.md"
    note.unlink()
    note.symlink_to("nowhere")
    commit_all(repo, "pr swaps the note for a link")
    code, out = run_main(repo, capsys)
    assert code == 1
    assert "TM-1.md" in out


def test_git_a_note_added_as_a_symlink_does_not_count(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # The package counts plain files only, so a linked "note" would leave the version where it was.
    write(repo, CONTRACT_SRC, "x = 2\n")
    (repo / CONTRACT_NOTES / "TM-1.md").symlink_to("nowhere")
    commit_all(repo, "pr adds a linked note")
    code, out = run_main(repo, capsys)
    assert code == 1
    assert "not a plain file" in out and "changes/contract/TM-<n>.md" in out


def test_git_editing_an_existing_note_is_not_a_new_one(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # A second PR of one ticket names its note TM-<n>-<slug>.md; rewriting the first adds nothing.
    _main_has_note(repo, f"{CONTRACT_NOTES}/TM-1.md")
    write(repo, CONTRACT_SRC, "x = 3\n")
    write(repo, f"{CONTRACT_NOTES}/TM-1.md", "x is 3 now.\n")
    commit_all(repo, "pr")
    code, _ = run_main(repo, capsys)
    assert code == 1


def test_git_a_lowered_base_fails(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    write(repo, cbc.BASES_FILE, '{"contract": 14, "min_app": 3}\n')
    commit_all(repo, "pr")
    code, out = run_main(repo, capsys)
    assert code == 1
    assert "back" in out


def test_git_unreadable_bases_on_main_stop_the_check(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    push_to_main(repo, {cbc.BASES_FILE: "{oops\n"})
    git(repo, "checkout", "-B", "pr", "main")
    write(repo, "docs/x.md", "hi\n")
    commit_all(repo, "pr")
    code, out = run_main(repo, capsys)
    assert code == 2
    assert "bases.json" in out


def _merge(repo: Path, branch: str) -> int:
    done = subprocess.run(
        ["git", "merge", "--no-ff", "-m", f"merge {branch}", branch],
        cwd=repo,
        env=GIT_ENV,
        capture_output=True,
        check=False,
    )
    return done.returncode


@pytest.mark.parametrize("order", [("a", "b"), ("b", "a")])
def test_git_two_prs_that_each_add_a_note_merge_in_either_order(
    repo: Path, capsys: pytest.CaptureFixture[str], order: tuple[str, str]
) -> None:
    git(repo, "checkout", "main")
    for name, ticket in (("a", 1), ("b", 2)):
        git(repo, "checkout", "-q", "-b", name, "main")
        write(repo, f"packages/api-contracts/src/tamal_contracts/{name}.py", f"{name} = 1\n")
        write(repo, f"{CONTRACT_NOTES}/TM-{ticket}.md", f"adds {name}.\n")
        write(repo, f"{MIN_APP_NOTES}/TM-{ticket}.md", f"older apps miss {name}.\n")
        commit_all(repo, name)
        git(repo, "checkout", "-q", "main")
    first, second = order
    for branch in (first, second):
        # Each is judged against main as it is then, the other PR already merged or not.
        git(repo, "checkout", "-q", branch)
        code, out = run_main(repo, capsys)
        assert code == 0, out
        git(repo, "checkout", "-q", "main")
        assert _merge(repo, branch) == 0, f"merging {branch} conflicted"
    changes = repo / cbc.CHANGES_DIR
    assert versions.version("contract", changes=changes) == "0.17.0"  # base 15, two notes
    assert versions.version("min_app", changes=changes) == "0.5.0"  # base 3, two notes


# --- the switch: main still types API_VERSION and the app version --------------------------


def _typed_main(repo: Path) -> None:
    git(repo, "checkout", "main")
    git(repo, "rm", "-q", "-r", cbc.CHANGES_DIR)
    write(repo, cbc.LEGACY_VERSION_FILE, 'API_VERSION = "0.15.0"\n')
    write(repo, cbc.LEGACY_APP_FILE, '{\n  "name": "@tamal/app",\n  "version": "0.3.0"\n}\n')
    commit_all(repo, "main before the switch")
    git(repo, "checkout", "-B", "pr", "main")
    write(repo, cbc.LEGACY_VERSION_FILE, "from .versions import version\n")
    write(repo, f"{CONTRACT_NOTES}/.gitkeep", "")
    write(repo, f"{MIN_APP_NOTES}/.gitkeep", "")


def test_git_the_switch_keeps_mains_numbers(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    _typed_main(repo)
    write(repo, cbc.BASES_FILE, BASES)
    commit_all(repo, "the switch")
    code, out = run_main(repo, capsys)
    assert code == 0, out


@pytest.mark.parametrize(
    "bases", ['{"contract": 14, "min_app": 3}', '{"contract": 15, "min_app": 2}']
)
def test_git_a_switch_that_lowers_a_number_fails(
    repo: Path, capsys: pytest.CaptureFixture[str], bases: str
) -> None:
    _typed_main(repo)
    write(repo, cbc.BASES_FILE, bases)
    commit_all(repo, "a switch one below")
    code, out = run_main(repo, capsys)
    assert code == 1
    assert "back" in out
