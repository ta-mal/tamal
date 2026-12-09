"""#425: the fill of `pos_shift.resolved_reason_by` in 20261210140000_pos_shift_reason_by.sql, run
on shifts that already hold a typed reason.

`supabase db reset` applies that migration to an empty database, so nothing runs its fill. Here
the shifts come from the real clearance (a typed reason by the owner, kept by the manager), the
migration's own UPDATE statement is read from the file and run on them inside a transaction that
is rolled back, after the column is emptied the way it was before the migration. The statement
is checked to come after the trigger list that lets it write the column (a first draft had them
the other way round and the guard would have refused the fill on any database with shifts).
"""

import re
from pathlib import Path
from typing import Any
from uuid import UUID

import psycopg
import pytest
from pairing_rig import MANAGER, OWNER
from push_rig import Rig
from test_shift_clear_db import clear, held_open_shift, seq_of
from test_shift_clear_repick_db import WHY, hold_again
from test_shift_conflict_db import tablets

pytestmark = pytest.mark.db
__all__ = ["tablets"]  # the fixture, shared with test_shift_conflict_db

MIGRATION = (
    Path(__file__).resolve().parents[4]
    / "supabase"
    / "migrations"
    / "20261210140000_pos_shift_reason_by.sql"
)


def _fill() -> str:
    sql = MIGRATION.read_text()
    found = re.search(r"^update public\.pos_shift s set resolved_reason_by.*?;$", sql, re.M | re.S)
    assert found, "the fill statement is not in the migration any more"
    assert sql.index("create trigger guard_fact_update") < found.start(), (
        "the fill must come after the guard's column list that names resolved_reason_by"
    )
    return found.group(0)


def _backfilled(db_url: str, shift_id: UUID, before_fill: tuple[str, ...] = ()) -> Any:
    """What the fill writes for the shift when the column is empty, as it was before the
    migration. `before_fill` are statements (with the shift id as %(id)s) to run first. Nothing
    is committed."""
    with psycopg.connect(db_url) as conn:
        try:
            conn.execute(
                "alter table public.pos_shift drop constraint pos_shift_resolved_reason_by"
            )
            conn.execute("update public.pos_shift set resolved_reason_by = null")
            for statement in before_fill:
                conn.execute(statement, {"id": shift_id})
            conn.execute(_fill())
            row = conn.execute(
                "select resolved_reason_by from public.pos_shift where id = %s", (shift_id,)
            ).fetchone()
            assert row is not None
            return row[0]
        finally:
            conn.rollback()


def _typed_by_owner_kept_by_manager(rig: Rig, tablets: tuple[UUID, UUID, UUID, UUID]) -> UUID:
    owner_tablet, other_tablet, cashier, _ = tablets
    shift = held_open_shift(rig, owner_tablet, other_tablet, cashier)
    typed = clear(rig, shift.id, seq_of(rig, shift.id), OWNER, opening_float=99000,
                  counted_cash=None, reason=WHY)  # fmt: skip
    assert typed.code == "cleared"
    hold_again(rig, other_tablet, shift.model_copy(update={"opening_float": 2}))
    kept = clear(rig, shift.id, seq_of(rig, shift.id), MANAGER, opening_float=99000,
                 counted_cash=None)  # fmt: skip
    assert kept.code == "cleared"
    return shift.id


def test_the_fill_names_who_typed_the_reason_not_who_kept_it(
    rig: Rig, db_url: str, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    shift = _typed_by_owner_kept_by_manager(rig, tablets)  # resolved_by is the manager now

    assert _backfilled(db_url, shift) == OWNER


def test_the_fill_names_the_latest_typist_when_two_clearances_share_a_timestamp(
    rig: Rig, db_url: str, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    """#429: with two typing clearances at the same `ts`, `order by ts desc, id desc` decides:
    the later (greater, time-ordered) audit id wins, here the manager's."""
    owner_tablet, other_tablet, cashier, _ = tablets
    shift = held_open_shift(rig, owner_tablet, other_tablet, cashier)
    first = clear(rig, shift.id, seq_of(rig, shift.id), OWNER, opening_float=99000,
                  counted_cash=None, reason=WHY)  # fmt: skip
    assert first.code == "cleared"
    hold_again(rig, other_tablet, shift.model_copy(update={"opening_float": 2}))
    second = clear(rig, shift.id, seq_of(rig, shift.id), MANAGER, opening_float=98000,
                   counted_cash=None, reason="Otro billete")  # fmt: skip
    assert second.code == "cleared"
    same_ts = (
        "set local session_replication_role = replica",  # the audit log refuses updates
        "update public.audit_log set ts = '2026-12-01 12:00:00+00' where entity_id = %(id)s"
        " and action = 'pos_shift.conflict_cleared'",
    )

    assert _backfilled(db_url, shift.id, same_ts) == MANAGER


def test_the_fill_falls_back_to_the_latest_person_when_no_clearance_typed_it(
    rig: Rig, db_url: str, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    shift = _typed_by_owner_kept_by_manager(rig, tablets)
    drop_audits = (
        "set local session_replication_role = replica",  # the audit log refuses deletes
        "delete from public.audit_log where entity_id = %(id)s"
        " and action = 'pos_shift.conflict_cleared'",
    )

    assert _backfilled(db_url, shift, drop_audits) == MANAGER  # resolved_by


def test_the_fill_leaves_a_shift_without_a_reason_alone(
    rig: Rig, db_url: str, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    shift = _typed_by_owner_kept_by_manager(rig, tablets)
    no_reason = ("update public.pos_shift set resolved_reason = null where id = %(id)s",)

    assert _backfilled(db_url, shift, no_reason) is None
