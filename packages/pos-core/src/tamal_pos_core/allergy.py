"""#1547 (proposed): which dishes marked "Alergia" the kitchen has checked, and since when.

A dish's allergy is part of its line (`OrderLine.allergy`, set once). A Cocina screen's "Revisado"
adds an `allergy_checked` event naming the lines (`data.line_ids`). Events are a union by id
(`merge`), never rewritten, so every device ends with the same events whatever the order they
arrive in. A line is checked from the earliest such event that names it (set once), and nothing
un-checks it, so two screens that both tap it end with the same answer.

#1571 (proposed): only a "Revisado" by a person the current staff list gives `pos.kitchen` checks
a dish. One by anybody else (or by a person the server does not know) is stored and flagged
(`permission_missing`, `unknown_staff`), never refused, and never counted; the tablets apply the
same rule with the staff list the server sends them.

#1575 (proposed): nor does one the server marked `unproven` when it arrived (no PIN session of its
person on the device that pushed it: a modified tablet passing a real cook's id).

#1775 (proposed): on an order with a table allergy (`table_allergy` events) a "Revisado" counts
only when its `data.table_allergy_ids` holds every one of them: a mark added after the cook looked
reads unchecked again, whatever the order the events arrive in.
"""

from collections.abc import Collection, Mapping
from uuid import UUID

from pydantic import AwareDatetime

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderEventKind
from tamal_pos_core.event_proofs import counts, vouched_events
from tamal_pos_core.served import line_ids_of
from tamal_pos_core.table_allergy import table_allergy, table_allergy_ids_of


def allergy_checked_at(
    order: Order, *, staff: Mapping[UUID, Collection[Permission]]
) -> dict[UUID, AwareDatetime]:
    """Each checked line of the order, with the instant of the earliest `allergy_checked` on it
    by a person `staff` gives `pos.kitchen`. Pass the current staff list, the one the tablets
    get (the location's sync members with their role's permissions, not
    `PushContext.former_staff`): a check by a cook who left no longer counts, here as on the
    tablets."""
    checked: dict[UUID, AwareDatetime] = {}
    vouched = vouched_events(order)
    # #1775: on an order with a table allergy only a "Revisado" that saw every mark of it counts.
    table = table_allergy(order)
    marks = set(table.ids) if table is not None else set()
    for event in order.events:
        # #1575: nor one the server could not prove its person for (a forged cook's id), unless
        # a manager vouched for it (#1580).
        if event.kind is not OrderEventKind.allergy_checked or not counts(event, vouched):
            continue
        if Permission.pos_kitchen not in staff.get(event.by, ()):
            continue
        if not marks <= table_allergy_ids_of(event.data.get("table_allergy_ids")):
            continue
        for line_id in line_ids_of(event.data.get("line_ids")):
            earlier = checked.get(line_id)
            if earlier is None or event.at < earlier:
                checked[line_id] = event.at
    return checked
