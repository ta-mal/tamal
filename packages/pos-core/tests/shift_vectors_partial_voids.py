"""#1309: the shared corte case of voids that took some of a line's units (see
`build_shift_vectors.py`). The corte's voids and its "voided" rows after the close count the
units the void took and what they cost, on the server and on the tablet alike."""

from decimal import Decimal
from typing import Any

from pos_documents import (
    MANAGER,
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

from tamal_contracts import pos as p

S1 = uid(8, 1)


def _void_some(doc: p.Order, line_id: Any, keep: str, t: float, n: int) -> p.Order:
    """What the tablet's `voidLine` does: the whole line voided, a line of the units that stay
    made at the void's instant by the one who voided, sent the same instant."""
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


def _sold(n: int, price: int, qty: str) -> p.Order:
    sent = line(1, price, qty, device=n).model_copy(update={"sent_at": at(1)})
    pay = payment(n, 5000, method="cash", t=10, shift_id=S1, device=n)
    return edit(
        order([sent], payments=[pay], id=uid(9, n), folio=f"P-{n:04d}"),
        20,
        status=p.OrderStatus.closed,
        closed_at=at(20),
        events=[event(1, "closed", t=20)],
    )


def partial_voids() -> list[tuple[Any, ...]]:
    one_of_two = _void_some(_sold(1, 4250, "2"), uid(2, 1, 1), "1", t=150, n=51)
    two_of_three = _void_some(_sold(2, 4250, "3"), uid(2, 1, 2), "1", t=160, n=52)
    twice = _void_some(_sold(3, 4250, "3"), uid(2, 1, 3), "2", t=170, n=53)
    twice = _void_some(twice, uid(2, 53), "1", t=180, n=54)
    whole = _sold(4, 4250, "2")
    whole = edit(
        whole,
        190,
        lines=[whole.lines[0].model_copy(update={"void": void(190, by=MANAGER)})],
    )
    before_close = _void_some(_sold(5, 4250, "2"), uid(2, 1, 5), "1", t=50, n=55)
    return [
        (
            "partial_voids",
            "Voids of some of a line's units, before and after the close: 1 of 2, 2 of 3, two "
            "voids of one line and a whole line. Each counts the units it took and what they "
            "cost, in `voids_count`, `voids_amount` and the `voided` rows after the close (#1309).",
            S1, [shift(1, close=shift_close(100, counted=150000))],
            [one_of_two, two_of_three, twice, whole, before_close], [], [],
        )
    ]  # fmt: skip
