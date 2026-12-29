"""The contract version and the least app version, counted from note files (TM-1931).

Nobody types a version number. A PR that changes the contract adds
`changes/contract/TM-<n>.md`; a PR that needs a newer tablet app adds `changes/min_app/TM-<n>.md`
(one line each: what changed and why). Then

- `API_VERSION` = 0.(contract base + contract notes).0
- the app's version and the server's least app = 0.(min_app base + min_app notes).0

with the bases in `changes/bases.json`. Two PRs that each add a note touch no common line, so they
merge in either order, and the numbers appear once they are on main (`GET /v1/health`).

The same rule is read by the tablet app's build (`apps/app/hosted/app-version.ts`) and by the
deploy wait (`scripts/smoke_health.py`); `scripts/check_branch_clash.py` fails a PR that deletes or
renames a note or lowers a base, so no version goes back.
"""

import json
import re
from importlib.resources import files
from importlib.resources.abc import Traversable
from typing import Literal

Kind = Literal["contract", "min_app"]
KINDS: tuple[Kind, ...] = ("contract", "min_app")

# `TM-1900.md`, or `TM-1900-second-pr.md` for a second PR of one ticket. Anything else (a README,
# `.gitkeep`) is not a note and does not count; the branch clash check refuses such a file.
_NOTE = re.compile(r"TM-[0-9]+(?:-[a-z0-9]+)*\.md")


def changes_folder() -> Traversable:
    return files("tamal_contracts") / "changes"


def is_note(name: str) -> bool:
    return _NOTE.fullmatch(name) is not None


def bases(changes: Traversable | None = None) -> dict[Kind, int]:
    """The numbers the notes count up from. A missing or odd file stops the import: a guessed
    base could put a version below one already deployed."""
    folder = changes_folder() if changes is None else changes
    try:
        data = json.loads((folder / "bases.json").read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        raise ValueError(f"changes/bases.json is unreadable: {err}") from err
    if not isinstance(data, dict):
        raise ValueError("changes/bases.json is not an object")
    found: dict[Kind, int] = {}
    for kind in KINDS:
        value = data.get(kind)
        if type(value) is not int or value < 0:
            raise ValueError(f"changes/bases.json has no whole number for {kind!r}")
        found[kind] = value
    return found


def note_count(kind: Kind, changes: Traversable | None = None) -> int:
    """The notes of `kind`. A missing folder stops the import (each holds a `.gitkeep`): counting
    zero there would put a version below one already deployed."""
    folder = (changes_folder() if changes is None else changes) / kind
    if not folder.is_dir():
        raise ValueError(f"changes/{kind}/ is missing: the package was built without its notes")
    return sum(1 for entry in folder.iterdir() if entry.is_file() and is_note(entry.name))


def version(kind: Kind, *, notes: int | None = None, changes: Traversable | None = None) -> str:
    """`0.<base + notes>.0` for `kind`; `notes` defaults to the notes in the folder."""
    count = note_count(kind, changes) if notes is None else notes
    return f"0.{bases(changes)[kind] + count}.0"
