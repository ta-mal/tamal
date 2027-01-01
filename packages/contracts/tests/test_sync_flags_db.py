"""No migration drops a sync flag another one added.

Every migration that changes `app.sync_flags()` rewrites its whole list, so two PRs that each
add a flag from the same base end with the later one's list, which lacks the other's flag: a
push that raises it would then be refused by the check on `pos_order.flags`. After every
migration the database's list holds every flag any migration ever listed, and every flag the
sync code can raise (`SyncFlag.<name>` in pos-core and the API).
"""

import re
from pathlib import Path

import psycopg
import pytest

from mermia_contracts.tools.gen_db_models import DEFAULT_MIGRATIONS_DIR, REPO_ROOT

pytestmark = pytest.mark.db

# A whole list written out: `create or replace function app.sync_flags() ... as $$ select
# array['a', 'b'] $$` (any dollar-quote tag).
_DEFINITION = re.compile(
    r"function\s+app\.sync_flags\(\)\s+returns\s+text\[\][^$]*?\$(\w*)\$(.*?)\$\1\$",
    re.IGNORECASE | re.DOTALL,
)
_FLAG = re.compile(r"'([a-z_]+)'")
# A flag added to the current list: `cur || 'a'::text`.
_APPENDED = re.compile(r"\|\|\s*'([a-z_]+)'::text")
_RAISED = re.compile(r"\bSyncFlag\.([a-z_]+)\b")
# The code that raises flags when an order is pushed.
_SYNC_SOURCES = (
    REPO_ROOT / "packages" / "pos-core" / "src",
    REPO_ROOT / "apps" / "api" / "src",
)


def _database_flags(db_url: str) -> set[str]:
    with psycopg.connect(db_url) as conn:
        row = conn.execute("select app.sync_flags()").fetchone()
    assert row is not None
    return set(row[0])


def _flags_any_migration_listed() -> dict[str, str]:
    """Each flag any migration's `app.sync_flags()` lists, with the first migration that did."""
    listed: dict[str, str] = {}
    for path in sorted(DEFAULT_MIGRATIONS_DIR.glob("*.sql")):
        text = path.read_text()
        if "app.sync_flags()" not in text:
            continue
        for _tag, body in _DEFINITION.findall(text):
            for flag in _FLAG.findall(body):
                listed.setdefault(flag, path.name)
        for flag in _APPENDED.findall(text):
            listed.setdefault(flag, path.name)
    return listed


def _flags_the_sync_code_raises() -> dict[str, str]:
    raised: dict[str, str] = {}
    for root in _SYNC_SOURCES:
        for path in sorted(root.rglob("*.py")):
            for flag in _RAISED.findall(path.read_text()):
                raised.setdefault(flag, str(path.relative_to(REPO_ROOT)))
    return raised


def test_no_migration_drops_a_flag_an_earlier_one_listed(db_url: str) -> None:
    listed = _flags_any_migration_listed()
    assert listed, "no migration defines app.sync_flags()"
    missing = {flag: where for flag, where in listed.items() if flag not in _database_flags(db_url)}
    assert missing == {}, f"app.sync_flags() lost flags these migrations added: {missing}"


def test_every_flag_the_sync_code_raises_is_in_the_database(db_url: str) -> None:
    raised = _flags_the_sync_code_raises()
    assert raised, "no SyncFlag found in the sync code"
    missing = {flag: where for flag, where in raised.items() if flag not in _database_flags(db_url)}
    assert missing == {}, f"app.sync_flags() lacks flags the sync code raises: {missing}"


def test_the_sync_sources_exist() -> None:
    for root in _SYNC_SOURCES:
        assert Path(root).is_dir(), root
