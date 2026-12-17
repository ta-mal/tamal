"""What each check of an order still owes after the credit of the table (#1054, #1058).

What any check was paid above its own due (a check a later split dropped, or a split check a dish
moved off) is a credit for the table. It is taken off the checks that still owe, the checks of the
split first (first check first), then the dropped ones, so a guest or a cashier is asked in all
no more than the order owes. Whole centavos only; nothing is divided. The tablet's `netDues`
(`packages/money`) does the same on the shared vectors `net_dues.json`.
"""

from collections.abc import Iterable
from uuid import UUID

from tamal_contracts.pos import Check


def net_dues(checks: Iterable[Check]) -> dict[UUID, int]:
    """Each check's id with what it still owes: its due, less its part of the table's credit."""
    held = list(checks)
    credit = sum(max(0, -check.totals.due) for check in held)
    net: dict[UUID, int] = {}
    for check in sorted(held, key=lambda c: (c.in_split is False, c.seq)):
        due = max(0, check.totals.due)
        take = min(due, credit)
        credit -= take
        net[check.id] = due - take
    return net
