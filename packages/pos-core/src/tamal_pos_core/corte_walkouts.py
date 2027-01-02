"""#1994 (proposed, recommended default "fuga-gerente"): the corte's "Se fueron sin pagar" rows
(`ShiftReport.walkout_items`): one per closed bill of the shift's sales with a counted walkout
(`walkout.standing_walkout`), by `at` then the event's id. The waiter is who held the table when
it closed (`waiter_sales.holder_at_close`), named for the manager's information only."""

from collections.abc import Iterable

from tamal_contracts.pin import instant_ms
from tamal_contracts.pos import Order, Walkout
from tamal_pos_core.waiter_sales import holder_at_close
from tamal_pos_core.walkout import standing_walkout, walkout_amount


def walkout_items(closed: Iterable[Order]) -> list[Walkout]:
    """The walkouts of `closed` (the shift's closed tickets), oldest first."""
    rows: list[Walkout] = []
    for order in closed:
        event = standing_walkout(order)
        if event is None:
            continue
        rows.append(
            Walkout(
                order_id=order.id,
                folio=order.folio,
                event_id=event.id,
                table_label=order.table_label,
                waiter_id=holder_at_close(order) or order.assigned_to,
                authorized_by=event.authorized_by,
                at=event.at,
                amount=walkout_amount(order),
                paid=max(0, order.totals.total - order.totals.due),
                note=event.note,
            )
        )
    return sorted(rows, key=lambda r: (instant_ms(r.at), str(r.event_id)))
