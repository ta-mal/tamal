"""Decides whether CI must run the heavy jobs (the Playwright shards and the database job).

Run by the "changes" job in .github/workflows/ci.yml, from a checkout with full history. It writes
`heavy=true` or `heavy=false` to $GITHUB_OUTPUT. Only a change that touches nothing but the paths
in `is_light` is light; every other change, and every doubt (no baseline, a git or API error, an
unexpected event), is heavy, so a mistake here can only cost time and never skip a test (TM-2026).

    python3 scripts/ci_changes.py

Environment: EVENT_NAME, GITHUB_REPOSITORY, GITHUB_SHA, GH_TOKEN (push only), GITHUB_OUTPUT.
"""

import json
import os
import subprocess
import sys

NOTES_DIR = "packages/api-contracts/src/tamal_contracts/changes/"
NOTE_SUFFIXES = (".md", ".gitkeep")


def is_light(path: str) -> bool:
    """True when this one path can never change what the browser or database tests see."""
    if ".." in path.split("/"):
        return False
    if path.startswith(("docs/", "handoffs/")):
        return True
    if "/" not in path and path.endswith(".md"):  # README.md, CLAUDE.md, ... at the root
        return True
    # A contract change note. The OpenAPI file and the contract code are not light, so a change
    # that also touches them is heavy through its own paths.
    # min_app notes are not light: they raise the least app version the app build reads.
    if path.startswith(NOTES_DIR + "min_app/"):
        return False
    return path.startswith(NOTES_DIR) and path.endswith(NOTE_SUFFIXES)


def is_heavy(paths: list[str]) -> bool:
    """No paths at all is heavy: an empty list means the diff could not be read."""
    return not paths or not all(is_light(p) for p in paths)


def _git(*args: str) -> str:
    return subprocess.run(
        ["git", *args], check=True, capture_output=True, text=True, timeout=120
    ).stdout


def _diff_paths(old: str, new: str) -> list[str]:
    # --no-renames lists both the old and the new path of a move.
    return _git("diff", "--name-only", "--no-renames", old, new).splitlines()


def pull_request_paths() -> list[str]:
    """The PR's own changes: its merge commit against the base tip that commit was made on."""
    parents = _git("rev-list", "--parents", "-n", "1", "HEAD").split()
    if len(parents) != 3:  # not a merge commit: do not guess
        return []
    return _diff_paths(parents[1], "HEAD")


def push_paths() -> list[str]:
    """Everything since the newest commit on main whose CI run finished green.

    Not just the pushed commit: main runs one CI at a time and a newer push replaces a waiting
    one, so a docs-only push can replace the run of a code push before it.
    """
    out = subprocess.run(
        [
            "gh", "api",
            f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/workflows/ci.yml/runs"
            "?branch=main&event=push&status=success&per_page=10",
        ],
        check=True, capture_output=True, text=True, timeout=60,
    ).stdout  # fmt: skip
    head = _git("rev-parse", "HEAD").strip()
    for run in json.loads(out)["workflow_runs"]:
        base = run["head_sha"]
        if base == head:
            continue
        known = subprocess.run(["git", "merge-base", "--is-ancestor", base, head], check=False)
        if known.returncode == 0:
            return _diff_paths(base, head)
    return []


def main() -> int:
    event = os.environ.get("EVENT_NAME", "")
    try:
        if event == "pull_request":
            paths = pull_request_paths()
        elif event == "push":
            paths = push_paths()
        else:
            paths = []
    except (subprocess.SubprocessError, OSError, KeyError, ValueError) as error:
        print(f"Could not read the changed files ({type(error).__name__}): running everything.")
        paths = []
    heavy = is_heavy(paths)
    print(f"{len(paths)} changed paths; heavy jobs {'run' if heavy else 'are skipped'}.")
    if heavy:
        for path in [p for p in paths if not is_light(p)][:5]:
            print(f"  needs the heavy jobs: {path}")
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a") as handle:
            handle.write(f"heavy={'true' if heavy else 'false'}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
