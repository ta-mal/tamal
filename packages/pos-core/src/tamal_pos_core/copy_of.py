"""#1440, #1445 (proposed, recommended default): what a fold's `merged_in` event says of the copies
it added, `data.copy_of`: a list of `{copy, dish, line, at}`, the copy's id, the dish's first line,
the version (a line) the copy carries and, since #1445, the instant that version was born (its own
`created_at`, or its own `at` when it was itself a copy). The server only reads it here: to pick,
of two unsent changes of one dish, the one born last (`replaced.standing`), and to tie a void a
join carried to the version it carries (`carried_voids`).

A copy's id is made from its version and the bill it is on (`stable_id`, the tablet's
`foldIds.ts` `stableId`), so whatever bills a dish went through, its copy of a version on a bill
has one id on every tablet."""

import datetime as dt
import hashlib
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import Order, OrderEvent, OrderEventKind, OrderLine


@dataclass(frozen=True, slots=True)
class CopyOf:
    dish: UUID
    line: UUID
    at: dt.datetime | None
    """None in an event written before #1445: the copy's own `created_at` stands in."""


def stable_id(*parts: object) -> UUID:
    """The id a fold gives what it writes, made from `parts` (`foldIds.ts` `stableId`): the first
    16 bytes of SHA-256 of `tamal-join:` and the parts joined by `:`, as a version 5 UUID."""
    text = "tamal-join:" + ":".join(str(part) for part in parts)
    digest = bytearray(hashlib.sha256(text.encode()).digest()[:16])
    digest[6] = (digest[6] & 0x0F) | 0x50
    digest[8] = (digest[8] & 0x3F) | 0x80
    return UUID(bytes=bytes(digest))


def _id(value: object) -> UUID | None:
    if not isinstance(value, str):
        return None
    try:
        return UUID(value)
    except ValueError:
        return None


def _instant(value: object) -> dt.datetime | None:
    """An instant with its offset; anything else (no offset, not a date) is no birth."""
    if not isinstance(value, str):
        return None
    try:
        found = dt.datetime.fromisoformat(value)
    except ValueError:
        return None
    return found if found.tzinfo is not None else None


def copies_in(events: Iterable[OrderEvent]) -> dict[UUID, CopyOf]:
    """Every copy the `merged_in` events name, by copy id; an entry with a birth beats one
    without (an older tablet's event of the same copy)."""
    found: dict[UUID, CopyOf] = {}
    for event in events:
        entries = event.data.get("copy_of") if event.kind is OrderEventKind.merged_in else None
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            copy, dish, line = (
                _id(entry.get("copy")),
                _id(entry.get("dish")),
                _id(entry.get("line")),
            )
            if copy is None or dish is None or line is None:
                continue
            known = found.get(copy)
            at = _instant(entry.get("at"))
            if known is not None and (known.at is not None or at is None):
                continue
            found[copy] = CopyOf(dish=dish, line=line, at=at)
    return found


def births(events: Iterable[OrderEvent]) -> Mapping[UUID, dt.datetime]:
    """When each copy's version was born, by copy id (copies of an older event are missing)."""
    return {copy: of.at for copy, of in copies_in(events).items() if of.at is not None}


def carried_kitchen_void(order: Order, line: OrderLine) -> bool:
    """#1444: a void a join wrote on this order's copy of a dish taken off on the bill it joined
    (`carried_voids`): by the joiner at a `merged_in` event's instant, with nobody's
    authorization. The take-off it carries is counted on its own bill, so the corte does not count
    it again (`shifts.kitchen_voids`). A person's own void at the very millisecond of a join they
    made, with no manager named, reads the same: a known limit of the count, not of the money."""
    if line.void is None or line.void.authorized_by is not None:
        return False
    return any(
        e.kind is OrderEventKind.merged_in and e.at == line.void.at and e.by == line.void.by
        for e in order.events
    )
