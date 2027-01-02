"""#2001 (proposed, recommended default "unir-con-descuento"): a join into a bill with a discount
on the whole of it.

A percentage or a courtesy on the whole order (`Order.discount`) counts on every dish of the
order, also on the copies a join adds to it (contract 5.3 rule 17). Those dishes were not on the
bill when the discount was given, so the join gives it again, for them: it is a `pos.discount` act
of the person who joins (the `merged_in` event's `by`), or of a manager whose PIN signs that event
(`authorized_by`, an `event` authorization: its id, kind, order, cycle and instant, section 5.7).
Without either the order is held `permission_missing`, never refused (section 5.2). An amount off
the bill is never more than what was given, however many dishes come in, so it asks nothing.

A join counts when it is at or after the instant the discount was given (`Discount.at`: one given
after the join was given for the dishes the bill held then, the joined ones too, and is checked as
any discount is) and a dish it brought still stands: a live line of the order created at the
event's instant, as a join's copies are (a take-off carried onto the bill, #1447, adds none). A
join the tablet marks `data.automatic` counts neither: its own fold of two bills one party opened
on one table (#1259, #1271; a tablet never folds a discounted bill, so the discount reached the
other bill from another tablet, given for that party) and its rescue of its stranded dishes
(#1268: those dishes were of the bill the join it completes allowed). A copy that is later voided
in part leaves a rest line stamped at that void, not at the join, so the hold ends with it; a
"Cambiar extras" on a copy (#1831, every unit kept) leaves the same dish, so the hold stays. It is
read on the merged document, so any order of arrival ends the same; taking the discount off, or
giving it again after the join, ends the hold.

A modified device can dodge it (stamp its copies at another instant, mark the join automatic), but
that is no more than ringing the same dishes on the discounted bill, which needs no permission.
"""

import datetime as dt
from collections.abc import Callable, Sequence
from uuid import UUID

from tamal_contracts.money import in_scope
from tamal_contracts.pos import DiscountKind, Order, OrderEventKind, OrderLine
from tamal_pos_core.voided_qty import change_of

WIDENED = frozenset({DiscountKind.percent, DiscountKind.courtesy})


def joins_under_discount(order: Order) -> list[tuple[UUID, UUID | None]]:
    """The person and the authorizer of each join that put dishes under the order's discount."""
    given = order.discount
    if given is None or given.kind not in WIDENED:
        return []
    # TM-2277: a percent for one group ("Solo comida") widens only with dishes of that group.
    brought = _standing(order.lines, lambda x: in_scope(x, given))
    return [
        (event.by, event.authorized_by)
        for event in order.events
        if event.kind is OrderEventKind.merged_in
        and event.data.get("automatic") is not True
        and event.at >= given.at
        and event.at in brought
    ]


def _standing(lines: Sequence[OrderLine], covered: Callable[[OrderLine], bool]) -> set[dt.datetime]:
    """When each dish that still stands and that the discount `covered` was made: a live line, or
    a voided one a "Cambiar extras" replaced, change after change, by a live line (#1831: still
    the same dish, so a change that needs no permission never ends a join's hold)."""
    made: set[dt.datetime] = set()
    for line in lines:
        if not covered(line):
            continue
        now: OrderLine | None = line
        seen: set[UUID] = set()
        while now is not None and now.void is not None and now.id not in seen:
            seen.add(now.id)
            now = change_of(lines, now)
        if now is not None and now.void is None:
            made.add(line.created_at)
    return made
