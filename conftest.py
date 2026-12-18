"""Test-run setup for the whole repo.

TM-128 (S2): the database tests still read `MERMIA_DB_URL` (and the rest tests `MERMIA_API_URL`,
`MERMIA_API_KEY`, `MERMIA_SIGNING_KEYS_FILE`) straight from the environment. A developer who has
moved to the new `TAMAL_*` names would see them skip silently, so each new name that is set is
moved onto its old name here (the new one is then unset, so a test that sets the old name is not
outvoted by the code's new-name-first read). S6 moves the tests to the new names and
deletes this file.
"""

import os
from collections.abc import MutableMapping

import pytest

SETTINGS = ("DB_URL", "API_URL", "API_KEY", "SIGNING_KEYS_FILE")


def bridge_old_names(environ: MutableMapping[str, str]) -> None:
    """Move each set new name onto its old name, replacing it, and unset the new one.

    One name per setting during a test run: the code under test reads the new name first, so a
    test that sets the old name (monkeypatch) must not be outvoted by a leftover new one, and a
    stale old name in a developer's shell must not point the tests at a different database than
    the one the code uses."""
    for name in SETTINGS:
        new = environ.pop(f"TAMAL_{name}", None)
        if new:
            environ[f"MERMIA_{name}"] = new


def pytest_configure(config: pytest.Config) -> None:
    bridge_old_names(os.environ)
