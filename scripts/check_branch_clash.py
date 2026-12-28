"""Fails a PR whose migrations clash with the base branch, or that breaks the version notes.

Run by the "Branch clash" job in .github/workflows/ci.yml, from a checkout with full history:

    python3 scripts/check_branch_clash.py --base origin/main

1. A migration the PR adds under supabase/migrations/ must sort after the newest one on base.
2. Versions are counted from note files (TM-1931, `tamal_contracts.versions`), never typed:
   - a PR that changes the contract (packages/api-contracts: src, openapi, vectors) adds
     `changes/contract/TM-<n>.md`;
   - no PR deletes or renames a note, or lowers a base in `changes/bases.json`, so no version goes
     back (a lower least app would let old tablets sync);
   - a file added to a note folder is named so it counts (`TM-<n>.md`, `TM-<n>-<slug>.md`).
   The note rules read only what the PR changed since it branched, so a moving main never turns
   them red. While base still types its versions (before the switch), the PR's counted versions
   must not be below base's typed `API_VERSION` and app version instead.

Only `git` is used (read-only), and nothing is executed from the PR's files. Exit 0 = pass,
1 = clash, 2 = the script could not compare (for example, the base ref is missing).
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from collections.abc import Collection, Mapping, Sequence

MIGRATIONS_DIR = "supabase/migrations"
CONTRACT_DIR = "packages/api-contracts"
# Parts of the contract package that clients see. Its tests and README do not need a note.
CONTRACT_PARTS = ("src/", "openapi/", "vectors/")
CHANGES_DIR = "packages/api-contracts/src/tamal_contracts/changes"
BASES_FILE = f"{CHANGES_DIR}/bases.json"
KINDS = ("contract", "min_app")
KEEP_FILE = ".gitkeep"
# Where base typed its versions before the switch (TM-1931).
LEGACY_VERSION_FILE = "packages/api-contracts/src/tamal_contracts/__init__.py"
LEGACY_APP_FILE = "apps/app/package.json"

# The same rule as tamal_contracts.versions and smoke_health (test_check_branch_clash_notes.py
# checks the three agree); the app's build has its own copy (apps/app/hosted/app-version.ts).
_NOTE_RE = re.compile(r"TM-[0-9]+(?:-[a-z0-9]+)*\.md")
_VERSION_RE = re.compile(r"\d+\.\d+\.\d+")
_ASSIGN_RE = re.compile(r'^API_VERSION\s*=\s*"([^"]*)"', re.MULTILINE)


class GitError(Exception):
    pass


def parse_version(text: str) -> tuple[int, int, int]:
    if not _VERSION_RE.fullmatch(text):
        raise ValueError(f"{text!r} is not a x.y.z version")
    major, minor, patch = (int(part) for part in text.split("."))
    return major, minor, patch


def is_note(name: str) -> bool:
    return _NOTE_RE.fullmatch(name) is not None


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
    """Whether a path clients see changed. The notes themselves are not a contract change."""
    prefix = CONTRACT_DIR + "/"
    return any(
        p.startswith(prefix)
        and p[len(prefix) :].startswith(CONTRACT_PARTS)
        and not p.startswith(CHANGES_DIR + "/")
        for p in paths
    )


def _note_place(path: str) -> tuple[str, str] | None:
    """(kind, file name) for a path directly in a note folder, else None."""
    rest = path.removeprefix(CHANGES_DIR + "/")
    kind, _, name = rest.partition("/")
    if rest == path or kind not in KINDS or not name or "/" in name:
        return None
    return kind, name


def check_notes(
    changed: Sequence[str],
    added: Sequence[str],
    removed: Sequence[str],
    irregular: Collection[str] = (),
) -> list[str]:
    """Error messages for the PR's notes. `added` and `removed` are the paths under CHANGES_DIR
    the PR added or deleted since it branched (a rename is both); `irregular` are the paths there
    that are no plain file on the PR (a symlink, a submodule), which the package does not count."""
    errors: list[str] = []
    for path in sorted(set(added) & set(irregular)):
        errors.append(f"{path} is a link or a submodule, not a plain file, so it does not count.")
    added = [path for path in added if path not in irregular]
    for path in sorted(removed):
        place = _note_place(path)
        if path == BASES_FILE or (place is not None and is_note(place[1])):
            errors.append(
                f"The PR deletes, renames or replaces {path}: a version would go back (and a "
                f"lower least app would let old tablets sync). Restore it as a plain file; a "
                "revert keeps its note."
            )
    added_notes: dict[str, int] = dict.fromkeys(KINDS, 0)
    for path in sorted(added):
        if path in (BASES_FILE, f"{CHANGES_DIR}/README.md"):
            continue
        place = _note_place(path)
        if place is not None and place[1] == KEEP_FILE:
            continue
        if place is None or not is_note(place[1]):
            errors.append(
                f"{path} does not count as a note: put it in {CHANGES_DIR}/contract/ or "
                f"{CHANGES_DIR}/min_app/ as TM-<n>.md (a second PR of one ticket: "
                "TM-<n>-<slug>.md, lowercase letters, digits and hyphens)."
            )
            continue
        added_notes[place[0]] += 1
    if contract_changed(changed) and added_notes["contract"] == 0:
        errors.append(
            "The PR changes the contract (packages/api-contracts: src, openapi or vectors) but "
            f"adds no note. Add {CHANGES_DIR}/contract/TM-<n>.md: one line saying what changed and "
            "whether it breaks clients. Never type a version number; it is counted."
        )
    return errors


def parse_bases(text: str) -> dict[str, int]:
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("not an object")
    found: dict[str, int] = {}
    for kind in KINDS:
        value = data.get(kind)
        if type(value) is not int or value < 0:
            raise ValueError(f"no whole number for {kind!r}")
        found[kind] = value
    return found


def check_bases(head_text: str | None, base_text: str) -> list[str]:
    """Error messages when the PR's bases are missing, unreadable or lower than base's."""
    try:
        base = parse_bases(base_text)
    except ValueError as err:
        raise GitError(f"{BASES_FILE} on the base branch is unreadable ({err})") from err
    if head_text is None:
        return [f"The PR removes {BASES_FILE}: every version would go back. Restore it."]
    try:
        head = parse_bases(head_text)
    except ValueError as err:
        return [f"{BASES_FILE} is unreadable on the PR ({err}): it must hold whole numbers."]
    return [
        f"{BASES_FILE} lowers the {kind} base from {base[kind]} to {head[kind]}: a version would "
        f"go back. Keep {base[kind]} or higher."
        for kind in KINDS
        if head[kind] < base[kind]
    ]


def check_switch(
    head_versions: Mapping[str, str], base_api: str | None, base_app: str | None
) -> list[str]:
    """Before the switch base types its versions: the PR's counted ones must not be below them."""
    errors: list[str] = []
    for kind, typed, where in (
        ("contract", base_api, LEGACY_VERSION_FILE),
        ("min_app", base_app, LEGACY_APP_FILE),
    ):
        try:
            below = typed is None or parse_version(head_versions[kind]) < parse_version(typed)
        except (KeyError, ValueError):
            below = True
        if below:
            errors.append(
                f"The counted {kind} version {head_versions.get(kind)} is below {typed}, the "
                f"version {where} types on the base branch (or it is unreadable): a version would "
                "go back."
            )
    return errors


