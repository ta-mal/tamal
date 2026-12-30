"""#1449 (contract v0.89.0, proposed, recommended default "entrega-caja"): the cash a waiter takes
at the table (`Payment.at_table`) is kept out of the drawer's count until the cashier receives it
(a `cash_in` with `from_staff_id`). The server keeps the mark only on cash taken by a waiter of a
location whose waiters collect, and stores both facts, never refuses a sale."""

from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at, waiters_collect

from mermia_api.pos.order_reads import read_shift_report
from tamal_contracts import pos as p


def _charge(
    rig: Rig, *, role: str = "waiter", method: str = "cash", table: bool = True
) -> tuple[p.Payment, UUID, p.Shift, UUID, UUID]:
    """`role` takes 84.00 on her phone into the cashier tablet's open shift, marked `table`.
    Gives the stored payment and the ids needed to receive it."""
    rig.prove = True
    tablet, phone = rig.device(), rig.device()
    who, cashier = rig.person(role), rig.person("cashier")
    shift = p.Shift(
        id=uuid4(), location_id=rig.here, device_id=tablet, business_date=at(0).date(),
        opened_at=at(-30), opened_by=cashier, opening_float=100000,
        status=p.ShiftStatus.open, updated_at=at(-30),
    )  # fmt: skip
    check = uuid4()
    lines = [rig.line(phone, check, who, price=2800, qty="3")]
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift.id, method=p.PaymentMethod(method), amount=8400,
        created_at=at(5), created_by=who, device_id=phone, at_table=table,
    )  # fmt: skip
    order = rig.order(phone, who, lines, check=check, payments=[pay])
    rig.push(tablet, shifts=[shift], sessions=[rig.session(tablet, cashier, at(-40))])
    rig.push(phone, orders=[order], sessions=[rig.session(phone, who, at(-1))])
    stored = rig.stored(order.id)
    assert stored is not None
    return stored.payments[0], tablet, shift, who, cashier


@pytest.mark.db
def test_a_waiters_cash_keeps_its_mark_when_her_location_lets_waiters_collect(rig: Rig) -> None:
    waiters_collect(rig.db_url, rig.here, True)
    try:
        paid, *_ = _charge(rig)
        assert paid.at_table is True
    finally:
        waiters_collect(rig.db_url, rig.here, False)


@pytest.mark.db
def test_the_mark_is_dropped_while_the_location_does_not_let_waiters_collect(rig: Rig) -> None:
    paid, *_ = _charge(rig)
    assert paid.at_table is False  # plain drawer cash: the cashier's count shows it


@pytest.mark.db
def test_a_cashiers_cash_marked_at_the_table_is_plain_drawer_cash(rig: Rig) -> None:
    waiters_collect(rig.db_url, rig.here, True)
    try:
        paid, *_ = _charge(rig, role="cashier")
        assert paid.at_table is False
    finally:
        waiters_collect(rig.db_url, rig.here, False)


@pytest.mark.db
def test_a_card_payment_is_never_at_the_table(rig: Rig) -> None:
    waiters_collect(rig.db_url, rig.here, True)
    try:
        paid, *_ = _charge(rig, method="card")
        assert paid.at_table is False
    finally:
        waiters_collect(rig.db_url, rig.here, False)


@pytest.mark.db
def test_the_cashiers_receipt_is_stored_and_read_back_naming_the_waiter(rig: Rig) -> None:
    waiters_collect(rig.db_url, rig.here, True)
    try:
        paid, tablet, shift, who, cashier = _charge(rig)
        assert paid.at_table is True
        got = p.CashMovement(
            id=uuid4(), shift_id=shift.id, kind=p.CashMovementKind.cash_in, amount=paid.amount,
            reason_code="waiter_hand_in", from_staff_id=who, created_at=at(20),
            created_by=cashier, device_id=tablet,
        )  # fmt: skip
        answer = rig.push(tablet, cash=[got])
        assert answer.results[0].outcome.value == "applied", answer.results
        row = rig.conn.execute(
            "select app.pos_cash_movement_document(%s, %s)::text", (rig.tenant, got.id)
        ).fetchone()
        rig.conn.rollback()
        assert row is not None
        back = p.CashMovement.model_validate_json(row[0])
        assert (back.kind, back.amount, back.from_staff_id) == (got.kind, 8400, who)
    finally:
        waiters_collect(rig.db_url, rig.here, False)


@pytest.mark.db
def test_the_corte_names_the_waiter_who_owes_and_whose_cash_came_in(rig: Rig) -> None:
    """#2063: the office reads the report from the server, which knows only the names it asks for."""
    waiters_collect(rig.db_url, rig.here, True)
    try:
        paid, tablet, shift, who, cashier = _charge(rig)
        before = read_shift_report(rig.conn, rig.tenant, shift.id, [rig.here])
        rig.conn.rollback()
        assert before is not None and before.hand_ins is not None
        assert [h.staff_id for h in before.hand_ins] == [who]
        assert who in before.staff_names
        other = rig.person("waiter")  # her cash is not of this shift: only the receipt names her
        rig.push(tablet, cash=[p.CashMovement(
            id=uuid4(), shift_id=shift.id, kind=p.CashMovementKind.cash_in, amount=paid.amount,
            reason_code="waiter_hand_in", from_staff_id=other, created_at=at(20),
            created_by=cashier, device_id=tablet,
        )])  # fmt: skip
        after = read_shift_report(rig.conn, rig.tenant, shift.id, [rig.here])
        rig.conn.rollback()
        assert after is not None and {who, other} <= after.staff_names.keys()
    finally:
        waiters_collect(rig.db_url, rig.here, False)


@pytest.mark.db
def test_a_receipt_is_a_cash_in_only(rig: Rig) -> None:
    _, tablet, shift, who, cashier = _charge(rig)
    other: UUID = who
    with pytest.raises(ValueError, match="from_staff_id"):
        p.CashMovement(
            id=uuid4(), shift_id=shift.id, kind=p.CashMovementKind.cash_out, amount=100,
            reason_code="supplies", from_staff_id=other, created_at=at(20),
            created_by=cashier, device_id=tablet,
        )  # fmt: skip
