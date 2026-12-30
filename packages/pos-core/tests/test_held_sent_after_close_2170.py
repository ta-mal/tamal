"""#2170 (proposed, recommended default, waiter loop r134): a dish "En espera" sent after the bill
closed.

Cobrar on a table with held dishes asks first ("Enviar y cobrar" sends them, "Quitar y cobrar"
takes them off), and a closed bill never sends a held dish. A tablet that does anyway (an older
app's close, or a send racing the close) is stored as sent, never refused, and flagged
`held_sent_after_close`: the kitchen may cook a dish for a table that already left. The flag is
read from the document alone (the hold, the send and the close or reopen events), so any order of
arrival ends the same.
"""

from itertools import permutations

from pos_documents import CASHIER, CTX, at, event, line, order, payment, priced

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.line_hold import sent_after_close

FLAG = p.SyncFlag.held_sent_after_close


def _table(*, held: bool = True) -> p.Order:
    """A starter sent, and 2 tacos ($55.00 each) held "En espera" (or not, `held=False`)."""
    starter = line(1, 4500, t=1).model_copy(update={"sent_at": at(5)})
    tacos = line(2, 5500, "2", t=2).model_copy(update={"held": held})
    return order([starter, tacos])


def _send_tacos(doc: p.Order, t: float) -> p.Order:
    lines = [x.model_copy(update={"sent_at": at(t)}) if x.id == doc.lines[1].id else x
             for x in doc.lines]  # fmt: skip
    return priced(doc.model_copy(update={"lines": lines}))


def _close(doc: p.Order, t: float, n: int = 1) -> p.Order:
    """Pays what is due and closes the bill at second `t` (the earliest `closed_at` stands)."""
    due = [payment(n, doc.totals.due)] if doc.totals.due > 0 else []
    paid = priced(doc.model_copy(update={"payments": [*doc.payments, *due]}))
    closed = event(n, "closed", t=t, by=CASHIER)
    return paid.model_copy(
        update={
            "status": p.OrderStatus.closed,
            "closed_at": doc.closed_at or at(t),
            "events": [*doc.events, closed],
        }
    )


def _reopen(doc: p.Order, t: float, n: int) -> p.Order:
    return doc.model_copy(
        update={
            "status": p.OrderStatus.open,
            "events": [*doc.events, event(n, "reopened", t=t, by=CASHIER, cycle=1)],
        }
    )


def _flags(*pushes: p.Order) -> list[p.SyncFlag]:
    stored: p.Order | None = None
    flags: list[p.SyncFlag] = []
    for pushed in pushes:
        merged = merge_order(stored, pushed, CTX)
        assert merged.result.outcome is not PushOutcome.rejected, merged.result
        assert merged.document is not None
        stored, flags = merged.document, merged.result.flags
    return flags


def test_a_held_dish_sent_after_the_close_is_stored_as_sent_and_flagged() -> None:
    closed_then_sent = _send_tacos(_close(_table(), 50), 60)
    merged = merge_order(None, closed_then_sent, CTX)
    assert merged.result.outcome is not PushOutcome.rejected
    assert merged.document is not None
    assert merged.document.lines[1].sent_at == at(60)
    assert merged.result.flags == [FLAG]
    assert sent_after_close(merged.document)


def test_any_order_of_arrival_ends_flagged() -> None:
    held = _table()
    closed = _close(held, 50)
    late = _send_tacos(closed, 60)
    for pushes in permutations([held, closed, late]):
        # The last push carries everything a device knows; earlier ones carry less.
        assert FLAG in _flags(*pushes, late), pushes


def test_enviar_y_cobrar_sends_before_the_close_and_is_not_flagged() -> None:
    assert _flags(_close(_send_tacos(_table(), 40), 50)) == []


def test_a_dish_nobody_held_sent_at_the_close_is_not_flagged() -> None:
    # "Cobrar sin enviar" for a plain unsent dish keeps today's rule: the close sends it.
    assert _flags(_send_tacos(_close(_table(held=False), 50), 60)) == []


def test_a_held_dish_left_unsent_on_a_closed_bill_is_not_flagged() -> None:
    assert _flags(_close(_table(), 50)) == []


def test_a_held_dish_sent_while_the_bill_was_reopened_is_not_flagged() -> None:
    reopened = _reopen(_close(_table(), 50), 55, 2)
    sent = _send_tacos(reopened, 60)
    assert _flags(sent) == []
    # Closed again after the send: still sent while open.
    assert _flags(sent, _close(sent, 70, 3)) == []


def test_a_held_dish_sent_after_a_second_close_is_flagged() -> None:
    again = _close(_reopen(_close(_table(), 50), 55, 2), 70, 3)
    assert _flags(_send_tacos(again, 80)) == [FLAG]
