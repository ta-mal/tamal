"""Tests for scripts/check_branch_clash.py (no database; the git tests use throwaway repos).

The note rules (TM-1931) run end to end in test_check_branch_clash_notes.py.
"""

import os
from pathlib import Path

import check_branch_clash as cbc
import pytest
from clash_git import (
    CONTRACT_NOTES,
    CONTRACT_SRC,
    MIGRATIONS,
    MIN_APP_NOTES,
    commit_all,
    git,
    make_repo,
    run_main,
    write,
)

BASES = cbc.BASES_FILE

# --- parse_version -------------------------------------------------------------------------


def test_parse_version_reads_three_numbers() -> None:
    assert cbc.parse_version("0.15.0") == (0, 15, 0)
    assert cbc.parse_version("0.9.0") < cbc.parse_version("0.15.0")  # numbers, not text


@pytest.mark.parametrize("text", ["0.15", "v0.15.0", "0.15.0-rc1", "", "a.b.c"])
def test_parse_version_rejects_other_shapes(text: str) -> None:
    with pytest.raises(ValueError, match=r"not a x\.y\.z version"):
        cbc.parse_version(text)


# --- migrations ----------------------------------------------------------------------------

BASE_MIGRATIONS = [
    "20261210150000_sales_recounting_pos_days.sql",
    "20261210170000_sales_recounting_live_days.sql",
    "20261210160000_sales_review_permission.sql",
]


def test_migration_after_newest_passes() -> None:
    added = ["20261211090000_new_thing.sql"]
    assert cbc.check_migrations(added, BASE_MIGRATIONS) == []


def test_migration_before_newest_fails_and_names_both_files() -> None:
    added = ["20261210165959_late_arrival.sql"]
    errors = cbc.check_migrations(added, BASE_MIGRATIONS)
    assert len(errors) == 1
    assert "20261210165959_late_arrival.sql" in errors[0]
    assert "20261210170000_sales_recounting_live_days.sql" in errors[0]
    assert "rename" in errors[0].lower()


def test_migration_with_same_timestamp_as_newest_fails() -> None:
    # Sorts before it by name ("a" < "s"), and at the same timestamp: still a clash.
    added = ["20261210170000_a_other.sql"]
    assert len(cbc.check_migrations(added, BASE_MIGRATIONS)) == 1


def test_migration_with_same_timestamp_but_later_name_fails() -> None:
    # "zeta" sorts after "sales", but Supabase keys a migration by its timestamp alone.
    added = ["20261210170000_zeta.sql"]
    errors = cbc.check_migrations(added, BASE_MIGRATIONS)
    assert len(errors) == 1
    assert "20261210170000_zeta.sql" in errors[0]


def test_migration_check_reports_every_bad_file_and_skips_good_ones() -> None:
    added = ["20260101000000_old.sql", "20261212000000_ok.sql", "20261210170000_a_same.sql"]
    errors = cbc.check_migrations(added, BASE_MIGRATIONS)
    assert len(errors) == 2


def test_no_added_migrations_passes() -> None:
    assert cbc.check_migrations([], BASE_MIGRATIONS) == []


def test_empty_base_passes() -> None:
    assert cbc.check_migrations(["20261210000000_first.sql"], []) == []


# --- contract and min-app notes (TM-1931) ---------------------------------------------------


def test_contract_untouched_needs_no_note() -> None:
    changed = ["apps/api/src/x.py", "packages/api-contracts/tests/test_pin.py"]
    assert cbc.check_notes(changed, added=[], removed=[]) == []


def test_contract_change_with_a_note_passes() -> None:
    note = f"{CONTRACT_NOTES}/TM-1900.md"
    assert cbc.check_notes([CONTRACT_SRC, note], added=[note], removed=[]) == []


def test_contract_change_without_a_note_fails_and_says_where_it_goes() -> None:
    errors = cbc.check_notes([CONTRACT_SRC], added=[], removed=[])
    assert len(errors) == 1
    assert "changes/contract/TM-<n>.md" in errors[0]


def test_a_min_app_note_alone_is_not_a_contract_change() -> None:
    note = f"{MIN_APP_NOTES}/TM-1900.md"
    assert cbc.check_notes([note], added=[note], removed=[]) == []


