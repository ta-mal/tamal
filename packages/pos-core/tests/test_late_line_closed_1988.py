"""#1988 (waiter loop r96): a dish rung offline on a bill another tablet then charged and closed.

Tablet A sends a $45.00 dish, goes offline and sends an $85.00 one; tablet B, which never saw
it, charges $45.00 and closes the bill. The server keeps the closed bill with both dishes and
$85.00 still due, flagged `sync_conflict` ("status closed with something still due", contract
section 5.3), in whatever order the two copies arrive: the sale that already happened is never
refused, and the corte's cash never counts the $85.00 as paid (no payment holds it).
"""

from itertools import permutations

from pos_documents import CTX, at, edit, line, order, payment

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order


def _r96() -> tuple[p.Order, p.Order, p.Order]:
    base = order([line(1, 4500, t=1, device=1)])
    on_a = edit(base, 3, lines=[*base.lines, line(2, 8500, t=3, device=1, item=1)])
    on_b = edit(
        base,
        5,
        status=p.OrderStatus.closed,
        closed_at=at(5),
        payments=[payment(1, 4500, t=5, device=2, method="cash")],
    )
    return base, on_a, on_b


def _push(stored: p.Order | None, pushed: p.Order) -> p.Order:
    merged = merge_order(stored, pushed, CTX)
    assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
    return merged.document


def test_the_late_dish_stays_on_the_closed_bill_owed_and_flagged_in_any_order() -> None:
    base, on_a, on_b = _r96()
    ends: list[p.Order] = []
    for arrival in permutations((on_a, on_b)):
        stored = _push(None, base)
        for pushed in arrival:
            stored = _push(stored, pushed)
        ends.append(stored)
    assert ends[0] == ends[1]
    kept = ends[0]
    assert kept.status is p.OrderStatus.closed and kept.closed_at == at(5)
    assert sorted(x.price for x in kept.lines) == [4500, 8500]
    assert (kept.totals.total, kept.totals.paid, kept.totals.due) == (13000, 4500, 8500)
    assert kept.flags == [SyncFlag.sync_conflict]


def test_the_push_that_brings_the_late_dish_is_answered_with_the_flag() -> None:
    """Tablet A hears it at once, in its own push's answer, not only at the next pull."""
    base, on_a, on_b = _r96()
    stored = _push(_push(None, base), on_b)
    assert stored.flags == []
    late = merge_order(stored, on_a, CTX)
    assert late.result.outcome is PushOutcome.merged  # stored, never refused
    assert late.result.flags == [SyncFlag.sync_conflict]
