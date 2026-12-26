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
proves that a fold made the copy: only a fold the server already held does (`Folds.made`)."""

import datetime as dt
import hashlib
import re
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import LineVoid, Order, OrderEvent, OrderEventKind, OrderLine
from tamal_contracts.sync import EARLIEST_INSTANT, LAST_INSTANT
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


_RFC3339 = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}"
    r"(?:\.[0-9]{1,6})?(?:Z|[+-][0-9]{2}:(?P<offset_minutes>[0-9]{2}))"
)


def _instant(value: object) -> dt.datetime | None:
    """#1565 item 4 (proposed, recommended default): a birth in one strict RFC 3339 form, as
    the tablet reads it (`copyOf.ts` `birthUs`): upper-case `T` and `Z`, whole seconds and at
    most six digits of fraction, an offset as `Z` or `+hh:mm`, a real date and time, from 1970
    to the calendar's last instant (`tamal_contracts.sync`). Anything else is no birth: Python
    alone read a space for the `T`, the basic form or an offset of hours alone, the tablet alone
    lower-case letters or February 30, so one copy named twice picked different versions."""
    if not isinstance(value, str):
        return None
    form = _RFC3339.fullmatch(value)
    if form is None or int(form["offset_minutes"] or 0) > 59:  # Python reads +05:60 as +06:00
        return None
    try:
        found = dt.datetime.fromisoformat(value)
    except ValueError:
        return None
    return found if EARLIEST_INSTANT <= found <= LAST_INSTANT else None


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


_CANONICAL = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
_CLAIM_IDS = ("copy", "dish", "line")


def canonical_id(value: object) -> UUID | None:
    """An id an event names, read as the tablet reads it: a UUID written in its canonical form
    (any case), and nothing else. Python's `UUID()` also reads braces, `urn:uuid:` and other forms
    the tablet's reader does not; an event's data is stored as the device sent it, so reading only
    this form keeps the server and the tablet alike (#1539 review round 2, #1565 review round 1)."""
    return UUID(value) if isinstance(value, str) and _CANONICAL.fullmatch(value) else None


def canonical_copies(events: Iterable[OrderEvent]) -> dict[UUID, CopyOf]:
    """`copies_in` over the `copy_of` entries whose copy, dish and line are canonical ids
    (`canonical_id`): any other entry is dropped before the entries of one copy are weighed
    (`copyOf.ts` `canonicalCopiesIn`)."""
    kept: list[OrderEvent] = []
    for e in events:
        entries = e.data.get("copy_of")
        if isinstance(entries, list):
            valid = [
                x
                for x in entries
                if isinstance(x, dict)
                and all(canonical_id(x.get(k)) is not None for k in _CLAIM_IDS)
            ]
            e = e.model_copy(update={"data": {**e.data, "copy_of": valid}})
        kept.append(e)
    return copies_in(kept)


def births(events: Iterable[OrderEvent], order: UUID) -> Mapping[UUID, dt.datetime]:
    """When each copy's version was born, by copy id, for the copies of `order` whose id is their
    version's on it (copies of an older event are missing). #1565 review round 1: only entries
    whose ids are canonical (`canonical_copies`), as the tablet's `birthsOf` reads them."""
    return {
        copy: of.at
        for copy, of in canonical_copies(events).items()
        if of.at is not None and copy == stable_id("line", of.line, order)
    }


def versions_of(order: Order) -> dict[UUID, UUID]:
    """The version each line of `order` carries that `order`'s `copy_of` names, by line id: when
    the line's id is that version's copy on `order`. A line missing here carries itself."""
    claims = copies_in(order.events)
    return {
        x.id: claim.line
        for x in order.lines
        if (claim := claims.get(x.id)) is not None
        and x.id == stable_id("line", claim.line, order.id)
    }


def copies_on(
    source: Order, target: UUID, lines: Iterable[OrderLine]
) -> dict[UUID, list[tuple[OrderLine, UUID]]]:
    """`lines` of `source` that are fold copies, each with the version it carries (`versions_of`),
    by the id that version's copy has on bill `target`: a copy on `target` is looked up by its own
    id (#1444 review round 3: `source`'s `copy_of` is read once, never per pair of lines). A line
    that carries itself is left out (security round 4): its id is no hash of a version, so a dish
    rung on `source` backs no copy, whatever ids and `copy_of` a tablet writes on other bills."""
    versions = versions_of(source)
    found: dict[UUID, list[tuple[OrderLine, UUID]]] = {}
    for x in lines:
        version = versions.get(x.id)
        if version is not None and version != x.id:
            found.setdefault(stable_id("line", version, target), []).append((x, version))
    return found


def fold_sources_named(orders: Iterable[Order]) -> set[UUID]:
    """The bills the `merged_in` events of `orders` name: what a push reads besides the orders
    it names, so a carried void can be tied to a fold the server held (`Folds.made`). Of the
    bills a push read, only these are in sight; the API reads `fold_sources_needed`'s."""
    return {
        found
        for order in orders
        for e in order.events
        if e.kind is OrderEventKind.merged_in
        and (found := as_id(e.data.get("from_order_id"))) is not None
    }


class Folds:
    """#1444 review: the fold copies bill `target` holds (as the server holds it before the push
    that joins a bill into it), each bill's `copy_of` read once (`made`)."""

    def __init__(self, target: Order, bills: Mapping[UUID, Order]) -> None:
        self._target = target
        self._bills = bills
        self._lines: dict[UUID, OrderLine] = {}
        for x in target.lines:
            self._lines.setdefault(x.id, x)
        # each (copy, version) a `merged_in` event's `copy_of` names, with the bills it came from
        self._named: dict[tuple[UUID, UUID], set[UUID]] = {}
        for event in target.events:
            source_id = as_id(event.data.get("from_order_id"))
            if source_id is None:
                continue
            for copy, claim in copies_in([event]).items():
                self._named.setdefault((copy, claim.line), set()).add(source_id)
        self._by_version: dict[UUID, dict[UUID, list[OrderLine]]] = {}

    @property
    def target_id(self) -> UUID:
        return self._target.id

    def _lines_of(self, source: Order) -> dict[UUID, list[OrderLine]]:
        """`source`'s lines by the version each carries."""
        found = self._by_version.get(source.id)
        if found is None:
            versions = versions_of(source)
            found = {}
            for y in source.lines:
                found.setdefault(versions.get(y.id, y.id), []).append(y)
            self._by_version[source.id] = found
        return found

    def made(self, copy: OrderLine, version: UUID, joined: UUID) -> bool:
        """`copy` is the copy of `version` a fold made on the target: the target has a line of its
        id, `version`'s on it, with the same dish and `sent_at`, which a `copy_of` entry of one of
        its `merged_in` events names as `version`'s copy; that event is from a bill C, neither the
        target nor `joined`, that the bills hold merged into one of the two, holding a line of
        `version` of the same dish, sent when the copy was or not sent (the copy was sent later)."""
        return any(True for _ in self.makers(copy, version, joined))

    def makers(
        self, copy: OrderLine, version: UUID, joined: UUID
    ) -> Iterator[tuple[Order, list[OrderLine]]]:
        """The bills C of `made`, each with its lines of `version` of the copy's dish (#1539
        item 3: the take-off at a carried void's origin is read there)."""
        target = self._target
        was = self._lines.get(copy.id)
        if (
            was is None
            or copy.id != stable_id("line", version, target.id)
            or copy_key(was) != copy_key(copy)
            or was.sent_at != copy.sent_at
        ):
            return
        key = copy_key(copy)
        ends = {target.id, joined}
        for source_id in self._named.get((copy.id, version), ()):
            source = self._bills.get(source_id)
            if source is None or source.id in ends or source.merged_into_order_id not in ends:
                continue
            same = [y for y in self._lines_of(source).get(version, ()) if copy_key(y) == key]
            if any(y.sent_at in {None, copy.sent_at} for y in same):
                yield source, same


def before_join(void: LineVoid, at: dt.datetime, tolerance: dt.timedelta) -> bool:
    """A take-off made before a join at `at`: stamped before it, or up to `tolerance` after it
    (a faster tablet's clock), unless it is the join's own void of a line it moves (at its
    instant, or with the reason a fold writes)."""
    if void.at < at:
        return True
    return void.at < at + tolerance and void.at != at and void.reason_code != MERGED


def joins_into(source: Order, target: Order) -> frozenset[dt.datetime]:
    """The instants `source`, a bill of `target`'s table merged into `target`, has a `merged_out`
    event into it at (none for any other bill): read once per pair of bills."""
    if (
        source.merged_into_order_id != target.id
        or source.table_id is None
        or source.table_id != target.table_id
    ):
        return frozenset()
    into = str(target.id)
    return frozenset(
        e.at
        for e in source.events
        if e.kind is OrderEventKind.merged_out and e.data.get("into_order_id") == into
    )


def held_folds(order: Order) -> dict[UUID, list[tuple[dt.datetime, UUID, UUID, UUID]]]:
    """#1447: each copy the `merged_in` events of `order` name in their `copy_of`, with the
    event's instant, the bill it came from, the version it says the copy is and the event's id
    (#1539 items 4 and 7: its receipt), by copy id, for the copies whose id is that version's on
    the order. Read once per order (round 1 review: a push must not make the server rescan the
    events per line)."""
    found: dict[UUID, list[tuple[dt.datetime, UUID, UUID, UUID]]] = {}
    for event in order.events:
        source_id = as_id(event.data.get("from_order_id"))
        if event.kind is not OrderEventKind.merged_in or source_id is None:
            continue
        for copy, claim in copies_in([event]).items():
            if copy == stable_id("line", claim.line, order.id):
                found.setdefault(copy, []).append((event.at, source_id, claim.line, event.id))
    return found


def taken_off_by_version(source: Order) -> dict[UUID, list[OrderLine]]:
    """#1447: `source`'s lines taken off by a person (not a fold's `merged` move), by the version
    each carries (`versions_of`; a line that names none carries itself)."""
    versions = versions_of(source)
    found: dict[UUID, list[OrderLine]] = {}
    for x in source.lines:
        if x.void is not None and x.void.reason_code != MERGED:
            found.setdefault(versions.get(x.id, x.id), []).append(x)
    return found