def test_a_min_app_note_does_not_stand_for_a_contract_note() -> None:
    note = f"{MIN_APP_NOTES}/TM-1900.md"
    assert len(cbc.check_notes([CONTRACT_SRC, note], added=[note], removed=[])) == 1


@pytest.mark.parametrize("folder", [CONTRACT_NOTES, MIN_APP_NOTES])
def test_a_deleted_note_fails_because_a_version_would_go_back(folder: str) -> None:
    gone = f"{folder}/TM-1800.md"
    errors = cbc.check_notes([gone], added=[], removed=[gone])
    assert len(errors) == 1
    assert "TM-1800.md" in errors[0] and "back" in errors[0]


def test_a_deleted_bases_file_fails() -> None:
    errors = cbc.check_notes([BASES], added=[], removed=[BASES])
    assert len(errors) == 1


@pytest.mark.parametrize(
    "name", ["README.md", "tm-1900.md", "TM-1900.txt", "1900.md", "TM-1900_x.md", "sub/TM-1.md"]
)
def test_a_note_named_so_it_would_not_count_fails(name: str) -> None:
    path = f"{CONTRACT_NOTES}/{name}"
    errors = cbc.check_notes([path], added=[path], removed=[])
    assert len(errors) == 1
    assert "does not count" in errors[0]


def test_a_note_in_an_unknown_folder_fails() -> None:
    path = f"{cbc.CHANGES_DIR}/contracts/TM-1900.md"
    assert len(cbc.check_notes([path], added=[path], removed=[])) == 1


@pytest.mark.parametrize("name", ["TM-1900.md", "TM-1900-second-pr.md", "TM-7-a2.md", ".gitkeep"])
def test_names_that_count_or_keep_the_folder_pass(name: str) -> None:
    path = f"{CONTRACT_NOTES}/{name}"
    assert cbc.check_notes([path], added=[path], removed=[]) == []


@pytest.mark.parametrize(
    "path",
    [
        "packages/api-contracts/openapi/tamal.v1.json",
        "packages/api-contracts/src/tamal_contracts/pos.py",
        "packages/api-contracts/src/tamal_contracts/__init__.py",
        "packages/api-contracts/vectors/pin.json",
    ],
)
def test_contract_paths_that_need_a_note(path: str) -> None:
    assert cbc.contract_changed([path])


@pytest.mark.parametrize(
    "path",
    [
        "packages/api-contracts/tests/test_pin.py",
        "packages/api-contracts/README.md",
        "packages/api-contracts-other/src/x.py",
        "docs/tamal/03-api-contract.md",
        f"{MIN_APP_NOTES}/TM-1900.md",
        f"{CONTRACT_NOTES}/TM-1900.md",
        "packages/api-contracts/src/tamal_contracts/changes/README.md",
    ],
)
def test_paths_that_need_no_note(path: str) -> None:
    assert not cbc.contract_changed([path])


# --- the bases never go down ---------------------------------------------------------------


def test_same_or_raised_bases_pass() -> None:
    base = '{"contract": 223, "min_app": 41}'
    assert cbc.check_bases(base, base) == []
    assert cbc.check_bases('{"contract": 230, "min_app": 41}', base) == []


@pytest.mark.parametrize(
    "head", ['{"contract": 222, "min_app": 41}', '{"contract": 223, "min_app": 40}']
)
def test_a_lowered_base_fails(head: str) -> None:
    errors = cbc.check_bases(head, '{"contract": 223, "min_app": 41}')
    assert len(errors) == 1
    assert "back" in errors[0]


@pytest.mark.parametrize(
    "head", [None, "{", '{"contract": 223}', '{"contract": "x", "min_app": 1}']
)
def test_missing_or_unreadable_bases_on_the_pr_fail(head: str | None) -> None:
    assert len(cbc.check_bases(head, '{"contract": 223, "min_app": 41}')) == 1


def test_unreadable_bases_on_the_base_branch_stop_the_check() -> None:
    with pytest.raises(cbc.GitError, match=r"bases\.json"):
        cbc.check_bases('{"contract": 223, "min_app": 41}', "not json")


