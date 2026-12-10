import os
from pathlib import Path

import pytest
from clash_git import CONTRACT_SRC, MIGRATIONS, VERSION_FILE, commit_all, git, write


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A throwaway repo on `main` with one migration and a contract version, on branch `pr`."""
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
