"""Waits until a deployed API runs a given commit and answers `GET /v1/health` with this
checkout's API_VERSION (counted from its contract notes, TM-1931).

Run by .github/workflows/deploy.yml after it triggers a deploy:

    python3 scripts/smoke_health.py https://tamal-api-staging.onrender.com --commit "$SHA"

A later commit that contains --commit also counts (two merges close together, #649).
A free Render service may be asleep or still building, so it retries until the timeout.
Standard library only. Exit 0 = the new code answers, 1 = it never did.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

CHANGES_PATH = "packages/api-contracts/src/tamal_contracts/changes"
CHANGES_DIR = Path(__file__).resolve().parent.parent / CHANGES_PATH
# The same rule as tamal_contracts.versions (TM-1931): 0.(contract base + contract notes).0.
NOTE = re.compile(r"TM-[0-9]+(?:-[a-z0-9]+)*\.md")


def counted(bases_text: str, names: list[str], kind: str = "contract") -> str:
    base = json.loads(bases_text)[kind]
    if type(base) is not int or base < 0:
        raise ValueError(f"changes/bases.json has no whole number for {kind!r}")
    return f"0.{base + sum(1 for name in names if NOTE.fullmatch(name))}.0"


def expected_version(changes: Path = CHANGES_DIR, kind: str = "contract") -> str:
    """This checkout's API_VERSION (or, with kind "min_app", its least app), counted from its
    notes."""
    folder = changes / kind  # missing: an error, never a count of zero
    names = [p.name for p in folder.iterdir() if p.is_file()]
    return counted((changes / "bases.json").read_text(encoding="utf-8"), names, kind)


def least_app_holds(seen: str | None, least: str) -> bool:
    """Whether the deployed least app is this checkout's counted one or higher (the host's
    TAMAL_MIN_APP_VERSION may raise it, never lower it)."""
    if seen is None or re.fullmatch(r"[0-9]{1,6}(?:\.[0-9]{1,6}){0,3}", seen) is None:
        return False
    a, b = [int(x) for x in seen.split(".")], [int(x) for x in least.split(".")]
    width = max(len(a), len(b))
    return a + [0] * (width - len(a)) >= b + [0] * (width - len(b))


def _get(base_url: str, path: str, field: str) -> str | None:
    """One field of a JSON answer, or None if the service does not answer yet."""
    try:
        with urllib.request.urlopen(f"{base_url.rstrip('/')}{path}", timeout=30) as resp:
            return str(json.load(resp).get(field))
    except (OSError, ValueError, AttributeError):  # AttributeError: JSON that is no object
        return None


REPO = Path(__file__).resolve().parent.parent
SHA = re.compile(r"[0-9a-f]{40}")


def _git(repo: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args], cwd=repo, capture_output=True, text=True, timeout=120, check=False
    )


def later_version(repo: Path, wanted: str, seen: str) -> str | None:
    """The API_VERSION at commit `seen` when it is a later commit that contains `wanted`, else
    None. The checkout is shallow, so a `seen` it lacks is fetched first (TM-649)."""
    if SHA.fullmatch(seen) is None:  # "None", empty or odd text never reaches git
        return None
    if _git(repo, "cat-file", "-e", f"{seen}^{{commit}}").returncode != 0:
        _git(repo, "fetch", "--no-tags", "--depth=200", "origin", seen)
    if _git(repo, "merge-base", "--is-ancestor", wanted, seen).returncode != 0:
        return None
    bases = _git(repo, "show", f"{seen}:{CHANGES_PATH}/bases.json")
    listed = _git(repo, "ls-tree", "-z", "--name-only", seen, f"{CHANGES_PATH}/contract/")
    if bases.returncode != 0 or listed.returncode != 0:
        return None
    names = [path.rsplit("/", 1)[-1] for path in listed.stdout.split("\0") if path]
    try:
        return counted(bases.stdout, names)
    except (ValueError, KeyError, TypeError):
        return None


def live(base_url: str, commit: str, version: str, repo: Path = REPO) -> tuple[bool, str]:
    """Whether `commit`, or a later commit containing it, is answering with its API_VERSION.

    Two merges minutes apart: Render may already run the second when the first run looks, and
    the checks should run against what is live. Returns the verdict and what was seen."""
    seen_commit = _get(base_url, "/health", "commit")
    note = f"commit {seen_commit}"
    if seen_commit != commit:
        later = later_version(repo, commit, seen_commit or "")
        if later is None:
            return False, note
        version = later
        note += f" (later than {commit[:8]}, contains it)"
    seen_version = _get(base_url, "/v1/health", "api_version")
    return seen_version == version, f"{note}, api_version {seen_version}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("base_url")
    parser.add_argument("--commit", required=True, help="full SHA the deploy should run")
    parser.add_argument("--timeout", type=int, default=480, help="seconds")
    args = parser.parse_args(argv)
    want = expected_version()
    least = expected_version(kind="min_app")
    deadline = time.monotonic() + args.timeout
    seen = "no answer"
    while time.monotonic() < deadline:
        ok, seen = live(args.base_url, args.commit, want)
        if ok:
            seen_least = _get(args.base_url, "/v1/health", "min_app_version")
            if least_app_holds(seen_least, least):
                print(f"live: {seen}, min_app_version {seen_least}")
                return 0
            if seen_least not in (None, "None"):  # an answer, and too low: no retry helps
                print(f"live: {seen}, but min_app_version {seen_least} is below {least}")
                return 1
            seen += ", min_app_version not read yet"
        time.sleep(15)
    print(f"not live after {args.timeout} s: want {args.commit}, api_version {want}; saw {seen}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
