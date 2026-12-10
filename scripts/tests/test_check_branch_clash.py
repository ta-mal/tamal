"""Tests for scripts/check_branch_clash.py (no database; the git tests use throwaway repos)."""

import os
import subprocess
from pathlib import Path

import check_branch_clash as cbc
import pytest

VERSION_FILE = cbc.VERSION_FILE
MIGRATIONS = "supabase/migrations"
CONTRACT_SRC = "packages/api-contracts/src/tamal_contracts/pos.py"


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


# --- contract version ----------------------------------------------------------------------


def test_contract_untouched_needs_no_bump() -> None:
    changed = ["apps/api/src/x.py", "packages/api-contracts/tests/test_pin.py"]
    assert cbc.check_contract(changed, "0.15.0", "0.15.0", ["0.15.0", "0.14.0"]) == []


def test_contract_change_with_greater_version_passes() -> None:
    changed = [CONTRACT_SRC]
    assert cbc.check_contract(changed, "0.16.0", "0.15.0", ["0.15.0", "0.14.0"]) == []


def test_contract_change_with_same_version_fails() -> None:
    errors = cbc.check_contract([CONTRACT_SRC], "0.15.0", "0.15.0", ["0.15.0"])
    assert len(errors) == 1
    assert "0.15.0" in errors[0]
    assert "bump" in errors[0].lower()


def test_contract_change_with_lower_version_fails() -> None:
    errors = cbc.check_contract([CONTRACT_SRC], "0.14.9", "0.15.0", ["0.15.0", "0.14.0"])
    assert len(errors) == 1
    assert "0.15.0" in errors[0] and "0.14.9" in errors[0]


def test_contract_version_equal_to_an_older_version_on_base_fails() -> None:
    # Base is at 0.15.0 now, but a PR going "up" to a number base already used is a clash too.
    errors = cbc.check_contract([CONTRACT_SRC], "0.14.0", "0.15.0", ["0.15.0", "0.14.0"])
    assert len(errors) == 1


def test_version_in_history_but_above_base_fails() -> None:
    # Base was rolled back from 0.16.0 to 0.15.0; going to 0.16.0 reuses a published number.
    errors = cbc.check_contract([CONTRACT_SRC], "0.16.0", "0.15.0", ["0.15.0", "0.16.0"])
    assert len(errors) == 1
    assert "already" in errors[0]


@pytest.mark.parametrize(
    "path",
    [
        "packages/api-contracts/openapi/tamal.v1.json",
        "packages/api-contracts/src/tamal_contracts/pos.py",
        "packages/api-contracts/vectors/pin.json",
    ],
)
def test_contract_paths_that_need_a_bump(path: str) -> None:
    assert cbc.contract_changed([path])


@pytest.mark.parametrize(
    "path",
    [
        "packages/api-contracts/tests/test_pin.py",
        "packages/api-contracts/README.md",
        "packages/api-contracts-other/src/x.py",
        "docs/tamal/03-api-contract.md",
    ],
)
def test_paths_that_need_no_bump(path: str) -> None:
    assert not cbc.contract_changed([path])


def test_unreadable_pr_version_fails_when_contract_changed() -> None:
    errors = cbc.check_contract([CONTRACT_SRC], None, "0.15.0", ["0.15.0"])
    assert len(errors) == 1
    assert "API_VERSION" in errors[0]


def test_base_without_version_passes() -> None:
    assert cbc.check_contract([CONTRACT_SRC], "0.1.0", None, []) == []


def test_history_versions_read_added_and_removed_lines() -> None:
    log = '+API_VERSION = "0.15.0"\n-API_VERSION = "0.14.0"\n context\n+# API_VERSION = "9.9.9"\n'
    assert cbc.versions_in_log(log) == ["0.15.0", "0.14.0"]


# --- git end to end (throwaway repos) ------------------------------------------------------

