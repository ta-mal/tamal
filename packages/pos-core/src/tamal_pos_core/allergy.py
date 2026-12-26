"""#1547 (proposed): which dishes marked "Alergia" the kitchen has checked, and since when.

A dish's allergy is part of its line (`OrderLine.allergy`, set once). A Cocina screen's "Revisado"
adds an `allergy_checked` event naming the lines (`data.line_ids`). Events are a union by id
(`merge`), never rewritten, so every device ends with the same events whatever the order they
arrive in. A line is checked from the earliest such event that names it (set once), and nothing
un-checks it, so two screens that both tap it end with the same answer.
"""

from uuid import UUID

from pydantic import AwareDatetime

from tamal_contracts.pos import Order, OrderEventKind
from tamal_pos_core.served import line_ids_of


def allergy_checked_at(order: Order) -> dict[UUID, AwareDatetime]:
    """Each checked line of the order, with the instant of the earliest `allergy_checked` on it."""
    checked: dict[UUID, AwareDatetime] = {}
    for event in order.events:
        if event.kind is not OrderEventKind.allergy_checked:
            continue
        for line_id in line_ids_of(event.data.get("line_ids")):
            earlier = checked.get(line_id)
            if earlier is None or event.at < earlier:
                checked[line_id] = event.at
    return checked
