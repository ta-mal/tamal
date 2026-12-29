"""Helpers for the end-to-end tests of scripts/check_branch_clash.py (throwaway git repos)."""

import os
import subprocess
from pathlib import Path

import check_branch_clash as cbc
import pytest

MIGRATIONS = "supabase/migrations"
CONTRACT_SRC = "packages/api-contracts/src/tamal_contracts/pos.py"
CONTRACT_NOTES = f"{cbc.CHANGES_DIR}/contract"
MIN_APP_NOTES = f"{cbc.CHANGES_DIR}/min_app"
BASES = '{"contract": 15, "min_app": 3}\n'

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


def make_repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A throwaway repo on `main` with one migration and the note folders (contract base 15,
    min_app base 3, no notes yet), on branch `pr`.
    Each test module wraps it in a `repo` fixture (a conftest.py would clash for mypy with the
    one of apps/api/tests/pos)."""
    # The script's own git calls (run_main) read os.environ: drop GIT_* there too.
    for key in [k for k in os.environ if k.startswith("GIT_")]:
        monkeypatch.delenv(key)
    # Nor the user's ~/.gitconfig (colour, signature display...) in the script's own git calls.
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    git(tmp_path, "init", "-b", "main")
    write(tmp_path, f"{MIGRATIONS}/20261210170000_base.sql", "select 1;\n")
    write(tmp_path, cbc.BASES_FILE, BASES)
    write(tmp_path, f"{CONTRACT_NOTES}/.gitkeep", "")
    write(tmp_path, f"{MIN_APP_NOTES}/.gitkeep", "")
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


def push_to_main(repo: Path, files: dict[str, str]) -> None:
    git(repo, "checkout", "main")
    for rel, text in files.items():
        write(repo, rel, text)
    commit_all(repo, "squash-merged PR")
