"""#1775 (proposed, recommended default, waiter loop r39): "Alergia en la mesa".

A guest's allergy marked once for the whole table is a `table_allergy` event of the order:
`data.allergens` (codes of `Allergen`) and its `note` (what "Otra" is, as typed). Events are a
union by id and never rewritten, so the table's allergy is every such event put together: any
order of arrival ends the same, and nothing takes a mark off. Every one counts, one flagged
`permission_missing` or marked `unproven` included: a mark only adds caution in the kitchen.

The tablets read it the same way (`@tamal/tickets` `tableAllergyOf`); both suites read
`tests/vectors/table_allergy.json`.
"""

import datetime as dt
import re
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.catalog import Allergen
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind

_ORDER = [a.value for a in Allergen]

# A code the list does not have (a newer device's) is kept only when it looks like one (lower
# case, digits and "_", up to 32) and only the first `_UNKNOWN_MAX` of them, so a forged mark
# cannot flood every dish's bar. The tablets keep the same (`tableAllergyOf`).
_CODE = re.compile(r"[a-z][a-z0-9_]{0,31}")
_UNKNOWN_MAX = 4


@dataclass(frozen=True)
class TableAllergy:
    """The table's allergy: its events, its allergens and what "Otra" is."""

    ids: list[UUID]
    """The `table_allergy` events by (instant to the millisecond, id): what a "Revisado" names."""
    allergens: list[str]
    """Codes of the fixed list in its order, then a code a newer device wrote, as written."""
    others: list[str]
    """Each comma-separated part of the notes once (case aside), the first spelling kept."""


def allergy_parts(text: str | None) -> list[str]:
    """The comma-separated parts of a typed allergy, trimmed, none empty."""
    return [part.strip() for part in (text or "").split(",") if part.strip()]


_EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)


def _key(event: OrderEvent) -> tuple[int, str]:
    # The tablets order by the instant to the millisecond (`Date.parse`), then by the id's text.
    # Integer arithmetic, so no float rounding moves an instant to the next millisecond.
    return ((event.at - _EPOCH) // dt.timedelta(milliseconds=1), str(event.id))


def table_allergy(order: Order) -> TableAllergy | None:
    """The table's allergy, or None when nobody marked one."""
    # TODO: #1788 cap the typed words across marks, with the tablets (forged ones bury the real).
    events = sorted((e for e in order.events if e.kind is OrderEventKind.table_allergy), key=_key)
    if not events:
        return None
    codes: set[str] = set()
    unknown: list[str] = []
    others: list[str] = []
    seen: set[str] = set()
    for event in events:
        listed = event.data.get("allergens")
        for code in listed if isinstance(listed, list) else []:
            if not isinstance(code, str) or code in codes:
                continue
            if code not in _ORDER:
                if not _CODE.fullmatch(code) or len(unknown) >= _UNKNOWN_MAX:
                    continue
                unknown.append(code)
            codes.add(code)
        for part in allergy_parts(event.note):
            if part.lower() in seen:
                continue
            seen.add(part.lower())
            others.append(part)
    return TableAllergy(
        ids=[e.id for e in events],
        allergens=[code for code in _ORDER if code in codes] + unknown,
        others=others,
    )


def table_allergy_ids_of(raw: object) -> set[UUID]:
    """The `table_allergy` events a "Revisado" names (`data.table_allergy_ids`): each id in its
    canonical form, any case (as the tablets compare them); anything else is skipped."""
    if not isinstance(raw, list):
        return set()
    found: set[UUID] = set()
    for each in raw:
        if not isinstance(each, str):
            continue
        try:
            parsed = UUID(each)
        except ValueError:
            continue
        if str(parsed) == each.lower():
            found.add(parsed)
    return found