# No inherited GIT_* variables: run from a git hook, GIT_DIR or GIT_INDEX_FILE would point the
# throwaway repos' commits and checkouts at the real one.
GIT_ENV = {
    **{key: value for key, value in os.environ.items() if not key.startswith("GIT_")},
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_SYSTEM": os.devnull,
    "GIT_AUTHOR_NAME": "t",
    "GIT_AUTHOR_EMAIL": "t@example.invalid",
    "GIT_COMMITTER_NAME": "t",
    "GIT_COMMITTER_EMAIL": "t@example.invalid",
}


def git(repo: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=repo, env=GIT_ENV, check=True, capture_output=True)


def write(repo: Path, rel: str, text: str) -> None:
    target = repo / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text)


def commit_all(repo: Path, message: str) -> None:
    git(repo, "add", "-A")
    git(repo, "commit", "-m", message)


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    # The script's own git calls (run_main) read os.environ: drop GIT_* there too.
    for key in [k for k in os.environ if k.startswith("GIT_")]:
        monkeypatch.delenv(key)
    # Nor the user's ~/.gitconfig (colour, signature display...) in the script's own git calls.
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    git(tmp_path, "init", "-b", "main")
    write(tmp_path, f"{MIGRATIONS}/20261210170000_base.sql", "select 1;\n")
    write(tmp_path, VERSION_FILE, 'API_VERSION = "0.15.0"\n')
    write(tmp_path, CONTRACT_SRC, "x = 1\n")
    commit_all(tmp_path, "base")
    git(tmp_path, "checkout", "-b", "pr")
    return tmp_path


def run_main(
    repo: Path,
    capsys: pytest.CaptureFixture[str],
    base: str = "main",
    before: str | None = None,
) -> tuple[int, str]:
    """Run the script in `repo`: `--base <base>`, or `--before <before>` (a push to main)."""
    cwd = Path.cwd()
    os.chdir(repo)
    try:
        code = cbc.main([f"--before={before}"] if before is not None else ["--base", base])
    finally:
        os.chdir(cwd)
    out = capsys.readouterr()
    return code, out.out + out.err


