"""#962: a sum of centavos that stops at `MAX_CENTS`.

Each payment is inside the cap, but a rogue tablet can push many that together pass it. The
server never refuses a sale that already happened (contract section 5), so the corte must still
build: a sum at the cap reads "at least this much", and a person looks at the payments.

#972: a sum that reaches the cap is logged once per report or merge: which one, which fields,
the location and the ids of the document, never an amount, a person, a card or a token."""

import logging
from collections.abc import Iterable, Sequence
from uuid import UUID

from pydantic import BaseModel

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.pos import Order

_log = logging.getLogger(__name__)


def capped(amounts: Iterable[int]) -> int:
    """The sum of `amounts`, never above `MAX_CENTS`."""
    return min(sum(amounts), MAX_CENTS)


def at_the_cap(report: BaseModel) -> list[str]:
    """The money fields of `report` (and of its `by_method` rows) that sit at the cap."""
    names = [
        name
        for name, value in report
        if isinstance(value, int) and not isinstance(value, bool) and abs(value) == MAX_CENTS
    ]
    for row in getattr(report, "by_method", ()):
        names += [
            f"by_method.{row.method.value}.{name}"
            for name, value in row
            if name in ("amount", "tips") and value == MAX_CENTS
        ]
    return names


def payments_pass_cap(order: Order) -> list[str]:
    """`paid` and `tip` when the live payments of `order` sum past the cap."""
    live = [p for p in order.payments if p.reversal is None]
    return [
        name
        for name, total in (
            ("paid", sum(p.amount for p in live)),
            ("tip", sum(p.tip for p in live)),
        )
        if total > MAX_CENTS
    ]


def warn_capped(what: str, fields: Sequence[str], **ids: UUID) -> None:
    """One warning when `fields` is not empty. `ids` are the location and the document."""
    if fields:
        where = " ".join(f"{key}={value}" for key, value in ids.items())
        _log.warning("money cap reached in %s: %s (%s)", what, ", ".join(fields), where)
