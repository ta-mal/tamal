"""#2170 (proposed, recommended default, waiter loop r134): a dish "En espera" a closed bill did not
settle.

Cobrar on a table with held dishes asks first ("Enviar y cobrar" sends them, "Quitar y cobrar"
takes them off), and a closed bill never sends a held dish. Two things can still happen, and both
are stored as pushed, never refused, and flagged `held_on_closed_bill` for a manager: a tablet
sends a held dish after the close (an older app's close, or a send racing it: the kitchen may cook
for a table that already left), or the bill closes with a held dish still on it, unsent (another
tablet held it while the pay sheet was open: the guests paid for a dish nobody makes). The flag is
read from the document alone (the hold, the send, the void and the close or reopen events), so any
order of arrival ends the same.
"""

from itertools import permutations

from pos_documents import CASHIER, CTX, at, event, line, order, payment, priced, void

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.line_hold import on_closed_bill

FLAG = p.SyncFlag.held_on_closed_bill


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
    assert on_closed_bill(merged.document)


def test_any_order_of_arrival_ends_flagged() -> None:
    held = _table()
    closed = _close(held, 50)
    late = _send_tacos(closed, 60)
    for pushes in permutations([held, closed, late]):
        # The last push carries everything a device knows; earlier ones carry less.
        assert FLAG in _flags(*pushes, late), pushes


def test_sent_before_the_close_ends_unflagged_in_any_order_of_arrival() -> None:
    held = _table()
    sent = _send_tacos(held, 40)
    closed = _close(sent, 50)
    for pushes in permutations([held, sent, closed]):
        assert _flags(*pushes, closed) == [], pushes


def test_enviar_y_cobrar_sends_before_the_close_and_is_not_flagged() -> None:
    assert _flags(_close(_send_tacos(_table(), 40), 50)) == []


def test_a_dish_nobody_held_sent_at_the_close_is_not_flagged() -> None:
    # "Cobrar sin enviar" for a plain unsent dish keeps today's rule: the close sends it.
    assert _flags(_send_tacos(_close(_table(held=False), 50), 60)) == []


def test_a_held_dish_left_unsent_and_charged_on_a_closed_bill_is_flagged() -> None:
    # Another tablet held it while the pay sheet was open: paid for, never sent.
    assert _flags(_close(_table(), 50)) == [FLAG]
    # Reopened, nothing is settled yet: no flag while the bill is open.
    assert _flags(_reopen(_close(_table(), 50), 55, 2)) == []


def test_quitar_y_cobrar_takes_the_held_dish_off_and_is_not_flagged() -> None:
    held = _table()
    off = [x.model_copy(update={"void": void(40)}) if x.id == held.lines[1].id else x
           for x in held.lines]  # fmt: skip
    assert _flags(_close(priced(held.model_copy(update={"lines": off})), 50)) == []


def test_a_held_dish_sent_while_the_bill_was_reopened_is_not_flagged() -> None:
    reopened = _reopen(_close(_table(), 50), 55, 2)
    sent = _send_tacos(reopened, 60)
    assert _flags(sent) == []
    # Closed again after the send: still sent while open.
    assert _flags(sent, _close(sent, 70, 3)) == []


def test_a_held_dish_sent_after_a_second_close_is_flagged() -> None:
    again = _close(_reopen(_close(_table(), 50), 55, 2), 70, 3)
    assert _flags(_send_tacos(again, 80)) == [FLAG]
