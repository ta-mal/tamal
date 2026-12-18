"""Test-run setup for the whole repo.

TM-128 (S2): the database tests still read `MERMIA_DB_URL` (and the rest tests `MERMIA_API_URL`,
`MERMIA_API_KEY`, `MERMIA_SIGNING_KEYS_FILE`) straight from the environment. A developer who has
moved to the new `TAMAL_*` names would see them skip silently, so each new name that is set is
copied to its old name here, unless the old one is set too. S6 moves the tests to the new names and
deletes this file.
"""

import os
from collections.abc import MutableMapping

import pytest

SETTINGS = ("DB_URL", "API_URL", "API_KEY", "SIGNING_KEYS_FILE")


def bridge_old_names(environ: MutableMapping[str, str]) -> None:
    for name in SETTINGS:
        new = environ.get(f"TAMAL_{name}")
        if new and not environ.get(f"MERMIA_{name}"):
            environ[f"MERMIA_{name}"] = new


def pytest_configure(config: pytest.Config) -> None:
    bridge_old_names(os.environ)
