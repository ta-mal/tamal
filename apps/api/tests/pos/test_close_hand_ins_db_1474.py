"""#1474 (contract v0.92.0, proposed, recommended default): what the review of #1449 left.

A close that leaves a waiter's cash at the table (`ShiftClose.hand_ins_left`) is stored with it and
read back; one made by a closer without `pos.reopen` is flagged `permission_missing`, never
refused. A payment marked at the table that the server stores as plain drawer cash says so in the
push result and on the order (`table_cash_cleared`)."""

from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at, waiters_collect
from test_recount_pin_db_175 import _allowed as allowed

from tamal_contracts import pos as p


def _shift(rig: Rig, tablet: UUID, cashier: UUID) -> p.Shift:
    return p.Shift(
        id=uuid4(), location_id=rig.here, device_id=tablet, business_date=at(0).date(),
        opened_at=at(-30), opened_by=cashier, opening_float=100000,
        status=p.ShiftStatus.open, updated_at=at(-30),
    )  # fmt: skip


def _stored_shift(rig: Rig, shift_id: UUID) -> p.Shift:
    row = rig.conn.execute(
        "select app.pos_shift_document(%s, %s)::text", (rig.tenant, shift_id)
    ).fetchone()
    rig.conn.rollback()
    assert row is not None and row[0] is not None
    return p.Shift.model_validate_json(row[0])


def _close(rig: Rig, closer_role: str) -> tuple[p.Shift, list[p.SyncFlag]]:
    stored, flags, _ = _close_as(rig, closer_role)
    return stored, flags


def _close_as(
    rig: Rig, closer_role: str
) -> tuple[p.Shift, list[p.SyncFlag], tuple[UUID, p.Shift, list[p.PinSession]]]:
    rig.prove = True
    tablet = rig.device()
    cashier, waiter = rig.person("cashier"), rig.person("waiter")
    closer = cashier if closer_role == "cashier" else rig.person(closer_role)
    shift = _shift(rig, tablet, cashier)
    left = [p.HandInLeft(staff_id=waiter, amount=13000)]
    close = p.ShiftClose(
        at=at(30), by=closer, counted=[p.DenominationCount(denomination=100000, count=1)],
        counted_cash=100000, expected_cash=100000, difference=0, opening_float=100000,
        hand_ins_left=left,
    )  # fmt: skip
    closed = shift.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(30)}
    )
    sessions = [rig.session(tablet, cashier, at(-40))]
    if closer != cashier:
        sessions.append(rig.session(tablet, closer, at(25)))
    answer = rig.push(tablet, shifts=[closed], sessions=sessions)
    (result,) = [r for r in answer.results if r.entity.value == "shift"]
    assert result.outcome.value == "applied", answer.results
    return _stored_shift(rig, shift.id), result.flags, (tablet, closed, sessions)


@pytest.mark.db
def test_a_cashiers_close_that_leaves_a_waiters_cash_is_stored_and_flagged(rig: Rig) -> None:
    stored, flags = _close(rig, "cashier")
    assert stored.close is not None
    assert [(h.amount) for h in stored.close.hand_ins_left] == [13000]
    assert p.SyncFlag.permission_missing in flags
    assert p.SyncFlag.permission_missing in stored.flags


@pytest.mark.db
def test_a_managers_close_that_leaves_a_waiters_cash_is_clean(rig: Rig) -> None:
    stored, flags = _close(rig, "manager")
    assert stored.close is not None and len(stored.close.hand_ins_left) == 1
    assert p.SyncFlag.permission_missing not in flags


@pytest.mark.db
def test_a_recount_keeps_what_the_first_close_left_in_the_database(rig: Rig) -> None:
    first, _, (tablet, closed, sessions) = _close_as(rig, "manager")
    assert first.close is not None
    approver = rig.person("manager")  # #175: the closer saw her result: another manager allows it
    for n, carried in enumerate((first.close.hand_ins_left, [])):  # its own, then one dropping it
        recount = first.close.model_copy(
            update={
                "at": at(40 + n), "counted_cash": 200000, "expected_cash": 200000,
                "counted": [p.DenominationCount(denomination=100000, count=2)],
                "recount_reason": "Faltó un billete", "hand_ins_left": carried,
            }
        )  # fmt: skip
        again = allowed(
            rig, closed.model_copy(update={"close": recount, "updated_at": at(40 + n)}), approver
        )
        answer = rig.push(tablet, shifts=[again], sessions=sessions)
        (result,) = [r for r in answer.results if r.entity.value == "shift"]
        assert result.outcome.value in {"applied", "merged"}, answer.results
        stored = _stored_shift(rig, closed.id)
        assert stored.recount is not None and stored.recount.close is not None
        assert stored.recount.close.counted_cash == 200000
        assert stored.close is not None
        assert stored.close.hand_ins_left == first.close.hand_ins_left


@pytest.mark.db
def test_cash_marked_at_the_table_and_stored_as_drawer_cash_says_so(rig: Rig) -> None:
    waiters_collect(rig.db_url, rig.here, True)
    try:
        rig.prove = True
        tablet = rig.device()
        cashier = rig.person("cashier")
        shift = _shift(rig, tablet, cashier)
        check = uuid4()
        pay = p.Payment(
            id=uuid4(), check_id=check, shift_id=shift.id, method=p.PaymentMethod.cash,
            amount=8400, created_at=at(5), created_by=cashier, device_id=tablet, at_table=True,
        )  # fmt: skip
        lines = [rig.line(tablet, check, cashier, price=2800, qty="3")]
        order = rig.order(tablet, cashier, lines, check=check, payments=[pay])
        answer = rig.push(
            tablet, shifts=[shift], orders=[order],
            sessions=[rig.session(tablet, cashier, at(-40))],
        )  # fmt: skip
        (result,) = [r for r in answer.results if r.entity.value == "order"]
        assert p.SyncFlag.table_cash_cleared in result.flags
        stored = rig.stored(order.id)
        assert stored is not None
        assert stored.payments[0].at_table is False
        assert p.SyncFlag.table_cash_cleared in stored.flags
    finally:
        waiters_collect(rig.db_url, rig.here, False)
