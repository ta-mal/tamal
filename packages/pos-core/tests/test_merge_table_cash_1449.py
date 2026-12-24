"""#1449 (proposed): `Payment.at_table` keeps cash out of the drawer's count, so the server keeps
it only on cash a waiter of a location whose waiters collect took. Anything else is stored as
plain drawer cash (the safe side: a shortage shows). A payment the server holds keeps what it
has, whatever a later push says (a set-once fact)."""

from dataclasses import replace
from uuid import UUID

from pos_documents import CASHIER, CTX, WAITER, edit, line, order, payment

from tamal_contracts import pos as p
from tamal_pos_core import merge_order


def _doc(*, method: str = "cash", by: UUID = WAITER, table: bool = True) -> p.Order:
    pay = payment(1, 1160, method=method, t=100).model_copy(
        update={"created_by": by, "at_table": table}
    )
    return order([line(1, t=100)], payments=[pay], t=100)


def _stored(doc: p.Order, waiters: frozenset[UUID] | None) -> p.Order:
    merged = merge_order(None, doc, replace(CTX, table_cash_staff=waiters)).document
    assert merged is not None
    return merged


def test_a_waiters_cash_keeps_its_mark_when_her_location_lets_waiters_collect() -> None:
    assert _stored(_doc(), frozenset({WAITER})).payments[0].at_table is True


def test_a_cashiers_cash_marked_at_the_table_is_plain_drawer_cash() -> None:
    assert _stored(_doc(by=CASHIER), frozenset({WAITER})).payments[0].at_table is False


def test_a_waiters_cash_is_plain_when_her_location_does_not_let_waiters_collect() -> None:
    assert _stored(_doc(), frozenset()).payments[0].at_table is False


def test_a_card_payment_cannot_be_marked_at_the_table() -> None:
    assert _stored(_doc(method="card"), frozenset({WAITER})).payments[0].at_table is False


def test_nothing_is_checked_when_the_server_gives_no_list() -> None:
    assert _stored(_doc(), None).payments[0].at_table is True


def test_a_payment_the_server_holds_keeps_its_mark_and_the_sale_is_never_refused() -> None:
    kept = _stored(_doc(), frozenset({WAITER}))
    again = edit(_doc(table=False), 110)
    ctx = replace(CTX, table_cash_staff=frozenset({WAITER}))
    merged = merge_order(kept, again, ctx).document
    assert merged is not None
    assert merged.payments[0].at_table is True
    # and a second push of the very same document changes nothing
    twice = merge_order(kept, _doc(), ctx)
    assert twice.result.outcome.value == "unchanged"


def test_a_payment_the_server_stored_plain_stays_plain_when_the_device_marks_it_again() -> None:
    ctx = replace(CTX, table_cash_staff=frozenset())
    plain = _stored(_doc(), frozenset())
    again = merge_order(plain, _doc(), replace(ctx, table_cash_staff=frozenset({WAITER})))
    assert again.document is not None
    assert again.document.payments[0].at_table is False
    assert again.result.outcome.value == "unchanged"
