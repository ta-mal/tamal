"""#1309: a void that took some of a line's units counts those units, not the whole line.

A line is never rewritten, so voiding 1 of 2 voids the whole line (2 units) and adds a line of
the 1 that stays, made at the instant of the void (`void.at`), by the person who voided, of the
same dish, sent at the same instant in the same round (contract 5.3 rule 2). The corte's voids
and its "voided" rows after a close read the units the void took: the line's quantity less the
quantity of the line that replaced it. The same rule is in `apps/app/src/local/orderDocs.ts`
(`voidedQty`, `voidedGross`)."""

from decimal import Decimal
from typing import Any
from uuid import UUID

from pos_documents import (
    MANAGER,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    shift,
    shift_close,
    uid,
    void,
)
from test_shift_report import NAMES

from tamal_contracts import pos as p
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import kitchen_voids
from tamal_pos_core.voided_qty import voided_gross, voided_qty

SENT = 1
VOID_AT = 9


def _sent(one: p.OrderLine) -> p.OrderLine:
    return one.model_copy(update={"sent_at": at(SENT)})


def _void_some(
    doc: p.Order, line_id: UUID, keep: str, *, t: float = VOID_AT, n: int = 50
) -> p.Order:
    """What `voidLine` does on the tablet: the whole line voided, a line of `keep` units beside
    it, sent the same instant, made at the void's instant by the one who voided."""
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


def _one_line(qty: str, price: int = 4250) -> p.Order:
    return order([_sent(line(1, price, qty))])


def test_one_of_two_counts_one_unit_and_its_amount() -> None:
    doc = _void_some(_one_line("2"), uid(2, 1), "1")
    assert kitchen_voids([doc]) == (1, 4250)


def test_two_of_three_counts_two_units() -> None:
    doc = _void_some(_one_line("3"), uid(2, 1), "1")
    assert kitchen_voids([doc]) == (1, 8500)


def test_a_full_void_counts_the_whole_line() -> None:
    doc = edit(
        _one_line("2"),
        VOID_AT,
        lines=[_sent(line(1, 4250, "2")).model_copy(update={"void": void(9)})],
    )
    assert kitchen_voids([doc]) == (1, 8500)


def test_two_partial_voids_on_one_line_count_one_unit_each() -> None:
    first = _void_some(_one_line("3"), uid(2, 1), "2", t=9, n=50)  # 1 of 3 gone, 2 stay
    second = _void_some(first, uid(2, 50), "1", t=12, n=51)  # 1 of the 2 gone, 1 stays
    count, amount = kitchen_voids([second])
    assert (count, amount) == (2, 8500)
    by_id = {x.id: x for x in second.lines}
    assert voided_qty(second.lines, by_id[uid(2, 1)]) == Decimal(1)
    assert voided_qty(second.lines, by_id[uid(2, 50)]) == Decimal(1)
    assert voided_gross(second.lines, by_id[uid(2, 1)]) == 4250


def test_a_modifier_counts_with_each_unit_taken() -> None:
    extra = p.LineModifier(group_id=uid(3, 1), option_id=uid(4, 1), name="Extra", price_delta=1)
    one = _sent(line(1, 3333, "3")).model_copy(update={"modifiers": [extra]})
    doc = _void_some(order([one]), uid(2, 1), "1")
    gone = next(x for x in doc.lines if x.void is not None)
    assert voided_gross(doc.lines, gone) == 2 * 3334


def test_a_weight_line_voids_whole() -> None:
    doc = _void_some(_one_line("1.250"), uid(2, 1), "1.250")  # not whole units: nothing to subtract
    gone = next(x for x in doc.lines if x.void is not None)
    assert voided_qty(doc.lines, gone) == Decimal("1.250")


def _closed_with(doc: p.Order) -> tuple[p.Shift, list[p.Order]]:
    closed = shift(1, close=shift_close(5, counted=150000))
    paid = payment(1, 5000, shift_id=closed.id)
    sold = edit(
        doc, 20, payments=[paid], status=p.OrderStatus.closed, events=[event(1, "closed", t=20)]
    )
    return closed, [sold]


def _report(doc: p.Order) -> p.ShiftReport:
    closed, orders = _closed_with(doc)
    return shift_report(
        closed, orders, [], location_name="Centro", names=NAMES, shifts=[closed], closed_weekdays=[]
    )


def test_the_corte_and_its_rows_after_the_close_count_the_voided_units() -> None:
    doc = _void_some(_one_line("2"), uid(2, 1), "1")
    report = _report(doc)
    assert (report.voids_count, report.voids_amount) == (1, 4250)
    voided_rows: list[Any] = [r for r in report.after_close if r.kind is p.AfterCloseKind.voided]
    assert [r.amount for r in voided_rows] == [4250]
    _ = WAITER
