"""Per-ticket decision entries (TM-2039): list them, and stop PRs from editing the shared lists.

Every PR used to append to the same spots (the "Now" list and the end of `pos-sync.md` and
`process.md`, the header of `docs/tamal/03-api-contract.md`), so PRs conflicted with each other.
Now a PR adds its own file, `docs/decisions/entries/<area>/TM-<n>.md` (`<area>` is a topic file
without `.md`: `pos-sync`, `process`). The file starts with the entry heading
`### YYYY-MM-DD · <title>`, has the `- Status:` and `- Links:` fields of `docs/decisions/README.md`,
and may carry one `- Now: <text>` line, the dated text a "Now" bullet used to hold.

    python3 scripts/decision_entries.py index [<area>] [--now]   # newest first
    python3 scripts/decision_entries.py check [--base origin/main]

`check` (run by the "Branch clash" CI job) fails when an entry file is malformed, or when the PR
adds a bullet to a shared "Now" list, a `###` entry to a shared "Decisions" section, or a line to
the header of the API contract. Existing entries stay where they are; editing one (a Status
change) is fine. Only `git` (read-only) is used. Exit 0 = pass, 1 = problem, 2 = could not compare.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DECISIONS = "docs/decisions"
ENTRIES = f"{DECISIONS}/entries"
SHARED_TOPICS = (f"{DECISIONS}/pos-sync.md", f"{DECISIONS}/process.md")
CONTRACT = "docs/tamal/03-api-contract.md"
# The one kind of line a PR may still add to the contract header: the pointer to the notes.
CONTRACT_POINTER_PREFIX = "Change log:"

NAME_RE = re.compile(r"^TM-[0-9a-z]+(?:-[a-z0-9]+)*\.md$")
HEADING_RE = re.compile(r"^### (\d{4}-\d{2}-\d{2}) · (\S.*?)\s*$")
NOW_RE = re.compile(r"^- Now: (\S.*?)\s*$")
TICKET_RE = re.compile(r"^TM-(\d+)")


@dataclass(frozen=True)
class Entry:
    area: str
    name: str
    date: str
    title: str
    now: str | None

    @property
    def path(self) -> str:
        return f"{ENTRIES}/{self.area}/{self.name}"

    @property
    def ticket(self) -> int:
        match = TICKET_RE.match(self.name)
        return int(match.group(1)) if match else 0


def parse_entry(area: str, name: str, text: str) -> Entry | str:
    """The entry, or a sentence saying what is wrong with the file."""
    where = f"{ENTRIES}/{area}/{name}"
    if not NAME_RE.match(name):
        return (
            f"{where}: name it TM-<n>.md or TM-<n>-<slug>.md (lowercase letters, digits, hyphens)"
        )
    lines = [line for line in text.splitlines() if line.strip()]
    heading = HEADING_RE.match(lines[0]) if lines else None
    if heading is None:
        return f"{where}: the first line must be `### YYYY-MM-DD · <title>`"
    for field in ("- Status:", "- Links:"):
        if not any(line.startswith(field) for line in lines):
            return f"{where}: missing the `{field}` line (docs/decisions/README.md)"
    now = next((m.group(1) for m in map(NOW_RE.match, lines) if m), None)
    return Entry(area, name, heading.group(1), heading.group(2), now)


def read_entries(root: Path) -> tuple[list[Entry], list[str]]:
    """Every entry under docs/decisions/entries/, and the problems found while reading them."""
    entries: list[Entry] = []
    problems: list[str] = []
    base = root / ENTRIES
    if not base.is_dir():
        return entries, problems
    for path in sorted(base.glob("*/*")):
        if path.name == ".gitkeep" or not path.is_file():
            continue
        area = path.parent.name
        if not (root / DECISIONS / f"{area}.md").is_file():
            problems.append(f"{ENTRIES}/{area}/: no topic file docs/decisions/{area}.md")
            continue
        parsed = parse_entry(area, path.name, path.read_text(encoding="utf-8"))
        if isinstance(parsed, str):
            problems.append(parsed)
        else:
            entries.append(parsed)
    stray = [p for p in base.iterdir() if p.is_file() and p.name != ".gitkeep"]
    problems += [f"{ENTRIES}/{p.name}: put it in a folder named after the topic" for p in stray]
    return entries, problems


def newest_first(entries: list[Entry]) -> list[Entry]:
    return sorted(entries, key=lambda e: (e.date, e.ticket, e.name), reverse=True)


def render_index(entries: list[Entry], area: str | None = None, now: bool = False) -> str:
    chosen = [e for e in newest_first(entries) if area is None or e.area == area]
    lines = []
    for e in chosen:
        text = (e.now or e.title) if now else e.title
        lines.append(f"{e.date}  {e.area}  {e.name.removesuffix('.md')}  {text}  ({e.path})")
    return "\n".join(lines)


def shared_list_violations(path: str, old: str, new: str) -> list[str]:
    """Lines `new` adds to a shared list of `path` that must be an entry file instead."""
    if path == CONTRACT:
        grew = len(_header(new)) > len(_header(old))
        return [f"{path}: the header grew; its change log is changes/contract/TM-<n>.md"] * grew
    old_now, old_end = _shared_counts(old)
    new_now, new_end = _shared_counts(new)
    found: list[str] = []
    if new_now > old_now:
        found.append(f"{path}: a bullet was added to the Now list")
    if new_end > old_end:
        found.append(f"{path}: an entry or section was added after the Decisions heading")
    return found


def _header(text: str) -> str:
    """The contract's text before its first `## ` heading, without the pointer line."""
    head = text.split("\n## ", 1)[0]
    kept = (x for x in head.splitlines() if x.strip() and not x.startswith(CONTRACT_POINTER_PREFIX))
    return "\n".join(kept)


