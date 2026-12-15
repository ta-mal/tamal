"""#912: the sales copy of a payment's reference and a manager's reason for clearing a shift never
carry a card number or CLABE, short of the database."""

from typing import Any
from uuid import UUID

from pos_documents import at, edit, line, order, payment

from mermia_api.pos.sales_facts import project
from mermia_api.pos.shift_holds import clear_conflict_in
from tamal_contracts import pos as p
from tamal_contracts.sales_review import ShiftDecision

CARD = "4242 4242 4242 4242"


def test_a_raw_reference_in_a_stored_order_reaches_the_payment_copy_masked() -> None:
    paid = payment(1, 2800, method="card").model_copy(update={"reference": "4242424242424242"})
    stored = order([line(1, 2800)], payments=[paid], table_label=f"Mesa {CARD}")
    closed = edit(stored, 60, status=p.OrderStatus.closed, closed_at=at(60))
    facts = project(closed)
    assert facts is not None
    assert facts.payments[0].provider_ref == "************4242"
    assert facts.table_label == "Mesa **** **** **** 4242"
    assert "4242424242424242" not in str(facts.as_json())


class _Row:
    def fetchone(self) -> tuple[dict[str, Any]]:
        return ({"code": "cleared", "change_seq": 3},)


class _Conn:
    def __init__(self) -> None:
        self.args: tuple[Any, ...] = ()

    def execute(self, sql: str, args: tuple[Any, ...]) -> _Row:
        self.args = args
        return _Row()


def test_a_clearance_reason_goes_to_the_database_masked() -> None:
    conn = _Conn()
    decision = ShiftDecision(
        opening_float=1000, counted_cash=None, reason=f"me pagó con tarjeta {CARD}"
    )
    clear_conflict_in(
        conn,  # type: ignore[arg-type]
        UUID(int=1),
        UUID(int=2),
        change_seq=1,
        user_id=UUID(int=3),
        decision=decision,
    )
    assert conn.args[-1] == "me pagó con tarjeta **** **** **** 4242"
