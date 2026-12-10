"""Waits until a deployed API runs a given commit and answers `GET /v1/health` with this
checkout's API_VERSION.

Run by .github/workflows/deploy.yml after it triggers a deploy:

    python3 scripts/smoke_health.py https://tamal-api-staging.onrender.com --commit "$SHA"

A free Render service may be asleep or still building, so it retries until the timeout.
Standard library only. Exit 0 = the new code answers, 1 = it never did.
"""

from __future__ import annotations

import argparse
import json
import re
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


def live(base_url: str, commit: str, version: str) -> tuple[bool, str]:
    """Whether `commit` is the one answering and it says `version`, and what was seen."""
    seen_commit = _get(base_url, "/health", "commit")
    if seen_commit != commit:
        return False, f"commit {seen_commit}"
    seen_version = _get(base_url, "/v1/health", "api_version")
    return seen_version == version, f"commit {seen_commit}, api_version {seen_version}"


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
