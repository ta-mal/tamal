"""Fails a PR whose migrations or contract version clash with the base branch.

Run by the "Branch clash" job in .github/workflows/ci.yml, from a checkout with full history:

    python3 scripts/check_branch_clash.py --base origin/main

1. A migration the PR adds under supabase/migrations/ must sort after the newest one on base.
2. A PR that changes the contract (packages/api-contracts: src, openapi, vectors) must raise
   API_VERSION above base's, and must not reuse a version base has ever had.

Only `git` is used (read-only), and nothing is executed from the PR's files. Exit 0 = pass,
1 = clash, 2 = the script could not compare (for example, the base ref is missing).
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from collections.abc import Sequence

MIGRATIONS_DIR = "supabase/migrations"
CONTRACT_DIR = "packages/api-contracts"
VERSION_FILE = "packages/api-contracts/src/tamal_contracts/__init__.py"
# Parts of the contract package that clients see. Its tests and README do not need a bump.
CONTRACT_PARTS = ("src/", "openapi/", "vectors/")

_VERSION_RE = re.compile(r"\d+\.\d+\.\d+")
_ASSIGN_RE = re.compile(r'API_VERSION\s*=\s*"([^"]*)"')
_LOG_LINE_RE = re.compile(r'^[+-]API_VERSION\s*=\s*"([^"]*)"\s*$')


class GitError(Exception):
    pass


def parse_version(text: str) -> tuple[int, int, int]:
    if not _VERSION_RE.fullmatch(text):
        raise ValueError(f"{text!r} is not a x.y.z version")
    major, minor, patch = (int(part) for part in text.split("."))
    return major, minor, patch


def check_migrations(added: Sequence[str], base_files: Sequence[str]) -> list[str]:
    """Error messages for added migrations that sort at or before base's newest one."""
    if not base_files:
        return []
    # Supabase identifies a migration by its timestamp (the part before the first "_"), so a
    # file with the same timestamp as the newest clashes whatever its name says after it.
    newest = max(base_files, key=lambda f: (timestamp(f), f))
    return [
        f"Migration {name} sorts at or before {newest}, the newest migration on the base "
        f"branch. Rename {name} with a timestamp later than {timestamp(newest)}."
        for name in sorted(added)
        if timestamp(name) <= timestamp(newest)
    ]


def timestamp(name: str) -> str:
    return name.removesuffix(".sql").split("_", 1)[0]


def contract_changed(paths: Sequence[str]) -> bool:
    prefix = CONTRACT_DIR + "/"
    return any(p.startswith(prefix) and p[len(prefix) :].startswith(CONTRACT_PARTS) for p in paths)


def versions_in_log(log: str) -> list[str]:
    """The API_VERSION values on added or removed lines of a `git log -p` of the version file."""
    found: list[str] = []
    for line in log.splitlines():
        match = _LOG_LINE_RE.match(line)
        if match and match.group(1) not in found:
            found.append(match.group(1))
    return found


def check_contract(
    changed: Sequence[str],
    pr_version: str | None,
    base_version: str | None,
    history: Sequence[str],
) -> list[str]:
    """Error messages when a contract change does not carry a fresh, higher version."""
    if not contract_changed(changed) or base_version is None:
        return []
    if pr_version is None:
        return [
            f'{VERSION_FILE} has no readable API_VERSION = "x.y.z" line, but the PR changes '
            f"the contract."
        ]
    try:
        pr = parse_version(pr_version)
        known = [parse_version(v) for v in {base_version, *history}]
    except ValueError as err:
        return [f"API_VERSION check failed: {err}."]
    base = parse_version(base_version)
    if pr in known and pr != base:
        return [
            f"The PR changes the contract and sets API_VERSION {pr_version}, a version the base "
            f"branch already used (it is at {base_version}). Pick a version above {base_version}."
        ]
    if pr <= base:
        return [
            f"The PR changes the contract but API_VERSION is {pr_version}; the base branch is at "
            f"{base_version}. Bump API_VERSION above {base_version} in {VERSION_FILE} "
            f"(and the OpenAPI info.version)."
        ]
    if pr in known:
        return [f"API_VERSION {pr_version} was already used on the base branch. Pick a new one."]
    return []


