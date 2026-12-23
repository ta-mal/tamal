"""#1440, #1445 (proposed, recommended default): what a fold's `merged_in` event says of the copies
it added, `data.copy_of`: a list of `{copy, dish, line, at}`, the copy's id, the dish's first line,
the version (a line) the copy carries and, since #1445, the instant that version was born (its own
`created_at`, or its own `at` when it was itself a copy). The server only reads it here: to pick,
of two unsent changes of one dish, the one born last (`replaced.standing`), and to tie a void a
join carried to the version it carries (`carried_voids`).

A copy's id is made from its version and the bill it is on (`stable_id`, the tablet's
`foldIds.ts` `stableId`), so whatever bills a dish went through, its copy of a version on a bill
has one id on every tablet. The tablet writes both the ids and the entries, so an entry counts
only for the line whose id it backs: the copy of its version on that bill (#1444 review). Neither
proves that a fold made the copy: only a fold the server already held does (`fold_copy`)."""

import datetime as dt
import hashlib
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import LineVoid, Order, OrderEvent, OrderEventKind, OrderLine, SyncFlag
from tamal_pos_core.context import DEFAULT_CLOCK_SKEW_TOLERANCE
from tamal_pos_core.merge_copies import copy_key

MERGED = "merged"
"""The reason a fold or a join writes on the voids of the lines it moves."""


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


def as_id(value: object) -> UUID | None:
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


def copies_in(
    events: Iterable[OrderEvent], tolerance: dt.timedelta = DEFAULT_CLOCK_SKEW_TOLERANCE
) -> dict[UUID, CopyOf]:
    """Every copy the `merged_in` events name, by copy id; an entry with a birth beats one
    without (an older tablet's event of the same copy). A version is born before a fold copies
    it, so a birth later than its own event by more than the clock tolerance is none (up to it,
    the birth is a faster tablet's clock: `copyOf.ts` reads it the same)."""
    found: dict[UUID, CopyOf] = {}
    for event in events:
        entries = event.data.get("copy_of") if event.kind is OrderEventKind.merged_in else None
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            copy, dish, line = (
                as_id(entry.get("copy")),
                as_id(entry.get("dish")),
                as_id(entry.get("line")),
            )
            if copy is None or dish is None or line is None:
                continue
            known = found.get(copy)
            at = _instant(entry.get("at"))
            if at is not None and at > event.at + tolerance:
                at = None
            if known is not None and (known.at is not None or at is None):
                continue
            found[copy] = CopyOf(dish=dish, line=line, at=at)
    return found


def births(events: Iterable[OrderEvent], order: UUID) -> Mapping[UUID, dt.datetime]:
    """When each copy's version was born, by copy id, for the copies of `order` whose id is their
    version's on it (copies of an older event are missing)."""
    return {
        copy: of.at
        for copy, of in copies_in(events).items()
        if of.at is not None and copy == stable_id("line", of.line, order)
    }


def version_of(order: Order, line: OrderLine) -> UUID:
    """The version `line` of `order` carries: what `order`'s `copy_of` says, when the line's id
    is that version's copy on `order`; else the line itself."""
    claim = copies_in(order.events).get(line.id)
    if claim is not None and line.id == stable_id("line", claim.line, order.id):
        return claim.line
    return line.id


def backs(source: Order, line: OrderLine, copy: OrderLine, target: UUID) -> bool:
    """`line` of `source` is the dish `copy` of bill `target` carries: the same item, quantity,
    price, tax rate and options, and `copy`'s id is that of `line`'s version on `target`."""
    return copy_key(copy) == copy_key(line) and copy.id == stable_id(
        "line", version_of(source, line), target
    )


def fold_sources_named(orders: Iterable[Order]) -> set[UUID]:
    """The bills the `merged_in` events of `orders` name: what a push reads besides the orders
    it names, so a carried void can be tied to a fold the server held (`fold_copy`)."""
    return {
        found
        for order in orders
        for e in order.events
        if e.kind is OrderEventKind.merged_in
        and (found := as_id(e.data.get("from_order_id"))) is not None
    }


