"""#2000 (proposed, recommended default (waiter loop r101) "cortes-anteriores"): who reads which
closed shift's corte. Someone who reads reports (`reports.read`: an owner, an admin or a manager)
reads every closed shift of their locations; a cashier (`pos.shift` without `reports.read`) only
the ones she opened; nobody reads an open shift here (the blind count keeps its own route)."""

import datetime as dt
from uuid import UUID, uuid4

from tamal_contracts import pos as p
from tamal_contracts.permissions import Permission, Role, pin_session_permissions
from tamal_pos_core.past_cortes import may_read_past_corte, reads_every_corte, reads_past_cortes

AT = dt.datetime(2026, 12, 28, 22, 0, tzinfo=dt.UTC)


def _shift(by: UUID, *, closed: bool = True) -> p.Shift:
    close = (
        p.ShiftClose(at=AT, by=by, counted_cash=50033, expected_cash=50000, difference=33)
        if closed
        else None
    )
    return p.Shift(
        id=uuid4(),
        location_id=uuid4(),
        device_id=uuid4(),
        business_date=AT.date(),
        opened_at=AT - dt.timedelta(hours=8),
        opened_by=by,
        opening_float=50000,
        status=p.ShiftStatus.closed if closed else p.ShiftStatus.open,
        close=close,
        updated_at=AT,
    )


def test_who_reads_past_cortes_by_role() -> None:
    readers = {r for r in Role if reads_past_cortes(pin_session_permissions(r))}
    assert readers == {Role.owner, Role.admin, Role.manager, Role.cashier}
    every = {r for r in Role if reads_every_corte(pin_session_permissions(r))}
    assert every == {Role.owner, Role.admin, Role.manager, Role.support}


def test_a_cashier_reads_only_the_shifts_she_opened() -> None:
    held = pin_session_permissions(Role.cashier)
    beto, marisol = uuid4(), uuid4()
    assert may_read_past_corte(held, {beto}, _shift(beto))
    assert not may_read_past_corte(held, {beto}, _shift(marisol))
    assert not may_read_past_corte(held, set(), _shift(beto)), "no staff row: none is hers"


def test_a_manager_reads_every_closed_shift() -> None:
    held = pin_session_permissions(Role.manager)
    assert may_read_past_corte(held, set(), _shift(uuid4()))


def test_nobody_reads_an_open_shift_here() -> None:
    beto = uuid4()
    for role in Role:
        assert not may_read_past_corte(
            pin_session_permissions(role), {beto}, _shift(beto, closed=False)
        )


def test_a_waiter_and_the_kitchen_read_none() -> None:
    beto = uuid4()
    for role in (Role.waiter, Role.kitchen):
        assert not may_read_past_corte(pin_session_permissions(role), {beto}, _shift(beto))
    assert not may_read_past_corte([Permission.pos_sell], {beto}, _shift(beto))