def git(*args: str) -> str:
    result = subprocess.run(["git", *args], capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise GitError(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout


def read_version(ref: str, *, must_parse: bool = False) -> str | None:
    """API_VERSION at `ref`; None when the file is missing (or, unless must_parse, unreadable)."""
    try:
        text = git("show", f"{ref}:{VERSION_FILE}")
    except GitError:
        return None
    match = _ASSIGN_RE.search(text)
    if match is None and must_parse:
        raise GitError(f'{VERSION_FILE} on {ref} has no API_VERSION = "x.y.z" line')
    return match.group(1) if match else None


def lines(output: str) -> list[str]:
    """Split git `-z` output (NUL-separated, so accented file names stay unquoted)."""
    return [line for line in output.split("\0") if line]


def push_base(before: str) -> str:
    """The base for a push to main: the common ancestor of the tip before the push and HEAD.

    That is `before` itself for an ordinary push, so every pushed commit is compared with what
    main had. After a force push the old tip is no ancestor, and its common ancestor with HEAD
    still covers every new commit, but only while the checkout still has the old tip. With no
    old tip at all (a new branch sends all zeros) it falls back to the commit before the last
    one. A tip the checkout does not have (after a force push nothing refers to it, so a full
    clone leaves it out) is an error, never a silent look at the last commit alone (#484).
    """
    if before.startswith("-"):
        raise GitError("the before ref must not start with '-'")
    if not before.strip("0"):  # empty, or all zeros: a new branch has no tip before the push
        return "HEAD^1"
    try:
        return git("merge-base", before, "HEAD").strip()
    except GitError as err:
        raise GitError(
            f"the tip before the push ({before}) is not in this checkout (a force push?), so "
            "the commits of the push cannot be told; check them by hand against main"
        ) from err


def run(base: str) -> list[str]:
    if base.startswith("-"):
        raise GitError("the base ref must not start with '-'")
    git("rev-parse", "--verify", "--quiet", f"{base}^{{commit}}")
    base_migrations = [
        path.rsplit("/", 1)[-1]
        for path in lines(git("ls-tree", "-z", "--name-only", base, f"{MIGRATIONS_DIR}/"))
        if path.endswith(".sql")
    ]
    # Three dots: what the PR changed since it branched off, not what base did meanwhile.
    # --no-renames: a renamed migration counts as a new file under its new name.
    added = [
        path.rsplit("/", 1)[-1]
        for path in lines(
            git(
                "diff",
                "-z",
                "--name-only",
                "--no-renames",
                "--diff-filter=A",
                f"{base}...HEAD",
                "--",
                f"{MIGRATIONS_DIR}/",
            )
        )
        if path.endswith(".sql") and path.count("/") == MIGRATIONS_DIR.count("/") + 1
    ]
    changed = lines(
        git("diff", "-z", "--name-only", "--no-renames", f"{base}...HEAD", "--", f"{CONTRACT_DIR}/")
    )
    history = versions_in_log(
        git(
            "log",
            "--format=",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "-p",
            base,
            "--",
            VERSION_FILE,
        )
    )
    return check_migrations(added, base_migrations) + check_contract(
        changed, read_version("HEAD"), read_version(base, must_parse=True), history
    )


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0] if __doc__ else None)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--base", help="the base ref, for example origin/main")
    group.add_argument(
        "--before",
        help="a push to main: the tip before the push (github.event.before); every commit "
        "pushed since is checked",
    )
    args = parser.parse_args(argv)
    base = args.base
    try:
        if base is None:
            base = push_base(args.before)
        errors = run(base)
    except GitError as err:
        print(f"Branch clash check could not run: {err} (base ref: {base})", file=sys.stderr)
        return 2
    for error in errors:
        print(f"ERROR: {error}", file=sys.stderr)
    if errors:
        return 1
    print("Branch clash check: no migration or contract version clash with the base branch.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