def git(*args: str) -> str:
    result = subprocess.run(["git", *args], capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise GitError(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout


def show(ref: str, path: str) -> str | None:
    """The file at `ref`, or None when it is not there."""
    try:
        return git("show", f"{ref}:{path}")
    except GitError:
        return None


def lines(output: str) -> list[str]:
    """Split git `-z` output (NUL-separated, so accented file names stay unquoted)."""
    return [line for line in output.split("\0") if line]


def irregular_paths(ref: str, folder: str) -> set[str]:
    """Paths under `folder` at `ref` that are no plain file (mode 100644 or 100755)."""
    found: set[str] = set()
    for entry in lines(git("ls-tree", "-z", "-r", "--full-tree", ref, "--", folder)):
        meta, _, path = entry.partition("\t")
        if meta.split(" ", 1)[0] not in ("100644", "100755"):
            found.add(path)
    return found


def counted_versions(ref: str) -> dict[str, str]:
    """The versions `ref` counts from its notes (bases plus notes), for the switch check."""
    text = show(ref, BASES_FILE)
    if text is None:
        return {}
    try:
        bases = parse_bases(text)
    except ValueError:
        return {}
    found: dict[str, str] = {}
    for kind in KINDS:
        names = lines(git("ls-tree", "-z", "--name-only", ref, f"{CHANGES_DIR}/{kind}/"))
        notes = sum(1 for name in names if is_note(name.rsplit("/", 1)[-1]))
        found[kind] = f"0.{bases[kind] + notes}.0"
    return found


def typed_versions(ref: str) -> tuple[str | None, str | None]:
    """Before the switch: `API_VERSION` and the app's package.json version at `ref`."""
    init = show(ref, LEGACY_VERSION_FILE) or ""
    match = _ASSIGN_RE.search(init)
    try:
        app = json.loads(show(ref, LEGACY_APP_FILE) or "{}").get("version")
    except (ValueError, AttributeError):
        app = None
    return (match.group(1) if match else None), (app if isinstance(app, str) else None)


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


def _diff(base: str, folder: str, *, only: str | None = None) -> list[str]:
    # Three dots: what the PR changed since it branched off, not what base did meanwhile.
    # --no-renames: a rename counts as a deletion plus a new file.
    filters = [f"--diff-filter={only}"] if only else []
    return lines(
        git("diff", "-z", "--name-only", "--no-renames", *filters, f"{base}...HEAD", "--", folder)
    )


def run(base: str) -> list[str]:
    if base.startswith("-"):
        raise GitError("the base ref must not start with '-'")
    git("rev-parse", "--verify", "--quiet", f"{base}^{{commit}}")
    base_migrations = [
        path.rsplit("/", 1)[-1]
        for path in lines(git("ls-tree", "-z", "--name-only", base, f"{MIGRATIONS_DIR}/"))
        if path.endswith(".sql")
    ]
    added = [
        path.rsplit("/", 1)[-1]
        for path in _diff(base, f"{MIGRATIONS_DIR}/", only="A")
        if path.endswith(".sql") and path.count("/") == MIGRATIONS_DIR.count("/") + 1
    ]
    errors = check_migrations(added, base_migrations)
    base_bases = show(base, BASES_FILE)
    if base_bases is None:
        # Before the switch: base still types its versions.
        return errors + check_switch(counted_versions("HEAD"), *typed_versions(base))
    changed = _diff(base, f"{CONTRACT_DIR}/")
    errors += check_notes(
        changed,
        added=_diff(base, f"{CHANGES_DIR}/", only="A"),
        # T: a note turned into a symlink (or the like) no longer counts as a file.
        removed=_diff(base, f"{CHANGES_DIR}/", only="DT"),
        irregular=irregular_paths("HEAD", f"{CHANGES_DIR}/"),
    )
    return errors + check_bases(show("HEAD", BASES_FILE), base_bases)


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
    print("Branch clash check: no migration or note clash with the base branch.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
