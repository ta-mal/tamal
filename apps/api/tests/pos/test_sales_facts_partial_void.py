"""#1309: a void of some of a line's units is worth those units in the sales facts, so a
cancelled ticket is worth what was cancelled, the units that stayed counted once.

A line is never rewritten: voiding 1 of 2 voids the whole line and adds a line of the 1 that
stays (made at the void's instant by the same person, sent the same instant, no
`replaces_line_id`; contract 5.3 rule 2)."""

from decimal import Decimal

from pos_documents import MANAGER, at, edit, line, order, uid, void

from mermia_api.pos.sales_facts import project
from tamal_contracts import pos as p


def _void_some(doc: p.Order, line_id: object, keep: str, t: float, n: int) -> p.Order:
    old = next(x for x in doc.lines if x.id == line_id)
    gone = old.model_copy(update={"void": void(t, by=MANAGER, was_prepared=True)})
    rest = old.model_copy(
        update={
            "id": uid(2, n),
            "qty": Decimal(keep),
            "created_at": at(t),
            "created_by": MANAGER,
            "replaces_line_id": None,
            "superseded_by": None,
        }
    )
    lines = [gone if x.id == line_id else x for x in doc.lines]
    return edit(doc, t, lines=[*lines, rest])


def _sent(qty: str) -> p.Order:
    sent = line(1, 4250, qty).model_copy(update={"sent_at": at(1)})
    return order([sent])


def _cancelled(doc: p.Order) -> p.Order:
    return edit(doc, 30, status=p.OrderStatus.cancelled, cancelled_at=at(30))


def test_a_cancelled_ticket_counts_the_units_that_stayed_once() -> None:
    doc = _cancelled(_void_some(_sent("2"), uid(2, 1), "1", t=10, n=50))
    got = project(doc)
    assert got is not None
    assert got.status == "cancelled"
    assert got.total == 2 * 4250  # one unit voided, one unit cancelled with the order
    voided = [x for x in got.lines if x.is_void]
    assert [(x.qty, x.net) for x in voided] == [(Decimal(1), 4250)]


def test_a_full_void_keeps_the_whole_line() -> None:
    full = _sent("2").lines[0].model_copy(update={"void": void(10, by=MANAGER)})
    got = project(_cancelled(edit(_sent("2"), 10, lines=[full])))
    assert got is not None
    assert [(x.qty, x.net) for x in got.lines] == [(Decimal(2), 8500)]
    assert got.total == 8500
