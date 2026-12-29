"""#2001 (proposed, recommended default "unir-con-descuento"): a join into a bill with a discount
on the whole of it.

A discount on the whole order (`Order.discount`, of any kind) counts on every dish of the order,
also on the copies a join adds to it (contract 5.3 rule 17). Those dishes were not on the bill
when the discount was given, so the join gives it again, for them: it is a `pos.discount` act of
the person who joins (the `merged_in` event's `by`), or of a manager whose PIN signs that event
(`authorized_by`, an `event` authorization: its id, kind, order, cycle and instant, section 5.7).
Without either the order is held `permission_missing`, never refused (section 5.2).

Only a join at or after the instant the discount was given (`Discount.at`) counts: a discount
given after the join was given for the dishes the bill held then, the joined ones too, and is
checked as any discount is. A `merged_in` that brings no dish (`data.line_count` 0: a take-off
carried onto the bill, #1447) counts neither; one with no count (an older tablet) does. It is read
on the merged document, so any order of arrival ends the same, and taking the discount off (or
giving it again) after the join ends the hold.
"""

from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind


def joins_under_discount(order: Order) -> list[tuple[UUID, UUID | None]]:
    """The person and the authorizer of each join that put dishes under the order's discount."""
    given = order.discount
    if given is None:
        return []
    return [
        (event.by, event.authorized_by)
        for event in order.events
        if event.kind is OrderEventKind.merged_in
        and event.at >= given.at
        and not (type(event.data.get("line_count")) is int and event.data["line_count"] == 0)
    ]