def fold_copy(
    target: Order, copy: OrderLine, version: UUID, bills: Mapping[UUID, Order], joined: UUID
) -> bool:
    """#1444 review: `copy` is the copy of `version` a fold made on `target`, as the server holds
    `target` (before the push that joins `joined` into it, or in the corte): `target` has a line of
    its id, `version`'s on `target`, with the same dish and `sent_at`, which a `copy_of` entry of
    one of its `merged_in` events names as `version`'s copy; that event is from a bill C, neither
    `target` nor `joined`, that `bills` holds merged into one of the two, holding a line of
    `version` of the same dish, sent when the copy was or not sent (the copy was sent later)."""
    was = next((x for x in target.lines if x.id == copy.id), None)
    if (
        was is None
        or copy.id != stable_id("line", version, target.id)
        or copy_key(was) != copy_key(copy)
        or was.sent_at != copy.sent_at
    ):
        return False
    for event in target.events:
        claim = copies_in([event]).get(copy.id)
        source_id = as_id(event.data.get("from_order_id"))
        source = bills.get(source_id) if source_id is not None else None
        if (
            claim is not None
            and claim.line == version
            and source is not None
            and source.id not in {target.id, joined}
            and source.merged_into_order_id in {target.id, joined}
            and any(
                version_of(source, y) == version
                and copy_key(y) == copy_key(copy)
                and y.sent_at in {None, copy.sent_at}
                for y in source.lines
            )
        ):
            return True
    return False


def before_join(void: LineVoid, at: dt.datetime, tolerance: dt.timedelta) -> bool:
    """A take-off made before a join at `at`: stamped before it, or up to `tolerance` after it
    (a faster tablet's clock), unless it is the join's own void of a line it moves (at its
    instant, or with the reason a fold writes)."""
    if void.at < at:
        return True
    return void.at < at + tolerance and void.at != at and void.reason_code != MERGED


def joined_at(source: Order, target: Order, at: dt.datetime) -> bool:
    """`source`, a bill of `target`'s table, is merged into `target` with a `merged_out` event
    into it at `at`."""
    return (
        source.merged_into_order_id == target.id
        and source.table_id is not None
        and source.table_id == target.table_id
        and any(
            e.kind is OrderEventKind.merged_out
            and e.at == at
            and e.data.get("into_order_id") == str(target.id)
            for e in source.events
        )
    )


def carried_kitchen_void(
    order: Order,
    line: OrderLine,
    orders: Mapping[UUID, Order],
    tolerance: dt.timedelta = DEFAULT_CLOCK_SKEW_TOLERANCE,
) -> bool:
    """#1444: a void a join wrote on this order's copy of a dish a person took off after a station
    received it, on the bill it joined (`carried_voids`). That take-off is counted on its own
    bill, so the corte does not count it again (`shifts.kitchen_voids`). Only when the corte sees
    that bill (`orders`), merged into this one at the join, holding the dish sent and taken off
    before it (`before_join`), and sees the fold that made the copy (`fold_copy`: the bill it came
    from is in `orders` too); never on an order held `permission_missing`. The corte cannot tell
    what the server held before a push, so the merge's check is stricter. Anything else is
    counted: a void counted twice is better than one hidden."""
    void = line.void
    if void is None or void.authorized_by is not None or SyncFlag.permission_missing in order.flags:
        return False
    for event in order.events:
        if event.kind is not OrderEventKind.merged_in or event.at != void.at or event.by != void.by:
            continue
        source_id = as_id(event.data.get("from_order_id"))
        source = orders.get(source_id) if source_id is not None else None
        if (
            source is not None
            and joined_at(source, order, event.at)
            and any(
                x.void is not None
                and x.sent_at is not None
                and before_join(x.void, event.at, tolerance)
                and backs(source, x, line, order.id)
                and fold_copy(order, line, version_of(source, x), orders, source.id)
                for x in source.lines
            )
        ):
            return True
    return False
