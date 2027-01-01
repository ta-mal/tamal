"""#1775 (proposed, recommended default, waiter loop r39): "Alergia en la mesa".

A guest's allergy marked once for the whole table is a `table_allergy` event of the order:
`data.allergens` (codes of `Allergen`) and its `note` (what "Otra" is, as typed). Events are a
union by id and never rewritten, so the table's allergy is every such event put together: any
order of arrival ends the same, and nothing takes a mark off. Every one counts, one flagged
`permission_missing` or marked `unproven` included: a mark only adds caution in the kitchen.

The tablets read it the same way (`@tamal/tickets` `tableAllergyOf`); both suites read
`tests/vectors/table_allergy.json`.

TM-2089 (proposed, recommended default, waiter loop r111): a wrong chip can be taken off. The
marks still are never rewritten: a `table_allergy_cleared` event names the marks it saw
(`data.event_ids`) and what it takes off (`data.allergens`, and its `note`'s words). An allergen
or word of a mark stops showing once a clear that counts (`event_proofs.counts`: not marked by
the server, or vouched) names both the mark and it; a mark it does not name, on any tablet, earlier
or later, still shows. Who may clear is `allergy_clear`; what the kitchen is told is
`table_allergy_corrections`.
"""

import datetime as dt
import re
from collections.abc import Iterable
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.catalog import Allergen
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind
from tamal_pos_core.allergy_clear import is_correction
from tamal_pos_core.event_proofs import counts, vouched_events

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


@dataclass(frozen=True)
class _Clear:
    """What one counted clear takes off: the marks it names, the codes, the words (lower case)."""

    marks: set[UUID]
    codes: set[str]
    words: set[str]


def _codes_of(event: OrderEvent) -> list[str]:
    listed = event.data.get("allergens")
    return [c for c in listed if isinstance(c, str)] if isinstance(listed, list) else []


def _counted_clears(order: Order) -> list[tuple[OrderEvent, _Clear]]:
    """The order's clears that count (not marked by the server, or vouched), by (instant, id)."""
    vouched = vouched_events(order)
    found = sorted(
        (
            e
            for e in order.events
            if e.kind is OrderEventKind.table_allergy_cleared and counts(e, vouched)
        ),
        key=_key,
    )
    return [
        (
            e,
            _Clear(
                marks=table_allergy_ids_of(e.data.get("event_ids")),
                codes=set(_codes_of(e)),
                words={part.lower() for part in allergy_parts(e.note)},
            ),
        )
        for e in found
    ]


def _sorted_codes(codes: Iterable[str]) -> tuple[list[str], set[str]]:
    """Codes of the fixed list in its order, then up to `_UNKNOWN_MAX` codes a newer device wrote
    (only ones that look like a code), as first met. Also the set kept."""
    kept: set[str] = set()
    unknown: list[str] = []
    for code in codes:
        if code in kept:
            continue
        if code not in _ORDER:
            if not _CODE.fullmatch(code) or len(unknown) >= _UNKNOWN_MAX:
                continue
            unknown.append(code)
        kept.add(code)
    return [code for code in _ORDER if code in kept] + unknown, kept


def table_allergy(order: Order) -> TableAllergy | None:
    """The table's allergy, or None when nobody marked one (or every mark was taken off)."""
    # TODO: #1788 cap the typed words across marks, with the tablets (forged ones bury the real).
    events = sorted((e for e in order.events if e.kind is OrderEventKind.table_allergy), key=_key)
    if not events:
        return None
    clears = [clear for _, clear in _counted_clears(order)]
    standing: list[OrderEvent] = []
    codes: list[str] = []
    others: list[str] = []
    seen: set[str] = set()
    for event in events:
        named = [c for c in clears if event.id in c.marks]
        own = [c for c in _codes_of(event) if not any(c in clear.codes for clear in named)]
        words = [
            p for p in allergy_parts(event.note) if not any(p.lower() in c.words for c in named)
        ]
        # A mark that names nothing still raises the alarm until a counted clear names it.
        blank = not _codes_of(event) and not allergy_parts(event.note)
        if not own and not words and not (blank and not named):
            continue
        standing.append(event)
        codes += own
        for part in words:
            if part.lower() in seen:
                continue
            seen.add(part.lower())
            others.append(part)
    if not standing:
        return None
    allergens, _ = _sorted_codes(codes)
    return TableAllergy(ids=[e.id for e in standing], allergens=allergens, others=others)


@dataclass(frozen=True)
class TableAllergyCorrections:
    """What the kitchen is told was taken off the table's allergy: "CORRECCIÓN: sin alergia a
    Nueces"."""

    allergens: list[str]
    """Codes of the fixed list in its order, then a code a newer device wrote, as written."""
    others: list[str]
    """Typed words, once each case aside, as the first clear that took them off wrote them."""


def table_allergy_corrections(order: Order) -> TableAllergyCorrections:
    """TM-2089: each allergen or word a counted clear with a manager behind it (`is_correction`)
    took off a mark it names, and that no mark of the order still shows. Empty: nothing to say."""
    marks = {e.id: e for e in order.events if e.kind is OrderEventKind.table_allergy}
    table = table_allergy(order)
    shown_codes = set(table.allergens) if table is not None else set()
    shown_words = {w.lower() for w in table.others} if table is not None else set()
    codes: list[str] = []
    others: list[str] = []
    seen: set[str] = set()
    for event, clear in _counted_clears(order):
        if not is_correction(event):
            continue
        carried = [marks[m] for m in clear.marks if m in marks]
        carried_codes = {c for mark in carried for c in _codes_of(mark)}
        carried_words = {p.lower() for mark in carried for p in allergy_parts(mark.note)}
        codes += [c for c in _codes_of(event) if c in carried_codes and c not in shown_codes]
        for part in allergy_parts(event.note):
            key = part.lower()
            if key in carried_words and key not in shown_words and key not in seen:
                seen.add(key)
                others.append(part)
    allergens, _ = _sorted_codes(codes)
    return TableAllergyCorrections(allergens=allergens, others=others)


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