# --- the switch: main still types its numbers ----------------------------------------------


def test_the_switch_passes_when_the_counted_versions_equal_mains_typed_ones() -> None:
    assert cbc.check_switch({"contract": "0.223.0", "min_app": "0.41.0"}, "0.223.0", "0.41.0") == []


@pytest.mark.parametrize(
    ("contract", "min_app"), [("0.222.0", "0.41.0"), ("0.223.0", "0.40.0"), ("0.9.0", "0.9.0")]
)
def test_the_switch_fails_when_a_counted_version_is_below_mains(
    contract: str, min_app: str
) -> None:
    errors = cbc.check_switch({"contract": contract, "min_app": min_app}, "0.223.0", "0.41.0")
    assert errors and all("back" in error for error in errors)


def test_the_switch_with_an_unreadable_typed_version_on_main_fails() -> None:
    assert cbc.check_switch({"contract": "0.223.0", "min_app": "0.41.0"}, None, "0.41.0")


# --- git end to end: migrations (throwaway repos) ------------------------------------------


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    return make_repo(tmp_path, monkeypatch)


def test_git_clean_pr_passes(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    write(repo, f"{MIGRATIONS}/20261211000000_new.sql", "select 2;\n")
    write(repo, CONTRACT_SRC, "x = 2\n")
    write(repo, f"{CONTRACT_NOTES}/TM-1.md", "x is 2; additive.\n")
    commit_all(repo, "pr")
    code, out = run_main(repo, capsys)
    assert code == 0, out


def test_git_old_migration_fails(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    write(repo, f"{MIGRATIONS}/20261201000000_old.sql", "select 2;\n")
    commit_all(repo, "pr")
    code, out = run_main(repo, capsys)
    assert code == 1
    assert "20261201000000_old.sql" in out and "20261210170000_base.sql" in out


def test_git_accented_migration_name_is_still_checked(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # git quotes non-ASCII names in plain output; the check reads NUL-separated output.
    write(repo, f"{MIGRATIONS}/20200101000000_café.sql", "select 2;\n")
    commit_all(repo, "pr")
    code, _ = run_main(repo, capsys)
    assert code == 1


def test_git_renamed_migration_counts_as_new(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    git(repo, "mv", f"{MIGRATIONS}/20261210170000_base.sql", f"{MIGRATIONS}/20261210160000_b.sql")
    commit_all(repo, "pr")
    code, _ = run_main(repo, capsys)
    assert code == 1


def test_git_merge_commit_head_is_judged_by_the_pr_changes(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # CI checks out a merge of the PR into base; main's own newer files must not blame the PR.
    write(repo, f"{MIGRATIONS}/20261211000000_mine.sql", "select 2;\n")
    commit_all(repo, "pr")
    git(repo, "checkout", "main")
    write(repo, f"{MIGRATIONS}/20261209000000_theirs_older.sql", "select 3;\n")
    commit_all(repo, "main moved")
    git(repo, "checkout", "-b", "merge-ref")
    git(repo, "merge", "--no-ff", "-m", "merge", "pr")
    code, _ = run_main(repo, capsys)
    assert code == 0


def test_git_migration_newer_on_main_since_branching_fails(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write(repo, f"{MIGRATIONS}/20261211000000_mine.sql", "select 2;\n")
    commit_all(repo, "pr")
    git(repo, "checkout", "main")
    write(repo, f"{MIGRATIONS}/20261212000000_theirs.sql", "select 3;\n")
    commit_all(repo, "main moved")
    git(repo, "checkout", "pr")
    code, out = run_main(repo, capsys)
    assert code == 1
    assert "20261212000000_theirs.sql" in out


def test_git_pr_that_only_touches_docs_passes(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write(repo, "docs/x.md", "hi\n")
    commit_all(repo, "pr")
    code, _ = run_main(repo, capsys)
    assert code == 0


def test_git_unknown_base_fails_loudly(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    cwd = Path.cwd()
    os.chdir(repo)
    try:
        code = cbc.main(["--base", "origin/nope"])
    finally:
        os.chdir(cwd)
    assert code == 2
    assert "origin/nope" in capsys.readouterr().err
