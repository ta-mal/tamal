"""#1547 (proposed): which dishes marked "Alergia" the kitchen has checked, and since when.

A dish's allergy is part of its line (`OrderLine.allergy`, set once). A Cocina screen's "Revisado"
adds an `allergy_checked` event naming the lines (`data.line_ids`). Events are a union by id
(`merge`), never rewritten, so every device ends with the same events whatever the order they
arrive in. A line is checked from the earliest such event that names it (set once), and nothing
un-checks it, so two screens that both tap it end with the same answer.

#1571 (proposed): only a "Revisado" by a person who holds `pos.kitchen` checks a dish. One by
anybody else (or by a person the server does not know) is stored and flagged
(`permission_missing`, `unknown_staff`), never refused, and never counted; the tablets apply the
same rule with the staff list the server sends them.
"""

from collections.abc import Collection, Mapping
from uuid import UUID

from pydantic import AwareDatetime

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderEventKind
from tamal_pos_core.served import line_ids_of


def allergy_checked_at(
    order: Order, *, staff: Mapping[UUID, Collection[Permission]]
) -> dict[UUID, AwareDatetime]:
    """Each checked line of the order, with the instant of the earliest `allergy_checked` on it
    by a person `staff` gives `pos.kitchen`. Pass every person of the location, the ones who
    left included (on the server: the staff and `PushContext.former_staff`, each with their
    role's permissions), as the tablets count a cook who left: a check made before the cook
    left still stands."""
    checked: dict[UUID, AwareDatetime] = {}
    for event in order.events:
        if event.kind is not OrderEventKind.allergy_checked:
            continue
        if Permission.pos_kitchen not in staff.get(event.by, ()):
            continue
        for line_id in line_ids_of(event.data.get("line_ids")):
            earlier = checked.get(line_id)
            if earlier is None or event.at < earlier:
                checked[line_id] = event.at
    return checked
