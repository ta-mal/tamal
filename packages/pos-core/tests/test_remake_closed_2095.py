"""#2095: "Rehacer" on a closed (paid) bill, a remake with no reopen, no PIN and no new charge.

The waiter re-fires a dish after the guest paid a split bill. The tablet adds a `line_remade`
event to the closed order and changes nothing else. The server stores it fact by fact like any
event: the order stays closed, its checks stay paid, the payments and totals do not move, and
the server writes the dish's cost once. A remake is not a sale, so nothing about it is refused
or flagged, and two tablets that remake the same closed bill end the same in any order.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    ITEMS,
    at,
    check,
    event,
    line,
    order,
    payment,
    uid,
)

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import PushContext, merge_order

STATION = UUID(int=40)
COSTS = {ITEMS[0]: 3150}
KNOWN = replace(CTX, remake_cost_on=lambda item, day: COSTS.get(item))


def _sent(n: int, price: int, check_n: int) -> p.OrderLine:
    return line(n, price, "1", check_n=check_n).model_copy(update={"sent_at": at(10)})


def _paid_split() -> p.Order:
    """Two checks split by dish, the first paid in cash, the second by card, then closed."""
    open_doc = order(
        [_sent(1, 11600, 1), _sent(2, 5800, 2)],
        checks=[check(1), check(2)],
        split_mode=p.SplitMode.by_item,
        events=[event(1, "sent", t=10)],
    )
    cash = payment(1, 11600, check_n=1, t=20, method="cash")
    card = payment(2, 5800, check_n=2, t=30)
    return order(
        open_doc.lines,
        checks=open_doc.checks,
        split_mode=p.SplitMode.by_item,
        payments=[cash, card],
        events=[*open_doc.events, event(2, "closed", t=31, by=CASHIER)],
        status=p.OrderStatus.closed,
        closed_at=at(31),
        t=31,
    )


def _remake(n: int, *, t: float, device: int = 0, note: str = "Bien caliente") -> p.OrderEvent:
    data = {"line_id": str(uid(2, 1)), "station_id": str(STATION)}
    return event(n, "line_remade", t=t, device=device).model_copy(
        update={"data": data, "note": note, "reason_code": "frio"}
    )


def _with(doc: p.Order, *events: p.OrderEvent) -> p.Order:
    return doc.model_copy(update={"events": [*doc.events, *events]})


def _merged(stored: p.Order | None, pushed: p.Order, ctx: PushContext = KNOWN) -> p.Order:
    merged = merge_order(stored, pushed, ctx)
    assert merged.result.outcome is not PushOutcome.rejected, merged.result
    assert merged.document is not None
    return merged.document


def test_a_remake_on_a_closed_bill_is_stored_and_the_bill_stays_paid() -> None:
    closed = _merged(None, _paid_split())
    assert closed.status is p.OrderStatus.closed and closed.totals.due == 0
    remake = _remake(5, t=120)
    remade = _merged(closed, _with(closed, remake))
    assert remake.id in {e.id for e in remade.events}, "stored, never refused"
    assert remade.status is p.OrderStatus.closed
    assert remade.closed_at == closed.closed_at
    assert [c.status for c in remade.checks] == [p.CheckStatus.paid, p.CheckStatus.paid]
    assert remade.payments == closed.payments, "no new charge"
    assert remade.totals == closed.totals and remade.totals.due == 0
    assert [x.amounts for x in remade.lines] == [x.amounts for x in closed.lines]
    assert remade.flags == closed.flags, "a remake is not a sale: nothing to flag"
    (stored,) = [e for e in remade.events if e.id == remake.id]
    assert stored.waste_cost == 3150, "the server writes the dish's cost"


def test_two_tablets_remaking_a_closed_bill_end_the_same_in_any_order() -> None:
    closed = _merged(None, _paid_split())
    mine = _with(closed, _remake(5, t=120))
    theirs = _with(closed, _remake(5, t=130, device=1, note="Sin cebolla"))
    first = _merged(_merged(closed, mine), theirs)
    second = _merged(_merged(closed, theirs), mine)
    assert first.events == second.events
    assert first.status is second.status is p.OrderStatus.closed
    assert first.payments == second.payments == closed.payments
    assert first.totals == second.totals == closed.totals
    assert len([e for e in first.events if e.kind is p.OrderEventKind.line_remade]) == 2


def test_a_remake_pushed_again_is_the_same_fact() -> None:
    closed = _merged(None, _paid_split())
    pushed = _with(closed, _remake(5, t=120))
    once = _merged(closed, pushed)
    twice = _merged(once, pushed)
    assert twice.events == once.events and twice.payments == once.payments