def test_git_clean_pr_passes(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    write(repo, f"{MIGRATIONS}/20261211000000_new.sql", "select 2;\n")
    write(repo, CONTRACT_SRC, "x = 2\n")
    write(repo, VERSION_FILE, 'API_VERSION = "0.16.0"\n')
    commit_all(repo, "pr")
    code, _ = run_main(repo, capsys)
    assert code == 0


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


def test_git_unreadable_base_version_stops_the_check(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    git(repo, "checkout", "main")
    write(repo, VERSION_FILE, "API_VERSION = VERSION_FROM_SOMEWHERE\n")
    commit_all(repo, "main: odd version line")
    git(repo, "checkout", "pr")
    write(repo, CONTRACT_SRC, "x = 2\n")
    commit_all(repo, "pr")
    code, out = run_main(repo, capsys)
    assert code == 2
    assert "API_VERSION" in out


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


def test_git_contract_change_without_bump_fails(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write(repo, CONTRACT_SRC, "x = 2\n")
    commit_all(repo, "pr")
    code, out = run_main(repo, capsys)
    assert code == 1
    assert "0.15.0" in out


def test_git_contract_version_bumped_on_main_meanwhile_fails(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write(repo, CONTRACT_SRC, "x = 2\n")
    write(repo, VERSION_FILE, 'API_VERSION = "0.16.0"\n')
    commit_all(repo, "pr")
    git(repo, "checkout", "main")
    write(repo, VERSION_FILE, 'API_VERSION = "0.16.0"\n')
    commit_all(repo, "main bumped")
    git(repo, "checkout", "pr")
    code, out = run_main(repo, capsys)
    assert code == 1
    assert "0.16.0" in out


def test_git_pr_that_only_touches_docs_passes(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    write(repo, "docs/x.md", "hi\n")
    commit_all(repo, "pr")
    code, _ = run_main(repo, capsys)
    assert code == 0


# --- push to main: CI passes --base HEAD^1, the commit before the push (#445) ----------------


def push_to_main(repo: Path, files: dict[str, str]) -> None:
    git(repo, "checkout", "main")
    for rel, text in files.items():
        write(repo, rel, text)
    commit_all(repo, "squash-merged PR")


def test_push_to_main_with_a_newer_migration_and_a_bump_passes(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    push_to_main(
        repo,
        {
            f"{MIGRATIONS}/20261211000000_new.sql": "select 2;\n",
            CONTRACT_SRC: "x = 2\n",
            VERSION_FILE: 'API_VERSION = "0.16.0"\n',
        },
    )
    code, out = run_main(repo, capsys, base="HEAD^1")
    assert code == 0
    assert "no migration or contract version clash" in out


def test_push_to_main_with_an_older_migration_fails(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    push_to_main(repo, {f"{MIGRATIONS}/20261201000000_old.sql": "select 2;\n"})
    code, out = run_main(repo, capsys, base="HEAD^1")
    assert code == 1
    assert "20261201000000_old.sql" in out and "20261210170000_base.sql" in out


def test_push_to_main_with_a_contract_change_and_no_bump_fails(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    push_to_main(repo, {CONTRACT_SRC: "x = 2\n"})
    code, out = run_main(repo, capsys, base="HEAD^1")
    assert code == 1
    assert "0.15.0" in out


def head(repo: Path) -> str:
    done = subprocess.run(
        ["git", "rev-parse", "HEAD"],
        cwd=repo,
        env=GIT_ENV,
        check=True,
        capture_output=True,
        text=True,
    )
    return done.stdout.strip()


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


def test_push_after_a_force_push_still_checks_every_new_commit(
    repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # The old tip is no ancestor of the new main: the common ancestor is the base.
    git(repo, "checkout", "main")
    push_to_main(repo, {"docs/old-tip.md": "old\n"})
    old_tip = head(repo)
    git(repo, "reset", "--hard", "HEAD^1")
    push_to_main(repo, {f"{MIGRATIONS}/20261201000000_old.sql": "select 2;\n"})
    push_to_main(repo, {"docs/x.md": "hi\n"})
    code, out = run_main(repo, capsys, before=old_tip)
    assert code == 1
    assert "20261201000000_old.sql" in out


@pytest.mark.parametrize("before", ["0" * 40, "f" * 40, ""])
def test_push_with_no_usable_old_tip_falls_back_to_the_last_commit(
    repo: Path, capsys: pytest.CaptureFixture[str], before: str
) -> None:
    # A new branch sends all zeros; a tip the checkout lacks is unknown: judge the last commit.
    push_to_main(repo, {f"{MIGRATIONS}/20261201000000_old.sql": "select 2;\n"})
    code, out = run_main(repo, capsys, before=before)
    assert code == 1
    assert "20261201000000_old.sql" in out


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


def test_git_color_setting_does_not_hide_a_reused_version(
    repo: Path,
    capsys: pytest.CaptureFixture[str],
    tmp_path_factory: pytest.TempPathFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A user's `color.ui = always` colours `git log -p`; the version history must still be read.
    config = tmp_path_factory.mktemp("gitconfig") / "config"
    config.write_text("[color]\n\tui = always\n")
    git(repo, "checkout", "main")
    write(repo, VERSION_FILE, 'API_VERSION = "0.16.0"\n')
    commit_all(repo, "main: 0.16.0")
    write(repo, VERSION_FILE, 'API_VERSION = "0.15.0"\n')
    commit_all(repo, "main: rolled back to 0.15.0")
    git(repo, "checkout", "-B", "pr", "main")
    write(repo, CONTRACT_SRC, "x = 2\n")
    write(repo, VERSION_FILE, 'API_VERSION = "0.16.0"\n')
    commit_all(repo, "pr reuses 0.16.0")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(config))
    code, out = run_main(repo, capsys)
    assert code == 1
    assert "already" in out


def test_git_unknown_base_fails_loudly(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    cwd = Path.cwd()
    os.chdir(repo)
    try:
        code = cbc.main(["--base", "origin/nope"])
    finally:
        os.chdir(cwd)
    assert code == 2
    assert "origin/nope" in capsys.readouterr().err