def _shared_counts(text: str) -> tuple[int, int]:
    """Bullets in the Now list, and `##`/`###` headings from `## Decisions` to the end of the file.

    Counting (not comparing lines) lets a PR edit or move what is there, and catches an append to
    the end even when the file keeps dated `## ` sections after Decisions.
    """
    bullets = headings = 0
    section = ""
    for line in text.splitlines():
        if line.startswith("## "):
            name = line[3:].strip()
            if name == "Decisions":
                section = name
                continue
            if section != "Decisions":  # after Decisions, later `## ` sections are still its tail
                section = name
        if section == "Now" and line.startswith("- "):
            bullets += 1
        elif section == "Decisions" and line.startswith(("## ", "### ")):
            headings += 1
    return bullets, headings


def _git(*args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(ROOT), *args], check=True, capture_output=True, text=True, timeout=120
    ).stdout


def check(base: str) -> int:
    try:
        merge_base = _git("merge-base", base, "HEAD").strip()
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as error:
        print(f"decision entries: cannot compare with {base}: {error}", file=sys.stderr)
        return 2
    _, problems = read_entries(ROOT)
    for path in (*SHARED_TOPICS, CONTRACT):
        try:
            old = _git("show", f"{merge_base}:{path}")
        except subprocess.CalledProcessError:
            old = ""  # the file is new on this branch
        new = (ROOT / path).read_text(encoding="utf-8") if (ROOT / path).is_file() else ""
        problems += shared_list_violations(path, old, new)
    for problem in problems:
        print(problem)
    if problems:
        print(
            "Add a file docs/decisions/entries/<area>/TM-<n>.md instead (docs/decisions/README.md);"
            " a contract change goes in changes/contract/TM-<n>.md."
        )
        return 1
    print("decision entries: ok")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    index = sub.add_parser("index", help="list the entries, newest first")
    index.add_argument("area", nargs="?", help="only this topic, for example pos-sync")
    index.add_argument("--now", action="store_true", help="print each entry's Now text")
    check_cmd = sub.add_parser("check", help="fail on a malformed entry or a shared-list edit")
    check_cmd.add_argument("--base", default="origin/main")
    args = parser.parse_args(argv)
    if args.command == "check":
        return check(args.base)
    entries, problems = read_entries(ROOT)
    for problem in problems:
        print(problem, file=sys.stderr)
    print(render_index(entries, args.area, args.now))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
