"""Waits until a deployed API runs a given commit and answers `GET /v1/health` with this
checkout's API_VERSION.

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

VERSION_FILE = Path(__file__).resolve().parent.parent / (
    "packages/api-contracts/src/tamal_contracts/__init__.py"
)


def expected_version(path: Path = VERSION_FILE) -> str:
    match = re.search(r'^API_VERSION\s*=\s*"([^"]+)"', path.read_text(), re.MULTILINE)
    if match is None:
        raise ValueError(f"{path} has no API_VERSION line")
    return match.group(1)


def _get(base_url: str, path: str, field: str) -> str | None:
    """One field of a JSON answer, or None if the service does not answer yet."""
    try:
        with urllib.request.urlopen(f"{base_url.rstrip('/')}{path}", timeout=30) as resp:
            return str(json.load(resp).get(field))
    except (OSError, ValueError):
        return None


REPO = Path(__file__).resolve().parent.parent
VERSION_PATH = "packages/api-contracts/src/tamal_contracts/__init__.py"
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
    shown = _git(repo, "show", f"{seen}:{VERSION_PATH}")
    match = re.search(r'^API_VERSION\s*=\s*"([^"]+)"', shown.stdout, re.MULTILINE)
    return match.group(1) if match else None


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
    deadline = time.monotonic() + args.timeout
    seen = "no answer"
    while time.monotonic() < deadline:
        ok, seen = live(args.base_url, args.commit, want)
        if ok:
            print(f"live: {seen}")
            return 0
        time.sleep(15)
    print(f"not live after {args.timeout} s: want {args.commit}, api_version {want}; saw {seen}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
